import { deriveChildUniverseId } from '../support/universe.ts'
import { processRetirementCycle, retirementPositionsForScan } from '../../src/runtime/retirement-runner.ts'
import { buildV3RetirementPlan } from '../../src/runtime/retirement-v3-positions.ts'
import { evaluateV3RetirementContinuation, reconcileClosedV3RetirementWorkflow } from '../../src/runtime/retirement-v3-continuation.ts'
import { blockInterruptedWorkflows, durableWorkflowPlan, refreshWorkflowContinuation } from '../../src/runtime/workflows.ts'
import { uniswapV3PositionKey, type DurableV3Position } from '../../src/state/retirement.ts'
import { snapshotFixture } from '../operations/fixture.ts'
import { executeScheduledOperation } from '../../src/runtime/scheduled-operation.ts'
import { reconcileIncludedTransactions } from '../../src/execution/inclusion-journal.ts'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import { createRpcEndpointPool, createWalletClient, encodeAbiParameters, privateKeyToAccount, toHex } from '@zoltar/bot-shared/ethereum'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import type { ExecutionEnvironment } from '../../src/execution/execution-context.ts'
import { TransactionAwaitingRecovery, executeOperationPlan } from '../../src/execution/transaction-executor.ts'
import { sameCanonicalExecutionAnchor } from '../../src/execution/execution-quorum.ts'
import { operationStepSubmissionLastValidBlock } from '../../src/execution/safety.ts'
import type { OperationPlan } from '../../src/operations/types.ts'
import { loadDurableState, saveDurableState } from '../../src/state/operator-state.ts'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'
import {
	directories,
	sender,
	caller,
	target,
	migrationRepSplitSignature,
	migrationRepSplitTopic,
	releaseExecutionFixtures,
	settings,
	receiptBlockHash,
	finalityBlockHash,
	receiptClockTimestamp,
	environment,
	executablePlan,
	canonicalLifecyclePlan,
	executionRpcServer,
	finalizedExecutionFixture,
} from '../support/execution-fixture.ts'

afterEach(releaseExecutionFixtures)

function terminalSubmissionPlan(): OperationPlan {
	const base = executablePlan()
	const action = base.steps[0]
	if (action === undefined) throw new Error('Execution test plan is missing its step')
	return {
		...base,
		lastValidBlockNumber: '120',
		steps: [
			{ ...action, data: '0xabcd', id: 'approve', label: 'Approve request funding' },
			{ ...action, id: 'request', label: 'Request price' },
		],
		terminalSubmission: { kind: 'private-next-block', maximumFeePerGas: '2000000046' },
	}
}

describe('terminal submission constraints', () => {
	test('treats changed fee or timestamp fields as a changed signing anchor', () => {
		const anchor = {
			attestingRpcUrls: new Set(['https://one.example', 'https://two.example']),
			baseFeePerGas: 1n,
			hash: `0x${'11'.repeat(32)}` as const,
			number: 99n,
			timestamp: 1n,
		}
		expect(sameCanonicalExecutionAnchor(anchor, { ...anchor })).toBeTrue()
		expect(sameCanonicalExecutionAnchor(anchor, { ...anchor, baseFeePerGas: 2n })).toBeFalse()
		expect(sameCanonicalExecutionAnchor(anchor, { ...anchor, timestamp: 2n })).toBeFalse()
	})

	test('leaves an approval on the normal plan horizon and clamps only the terminal step to the next block', () => {
		const plan = terminalSubmissionPlan()
		const approval = plan.steps[0]
		const request = plan.steps[1]
		if (approval === undefined || request === undefined) throw new Error('Terminal submission test plan is incomplete')

		expect(
			operationStepSubmissionLastValidBlock({
				baseFeePerGas: 10n ** 18n,
				currentBlock: 99n,
				currentTimestamp: 1n,
				maximumBlockIntervalSeconds: 15,
				mode: 'private',
				plan,
				step: approval,
			}),
		).toBe(120n)
		expect(
			operationStepSubmissionLastValidBlock({
				baseFeePerGas: 1n,
				currentBlock: 99n,
				currentTimestamp: 1n,
				maximumBlockIntervalSeconds: 15,
				mode: 'private',
				plan,
				step: request,
			}),
		).toBe(100n)
	})

	test('requires the terminal signing fee to fit its persisted ceiling', () => {
		const plan = terminalSubmissionPlan()
		const request = plan.steps[1]
		if (request === undefined) throw new Error('Terminal submission test plan is incomplete')
		expect(() =>
			operationStepSubmissionLastValidBlock({
				baseFeePerGas: 2n,
				currentBlock: 99n,
				currentTimestamp: 1n,
				maximumBlockIntervalSeconds: 15,
				mode: 'private',
				plan,
				step: request,
			}),
		).toThrow('exceeds its persisted maximum fee ceiling')
	})

	test('rejects a public terminal-submission plan before the approval can call an RPC', async () => {
		const first = executionRpcServer()
		const second = executionRpcServer()
		await expect(executeOperationPlan(environment(first.url, second.url), terminalSubmissionPlan())).rejects.toThrow('requires private submission')
		expect(first.requestedMethods).toEqual([])
		expect(second.requestedMethods).toEqual([])
	})
})

describe('workflow-wide ETH funding', () => {
	test('rejects cumulative principal and maximum gas before the first workflow step', async () => {
		const directory = await mkdtemp('/tmp/zoltar-chaos-workflow-funding-')
		directories.push(directory)
		const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
		const maximumGasCostAttoEth = 10n ** 18n
		const minimumEthReserveAttoEth = 100n
		const value = 7n
		const balance = minimumEthReserveAttoEth + value + 3n * maximumGasCostAttoEth - 1n
		const first = executionRpcServer({ balance })
		const second = executionRpcServer({ balance })
		const configured = settings(first.url, [second.url])
		configured.runtime.stateFile = join(directory, 'state.json')
		configured.strategy.maximumEthPerOperationAttoEth = value
		configured.strategy.maximumGasCostAttoEth = maximumGasCostAttoEth
		configured.strategy.minimumEthReserveAttoEth = minimumEthReserveAttoEth
		let firstStepAttempts = 0
		const plan = executablePlan()
		plan.maximumCleanupTransactionCount = 1
		const preparation = plan.steps[0]
		if (preparation === undefined) throw new Error('Execution test plan is missing its preparation step')
		plan.steps = [
			{ ...preparation, id: 'approve', label: 'Approve workflow' },
			{
				...preparation,
				id: 'action',
				label: 'Execute payable action',
				value: value.toString(),
				walletAssetDebits: [{ amount: value.toString(), asset: 'ETH', kind: 'native' }],
			},
		]
		const state = initialRuntimeState(false, account.address, 1, initialDurableState(1, false, 'profile:workflow-funding', account.address))
		const pool = createRpcEndpointPool([first.url, second.url])
		const currentEnvironment: ExecutionEnvironment = {
			beforeSign: async () => {
				firstStepAttempts += 1
				throw new Error('The first workflow step was reached')
			},
			chain: mainnet,
			clock: () => 1_000,
			pool,
			sender: account.address,
			settings: configured,
			state,
			wallet: createWalletClient({ account, chain: mainnet, transport: pool.transport }),
		}

		await expect(executeOperationPlan(currentEnvironment, plan)).rejects.toThrow('cannot fund all remaining workflow steps')
		expect(state.activities.find(activity => activity.message === `Operation preflight stopped: ${plan.label}`)?.summary).toContain('cannot fund all remaining workflow steps')

		expect(firstStepAttempts).toBe(0)
		for (const methods of [first.requestedMethods, second.requestedMethods]) {
			expect(methods).not.toContain('eth_call')
			expect(methods).not.toContain('eth_estimateGas')
			expect(methods).not.toContain('eth_sendRawTransaction')
		}
	})
})

function failFinalReceiptPersistence(environment: ExecutionEnvironment) {
	let persistenceCalls = 0
	let submittedJournal:
		| {
				activities: typeof environment.state.activities
				pendingTransactions: typeof environment.state.pendingTransactions
				workflows: typeof environment.state.workflows
		  }
		| undefined
	let failed = false
	environment.persistState = async state => {
		persistenceCalls += 1
		if (state.pendingTransactions.some(intent => intent.status === 'submitted')) {
			submittedJournal = {
				activities: structuredClone(state.activities),
				pendingTransactions: structuredClone(state.pendingTransactions),
				workflows: structuredClone(state.workflows),
			}
		} else if (submittedJournal !== undefined && !failed) {
			failed = true
			throw new Error('injected post-receipt persistence failure')
		}
		await saveDurableState(environment.settings.runtime.stateFile, state)
	}
	return {
		persistenceCalls: () => persistenceCalls,
		submittedJournal: () => {
			if (submittedJournal === undefined) throw new Error('Submitted receipt journal was not captured')
			return submittedJournal
		},
	}
}

describe('post-broadcast receipt observation', () => {
	test('completes an included transaction while retaining a durable rollback record before finality', async () => {
		const { environment, state, stateFile } = await finalizedExecutionFixture([], '0x1', 99n)
		await executeOperationPlan(environment, executablePlan())
		expect(state.pendingTransactions).toHaveLength(0)
		expect(state.workflows[0]?.status).toBe('completed')
		const durable = await loadDurableState(stateFile, 1)
		expect(durable.workflows[0]?.status).toBe('completed')
		expect(durable.includedTransactions).toHaveLength(1)
		expect(durable.includedTransactions[0]?.intent.serializedTransaction).toBe(state.includedTransactions[0]?.intent.serializedTransaction)
	})

	test('leaves an absent receipt unjournaled because mempool visibility is only checked by recovery', async () => {
		const { environment, state } = await finalizedExecutionFixture([], '0x1', undefined, false)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toMatchObject({ name: 'TransactionAwaitingRecovery', severity: 'pending' })

		expect(state.pendingTransactions[0]?.status).toBe('confirmation-unknown')
		expect(state.pendingTransactions[0]?.observation).toBeUndefined()
	})
})

describe('atomic receipt disposition persistence', () => {
	test('retains the submitted intent when successful-receipt persistence fails', async () => {
		const { environment, state, stateFile } = await finalizedExecutionFixture([])
		const failure = failFinalReceiptPersistence(environment)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toBeInstanceOf(TransactionAwaitingRecovery)

		expect(failure.persistenceCalls()).toBe(6)
		expect(state.includedTransactions).toHaveLength(0)
		expect({ activities: state.activities, pendingTransactions: state.pendingTransactions, workflows: state.workflows }).toEqual(failure.submittedJournal())
		const durable = await loadDurableState(stateFile, 1)
		expect({ activities: durable.activities, pendingTransactions: durable.pendingTransactions, workflows: durable.workflows }).toEqual(failure.submittedJournal())
	})

	test('retains the submitted intent when reverted-receipt persistence fails', async () => {
		const { environment, state, stateFile } = await finalizedExecutionFixture([], '0x0')
		const failure = failFinalReceiptPersistence(environment)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toBeInstanceOf(TransactionAwaitingRecovery)

		expect({ activities: state.activities, pendingTransactions: state.pendingTransactions, workflows: state.workflows }).toEqual(failure.submittedJournal())
		const durable = await loadDurableState(stateFile, 1)
		expect({ activities: durable.activities, pendingTransactions: durable.pendingTransactions, workflows: durable.workflows }).toEqual(failure.submittedJournal())
	})

	test('retains the submitted intent when semantic-failure persistence fails', async () => {
		const { environment, state, stateFile } = await finalizedExecutionFixture([])
		const failure = failFinalReceiptPersistence(environment)
		const plan = executablePlan()
		const action = plan.steps[0]
		if (action === undefined) throw new Error('Execution test plan has no action')
		action.evidence = [{ emitter: target, kind: 'event', signature: migrationRepSplitSignature, topic0: migrationRepSplitTopic }]

		await expect(executeOperationPlan(environment, plan)).rejects.toBeInstanceOf(TransactionAwaitingRecovery)

		expect({ activities: state.activities, pendingTransactions: state.pendingTransactions, workflows: state.workflows }).toEqual(failure.submittedJournal())
		const durable = await loadDurableState(stateFile, 1)
		expect({ activities: durable.activities, pendingTransactions: durable.pendingTransactions, workflows: durable.workflows }).toEqual(failure.submittedJournal())
	})
})

describe('canonical lifecycle receipt disposition', () => {
	test('keeps a successful empty-log execution waiting for canonical confirmation', async () => {
		const { environment, state, stateFile } = await finalizedExecutionFixture([])

		const workflow = await executeOperationPlan(environment, canonicalLifecyclePlan())

		expect(workflow.status).toBe('waiting-obligation')
		expect(workflow.steps[0]).toMatchObject({ status: 'confirmed', transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) })
		expect(state.pendingTransactions).toHaveLength(0)
		expect((await loadDurableState(stateFile, 1)).workflows[0]?.status).toBe('waiting-obligation')
	})

	test('completes immediately from an exact MigrationRepSplit event', async () => {
		const { environment, stateFile } = await finalizedExecutionFixture([
			{
				address: target,
				data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [0n, 100n, 100n]),
				topics: [migrationRepSplitTopic, toHex(BigInt(target), { size: 32 }), toHex(0n, { size: 32 }), toHex(deriveChildUniverseId(0n, 0n), { size: 32 })],
			},
		])

		const workflow = await executeOperationPlan(environment, canonicalLifecyclePlan())

		expect(workflow.status).toBe('completed')
		expect((await loadDurableState(stateFile, 1)).workflows[0]?.status).toBe('completed')
	})
})

describe('retirement sweep signing acceptance', () => {
	test('persists the cancellation barrier before signing a catalog WETH unwrap during retirement', async () => {
		const fixture = await finalizedExecutionFixture([])
		const environment = fixture.environment
		environment.state.retirement.status = 'draining'
		const wallet = environment.wallet
		if (wallet === undefined) throw new Error('Missing signing wallet')
		wallet.account.signTransaction = async () => {
			expect((await loadDurableState(fixture.stateFile, 1)).retirement.finalSweepStartedAt).toBeDefined()
			throw new Error('signer response lost')
		}
		await expect(executeOperationPlan(environment, { ...executablePlan(), definitionId: 'open-oracle.weth.unwrap' })).rejects.toThrow('signer response lost')
		expect(environment.state.retirement.finalSweepStartedAt).toBeDefined()
	})

	test('persists cancellation barrier before signing and retains it after broadcast failure', async () => {
		const fixture = await finalizedExecutionFixture([])
		const environment = fixture.environment
		environment.state.retirement.status = 'draining'
		environment.state.scheduler.status = 'paused'
		environment.beforeBroadcast = async () => {
			const durable = await loadDurableState(fixture.stateFile, 1)
			expect(durable.retirement.finalSweepStartedAt).toBeDefined()
			throw new Error('broadcast interrupted')
		}
		const plan = { ...executablePlan(), definitionId: 'retirement.sweep.erc20' }
		await expect(
			executeScheduledOperation(
				{ settings: environment.settings, path: 'test', revision: 'test', rememberSigner: false },
				environment.state,
				plan,
				async () => {
					await executeOperationPlan(environment, plan)
				},
				() => false,
				'retirement',
			),
		).rejects.toThrow('broadcast interrupted')
		expect(environment.state.scheduler.status).toBe('paused')
		expect(environment.state.retirement.finalSweepStartedAt).toBeDefined()
		expect(environment.state.pendingTransactions).toHaveLength(1)
	})
	test('local pre-signing failure does not close cancellation', async () => {
		const fixture = await finalizedExecutionFixture([])
		const environment = fixture.environment
		environment.state.retirement.status = 'draining'
		environment.beforeSign = async () => {
			throw new Error('submission preflight unavailable')
		}
		await expect(executeOperationPlan(environment, { ...executablePlan(), definitionId: 'retirement.sweep.erc20' })).rejects.toThrow('submission preflight unavailable')
		expect(environment.state.retirement.finalSweepStartedAt).toBeUndefined()
		expect(environment.state.pendingTransactions).toHaveLength(0)
	})
})

test('production V3 drain survives burn confirmation, reload and collect-only execution', async () => {
	const fixture = await finalizedExecutionFixture([], '0x1', 99n)
	const environment = fixture.environment
	const state = fixture.state
	state.retirement.status = 'draining'
	state.retirement.recipient = environment.sender
	state.scheduler.status = 'paused'
	const snapshot = snapshotFixture()
	snapshot.wallet.address = environment.sender
	snapshot.chainId = state.chainId
	snapshot.anchor.blockHash = finalityBlockHash
	snapshot.anchor.blockNumber = '99'
	const positionKey = uniswapV3PositionKey(environment.sender, -120, 120)
	const position: DurableV3Position = {
		createdAt: new Date().toISOString(),
		creationWorkflowId: 'operator',
		fee: 3000,
		id: `${target.toLowerCase()}:${positionKey}`,
		owner: environment.sender,
		pool: target,
		positionKey,
		profileId: state.profileId,
		registeredBy: 'operator',
		status: 'active',
		tickLower: -120,
		tickUpper: 120,
		token0: sender,
		token1: caller,
	}
	state.retirement.positions.push(position)
	const plan = buildV3RetirementPlan(snapshot, { position, liquidity: 10n, tokensOwed0: 0n, tokensOwed1: 0n }, 0)
	let signingSteps = 0
	environment.beforeSign = async () => {
		signingSteps += 1
		if (signingSteps === 2) throw new Error('stop before collect')
	}
	await expect(
		processRetirementCycle({
			execute: async selected => {
				expect(selected.definitionId).toBe(plan.definitionId)
				await executeScheduledOperation(
					{ settings: environment.settings, path: 'test', revision: 'test', rememberSigner: false },
					state,
					selected,
					async () => {
						await executeOperationPlan(environment, selected)
					},
					() => false,
					'retirement',
				)
			},
			persist: async () => {
				await saveDurableState(fixture.stateFile, state)
			},
			prepareExecution: async () => {},
			scan: { anchor: { blockHash: finalityBlockHash, blockNumber: 99n, baseFeePerGas: 1n, timestamp: receiptClockTimestamp }, executionReady: true, canonicalLifecyclePresenceComplete: true, carriedDepositsComplete: true, indexComplete: true, snapshot },
			settings: environment.settings,
			state,
			v3: [{ position, liquidity: 10n, tokensOwed0: 0n, tokensOwed1: 0n }],
		}),
	).rejects.toThrow('stop before collect')
	const restarted = initialRuntimeState(false, state.wallet, state.chainId, await loadDurableState(fixture.stateFile, state.chainId))
	blockInterruptedWorkflows(restarted)
	const recoveryEnvironment = { ...environment, state: restarted, beforeSign: undefined }
	await reconcileIncludedTransactions(recoveryEnvironment)
	const workflow = restarted.workflows[0]
	const owned = restarted.retirement.positions[0]
	if (workflow === undefined || owned === undefined) throw new Error('Missing persisted drain')
	expect(workflow.status).toBe('waiting-continuation')
	const burn = structuredClone(workflow.steps[0])
	expect(burn?.status).toBe('confirmed')
	expect(burn?.transactionHash).toBeDefined()
	snapshot.anchor.blockNumber = '112'
	fixture.receiptState.v3 = { position: owned, liquidity: 0n, tokensOwed0: 4n, tokensOwed1: 3n }
	const observations = await retirementPositionsForScan({ anchor: { blockHash: finalityBlockHash, blockNumber: 112n }, pool: environment.pool, profileId: restarted.profileId, settings: environment.settings, state: restarted, wallet: environment.sender })
	expect(observations).toHaveLength(1)
	// A disappeared burn must return to receipt recovery before any collect plan is accepted.
	const reorgState = structuredClone(restarted)
	reorgState.retirement.finalSweepStartedAt = '2026-09-22T00:00:00.000Z'
	fixture.receiptState.canonicalReceiptHash = `0x${'99'.repeat(32)}`
	fixture.receiptState.receiptVisible = false
	expect(await reconcileIncludedTransactions({ ...recoveryEnvironment, state: reorgState })).toBeTrue()
	const reorgWorkflow = reorgState.workflows[0]
	if (reorgWorkflow === undefined) throw new Error('Missing rolled-back workflow')
	expect(evaluateV3RetirementContinuation(snapshot, reorgWorkflow, { state: reorgState, observations }).eligibility.eligible).toBeFalse()
	expect(reorgState.pendingTransactions).toHaveLength(1)
	expect(reorgState.scheduler.status).toBe('paused')
	expect(reorgState.retirement.finalSweepStartedAt).toBe('2026-09-22T00:00:00.000Z')
	fixture.receiptState.canonicalReceiptHash = receiptBlockHash
	fixture.receiptState.receiptVisible = true
	const evaluation = evaluateV3RetirementContinuation(snapshot, workflow, { state: restarted, observations })
	if (evaluation.plan === undefined) throw new Error(evaluation.eligibility.blockers.join('; '))
	expect(evaluation.plan.steps.map(step => step.id)).toEqual(['collect-full-v3-position'])
	const zeroState = structuredClone(restarted)
	const zeroWorkflow = zeroState.workflows[0]
	const zeroPosition = zeroState.retirement.positions[0]
	if (zeroWorkflow === undefined || zeroPosition === undefined) throw new Error('Missing zero-position fixture')
	const history = structuredClone(zeroWorkflow.steps)
	zeroState.retirement.status = 'inactive'
	zeroPosition.status = 'closed'
	fixture.receiptState.v3 = { position: zeroPosition, liquidity: 0n, tokensOwed0: 0n, tokensOwed1: 0n }
	const zeroObservations = await retirementPositionsForScan({ anchor: { blockHash: finalityBlockHash, blockNumber: 112n }, pool: environment.pool, profileId: zeroState.profileId, settings: environment.settings, state: zeroState, wallet: environment.sender })
	expect(zeroObservations).toHaveLength(1)
	reconcileClosedV3RetirementWorkflow(snapshot, zeroWorkflow, { state: zeroState, observations: zeroObservations })
	expect(zeroWorkflow.status).toBe('completed')
	expect(zeroWorkflow.steps).toEqual(history)
	expect(zeroState.activities[0]?.message).toContain('zero liquidity and owed tokens')
	refreshWorkflowContinuation(workflow, evaluation.plan)
	await executeOperationPlan(recoveryEnvironment, durableWorkflowPlan(workflow))
	expect(restarted.workflows).toHaveLength(1)
	expect(workflow.status).toBe('completed')
	expect(workflow.steps[0]).toEqual(burn)
	expect(fixture.receiptState.transactionHashes).toHaveLength(2)
	expect(restarted.scheduler.status).toBe('paused')
})

test('a throwing signer cannot reopen sweep cancellation', async () => {
	const fixture = await finalizedExecutionFixture([])
	const environment = fixture.environment
	environment.state.retirement.status = 'draining'
	const wallet = environment.wallet
	if (wallet === undefined) throw new Error('Missing signing wallet')
	wallet.account.signTransaction = async () => {
		expect((await loadDurableState(fixture.stateFile, 1)).retirement.finalSweepStartedAt).toBeDefined()
		throw new Error('signer response lost')
	}
	await expect(executeOperationPlan(environment, { ...executablePlan(), definitionId: 'retirement.sweep.erc20' })).rejects.toThrow('signer response lost')
	expect(environment.state.retirement.finalSweepStartedAt).toBeDefined()
	expect((await loadDurableState(fixture.stateFile, 1)).retirement.finalSweepStartedAt).toBeDefined()
})
