import { describe, expect, test } from 'bun:test'
import { zeroAddress, type Hex } from '@zoltar/bot-shared/ethereum'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'
import { createDurableWorkflow, markWorkflowFailed, markWorkflowStepConfirmed } from '../../src/runtime/workflows.ts'
import type { OperationPlan } from '../../src/operations/types.ts'
import { settings, noopController } from '../support/dashboard-controller.ts'

describe('chaos dashboard recovery queue', () => {
	test('commits a queued replacement only after durable persistence succeeds', async () => {
		const current = settings()
		const sender = '0x0000000000000000000000000000000000000001'
		const state = initialRuntimeState(true, sender, current.network.chainId, initialDurableState(current.network.chainId, true, 'profile:test', sender))
		const intentHash = `0x${'11'.repeat(32)}` as Hex
		const replacementHash = `0x${'22'.repeat(32)}` as Hex
		state.pendingTransactions = [
			{
				data: '0x',
				hash: intentHash,
				id: 'intent:test',
				label: 'Test intent',
				maxBlockNumber: 100n,
				mode: 'public',
				nonce: 0n,
				operationId: 'open-oracle.test',
				semanticExpectation: {
					balanceBaselines: [],
					evidence: [{ kind: 'receipt-success' }],
					postconditions: [],
					storageBaselines: [],
				},
				sender,
				serializedTransaction: '0x02',
				signedAt: '2026-08-24T00:00:00.000Z',
				status: 'signed',
				stepId: 'step:test',
				to: '0x0000000000000000000000000000000000000002',
				value: 0n,
				workflowId: 'workflow:test',
			},
		]
		const { controller } = noopController(current, state, {
			saveState: async () => {
				throw new Error('injected persistence failure')
			},
		})
		await expect(controller.setReplacement({ intentHash, replacementHash })).rejects.toThrow('injected persistence failure')
		expect(state.pendingTransactions[0]?.replacementHash).toBeUndefined()
		expect(state.activities).toHaveLength(0)

		const { controller: durableController } = noopController(current, state)
		await durableController.setReplacement({ intentHash, replacementHash })
		expect(state.pendingTransactions[0]?.replacementHash).toBe(replacementHash)
		expect(state.activities[0]?.hash).toBe(replacementHash)
	})

	test('queues and CAS-clears a strict nonce cancellation without changing the intent', async () => {
		const current = settings()
		const sender = '0x0000000000000000000000000000000000000001'
		const state = initialRuntimeState(true, sender, current.network.chainId, initialDurableState(current.network.chainId, true, 'profile:test', sender))
		const intentHash = `0x${'31'.repeat(32)}` as Hex
		const cancellationHash = `0x${'32'.repeat(32)}` as Hex
		state.pendingTransactions = [
			{
				data: '0x',
				hash: intentHash,
				id: 'intent:cancellation',
				label: 'Cancelable intent',
				maxBlockNumber: 100n,
				mode: 'public',
				nonce: 4n,
				operationId: 'trading.test',
				semanticExpectation: {
					balanceBaselines: [],
					evidence: [{ kind: 'receipt-success' }],
					postconditions: [],
					storageBaselines: [],
				},
				sender,
				serializedTransaction: '0x02',
				signedAt: '2026-08-24T00:00:00.000Z',
				status: 'signed',
				stepId: 'step:test',
				to: '0x0000000000000000000000000000000000000002',
				value: 0n,
				workflowId: 'workflow:test',
			},
		]
		const { controller } = noopController(current, state)
		await controller.setCancellation({
			cancellationHash,
			confirmation: 'VERIFY NONCE CANCELLATION',
			intentHash,
			reason: 'The original call is no longer viable',
		})
		expect(state.pendingTransactions[0]?.cancellationHash).toBe(cancellationHash)
		await expect(
			controller.setReplacement({
				intentHash,
				replacementHash: `0x${'34'.repeat(32)}`,
			}),
		).rejects.toThrow('cancellation verification is already queued')
		expect(state.pendingTransactions[0]?.replacementHash).toBeUndefined()
		await expect(
			controller.setCandidate({
				confirmation: 'CLEAR RECOVERY CANDIDATE',
				expectedCandidateHash: `0x${'33'.repeat(32)}`,
				intentHash,
				reason: 'Testing stale compare-and-swap input',
			}),
		).rejects.toThrow('candidate changed')
		expect(state.pendingTransactions[0]?.cancellationHash).toBe(cancellationHash)
		await controller.setCandidate({
			confirmation: 'CLEAR RECOVERY CANDIDATE',
			expectedCandidateHash: cancellationHash,
			intentHash,
			reason: 'The submitted cancellation hash was mistyped',
		})
		expect(state.pendingTransactions[0]?.cancellationHash).toBeUndefined()
		expect(state.pendingTransactions[0]?.hash).toBe(intentHash)
	})

	test('abandons only a paused partial random workflow after durable persistence', async () => {
		const current = settings()
		const state = initialRuntimeState(true, undefined, current.network.chainId, initialDurableState(current.network.chainId, true))
		const plan: OperationPlan = {
			classification: 'selectable',
			createdAtBlock: '10',
			definitionId: 'trading.test',
			ecosystem: 'trading',
			id: 'plan:partial',
			label: 'Partial trade',
			metadata: { pair: 'one' },
			obligation: false,
			planningSeed: 7,
			postconditions: [],
			priority: 'random',
			risk: 'low',
			steps: [
				{
					data: '0x11',
					evidence: [{ kind: 'receipt-success' }],
					gasLimit: '100000',
					id: 'approve',
					label: 'Approve',
					preflightCalls: [],
					to: '0x0000000000000000000000000000000000000001',
					walletAssetDebits: [],
				},
				{
					data: '0x22',
					evidence: [{ kind: 'receipt-success' }],
					gasLimit: '100000',
					id: 'trade',
					label: 'Trade',
					preflightCalls: [],
					to: '0x0000000000000000000000000000000000000002',
					walletAssetDebits: [],
				},
			],
		}
		const workflow = createDurableWorkflow(plan)
		markWorkflowStepConfirmed(workflow, 'approve', `0x${'41'.repeat(32)}`)
		workflow.status = 'waiting-continuation'
		state.workflows = [workflow]
		const { controller } = noopController(current, state)
		await controller.setWorkflow({
			action: 'abandon',
			confirmation: 'ABANDON PARTIAL WORKFLOW',
			reason: 'Canonical continuation is permanently unavailable',
			updatedAt: workflow.updatedAt,
			workflowId: workflow.id,
		})
		expect(state.workflows[0]?.status).toBe('abandoned')
		expect(state.scheduler.status).toBe('paused')
		expect(state.scheduler.nextRunAt).toBeDefined()
	})

	test('durably reconciles a selectable semantic failure before retirement can complete', async () => {
		const current = settings()
		const state = initialRuntimeState(true, undefined, current.network.chainId, initialDurableState(current.network.chainId, true))
		const workflow = createDurableWorkflow({
			classification: 'selectable',
			createdAtBlock: '10',
			definitionId: 'trading.test',
			ecosystem: 'trading',
			id: 'plan:semantic-failure',
			label: 'Semantically uncertain trade',
			metadata: {},
			obligation: false,
			planningSeed: 7,
			postconditions: [],
			priority: 'random',
			risk: 'low',
			steps: [{ data: '0x11', evidence: [{ kind: 'receipt-success' }], gasLimit: '100000', id: 'trade', label: 'Trade', preflightCalls: [], to: zeroAddress, walletAssetDebits: [] }],
		})
		markWorkflowFailed(workflow, 'trade', new Error('Receipt succeeded but the state proof disagreed'), 'semantic-failure')
		state.workflows = [workflow]
		const { controller } = noopController(current, state)
		expect(await controller.getState()).toMatchObject({ currentWorkflow: { id: workflow.id, status: 'failed' } })
		await controller.setWorkflow({ action: 'abandon', confirmation: 'ABANDON PARTIAL WORKFLOW', reason: 'Operator verified the final canonical state manually', updatedAt: workflow.updatedAt, workflowId: workflow.id })
		expect(state.workflows[0]).toMatchObject({ status: 'abandoned' })
	})
})
