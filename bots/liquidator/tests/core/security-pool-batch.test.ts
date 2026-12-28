import { expect, test } from 'bun:test'
import { createWalletClient, createRpcEndpointPool, decodeFunctionData, privateKeyToAccount } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { chainFor } from '#monitoring/operator-chain'
import { securityPoolTakeoverBatch } from '#core/security-pool-batch'
import { securityPoolTakeoverPlan } from '#core/security-pool-strategy'
import { executeSecurityPoolBatch } from '#execution/security-pool-batch'
import { executeSecurityPoolTakeover, SecurityPoolOpportunityExpired } from '#execution/security-pool-executor'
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
					for (const leg of decoded.args[0]) expect(leg.request).toMatchObject({ minimumReward: (12n * unit * 99n) / 100n, bounds: { expectedAcceptedPriceEpoch: 3n, maximumOwnerPrincipal: 1000n * unit, maximumOwnerCommitment: 1000n * unit } })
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

test.each(['fits', 'floor', 'gasShare', 'changed', 'rpc'] as const)('adaptive gas sizing checks each smaller batch before signing (%s)', async mode => {
	const { observation, settings, state, snapshot, wallet, readPool } = fixture(8)
	if (mode === 'floor') settings.securityPoolPolicy.minimumNetRewardAttoEth = 40n * unit
	if (mode === 'gasShare') {
		settings.strategy.maximumGasCostAttoEth = 40n * unit
		observation.walletAttoEth = 41n * unit
	}
	const attempts: number[] = []
	const accepted: bigint[][] = []
	let singles = 0
	const run = () =>
		executeSecurityPoolAutomation(
			{ settings, wallet, readPool },
			state,
			async () => true,
			{
				pendingReport: async () => 'none',
				earnings: async () => {
					throw new Error('Unexpected earnings')
				},
				unusedFunding: async () => false,
				takeover: async () => {
					singles++
				},
			},
			async (wallet, settings, state, pool, target, ids, priceAllowed) => {
				await executeSecurityPoolBatch(wallet, settings, state, pool, target, ids, priceAllowed, {
					refresh: async () => ({
						observation: { ...observation, positions: observation.positions.filter(position => ids.includes(position.id)), acceptedPriceEpoch: mode === 'changed' && ids.length < 8 ? 4n : observation.acceptedPriceEpoch },
						totalPrincipal: snapshot.ownerPrincipalAttoRep,
						allowance: 0n,
					}),
					submit: async (_wallet, _settings, _state, _pool, call) => {
						const decoded = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: call.data })
						if (decoded.functionName !== 'takeOverBatch') throw new Error('Expected batch')
						const legs = decoded.args[0]
						attempts.push(legs.length)
						if (mode === 'rpc' && legs.length === 7) throw new Error('RPC disagreement')
						if (legs.length > 3) call.gasBudgetExceeded?.()
						await call.preSubmit?.()
						accepted.push(legs.map(leg => leg.positionId))
						return '0x01'
					},
				})
			},
		)
	if (mode === 'rpc') await expect(run()).rejects.toThrow('RPC disagreement')
	else await run()
	expect(attempts).toEqual({ fits: [8, 7, 6, 5, 4, 3], floor: [8, 7, 6, 5, 4], gasShare: [8, 7, 6, 5, 4], changed: [8], rpc: [8, 7] }[mode])
	expect(accepted).toEqual(mode === 'fits' ? [[1n, 2n, 3n]] : [])
	expect(singles).toBe(mode === 'changed' ? 1 : 0)
	expect(state.pendingTransactions).toHaveLength(0)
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

test('queued targets require an existing receiver, and a queued receiver accepts only queued targets', () => {
	const { observation, snapshot, plan } = fixture()
	const [first, second] = observation.positions
	if (first === undefined || second === undefined) throw new Error('Missing fixture')
	first.queued = true
	second.queued = true
	first.targetCommitment = second.targetCommitment = 10n * unit
	// A new receiver would join a queue on the first leg. Keep both out.
	expect(plan()).toBeUndefined()
	const receiver = { id: 3n, owner: snapshot.owner, queued: false, rep: snapshot.ownerPrincipalAttoRep, commitment: unit, maxHealthyPrice: 100n * unit, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }
	snapshot.ownerAccount.positionId = receiver.id
	snapshot.ownerAccount.freeAttoRep = 0n
	snapshot.ownerCommitmentRawCollateral = receiver.commitment
	snapshot.positions = [receiver]
	snapshot.totalCommitmentRawCollateral += receiver.commitment
	snapshot.demandRawCollateral += receiver.commitment
	expect(plan()?.legs.map(leg => leg.expectedSourceQueued)).toEqual([true, true])
	receiver.queued = true
	expect(plan()?.legs.map(leg => leg.expectedSourceQueued)).toEqual([true, true])
	second.queued = false
	second.targetCommitment = 0n
	expect(plan()).toBeUndefined()
})

/** After the shock a two-minimum position backs 1.5. A whole repair takes
 * 1.8 and pays 0.6. A smaller fill can leave the original owner healthy. */
function smallPositions() {
	const fixtureState = fixture()
	const { observation, snapshot } = fixtureState
	snapshot.securityMultiplierBps = 10_000n
	snapshot.ownerAccount.positionId = 3n
	snapshot.ownerAccount.freeAttoRep = 0n
	snapshot.ownerCommitmentRawCollateral = unit
	snapshot.ownerPrincipalAttoRep = (45n * unit) / 10n
	snapshot.positions = [{ id: 3n, owner: snapshot.owner, queued: false, rep: snapshot.ownerPrincipalAttoRep, commitment: unit, maxHealthyPrice: snapshot.ownerPrincipalAttoRep, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }]
	snapshot.totalCommitmentRawCollateral = 5n * unit
	snapshot.healthyCommitmentRawCollateral = 4n * unit
	snapshot.demandRawCollateral = (46n * unit) / 10n
	for (const position of observation.positions) {
		position.rep = (15n * unit) / 10n
		position.commitment = 2n * unit
		position.liquidationTerms = [unit, unit, unit / 5n]
	}
	return fixtureState
}

test('a prefunded restorative partial uses the remaining batch headroom after a full fill', () => {
	const { plan, snapshot, settings } = smallPositions()
	const batch = plan()
	expect(batch?.legs.map(leg => leg.commitment)).toEqual([(18n * unit) / 10n, 642857142857142857n])
	// Reserve up to ten attoREP for the effect of earlier rounding. The
	// smaller signed floor must still cover cumulative funding and profit.
	expect(batch?.legs[1]?.minimumTakeoverReward).toBe(214285714285714275n)
	settings.securityPoolPolicy.minimumNetRewardAttoEth = 814285714285714276n - settings.strategy.maximumGasCostAttoEth
	expect(plan()).toBeUndefined()
	settings.securityPoolPolicy.minimumNetRewardAttoEth = 0n
	const previous = snapshot.ownerPrincipalAttoRep
	snapshot.ownerPrincipalAttoRep = 4350000000000000001n
	expect(plan()).toBeUndefined()
	snapshot.ownerPrincipalAttoRep = previous
	expect(batch?.legs[1]?.ownFunding).toBe(0n)
	snapshot.ownerPrincipalAttoRep = 5n * unit
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (35n * unit) / 10n
	expect(plan()?.legs).toHaveLength(2)
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (34n * unit) / 10n
	expect(plan()).toBeUndefined()
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = 5n * unit
	settings.strategy.maximumGasCostAttoEth = unit / 2n
	expect(plan()).toBeUndefined()
})

test('single repairs preserve a viable whole quote, then fit a restorative partial within exposure limits', () => {
	const { observation, snapshot, settings } = smallPositions()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing target')
	const single = (requested?: bigint) => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true, requested).plan
	expect(single()?.commitment).toBe((18n * unit) / 10n)
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (17n * unit) / 10n
	const partial = single()
	expect(partial?.commitment).toBe(642857142857142857n)
	expect(single(partial?.commitment)).toEqual(partial)
	settings.securityPoolPolicy.minimumNetRewardAttoEth = unit / 4n
	expect(single()).toBeUndefined()
	settings.securityPoolPolicy.minimumNetRewardAttoEth = 1n
	snapshot.positions = []
	snapshot.ownerCommitmentRawCollateral = 0n
	snapshot.ownerAccount.positionId = 0n
	expect(single()).toBeUndefined()
})

test('a capital-constrained single prefers repairing the source over spending all available principal', () => {
	const { snapshot, observation, settings } = smallPositions()
	const target = observation.positions[0]
	const receiver = snapshot.positions[0]
	if (!target || !receiver) throw new Error('Missing fixture')
	receiver.rep = snapshot.ownerPrincipalAttoRep = (25n * unit) / 10n
	const single = () => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true).plan
	expect(single()).toMatchObject({ commitment: 642857142857142857n, ownFunding: 0n })
	// The cheaper choice misses this profit floor. Keep the larger funded alternative.
	settings.securityPoolPolicy.minimumNetRewardAttoEth = unit / 4n
	expect(single()?.commitment).toBe((8n * unit) / 10n)
})

test('an automatic batch cannot string together smaller repairs at the same spare fraction', () => {
	const { plan, snapshot, settings, observation } = smallPositions()
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (26n * unit) / 10n
	expect(plan()).toBeUndefined()
	// A smaller full repair can follow the same scan, but has to execute first
	// even when its reward is lower than the restorative partial.
	const last = observation.positions[1]
	if (!last) throw new Error('Missing target')
	last.rep = (194n * unit) / 100n
	last.liquidationTerms = [unit, unit, (24n * unit) / 1000n]
	snapshot.healthyCommitmentRawCollateral = (444n * unit) / 100n
	snapshot.demandRawCollateral = (4776n * unit) / 1000n
	expect(plan()?.legs.map(leg => leg.positionId)).toEqual([2n, 1n])
})

test('a fitted single allows for reward growth and revalidates the signed amount through inclusion', () => {
	const { snapshot, observation, settings } = smallPositions()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing fixture')
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (17n * unit) / 10n
	target.liquidationElapsed = 6900n
	const single = (amount?: bigint) => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true, amount).plan
	const planned = single()
	if (!planned) throw new Error('Missing fitted plan')
	expect(planned.commitment).toBe(642857142857142857n)
	for (let elapsed = 6900n; elapsed <= 7224n; elapsed += 12n) {
		target.liquidationElapsed = elapsed
		const refreshed = single(planned.commitment)
		if (!refreshed) throw new Error('Signed amount rejected')
		expect(refreshed.commitment).toBe(planned.commitment)
		expect(refreshed.minimumTakeoverReward).toBeGreaterThanOrEqual(planned.minimumTakeoverReward)
		expect(target.rep - refreshed.minimumTakeoverReward).toBeGreaterThanOrEqual(target.commitment - planned.commitment - planned.commitment / 9n)
	}
})

test('a single restorative fill must still restore through the inclusion window at preflight', async () => {
	const { snapshot, observation, settings, state, wallet, readPool } = smallPositions()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing target')
	target.liquidationElapsed = 6500n
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = (17n * unit) / 10n
	await executeSecurityPoolTakeover(wallet, settings, state, readPool, observation, target.id, async () => true, {
		refresh: async () => ({ observation, totalPrincipal: snapshot.ownerPrincipalAttoRep, allowance: 0n }),
		submit: async (_wallet, _settings, _state, _pool, call) => {
			target.liquidationElapsed = 6512n
			await call.preSubmit?.()
			target.liquidationElapsed = 6536n
			await call.preSubmit?.()
			// Still backed now, but no longer through the full inclusion window.
			target.liquidationElapsed = 6572n
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			target.liquidationElapsed = 6900n
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			return '0x01'
		},
	})
})

/** The same positions seen by a keeper whose REP is still free, so it earns no fees yet. */
function newReceiver() {
	const state = smallPositions()
	const { snapshot } = state
	snapshot.ownerAccount.positionId = 0n
	snapshot.ownerAccount.freeAttoRep = snapshot.ownerPrincipalAttoRep
	snapshot.ownerCommitmentRawCollateral = 0n
	snapshot.positions = []
	snapshot.totalCommitmentRawCollateral -= unit
	snapshot.healthyCommitmentRawCollateral -= unit
	snapshot.demandRawCollateral -= unit
	return state
}
/** A full repair replaces the 1.5 units the source backed with the transferred commitment. */
const backingAfter = (snapshot: { healthyCommitmentRawCollateral: bigint }, commitment: bigint) => snapshot.healthyCommitmentRawCollateral - (15n * unit) / 10n + commitment

test('a configured rate cannot justify a takeover without scheduled holding fees', () => {
	const { snapshot, observation, settings } = newReceiver()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing target')
	snapshot.economics.annualFeeBps = 100n
	observation.holdingFees = { accruedRawCollateral: 0n, elapsedSeconds: 86400n }
	const quote = () => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true).plan
	const base = quote()
	if (!base) throw new Error('Missing reward-only plan')
	settings.securityPoolPolicy.minimumNetRewardAttoEth = base.netRewardAttoEth + 1n
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 31_536_000
	expect(quote()).toBeUndefined()
	observation.holdingFees.projection = { horizonSeconds: 31_536_000, scheduledRawCollateral: 0n }
	expect(quote()).toBeUndefined()
	observation.holdingFees.projection.scheduledRawCollateral = snapshot.demandRawCollateral / 200n
	expect(quote()?.netRewardAttoEth).toBe(base.netRewardAttoEth + ((snapshot.demandRawCollateral / 200n) * base.commitment) / backingAfter(snapshot, base.commitment))
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 3600
	expect(quote()).toBeUndefined()
})

test('a new receiver projects its share of every fee, understated by the backing of partly backed positions', () => {
	const { snapshot, observation, settings } = newReceiver()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing target')
	snapshot.economics.annualFeeBps = 100n
	const quote = () => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true).plan
	const scheduled = snapshot.demandRawCollateral / 100n
	observation.holdingFees.projection = { horizonSeconds: 31_536_000, scheduledRawCollateral: scheduled }
	const before = quote()
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 31_536_000
	const after = quote()
	if (!before || !after) throw new Error('Missing single plan')
	expect(after.netRewardAttoEth - before.netRewardAttoEth).toBe((scheduled * after.commitment) / backingAfter(snapshot, after.commitment))
})

test('a receiver that already has commitment projects no extra income', () => {
	const { snapshot, observation, settings } = smallPositions()
	const target = observation.positions[0]
	if (!target) throw new Error('Missing target')
	snapshot.economics.annualFeeBps = 100n
	observation.holdingFees.projection = { horizonSeconds: 31_536_000, scheduledRawCollateral: snapshot.demandRawCollateral / 100n }
	const quote = () => securityPoolTakeoverPlan(observation, target, settings, snapshot.ownerPrincipalAttoRep, true).plan
	const before = quote()
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 31_536_000
	// The keeper is the only fully backed position and already earns every fee.
	expect(before).toBeDefined()
	expect(quote()?.netRewardAttoEth).toBe(before?.netRewardAttoEth)
})

test('batch preflight rechecks the original restorative amount as rewards vest, without sliding its sizing window', async () => {
	const { snapshot, observation, settings, state, wallet, readPool, plan } = smallPositions()
	const target = observation.positions[1]
	if (!target) throw new Error('Missing target')
	target.liquidationElapsed = 6500n
	const original = plan()?.legs[1]
	if (!original) throw new Error('Missing restorative leg')
	expect(original.commitment).toBeLessThan(unit)
	await executeSecurityPoolBatch(wallet, settings, state, readPool, observation, [1n, 2n], async () => true, {
		refresh: async () => ({ observation, totalPrincipal: snapshot.ownerPrincipalAttoRep, allowance: 0n }),
		submit: async (_wallet, _settings, _state, _pool, call) => {
			const decoded = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: call.data })
			if (decoded.functionName !== 'takeOverBatch') throw new Error('Expected batch')
			expect(decoded.args[0][1]?.request).toMatchObject({ commitment: original.commitment, minimumReward: (original.minimumTakeoverReward * 99n) / 100n })
			// A slightly lower reward, as after a trace owner deposit, still meets the signed floor. A 1.5% drop does not.
			target.liquidationElapsed = 6480n
			await call.preSubmit?.()
			target.liquidationElapsed = 6400n
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			target.liquidationElapsed = 6512n
			expect(plan()?.legs[1]?.commitment).toBeGreaterThan(original.commitment)
			await call.preSubmit?.()
			target.liquidationElapsed = 6536n
			await call.preSubmit?.()
			// Still backed now, but no longer through the full inclusion window.
			target.liquidationElapsed = 6572n
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			target.liquidationElapsed = 7200n
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			target.liquidationElapsed = 6512n
			settings.securityPoolPolicy.maximumCommitmentRawCollateral = 3n * unit
			await expect(call.preSubmit?.()).rejects.toThrow(SecurityPoolOpportunityExpired)
			return '0x01'
		},
	})
})
