import { synchronizeLifecycleObligations } from '../../src/runtime/obligations.ts'
import { markRetryableLifecycleWorkflowForRediscovery, retainWorkflow } from '../../src/runtime/workflows.ts'
import { reconcileIncludedTransactions } from '../../src/execution/inclusion-journal.ts'
import { recoverPendingTransactions } from '../../src/execution/recovery.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import type { ExecutionEnvironment } from '../../src/execution/execution-context.ts'
import { TransactionAwaitingRecovery, executeOperationPlan } from '../../src/execution/transaction-executor.ts'
import type { OperationPlan } from '../../src/operations/types.ts'
import { loadDurableState, saveDurableState } from '../../src/state/operator-state.ts'
import { initialRuntimeState } from '../../src/state/initial-state.ts'
import { releaseExecutionFixtures, receiptBlockHash, executablePlan, finalizedExecutionFixture } from '../support/execution-fixture.ts'

afterEach(releaseExecutionFixtures)

describe('included transaction rollback', () => {
	test('rolls back a disappeared receipt and dependent transaction after restart, then reconciles both without signing again', async () => {
		const fixture = await finalizedExecutionFixture([], '0x1', 99n)
		const plan = executablePlan()
		await executeOperationPlan(fixture.environment, plan)
		await executeOperationPlan(fixture.environment, { ...plan, id: `${plan.id}:dependent` })
		expect(fixture.state.includedTransactions).toHaveLength(2)
		const hashes = fixture.state.includedTransactions.map(record => record.intent.hash)
		const durable = await loadDurableState(fixture.stateFile, 1)
		const state = initialRuntimeState(false, fixture.state.wallet, 1, durable)
		const environment = { ...fixture.environment, state }
		fixture.receiptState.canonicalReceiptHash = `0x${'99'.repeat(32)}`
		fixture.receiptState.receiptVisible = false
		expect(await reconcileIncludedTransactions(environment)).toBe(true)
		expect([...state.pendingTransactions, ...state.rollbackQueue.map(record => record.intent)].map(intent => intent.hash)).toEqual(hashes)
		expect([...state.pendingTransactions, ...state.rollbackQueue.map(record => record.intent)].map(intent => intent.nonce)).toEqual([3n, 4n])
		expect(state.workflows.map(workflow => workflow.status)).toEqual(['waiting-transaction', 'blocked'])
		expect(state.includedTransactions).toHaveLength(0)
		const rolledBack = await loadDurableState(fixture.stateFile, 1)
		expect([...rolledBack.pendingTransactions, ...rolledBack.rollbackQueue.map(record => record.intent)].map(intent => intent.hash)).toEqual(hashes)
		await expect(executeOperationPlan(environment, { ...plan, id: `${plan.id}:new` })).rejects.toThrow('Pending transaction recovery must complete')
		fixture.receiptState.receiptVisible = true
		await recoverPendingTransactions(environment)
		await recoverPendingTransactions(environment)
		expect(state.pendingTransactions).toHaveLength(0)
		expect(state.workflows.every(workflow => workflow.status === 'completed')).toBe(true)
		expect(fixture.receiptState.transactionHashes).toEqual(hashes)
		expect(state.includedTransactions.every(record => record.blockHash === fixture.receiptState.canonicalReceiptHash)).toBe(true)
	})

	for (const pendingSecond of [false, true]) {
		test(`rolls back both steps of one workflow with dependent step pending=${pendingSecond.toString()}`, async () => {
			const fixture = await finalizedExecutionFixture([], '0x1', 99n)
			const plan = executablePlan()
			const first = plan.steps[0]
			if (first === undefined) throw new Error('Expected fixture step')
			const second = { ...first, id: `${first.id}:dependent`, label: 'Dependent step' }
			const environment = fixture.environment
			if (pendingSecond)
				environment.beforeBroadcast = async () => {
					if ((fixture.receiptState.nonce ?? 3n) === 4n) fixture.receiptState.receiptVisible = false
				}
			const execute = executeOperationPlan(environment, { ...plan, steps: [first, second] })
			if (pendingSecond) await expect(execute).rejects.toBeInstanceOf(TransactionAwaitingRecovery)
			else await execute
			const hashes = [...fixture.state.includedTransactions.map(record => record.intent.hash), ...fixture.state.pendingTransactions.map(intent => intent.hash)]
			expect(hashes).toHaveLength(2)
			fixture.receiptState.canonicalReceiptHash = `0x${'99'.repeat(32)}`
			expect(await reconcileIncludedTransactions(environment)).toBe(true)
			expect([...fixture.state.pendingTransactions, ...fixture.state.rollbackQueue.map(record => record.intent)].map(intent => intent.hash)).toEqual(hashes)
			expect(fixture.state.workflows[0]?.steps.map(step => step.status)).toEqual(['submitted', 'planned'])
			const durable = await loadDurableState(fixture.stateFile, 1)
			expect(durable.pendingTransactions).toHaveLength(1)
			expect(durable.rollbackQueue).toHaveLength(1)
			fixture.receiptState.receiptVisible = true
			await recoverPendingTransactions(environment)
			await recoverPendingTransactions(environment)
			expect(fixture.state.workflows[0]?.status).toBe('completed')
			expect(fixture.receiptState.transactionHashes).toEqual(hashes)
		})
	}

	test('reconciles multiple attempts of the same lifecycle step in nonce order', async () => {
		const fixture = await finalizedExecutionFixture([], '0x0', 99n)
		const plan: OperationPlan = { ...executablePlan(), classification: 'lifecycle-obligation', obligation: true }
		const initialWorkflow = retainWorkflow(fixture.state, plan)
		fixture.state.obligations.push({
			id: 'obligation:retry',
			workflowId: initialWorkflow.id,
			operationId: plan.definitionId,
			ecosystem: plan.ecosystem,
			label: plan.label,
			metadata: plan.metadata,
			automaticRetryCount: 0,
			attemptCount: 1,
			blockers: [],
			status: 'pending',
			createdAt: initialWorkflow.createdAt,
			updatedAt: initialWorkflow.updatedAt,
		})
		await expect(executeOperationPlan(fixture.environment, plan)).rejects.toThrow('reverted')
		const workflow = fixture.state.workflows[0]
		if (workflow === undefined) throw new Error('Expected failed workflow')
		const obligation = fixture.state.obligations[0]
		if (obligation === undefined) throw new Error('Expected retry obligation')
		obligation.automaticRetryCount = 1
		markRetryableLifecycleWorkflowForRediscovery(workflow, 'Retry included failure')
		workflow.status = 'planned'
		fixture.receiptState.status = '0x1'
		await executeOperationPlan(fixture.environment, plan)
		expect(fixture.state.includedTransactions).toHaveLength(2)
		fixture.receiptState.canonicalReceiptHash = `0x${'99'.repeat(32)}`
		expect(await reconcileIncludedTransactions(fixture.environment)).toBe(true)
		expect(fixture.state.obligations[0]?.automaticRetryCount).toBe(1)
		await loadDurableState(fixture.stateFile, 1)
		await recoverPendingTransactions(fixture.environment)
		const restarted = initialRuntimeState(false, fixture.state.wallet, 1, await loadDurableState(fixture.stateFile, 1))
		const environment: ExecutionEnvironment = { ...fixture.environment, state: restarted }
		const before = structuredClone(restarted)
		let failed = false
		environment.persistState = async state => {
			if (!failed) {
				failed = true
				throw new Error('queue activation disk failure')
			}
			await saveDurableState(fixture.stateFile, state)
		}
		await expect(recoverPendingTransactions(environment)).rejects.toThrow('queue activation disk failure')
		expect(restarted).toEqual(before)
		delete environment.persistState
		await recoverPendingTransactions(environment)
		expect(restarted.pendingTransactions).toHaveLength(0)
		expect(restarted.rollbackQueue).toHaveLength(0)
		expect(restarted.workflows[0]?.status).toBe('completed')
		expect(fixture.receiptState.transactionHashes).toHaveLength(2)
	})

	test('retains lifecycle history until its included transaction finalizes, including across restart', async () => {
		const fixture = await finalizedExecutionFixture([], '0x1', 99n)
		const plan: OperationPlan = { ...executablePlan(), classification: 'lifecycle-obligation', obligation: true }
		synchronizeLifecycleObligations(
			fixture.state,
			[
				{
					definition: { classification: 'lifecycle-obligation', contract: 'QuestionLedger', description: 'Test lifecycle', discoveryInputs: [], ecosystem: plan.ecosystem, id: plan.definitionId, label: plan.label, method: 'checkpointCollateral', risk: 'low' },
					eligibility: { blockers: [], eligible: true },
					plan,
				},
			],
			[{ definitionId: plan.definitionId, ecosystem: plan.ecosystem, metadata: plan.metadata, blocksNovelty: true }],
			true,
			100n,
			0n,
		)
		await executeOperationPlan(fixture.environment, plan)
		synchronizeLifecycleObligations(fixture.state, [], [], true, 101n, 0n)
		await saveDurableState(fixture.stateFile, fixture.state)
		const before = await loadDurableState(fixture.stateFile, 1)
		synchronizeLifecycleObligations(fixture.state, [], [], true, 166n, 0n)
		await saveDurableState(fixture.stateFile, fixture.state)
		expect(fixture.state.workflows).toHaveLength(1)
		expect(fixture.state.obligations).toHaveLength(1)
		expect(fixture.state.obligationTombstones).toHaveLength(1)
		const included = fixture.state.includedTransactions[0]
		if (included === undefined) throw new Error('Expected retained lifecycle inclusion')
		// Each journal independently pins history, even after the absence retention window.
		for (const journal of ['pending', 'rollback'] as const) {
			const recovering = structuredClone(fixture.state)
			recovering.includedTransactions = []
			if (journal === 'pending') {
				recovering.pendingTransactions.push(included.intent)
				recovering.workflows = [structuredClone(included.workflow)]
			} else recovering.rollbackQueue.push({ intent: included.intent, workflow: included.workflow })
			const recoveryPath = `${fixture.stateFile}.${journal}`
			await saveDurableState(recoveryPath, recovering)
			synchronizeLifecycleObligations(recovering, [], [], true, 166n, 0n)
			expect(recovering.workflows).toHaveLength(1)
			expect(recovering.obligations).toHaveLength(1)
			expect(recovering.obligationTombstones).toHaveLength(1)
			await saveDurableState(recoveryPath, recovering)
		}
		const restarted = initialRuntimeState(false, fixture.state.wallet, 1, await loadDurableState(fixture.stateFile, 1))
		expect(restarted.includedTransactions).toEqual(before.includedTransactions)
		fixture.receiptState.finalizedBlock = 112n
		await reconcileIncludedTransactions({ ...fixture.environment, state: restarted })
		synchronizeLifecycleObligations(restarted, [], [], true, 167n, 0n)
		expect(restarted.includedTransactions).toHaveLength(0)
		expect(restarted.workflows).toHaveLength(0)
		expect(restarted.obligations).toHaveLength(0)
		expect(restarted.obligationTombstones).toHaveLength(0)
		await saveDurableState(fixture.stateFile, restarted)
	})

	test('identifies a missing inclusion workflow and preserves the last valid state for restart', async () => {
		const fixture = await finalizedExecutionFixture([], '0x1', 99n)
		await executeOperationPlan(fixture.environment, executablePlan())
		const before = await Bun.file(fixture.stateFile).text()
		const record = fixture.state.includedTransactions[0]
		if (record === undefined) throw new Error('Expected retained inclusion')
		fixture.state.workflows = []
		await expect(saveDurableState(fixture.stateFile, fixture.state)).rejects.toThrow(`Included transaction journal references missing workflow ${record.workflow.id} (transaction ${record.intent.hash}, nonce ${record.intent.nonce.toString()})`)
		expect(await Bun.file(fixture.stateFile).text()).toBe(before)
		const restored = await loadDurableState(fixture.stateFile, 1)
		expect(restored.workflows[0]?.id).toBe(record.workflow.id)
		expect(restored.includedTransactions).toEqual(fixture.state.includedTransactions)
	})

	test('rejects a forged rollback workflow without overwriting the durable journal', async () => {
		const fixture = await finalizedExecutionFixture([], '0x1', 99n)
		await executeOperationPlan(fixture.environment, executablePlan())
		const before = await Bun.file(fixture.stateFile).text()
		const record = fixture.state.includedTransactions[0]
		if (record === undefined) throw new Error('Expected retained inclusion')
		record.workflow.id = 'unrelated-workflow'
		await expect(saveDurableState(fixture.stateFile, fixture.state)).rejects.toThrow('rollback journal does not match its signed intent')
		expect(await Bun.file(fixture.stateFile).text()).toBe(before)
	})

	test('releases rollback records only after finality and restores the journal when rollback persistence fails', async () => {
		const fixture = await finalizedExecutionFixture([], '0x1', 99n)
		await executeOperationPlan(fixture.environment, executablePlan())
		expect(await reconcileIncludedTransactions(fixture.environment)).toBe(false)
		expect(fixture.state.includedTransactions).toHaveLength(1)
		fixture.receiptState.canonicalReceiptHash = `0x${'99'.repeat(32)}`
		const before = structuredClone(fixture.state)
		const environment = fixture.environment
		let failed = false
		environment.persistState = async state => {
			if (!failed) {
				failed = true
				throw new Error('rollback disk failure')
			}
			await saveDurableState(fixture.stateFile, state)
		}
		await expect(reconcileIncludedTransactions(fixture.environment)).rejects.toThrow('rollback disk failure')
		expect(fixture.state).toEqual(before)
		delete environment.persistState
		fixture.receiptState.canonicalReceiptHash = receiptBlockHash
		fixture.receiptState.finalizedBlock = 112n
		expect(await reconcileIncludedTransactions(fixture.environment)).toBe(false)
		expect(fixture.state.includedTransactions).toHaveLength(0)
		expect((await loadDurableState(fixture.stateFile, 1)).includedTransactions).toHaveLength(0)
	})
})
