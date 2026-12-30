import { recordUnavailableDeploymentScan } from '../../src/runtime/deployment-availability.ts'
import { describe, expect, test } from 'bun:test'
import { privateKeyToAccount } from '@zoltar/bot-shared/ethereum'
import example from '../../config/operator.example.json'
import { parseSettings } from '../../src/config/settings.ts'
import { initialRuntimeState } from '../../src/state/initial-state.ts'
import type { OperationPlan } from '../../src/operations/types.ts'
import { settings, firstPrivateKey, secondPrivateKey, runtimeState, noopController } from '../support/dashboard-controller.ts'

describe('chaos dashboard state projection', () => {
	test('groups concrete lifecycle candidates into one classified catalog row', async () => {
		const current = settings()
		const state = runtimeState(current)
		const definition = {
			classification: 'lifecycle-obligation' as const,
			contract: 'OpenOracle',
			description: 'Settle every due report',
			discoveryInputs: ['report', 'report'],
			ecosystem: 'open-oracle' as const,
			id: 'open-oracle.settle',
			label: 'Settle report',
			method: 'settle',
			risk: 'low' as const,
		}
		const plan = (id: string): OperationPlan => ({
			classification: 'lifecycle-obligation',
			createdAtBlock: '10',
			definitionId: definition.id,
			ecosystem: definition.ecosystem,
			id,
			label: definition.label,
			metadata: { reportId: id },
			obligation: true,
			planningSeed: 1,
			postconditions: [],
			priority: 'urgent',
			risk: 'low',
			steps: [],
		})
		state.evaluations = [
			{ definition, eligibility: { blockers: ['due report', 'due report'], eligible: true }, plan: plan('report:1') },
			{ definition, eligibility: { blockers: ['second report'], eligible: true }, plan: plan('report:2') },
		]
		const { controller } = noopController(current, state)

		expect(await controller.getState()).toMatchObject({
			operationEvaluations: [
				{
					blockers: ['due report', 'second report'],
					candidateCount: 2,
					classification: 'lifecycle-obligation',
					eligible: true,
					id: definition.id,
					prerequisites: ['report'],
				},
			],
		})
	})

	test('distinguishes unavailable pre-scan inventory and a durable safety pause', async () => {
		const current = settings()
		const state = runtimeState(current)
		state.safetyPaused = true
		state.paused = true
		state.error = undefined
		const { controller } = noopController(current, state)

		expect(await controller.getState()).toMatchObject({
			alerts: [{ message: expect.stringContaining('Safety pause'), severity: 'error' }],
			inventoryAvailable: false,
			safetyPaused: true,
		})

		state.lastScanAt = new Date().toISOString()
		expect(await controller.getState()).toMatchObject({ inventoryAvailable: false })
		const address = privateKeyToAccount(firstPrivateKey).address
		state.wallet = address
		expect(await controller.getState()).toMatchObject({ inventoryAvailable: false, signerReady: false, wallet: address })
		state.inventoryAddress = address
		expect(await controller.getState()).toMatchObject({ inventoryAvailable: true, signerReady: false, wallet: address })
		state.wallet = privateKeyToAccount(secondPrivateKey).address
		expect(await controller.getState()).toMatchObject({ inventoryAvailable: false })
		state.wallet = undefined
		expect(await controller.getState()).toMatchObject({ inventoryAvailable: false })
	})

	test('keeps a deferred lifecycle obligation in the dashboard state', async () => {
		const current = settings()
		const state = runtimeState(current)
		state.obligations = [
			{
				attemptCount: 1,
				automaticRetryCount: 1,
				blockers: ['Tracked canonical lifecycle identity is not currently actionable'],
				createdAt: '2026-08-29T00:00:00.000Z',
				ecosystem: 'statoblast',
				id: 'obligation:future-auction',
				label: 'Future auction settlement',
				metadata: { auction: '0x0000000000000000000000000000000000000001' },
				notBefore: '2026-08-29T00:03:00.000Z',
				operationId: 'statoblast.auction.settle',
				status: 'deferred',
				updatedAt: '2026-08-29T00:00:00.000Z',
				workflowId: 'workflow:future-auction',
			},
		]
		const { controller } = noopController(current, state)

		expect(await controller.getState()).toMatchObject({
			obligations: [
				{
					attemptCount: 1,
					automaticRetryCount: 1,
					automaticRetryLimit: 3,
					blockers: ['Tracked canonical lifecycle identity is not currently actionable'],
					id: 'obligation:future-auction',
					notBefore: '2026-08-29T00:03:00.000Z',
					status: 'deferred',
				},
			],
		})
	})

	test('surfaces a durable unplanned lifecycle presence blocker before the next scan', async () => {
		const current = settings()
		const state = runtimeState(current)
		state.error = undefined
		state.lifecyclePresenceBlocker = {
			count: 3,
			digest: `0x${'45'.repeat(32)}`,
			firstDefinitionId: 'statoblast.escalation.resume',
			firstEcosystem: 'statoblast',
			observedAtBlock: '88',
			presenceComplete: true,
			reason: 'unplanned-due-identity',
		}
		const { controller } = noopController(current, state)

		expect(await controller.getState()).toMatchObject({
			alerts: [
				{
					message: expect.stringContaining('Complete canonical lifecycle discovery at block 88 contained 3 unplanned due identities, beginning with statoblast.escalation.resume (statoblast)'),
					severity: 'error',
				},
			],
		})

		state.lifecyclePresenceBlocker.presenceComplete = false
		expect(await controller.getState()).toMatchObject({
			alerts: [{ message: expect.stringContaining('Incomplete canonical lifecycle discovery at block 88 exposed at least 3 unplanned due identities'), severity: 'error' }],
		})
	})
})

test('projects absent deployments as informational availability with no executable plans', async () => {
	const current = parseSettings(example)
	const state = initialRuntimeState(false, undefined, current.network.chainId)
	recordUnavailableDeploymentScan(state, 'Waiting for deployments', { blockNumber: 100n, checkedAt: '2026-09-08T00:00:00.000Z' })
	const { controller } = noopController(current, state)
	expect(await controller.getState()).toMatchObject({ alerts: [{ message: 'Waiting for deployments', severity: 'info' }], error: undefined })
	expect(state.evaluations.every(evaluation => !evaluation.eligibility.eligible && evaluation.plan === undefined)).toBeTrue()
})
