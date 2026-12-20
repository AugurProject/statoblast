import { expect, test } from 'bun:test'
import { createWalletClient, createRpcEndpointPool, decodeFunctionData, privateKeyToAccount } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { chainFor } from '#monitoring/operator-chain'
import { securityPoolTakeoverBatch } from '#core/security-pool-batch'
import { securityPoolTakeoverPlan } from '#core/security-pool-strategy'
import { executeSecurityPoolBatch } from '#execution/security-pool-batch'
import { SecurityPoolOpportunityExpired } from '#execution/security-pool-executor'
import { executeSecurityPoolAutomation } from '../../src/runtime/scan-execution.ts'
import { securityPoolScanMetrics, securityPoolViews } from '#state/security-pool-view'
import { initialRuntimeState } from '#state/operator-state'
import { securityPoolObservation, securityPoolSettings, unit } from '../support/security-pool-observation.ts'

function fixture(count = 2) {
	const settings = securityPoolSettings()
	settings.runtime.execute = true
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 0
	const observation = securityPoolObservation()
	const { snapshot } = observation
	settings.centralizedMarkets.assetAddress = snapshot.repToken
	const source = observation.positions[0]
	if (source === undefined) throw new Error('Missing fixture position')
	observation.positions = Array.from({ length: count }, (_, index) => ({ ...source, id: BigInt(index + 1) }))
	snapshot.demandRawCollateral = snapshot.totalCommitmentRawCollateral = BigInt(count) * source.commitment
	snapshot.economics.annualFeeBps = 0n
	snapshot.ownerAccount.freeAttoRep = snapshot.ownerPrincipalAttoRep = 200n * unit
	const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
	snapshot.owner = account.address
	const state = initialRuntimeState(false, account.address, 1)
	state.securityPools = [observation]
	state.securityPoolScopes = [observation.nextScope]
	const readPool = createRpcEndpointPool(['https://read.example'])
	const wallet = createWalletClient({
		chain: chainFor(settings),
		account,
		transport: custom({
			request: async () => {
				throw new Error('Unexpected request')
			},
		}),
	})
	const plan = () => securityPoolTakeoverBatch(observation, settings, snapshot.ownerPrincipalAttoRep, true)
	return { settings, observation, snapshot, state, readPool, wallet, plan }
}

test('two prefunded legs below the single profit floor cover one signed gas budget together', () => {
	const { observation, settings, snapshot, plan, state } = fixture()
	settings.strategy.maximumGasCostAttoEth = 10n * unit
	observation.walletAttoEth = 11n * unit
	settings.securityPoolPolicy.minimumNetRewardAttoEth = 14n * unit
	for (const position of observation.positions) expect(securityPoolTakeoverPlan(observation, position, settings, snapshot.ownerPrincipalAttoRep, true).plan).toBeUndefined()
	expect(plan()).toMatchObject({ reward: 24n * unit, netRewardAttoEth: 14n * unit })
	expect(securityPoolScanMetrics(state, settings).candidateCount).toBe(2)
	expect(securityPoolViews(state, settings)[0]?.positions.map(position => position.takeoverStatus)).toEqual(['Prefunded takeover batch candidate', 'Prefunded takeover batch candidate'])
	settings.securityPoolPolicy.minimumNetRewardAttoEth++
	expect(plan()).toBeUndefined()
	settings.securityPoolPolicy.minimumNetRewardAttoEth--
	observation.walletAttoEth = 10n * unit
	expect(plan()).toBeUndefined()
})

test('batches are bounded and deduplicated and exclude auction claims, unapproved markets and unknown exposure', () => {
	const { observation, settings, plan } = fixture(10)
	const [first, second] = observation.positions
	if (first === undefined || second === undefined) throw new Error('Missing fixture')
	expect(plan()?.legs).toHaveLength(8)
	first.auctionTarget = { auction: first.owner, bidder: first.owner, bidId: 5n }
	observation.positions.splice(2, 0, second)
	expect(plan()?.legs.map(leg => leg.positionId)).toEqual([2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n])
	expect(securityPoolTakeoverBatch(observation, settings, undefined, true)).toBeUndefined()
	expect(securityPoolTakeoverBatch(observation, settings, 0n, false)).toBeUndefined()
	observation.snapshot.frozen = true
	expect(plan()).toBeUndefined()
})

test('the first leg cannot spend principal or exposure headroom a second time', () => {
	const { snapshot, settings, plan, observation } = fixture()
	expect(plan()?.legs).toHaveLength(2)
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = 30n * unit
	expect(plan()).toBeUndefined()
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = 100n * unit
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 223n * unit
	expect(plan()).toBeUndefined()
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 1000n * unit
	expect(securityPoolTakeoverBatch(observation, settings, 1980n * unit, true)).toBeUndefined()
	snapshot.ownerAccount.freeAttoRep = snapshot.ownerPrincipalAttoRep = 20n * unit
	expect(plan()).toBeUndefined()
})

test('the scan attempts one ordered batch then falls back to singles only on a deferred opportunity', async () => {
	const { observation, settings, state, wallet, readPool } = fixture()
	const actions: string[] = []
	const single: Parameters<typeof executeSecurityPoolAutomation>[3] = {
		pendingReport: async () => 'none',
		earnings: async () => {
			throw new Error('Unexpected earnings')
		},
		unusedFunding: async () => false,
		takeover: async () => {
			actions.push('single')
		},
	}
	const run = (error?: Error) =>
		executeSecurityPoolAutomation(
			{ settings, wallet, readPool },
			state,
			async () => true,
			single,
			async (_wallet, _settings, _state, _pool, target, ids) => {
				expect(target).toBe(observation)
				expect(ids).toEqual([1n, 2n])
				actions.push('batch')
				if (error !== undefined) throw error
			},
		)
	expect(await run()).toBe(true)
	expect(await run(new SecurityPoolOpportunityExpired('Price changed'))).toBe(true)
	await expect(run(new Error('RPC disagreement'))).rejects.toThrow('RPC disagreement')
	expect(actions).toEqual(['batch', 'batch', 'single', 'batch'])
})

test('the signed batch binds every source, owner cap and reward and checks all legs again before broadcast', async () => {
	const { observation, settings, state, snapshot, wallet, readPool } = fixture()
	let checks = 0
	const run = (invalidate: boolean) =>
		executeSecurityPoolBatch(
			wallet,
			settings,
			state,
			readPool,
			observation,
			[1n, 2n],
			async () => {
				checks++
				return true
			},
			{
				refresh: async (_wallet, _settings, _scopes, _pool, _target, ids) => {
					expect(ids).toEqual([1n, 2n])
					return { observation, totalPrincipal: snapshot.ownerPrincipalAttoRep, allowance: 0n }
				},
				submit: async (_wallet, _settings, _state, _pool, call) => {
					expect(call).toMatchObject({ gas: 'estimate', capFeeToGasBudget: true, securityPoolFunding: { operation: 'consume' } })
					const decoded = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: call.data })
					if (decoded.functionName !== 'takeOverBatch') throw new Error('Expected batch')
					expect(decoded.args[0].map(leg => leg.request.maximumOwnAttoRep)).toEqual([200n * unit, 0n])
					for (const leg of decoded.args[0]) expect(leg.request).toMatchObject({ minimumReward: 12n * unit, bounds: { expectedAcceptedPriceEpoch: 3n, maximumOwnerPrincipal: 1000n * unit, maximumOwnerCommitment: 1000n * unit } })
					await call.preSubmit?.()
					if (invalidate) observation.positions.pop()
					await call.preSubmit?.()
					return '0x01'
				},
			},
		)
	await run(false)
	expect(checks).toBe(3)
	await expect(run(true)).rejects.toThrow('composition changed')
})

test.each(['gas', 'simulation'])('a batch declined during %s preflight leaves single takeovers eligible', async reason => {
	const { observation, settings, state, snapshot, wallet, readPool } = fixture()
	let singles = 0
	const single: Parameters<typeof executeSecurityPoolAutomation>[3] = {
		pendingReport: async () => 'none',
		earnings: async () => {
			throw new Error('Unexpected earnings')
		},
		unusedFunding: async () => false,
		takeover: async () => {
			singles++
		},
	}
	let attempted = false
	await executeSecurityPoolAutomation(
		{ settings, wallet, readPool },
		state,
		async () => true,
		single,
		async (wallet, settings, state, pool, target, ids, priceAllowed) => {
			await executeSecurityPoolBatch(wallet, settings, state, pool, target, ids, priceAllowed, {
				refresh: async () => ({ observation, totalPrincipal: snapshot.ownerPrincipalAttoRep, allowance: 0n }),
				submit: async (_wallet, _settings, _state, _pool, call) => {
					attempted = true
					if (reason === 'gas') call.gasBudgetExceeded?.()
					else await call.revalidateSimulationRevert?.()
					throw new Error('No batch should be signed')
				},
			})
		},
	)
	expect(attempted).toBe(true)
	expect(singles).toBe(1)
	expect(state.pendingTransactions).toHaveLength(0)
})

test('mixed reduction batches require an existing active receiver, while a queued receiver accepts only its own batch', () => {
	const { observation, snapshot, plan } = fixture()
	const [first, second] = observation.positions
	if (first === undefined || second === undefined) throw new Error('Missing fixture')
	first.batch = 1n
	second.batch = 2n
	first.targetCommitment = second.targetCommitment = 10n * unit
	// A new receiver would join a queue on the first leg. Keep both out.
	expect(plan()).toBeUndefined()
	const receiver = { id: 3n, owner: snapshot.owner, batch: 0n, rep: snapshot.ownerPrincipalAttoRep, commitment: unit, maxHealthyPrice: 100n * unit, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }
	snapshot.ownerAccount.positionId = receiver.id
	snapshot.ownerAccount.freeAttoRep = 0n
	snapshot.ownerCommitmentRawCollateral = receiver.commitment
	snapshot.positions = [receiver]
	snapshot.totalCommitmentRawCollateral += receiver.commitment
	snapshot.demandRawCollateral += receiver.commitment
	expect(plan()?.legs.map(leg => leg.expectedSourceBatch)).toEqual([1n, 2n])
	receiver.batch = 1n
	expect(plan()).toBeUndefined()
	second.batch = 1n
	expect(plan()?.legs.map(leg => leg.expectedSourceBatch)).toEqual([1n, 1n])
})
