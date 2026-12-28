import { describe, expect, test } from 'bun:test'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'

// An active ETH pool with no queue, no price spread and constant demand. Each
// provider starts with 0.02 ETH of commitment and 150% of the required REP.
const unit = 10n ** 18n
const providers = 2048n
const commitment = unit / 50n
const multiplier = 10_500n
const minimum = unit / 1000n
const pledge = (commitment * multiplier * 3n) / 20_000n
const initial = commitment * providers
const demand = (initial * 9n) / 10n
const backingUnits = (rep: bigint) => (rep * 10_000n) / multiplier
const price = 2n * unit
const snapshot = (conservativePrice: bigint, totalCommitmentRawCollateral: bigint) => ({
	conservativePrice,
	securityMultiplierBps: multiplier,
	totalCommitmentRawCollateral,
	demandRawCollateral: demand,
	economics: { minimumCommitmentRawCollateral: minimum },
})

// Exchangeable untouched positions let us model the index's conservative
// rounding without traversing the entire population after every transfer.
function backing(untouched: bigint, report: bigint, restored: bigint, partialRep = 0n) {
	const members = untouched + (partialRep > 0n ? 1n : 0n)
	if (members === 0n) return restored
	const units = untouched * backingUnits(pledge) + backingUnits(partialRep)
	return restored + (units * unit) / report - (members - 1n)
}

function repairs(mode: 'full' | 'split' | 'deferred') {
	let total = initial
	let restored = 0n
	const losses: bigint[] = []
	let firstCut = 0n
	for (let left = providers; left > 0n; left--) {
		let outstanding = commitment
		let paid = 0n
		let backed = backing(left, price, restored)
		for (const partial of mode === 'full' ? [false] : [true, false]) {
			const rep = pledge - paid
			const deficit = outstanding - (backingUnits(rep) * unit) / price
			const allowance = backed >= demand ? deficit : (deficit * (total - demand)) / (total - backed)
			const quote = securityPoolTakeoverSource(snapshot(price, total), {
				rep,
				commitment: outstanding,
				queued: false,
				targetCommitment: 0n,
				liquidationTerms: [price, price, allowance],
				// Half of each reward has vested.
				liquidationElapsed: 3600n,
				takeoverRewardPaidAttoRep: paid,
			})
			const fill = securityPoolTakeoverFill(quote, partial ? quote.maximumTakeoverCommitment / 2n : outstanding, minimum)
			if (partial) expect(fill.removed).toBe((quote.removed * fill.commitment) / quote.maximumTakeoverCommitment)
			expect(fill.remainingCommitment + fill.commitment + fill.removed).toBe(outstanding)
			paid += fill.takeoverReward
			// Recreate the old rule for comparison by keeping the entire
			// allowance until completion, without changing this fill's reward.
			const deferred = partial && mode === 'deferred' ? fill.removed : 0n
			total -= fill.removed - deferred
			outstanding = fill.remainingCommitment + deferred
			// A prefunded receiver backs every transferred unit. Completed
			// repairs also return their source remainder to healthy capacity.
			restored += fill.commitment
			if (!partial) {
				expect((backingUnits(pledge - paid) * unit) / price).toBeGreaterThanOrEqual(outstanding)
				restored += outstanding
			}
			const after = backing(left - 1n, price, restored, partial ? pledge - paid : 0n)
			expect(after).toBeGreaterThanOrEqual(backed)
			expect(total).toBeGreaterThanOrEqual(demand)
			backed = after
		}
		expect(paid).toBeLessThanOrEqual(pledge / 2n)
		if (left === providers) firstCut = initial - total
		losses.push(paid)
	}
	expect(restored).toBe(total)
	const loss = losses.reduce((sum, paid) => sum + paid, 0n)
	const first = losses[0]
	if (first === undefined) throw new Error('No repairs executed')
	return { losses, loss, first, firstCut, utilizationBps: (demand * 10_000n) / restored }
}

describe('Statoblast: economic scenarios with 2,048 providers', () => {
	test('a week of inactivity cannot turn a small deficit into a whole-pledge reward across repeated shocks and recoveries', () => {
		// Everyone keeps the original pledge and commitment. Only reports
		// change. The SDK sees the entire population through the live allowance.
		for (const report of [price, 3n * unit, unit, 4n * unit, unit]) {
			const supported = (backingUnits(pledge) * unit) / report
			const covered = supported >= commitment
			const backed = covered ? initial : backing(providers, report, 0n)
			const allowance = covered ? 0n : ((commitment - supported) * (initial - demand)) / (initial - backed)
			const source = securityPoolTakeoverSource(snapshot(report, initial), {
				rep: pledge,
				commitment,
				queued: false,
				targetCommitment: 0n,
				liquidationTerms: [report, report, allowance],
				liquidationElapsed: 7n * 86_400n,
			})
			if (report === unit) {
				expect(backed - demand).toBe(initial / 10n)
				expect(source.maximumTakeoverReward).toBe(0n)
				expect(source.maximumTakeoverCommitment).toBe(0n)
			} else if (report === price) {
				// Support is 75% of commitment, demand is 90%. The gap
				// is 20% of the starting pledge. Allow for raw-unit rounding.
				expect(source.maximumTakeoverReward).toBeGreaterThanOrEqual((pledge * 2n) / 5n)
				expect(source.maximumTakeoverReward).toBeLessThanOrEqual((pledge * 2n) / 5n + 10n)
			} else {
				expect(source.maximumTakeoverReward).toBe(pledge)
			}
		}
	})

	test('applying proportional cuts removes the first provider’s extra loss on a split repair at half the maximum reward', () => {
		const full = repairs('full')
		const split = repairs('split')
		const deferred = repairs('deferred')
		// With the former rule, splitting took almost 24% of the first
		// pledge. A single fill and a proportional split both take 20%.
		expect(deferred.first).toBeGreaterThan((pledge * 239n) / 1000n)
		expect(deferred.first).toBeLessThan((pledge * 24n) / 100n)
		expect(split.firstCut).toBeLessThanOrEqual(full.firstCut + 2n)
		expect(split.firstCut).toBeGreaterThanOrEqual(full.firstCut - 2n)
		expect(full.first).toBeGreaterThanOrEqual(pledge / 5n)
		expect(full.first).toBeLessThanOrEqual(pledge / 5n + 5n)
		// Check the later owners too. Even the last fill, which absorbs
		// residual rounding from earlier cuts, stays within 12 attoREP.
		for (const [index, loss] of full.losses.entries()) {
			const splitLoss = split.losses[index]
			if (splitLoss === undefined) throw new Error('Missing split repair')
			expect(splitLoss).toBeGreaterThanOrEqual(loss - 12n)
			expect(splitLoss).toBeLessThanOrEqual(loss + 12n)
		}
		const gapAttoRep = (demand * 2n * multiplier) / 10_000n - providers * pledge
		for (const scenario of [full, split, deferred]) {
			expect(scenario.utilizationBps).toBe(10_000n)
			expect(scenario.loss).toBeGreaterThanOrEqual(gapAttoRep - 5n * providers)
			expect(scenario.loss).toBeLessThanOrEqual(gapAttoRep + 5n * providers)
		}
	})

	test('sharing transaction overhead can make a group economical, but cannot cover arbitrary gas prices', () => {
		// Illustrative costs for the same prefunded keeper and the same four
		// legs, not gas benchmarks. Value pledged REP at the report price and
		// ignore funding costs, future fees and any extra batch calldata.
		const rewards = repairs('full').losses.slice(0, 4)
		const net = (transactions: bigint, attoEthPerGas: bigint, gasPerLeg = 1_000_000n) => {
			const gas = BigInt(rewards.length) * gasPerLeg + transactions * 21_000n
			const value = rewards.reduce((sum, reward) => sum + (reward * unit) / price, 0n)
			return value - gas * attoEthPerGas
		}
		const nanoEth = 10n ** 9n
		const marginal = (31n * nanoEth) / 10n
		expect(net(4n, nanoEth)).toBeGreaterThan(0n)
		expect(net(4n, marginal)).toBeLessThan(0n)
		expect(net(1n, marginal)).toBeGreaterThan(0n)
		expect(net(1n, 6n * nanoEth)).toBeLessThan(0n)
	})
})
