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

test('a position supporting zero commitment may still be removed entirely', () => {
	expect(securityPoolTakeoverSource(snapshot, { ...position, rep: 0n })).toMatchObject({ removed: unit, commitment: 0n, healthy: true })
})

test('half-hour quotes account for the takeover reward from the provider before sizing the commitment transfer', () => {
	const state = { ...snapshot, timestamp: 2800n, conservativePrice: unit, securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
	const target = { ...position, rep: 150n * unit, commitment: 100n * unit, liquidationStarted: 1000n, takeoverRewardPaidAttoRep: 0n }
	expect(securityPoolTakeoverSource(state, target)).toMatchObject({ maximumTakeoverReward: 25n * unit, maximumTakeoverCommitment: (375n * unit) / 10n })
	const remainder = { ...target, rep: 140n * unit, commitment: 85n * unit, takeoverRewardPaidAttoRep: 10n * unit, liquidationTerms: [unit, unit, 0n, 50n * unit] as const }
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
		expect(securityPoolTakeoverFill(source, requested, unit)).toEqual({ commitment: requested, takeoverReward: (source.maximumTakeoverReward * requested) / source.maximumTakeoverCommitment })
	}
	expect(securityPoolTakeoverFill(source, 100n * unit, unit)).toEqual({ commitment: source.maximumTakeoverCommitment, takeoverReward: source.maximumTakeoverReward })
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
		expect(quote).toMatchObject({ removed: 10n * unit, healthy: false, maximumTakeoverCommitment: 60n * unit, maximumTakeoverReward: 42n * unit })
	}
})

test('the first-hour shortfall and second-hour fallback share one budget across partial fills', () => {
	const pool = { ...snapshot, conservativePrice: 2n * unit, totalCommitmentRawCollateral: 100n * unit, demandRawCollateral: 51n * unit }
	const source = { ...position, commitment: 100n * unit, rep: 105n * unit }
	const budget = (21n * unit) / 10n
	const quote = (liquidationElapsed: bigint) => securityPoolTakeoverSource(pool, { ...source, liquidationElapsed })
	expect(quote(3600n)).toMatchObject({ removed: 49n * unit, maximumTakeoverReward: budget, maximumTakeoverCommitment: 2n * unit })
	expect(quote(5400n).maximumTakeoverReward).toBe((5355n * unit) / 100n)
	expect(quote(7200n).maximumTakeoverReward).toBe(source.rep)
	const fill = securityPoolTakeoverFill(quote(3600n), unit, unit)
	expect(fill.takeoverReward).toBe(budget / 2n)
	const remainder = { ...source, rep: source.rep - fill.takeoverReward, commitment: 50n * unit, liquidationTerms: [2n * unit, 2n * unit, 0n, budget, true] as const, takeoverRewardPaidAttoRep: fill.takeoverReward }
	for (const elapsed of [3600n, 3601n, 5400n, 7199n, 7200n, 7201n]) {
		expect(securityPoolTakeoverSource(pool, { ...remainder, liquidationElapsed: elapsed }).maximumTakeoverReward + fill.takeoverReward).toBe(quote(elapsed).maximumTakeoverReward)
	}
})
