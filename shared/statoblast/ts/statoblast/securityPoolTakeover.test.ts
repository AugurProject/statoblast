import { expect, test } from 'bun:test'
import { securityPoolTakeoverSource, securityPoolTakeoverFill } from './securityPoolTakeover.js'

const unit = 10n ** 18n
const snapshot = { conservativePrice: (12n * unit) / 10n, securityMultiplierBps: 10_500n, totalCommitmentRawCollateral: 101n * unit, demandRawCollateral: 100n * unit, economics: { minimumCommitmentRawCollateral: unit } }
const position = { rep: (105n * unit) / 100n, commitment: unit, batch: 0n, targetCommitment: 0n }

test('#1254 a minimum-size removal cannot take commitment that still has REP backing', () => {
	expect(securityPoolTakeoverSource(snapshot, position)).toMatchObject({ removed: 0n, commitment: unit, rep: position.rep, healthy: false })
})

test('#2053 a takeover first removes an unbacked deficit below the minimum exactly, and only when spare covers all of it', () => {
	const target = { ...position, rep: (315n * unit) / 100n, commitment: 3n * unit }
	const deficit = unit / 2n
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 103n * unit }, target)).toMatchObject({ removed: deficit, commitment: 3n * unit - deficit, healthy: true, maximumTakeoverCommitment: 0n })
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + deficit }, target)).toMatchObject({ removed: deficit, healthy: true })
	expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + deficit - 1n }, target)).toMatchObject({ removed: 0n, commitment: 3n * unit, healthy: false })
})

test('a removal leaving less than the minimum shrinks the same way however much spare there is', () => {
	// The REP backs half a minimum, so removing the 2.5 deficit in full would leave too little.
	const target = { ...position, rep: (63n * unit) / 100n, commitment: 3n * unit }
	for (const spare of [(5n * unit) / 2n, 100n * unit]) expect(securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit + spare }, target)).toMatchObject({ removed: 2n * unit, commitment: unit, rep: target.rep, healthy: false })
})

test('#2086 a locked removal keeps commitment that the latest conservative price still backs', () => {
	// 21 REP backs 10 at the locked price 2, and 20 at the current price 1.
	const target = { ...position, rep: 21n * unit, commitment: 30n * unit, liquidationTerms: [2n * unit, 2n * unit, 100n * unit] as const }
	const spare = { ...snapshot, totalCommitmentRawCollateral: 200n * unit }
	expect(securityPoolTakeoverSource({ ...spare, conservativePrice: 2n * unit }, target)).toMatchObject({ removed: 20n * unit, commitment: 10n * unit, healthy: true })
	expect(securityPoolTakeoverSource({ ...spare, conservativePrice: unit }, target)).toMatchObject({ removed: 10n * unit, commitment: 20n * unit, healthy: false })
	expect(securityPoolTakeoverSource({ ...spare, conservativePrice: unit / 2n }, target)).toMatchObject({ removed: 0n, commitment: 30n * unit, healthy: false })
})

test('a position supporting zero commitment may still be removed entirely', () => {
	expect(securityPoolTakeoverSource(snapshot, { ...position, rep: 0n })).toMatchObject({ removed: unit, commitment: 0n, healthy: true })
})

test('half-hour quotes account for the takeover reward from the provider before sizing the commitment transfer', () => {
	const state = { ...snapshot, timestamp: 2800n, conservativePrice: unit, securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
	const target = { ...position, rep: 150n * unit, commitment: 100n * unit, liquidationStarted: 1000n, takeoverRewardPaidAttoRep: 0n }
	expect(securityPoolTakeoverSource(state, target)).toMatchObject({ maximumTakeoverReward: 75n * unit, maximumTakeoverCommitment: (625n * unit) / 10n })
	const remainder = { ...target, rep: (1125n * unit) / 10n, commitment: (6875n * unit) / 100n, takeoverRewardPaidAttoRep: (375n * unit) / 10n }
	expect(securityPoolTakeoverSource(state, remainder)).toMatchObject({ maximumTakeoverReward: (375n * unit) / 10n, maximumTakeoverCommitment: (3125n * unit) / 100n })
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
	expect(source).toMatchObject({ removed: 0n, maximumTakeoverReward: 100n * unit })
	for (const requested of [4n * unit, 10n * unit, 20n * unit]) {
		expect(requested).toBeLessThan(source.maximumTakeoverCommitment)
		expect(securityPoolTakeoverFill(source, requested, unit)).toEqual({ commitment: requested, takeoverReward: (source.maximumTakeoverReward * requested) / source.maximumTakeoverCommitment })
	}
	expect(securityPoolTakeoverFill(source, 100n * unit, unit)).toEqual({ commitment: source.maximumTakeoverCommitment, takeoverReward: source.maximumTakeoverReward })
})

test('a partial fill leaves the source at least the minimum commitment', () => {
	const source = securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral: 100n * unit }, { ...position, commitment: 3n * unit, rep: 0n })
	expect(source.maximumTakeoverCommitment).toBe(3n * unit)
	expect(securityPoolTakeoverFill(source, (5n * unit) / 2n, unit).commitment).toBe(2n * unit)
})

test('a later report keeps the locked repair price and reward, but a recovery shrinks the free cut (#2086)', () => {
	const target = { ...position, commitment: 100n * unit, rep: 105n * unit, liquidationTerms: [2n * unit, 2n * unit, 10n * unit] as const, liquidationElapsed: 1800n }
	const quote = (price: bigint) => securityPoolTakeoverSource({ ...snapshot, conservativePrice: price, demandRawCollateral: 0n }, target)
	expect(quote(3n * unit)).toMatchObject({ removed: 10n * unit, healthy: false, maximumTakeoverCommitment: 65n * unit, maximumTakeoverReward: (105n * unit) / 2n })
	// A recovery keeps the auction and its terms, but the REP now backs every commitment, so nothing is removed for free (#2086).
	expect(quote(unit)).toMatchObject({ removed: 0n, healthy: false, maximumTakeoverCommitment: 75n * unit, maximumTakeoverReward: (105n * unit) / 2n })
})

test('#2086 a paid partial fill keeps a remainder that the latest conservative price backs healthy', () => {
	const rep = 49618943688230560914n
	const commitment = 32692504576143372174n
	const current = 1445473127819579231n
	const requested = 29672616578597442259n
	const target = { rep, commitment, batch: 0n, targetCommitment: 0n, liquidationTerms: [2n * unit, 2n * unit, 0n] as const, liquidationElapsed: 3600n }
	const source = securityPoolTakeoverSource({ ...snapshot, conservativePrice: current, totalCommitmentRawCollateral: commitment, demandRawCollateral: commitment }, target)
	expect(source).toMatchObject({ removed: 0n, maximumTakeoverReward: rep, keepHealthyAt: { conservativePrice: current, securityMultiplierBps: 10_500n } })
	const fill = securityPoolTakeoverFill(source, requested, unit)
	// The proportional reward would leave the remainder one base unit below the current price.
	expect(fill.takeoverReward).toBe((rep * requested) / source.maximumTakeoverCommitment - 1n)
	const threshold = ((((rep - fill.takeoverReward) * 10_000n) / 10_500n) * unit) / (commitment - fill.commitment)
	expect(threshold).toBeGreaterThanOrEqual(current)
	// Without the current price the fill keeps its proportional reward.
	expect(securityPoolTakeoverFill({ ...source, keepHealthyAt: undefined }, requested, unit).takeoverReward).toBe((rep * requested) / source.maximumTakeoverCommitment)
})
