import { expect, test } from 'bun:test'
import { securityPoolReporterBudgetAttoRep, securityPoolSettlementPaymentAttoEth, securityPoolRestorativeFill, securityPoolTakeoverFill, securityPoolTakeoverSource } from './securityPoolTakeover.js'

const unit = 10n ** 18n
const snapshot = { conservativePrice: (12n * unit) / 10n, securityMultiplierBps: 10_500n, totalCommitmentRawCollateral: 101n * unit, demandRawCollateral: 100n * unit, economics: { minimumCommitmentRawCollateral: unit } }
const position = { rep: (105n * unit) / 100n, commitment: unit, batch: 0n, targetCommitment: 0n }

test('#1254 a minimum-size removal cannot take commitment that still has REP backing', () => {
	expect(securityPoolTakeoverSource(snapshot, position)).toMatchObject({ removed: 0n, commitment: unit, rep: position.rep, healthy: false })
})

test('a takeover can use a sub-minimum cut even when spare falls just short of restoring the position', () => {
	const target = { ...position, rep: (315n * unit) / 100n, commitment: 3n * unit }
	const deficit = unit / 2n
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 103n * unit }, target)).toMatchObject({ removed: deficit, commitment: 3n * unit - deficit, healthy: true, maximumTakeoverCommitment: 0n })
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + deficit }, target)).toMatchObject({ removed: deficit, healthy: true })
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + deficit - 1n }, target)).toMatchObject({ removed: deficit - 1n, commitment: 3n * unit - deficit + 1n, healthy: false })
})

test('a removal leaving less than the minimum shrinks the same way however much spare there is', () => {
	// The REP backs half a minimum, so removing the 2.5 deficit in full would leave too little.
	const target = { ...position, rep: (63n * unit) / 100n, commitment: 3n * unit }
	for (const spare of [(5n * unit) / 2n, 100n * unit]) expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + spare }, target)).toMatchObject({ removed: 2n * unit, commitment: unit, rep: target.rep, healthy: false })
})

test('a position supporting zero commitment may still be removed entirely', () => {
	expect(securityPoolTakeoverSource(snapshot, { ...position, rep: 0n })).toMatchObject({ removed: unit, commitment: 0n, healthy: true })
})

test('half-hour quotes account for the takeover reward from the provider before sizing the commitment transfer', () => {
	const state = { ...snapshot, timestamp: 2800n, conservativePrice: unit, securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
	const target = { ...position, rep: 150n * unit, commitment: 100n * unit, liquidationStarted: 1000n, takeoverRewardPaidAttoRep: 0n }
	expect(securityPoolTakeoverSource(state, target)).toMatchObject({ maximumTakeoverReward: 25n * unit, maximumTakeoverCommitment: (375n * unit) / 10n })
	const remainder = { ...target, rep: 140n * unit, commitment: 85n * unit, takeoverRewardPaidAttoRep: 10n * unit, liquidationTerms: [unit, unit, 0n] as const }
	expect(securityPoolTakeoverSource(state, remainder)).toMatchObject({ maximumTakeoverReward: 15n * unit, maximumTakeoverCommitment: (225n * unit) / 10n })
})

test('#1571 removing unbacked commitment measures health at the conservative repair price, not the liquidation price', () => {
	// 2% uncertainty around 1.2: liquidation 1.17647, conservative 1.22449; 50 of nominal spare.
	const band = { ...snapshot, conservativePrice: 1224489795918367347n, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 150n * unit }
	const source = securityPoolTakeoverSource(band, { rep: (10715n * unit) / 100n, commitment: 100n * unit, batch: 0n, targetCommitment: 0n })
	const supported = (((((10715n * unit) / 100n) * 10_000n) / 10_500n) * unit) / band.conservativePrice
	expect(source).toMatchObject({ commitment: supported, healthy: true, maximumTakeoverCommitment: 0n })
})

test('#1571 a removal limited by nominal spare does not settle the takeover', () => {
	const band = { ...snapshot, conservativePrice: 1224489795918367347n, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 195n * unit }
	const source = securityPoolTakeoverSource(band, { rep: (10715n * unit) / 100n, commitment: 100n * unit, batch: 0n, targetCommitment: 0n })
	expect(source.removed).toBe(5n * unit)
	expect(source.healthy).toBe(false)
	expect(source.maximumTakeoverCommitment).toBeGreaterThan(0n)
})

test('a partial fill between the liquidation and conservative price keeps its proportional reward', () => {
	// 5% uncertainty at P = 4.2: liquidation 4.0, conservative 4.421; 400 REP backs 100 with no nominal spare.
	const band = { ...snapshot, timestamp: 1900n, conservativePrice: 4421052631578947369n, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 200n * unit }
	const source = securityPoolTakeoverSource(band, { rep: 400n * unit, commitment: 100n * unit, batch: 0n, targetCommitment: 0n, liquidationStarted: 1000n })
	expect(source).toMatchObject({ removed: 0n, maximumTakeoverReward: (band.conservativePrice * 105n - 400n * unit) / 4n })
	for (const requested of [4n * unit, 10n * unit, 15n * unit]) {
		expect(requested).toBeLessThan(source.maximumTakeoverCommitment)
		expect(securityPoolTakeoverFill(source, requested, unit)).toMatchObject({ commitment: requested, takeoverReward: (source.maximumTakeoverReward * requested) / source.maximumTakeoverCommitment })
	}
	expect(securityPoolTakeoverFill(source, 100n * unit, unit)).toMatchObject({ commitment: source.maximumTakeoverCommitment, takeoverReward: source.maximumTakeoverReward })
})

test('a partial fill leaves the source at least the minimum commitment', () => {
	const source = securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit }, { ...position, commitment: 3n * unit, rep: 0n })
	expect(source.maximumTakeoverCommitment).toBe(3n * unit)
	expect(securityPoolTakeoverFill(source, (5n * unit) / 2n, unit).commitment).toBe(2n * unit)
})

test('a later report and spare cannot reprice or erase an active takeover preview', () => {
	const target = { ...position, commitment: 100n * unit, rep: 105n * unit, liquidationTerms: [2n * unit, 2n * unit, 10n * unit] as const, liquidationElapsed: 1800n }
	for (const price of [unit, 3n * unit]) {
		const quote = securityPoolTakeoverSource({ ...snapshot, conservativePrice: price, demandRawCollateral: 0n }, target)
		expect(quote).toMatchObject({ removed: 10n * unit, healthy: false, maximumTakeoverCommitment: (525n * unit) / 10n, maximumTakeoverReward: (105n * unit) / 4n })
	}
})

test('the reward vests linearly against the remaining shortfall after a partial fill', () => {
	const pool = { ...snapshot, conservativePrice: 2n * unit, totalCommitmentRawCollateral: 100n * unit, demandRawCollateral: 51n * unit }
	const source = { ...position, commitment: 100n * unit, rep: 105n * unit, batch: 3n, targetCommitment: 80n * unit }
	const budget = (21n * unit) / 10n
	const quote = (liquidationElapsed: bigint) => securityPoolTakeoverSource(pool, { ...source, liquidationElapsed })
	expect(quote(0n).maximumTakeoverReward).toBe(0n)
	expect(quote(3600n)).toMatchObject({ removed: 49n * unit, maximumTakeoverReward: budget, maximumTakeoverCommitment: 2n * unit })
	expect(quote(5400n).maximumTakeoverReward).toBe((3n * budget) / 2n)
	expect(quote(7200n).maximumTakeoverReward).toBe(2n * budget)
	const fill = securityPoolTakeoverFill(quote(3600n), unit, unit)
	expect(fill).toMatchObject({ takeoverReward: budget / 2n, removed: (49n * unit) / 2n, remainingCommitment: (149n * unit) / 2n, batch: 0n, targetCommitment: 0n })
	expect(securityPoolTakeoverFill(quote(3600n), 2n * unit, unit)).toMatchObject({ takeoverReward: budget, removed: 49n * unit, remainingCommitment: 49n * unit, batch: 0n, targetCommitment: 0n })
	const queued = securityPoolTakeoverSource(pool, { ...source, liquidationElapsed: 3600n, targetCommitment: 75n * unit })
	expect(securityPoolTakeoverFill(queued, unit, unit)).toMatchObject({ batch: 3n, targetCommitment: 75n * unit })
	const remainder = { ...source, rep: source.rep - fill.takeoverReward, commitment: fill.remainingCommitment, liquidationTerms: [2n * unit, 2n * unit, (49n * unit) / 2n] as const, takeoverRewardPaidAttoRep: fill.takeoverReward }
	for (const elapsed of [3600n, 3601n, 5400n, 7199n, 7200n, 7201n]) {
		// The remaining shortfall of 1.05 REP vests up to 2.1 REP without a second payout deduction.
		const unpaid = (budget * (elapsed < 7200n ? elapsed : 7200n)) / 7200n
		expect(securityPoolTakeoverSource({ ...pool, totalCommitmentRawCollateral: pool.totalCommitmentRawCollateral - fill.removed }, { ...remainder, liquidationElapsed: elapsed }).maximumTakeoverReward).toBe(unpaid)
	}
})

test('owner deposits lower a mild payout and join the pledge at risk in a severe one', () => {
	const quote = (conservativePrice: bigint, added: bigint) =>
		securityPoolTakeoverSource({ ...snapshot, conservativePrice, totalCommitmentRawCollateral: 100n * unit, demandRawCollateral: 100n * unit }, { ...position, commitment: 100n * unit, rep: 105n * unit + added, liquidationElapsed: 7200n }).maximumTakeoverReward
	const mild = (12n * unit) / 10n
	expect(quote(mild, 0n)).toBe(42n * unit)
	expect(quote(mild, 10n * unit)).toBe(22n * unit)
	// Backing at a price of 5 takes 525 REP. The whole pledge is at risk until it covers two thirds of that.
	for (const added of [0n, unit, 10n * unit, 95n * unit, 245n * unit]) expect(quote(5n * unit, added)).toBe(105n * unit + added)
	expect(quote(5n * unit, 300n * unit)).toBe(240n * unit)
})

test('a deep shortage vests the original pledge from zero and deducts prior payouts once', () => {
	const pool = { ...snapshot, conservativePrice: 2n * unit, totalCommitmentRawCollateral: 100n * unit }
	const target = { ...position, commitment: 90n * unit, rep: 70n * unit }
	for (const paid of [0n, 8n * unit, 10n * unit])
		for (const elapsed of [0n, 900n, 1800n, 3600n, 5400n, 7200n, 9000n]) {
			const vested = (80n * unit * (elapsed < 7200n ? elapsed : 7200n)) / 7200n
			const quote = securityPoolTakeoverSource(pool, { ...target, rep: 80n * unit - paid, takeoverRewardPaidAttoRep: paid, liquidationElapsed: elapsed })
			expect(quote.maximumTakeoverReward).toBe(vested > paid ? vested - paid : 0n)
		}
})

test('a fully covered allowance cannot pay a receiver just to satisfy the position minimum', () => {
	const blocked = securityPoolTakeoverSource(snapshot, { ...position, liquidationElapsed: 7200n, liquidationTerms: [unit, 2n * unit, unit / 2n] })
	expect(blocked).toMatchObject({ removed: 0n, maximumTakeoverCommitment: 0n, maximumTakeoverReward: 0n, healthy: false, minimumBlocked: true })
	const needed = securityPoolTakeoverSource(snapshot, { ...position, liquidationElapsed: 7200n, liquidationTerms: [unit, 2n * unit, unit / 2n - 1n] })
	expect(needed).toMatchObject({ maximumTakeoverCommitment: unit, maximumTakeoverReward: 6n, minimumBlocked: false })
})

test.each([
	{ target: 0n, cut: 0n },
	{ target: unit / 2n - 1n, cut: 0n },
	{ target: unit / 2n + 1n, cut: unit / 2n - 1n },
])('a covered position below the minimum can only be cut to a queued target above its backing: $target', ({ target, cut }) => {
	// The position backs half of its commitment, which is below the minimum.
	const quote = (allowance: bigint) => securityPoolTakeoverSource(snapshot, { ...position, batch: 1n, targetCommitment: target, liquidationElapsed: 7200n, liquidationTerms: [unit, 2n * unit, allowance] })
	expect(quote(unit / 2n)).toMatchObject({ targetCut: cut, removed: 0n, healthy: false, maximumTakeoverCommitment: 0n })
	expect(quote(unit / 2n - 1n).targetCut).toBe(0n)
})

test('a complete takeover can trim a sub-minimum cut to leave exactly the minimum', () => {
	const target = { ...position, commitment: 15n, rep: 5n, liquidationTerms: [unit, unit, 8n] as const, liquidationElapsed: 7200n }
	const pool = { ...snapshot, securityMultiplierBps: 10_000n, economics: { minimumCommitmentRawCollateral: 10n } }
	const quote = securityPoolTakeoverSource(pool, target)
	// Eight units of relief leave a two-REP shortfall, even though only five can be removed.
	expect(securityPoolTakeoverSource(pool, { ...target, liquidationElapsed: 3600n }).maximumTakeoverReward).toBe(2n)
	expect(quote).toMatchObject({ removed: 5n, commitment: 10n, maximumTakeoverReward: 4n, maximumTakeoverCommitment: 10n })
	expect(securityPoolTakeoverFill(quote, 10n, 10n)).toMatchObject({ removed: 5n, commitment: 10n, remainingCommitment: 0n })
})

test('a smaller transfer leaves a backed owner above the minimum with less REP pledged by the receiver', () => {
	const source = securityPoolTakeoverSource({ ...snapshot, conservativePrice: 2n * unit }, { ...position, commitment: 2n * unit, rep: (315n * unit) / 100n, liquidationTerms: [2n * unit, 2n * unit, unit / 5n], liquidationElapsed: 7200n })
	const full = securityPoolTakeoverFill(source, 2n * unit, unit)
	expect(full.remainingCommitment).toBe(0n)
	const smaller = securityPoolRestorativeFill(source, unit)
	if (!smaller) throw new Error('Expected an alternative to closing the position')
	expect(smaller.commitment).toBeGreaterThan((642n * unit) / 1000n)
	expect(smaller.commitment).toBeLessThan((643n * unit) / 1000n)
	expect(smaller.remainingCommitment).toBeGreaterThanOrEqual(unit)
	expect(((source.rep - smaller.takeoverReward) * 10000n) / 10500n / 2n).toBeGreaterThanOrEqual(smaller.remainingCommitment)
	expect(smaller.commitment * 21n - smaller.takeoverReward * 10n).toBeLessThan(full.commitment * 21n - full.takeoverReward * 10n)
	expect(securityPoolRestorativeFill(source, 2n * unit)).toBeUndefined()
	expect(securityPoolRestorativeFill({ ...source, maximumTakeoverReward: 0n }, unit)).toBeUndefined()
	expect(securityPoolRestorativeFill({ ...source, maximumTakeoverCommitment: unit }, unit)).toBeUndefined()
})

test('the reporter fee is due at once, comes out of the maximum payout and stops at the budget', () => {
	const pool = { ...snapshot, conservativePrice: 2n * unit, totalCommitmentRawCollateral: 100n * unit }
	const reporter = '0x00000000000000000000000000000000000000AA'
	const quote = (liquidationElapsed: bigint, attoRep: bigint, { owner = '0xbb', receiver = '0xcc' } = {}) => securityPoolTakeoverSource(pool, { ...position, commitment: 100n * unit, rep: 105n * unit, liquidationElapsed, owner, reporterBudget: { reporter, attoRep } }, receiver)
	const fee = (21n * unit) / 10n
	expect(quote(0n, 100n * unit)).toMatchObject({ maximumPayout: fee, maximumReporterFee: fee, maximumTakeoverReward: 0n, receiverIsReporter: false })
	expect(quote(3600n, 100n * unit)).toMatchObject({ maximumPayout: (105n * unit) / 2n + fee, maximumReporterFee: fee, maximumTakeoverReward: (105n * unit) / 2n })
	expect(quote(7200n, 100n * unit)).toMatchObject({ maximumPayout: 105n * unit, maximumReporterFee: fee, maximumTakeoverReward: 105n * unit - fee })
	expect(quote(3600n, unit)).toMatchObject({ maximumPayout: (105n * unit) / 2n + unit, maximumReporterFee: unit, maximumTakeoverReward: (105n * unit) / 2n })
	// The reporter keeps its own fee as part of the reward, and an owner earns none on its own position.
	expect(quote(0n, 100n * unit, { receiver: reporter.toLowerCase() })).toMatchObject({ maximumTakeoverReward: fee, receiverIsReporter: true })
	expect(quote(3600n, 100n * unit, { owner: reporter.toLowerCase() })).toMatchObject({ maximumPayout: (105n * unit) / 2n, maximumReporterFee: 0n })
})

test('a partial fill splits the reporter fee in proportion and leaves the source only its own share', () => {
	const source = securityPoolTakeoverSource({ ...snapshot, conservativePrice: 2n * unit, totalCommitmentRawCollateral: 100n * unit }, { ...position, commitment: 100n * unit, rep: 105n * unit, liquidationElapsed: 3600n, reporterBudget: { reporter: '0xaa', attoRep: 100n * unit } }, '0xcc')
	const fill = securityPoolTakeoverFill(source, source.maximumTakeoverCommitment / 4n, unit)
	expect(fill.payout).toBe((source.maximumPayout * fill.commitment) / source.maximumTakeoverCommitment)
	expect(fill.reporterFee).toBe((source.maximumReporterFee * fill.commitment) / source.maximumTakeoverCommitment)
	expect(fill.takeoverReward + fill.reporterFee).toBe(fill.payout)
})

test('the reporter budget is a tenth of the minimum report collateral at the accepted price', () => {
	expect(securityPoolReporterBudgetAttoRep(2n * unit, 5n * unit)).toBe(unit)
	expect(securityPoolReporterBudgetAttoRep(9n, 5n * unit)).toBe(0n)
})

test('the settlement payment grows with the square of the elapsed time and stops at the whole bounty', () => {
	const bounty = 10n ** 18n + 7n
	expect([0n, 12n, 60n, 300n, 301n].map(elapsed => securityPoolSettlementPaymentAttoEth(bounty, elapsed))).toEqual([0n, 1_600_000_000_000_000n, 40_000_000_000_000_000n, bounty, bounty])
})
