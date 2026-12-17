import { expect, test } from 'bun:test'
import { securityPoolTakeoverSource, securityPoolTakeoverTransfer } from './securityPoolTakeover.js'

const unit = 10n ** 18n
const snapshot = { conservativePrice: (12n * unit) / 10n, liquidationPrice: (12n * unit) / 10n, securityMultiplierBps: 10_500n, totalCommitmentRawCollateral: 101n * unit, demandRawCollateral: 100n * unit, economics: { minimumCommitmentRawCollateral: unit } }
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
	const state = { ...snapshot, timestamp: 2800n, conservativePrice: unit, liquidationPrice: unit, securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
	const target = { ...position, rep: 150n * unit, commitment: 100n * unit, liquidationStarted: 1000n, takeoverRewardPaidAttoRep: 0n }
	expect(securityPoolTakeoverSource(state, target)).toMatchObject({ maximumTakeoverReward: 75n * unit, maximumTakeoverCommitment: (625n * unit) / 10n })
	const remainder = { ...target, rep: (1125n * unit) / 10n, commitment: (6875n * unit) / 100n, takeoverRewardPaidAttoRep: (375n * unit) / 10n }
	expect(securityPoolTakeoverSource(state, remainder)).toMatchObject({ maximumTakeoverReward: (375n * unit) / 10n, maximumTakeoverCommitment: (3125n * unit) / 100n })
})

test('#1571 removing unbacked commitment measures health at the conservative repair price, not the liquidation price', () => {
	// 2% uncertainty around 1.2: liquidation 1.17647, conservative 1.22449; 50 of nominal spare.
	const band = { ...snapshot, conservativePrice: 1224489795918367347n, liquidationPrice: 1176470588235294117n, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 150n * unit }
	const source = securityPoolTakeoverSource(band, { rep: (10715n * unit) / 100n, commitment: 100n * unit, batch: 0n, targetCommitment: 0n })
	const supported = (((((10715n * unit) / 100n) * 10_000n) / 10_500n) * unit) / band.conservativePrice
	expect(source).toMatchObject({ commitment: supported, healthy: true, maximumTakeoverCommitment: 0n })
})

test('#1571 a removal limited by nominal spare does not settle the takeover', () => {
	const band = { ...snapshot, conservativePrice: 1224489795918367347n, liquidationPrice: 1176470588235294117n, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 195n * unit }
	const source = securityPoolTakeoverSource(band, { rep: (10715n * unit) / 100n, commitment: 100n * unit, batch: 0n, targetCommitment: 0n })
	expect(source.removed).toBe(5n * unit)
	expect(source.healthy).toBe(false)
	expect(source.maximumTakeoverCommitment).toBeGreaterThan(0n)
})

test('#1570 a partial takeover may not leave the source between the liquidation and conservative price', () => {
	// 5% uncertainty at P = 4.2: liquidation 4.0, conservative 4.421; 400 REP backs 100 with no nominal spare.
	const band = { ...snapshot, conservativePrice: 4421052631578947369n, liquidationPrice: 4n * unit, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 200n * unit }
	const source = securityPoolTakeoverSource(band, { rep: 400n * unit, commitment: 100n * unit, batch: 0n, targetCommitment: 0n })
	expect(source.removed).toBe(0n)
	// Keeping more than ~95.24 leaves the source below the liquidation price; keeping ~86.17 fully repairs it.
	expect(securityPoolTakeoverTransfer(source, 4n * unit)).toBe(4n * unit)
	expect(securityPoolTakeoverTransfer(source, 10n * unit)).toBeUndefined()
	expect(securityPoolTakeoverTransfer(source, 100n * unit)).toBe(source.maximumTakeoverCommitment)
	expect(securityPoolTakeoverTransfer(source, source.maximumPartialCommitment)).toBe(source.maximumPartialCommitment)
	expect(securityPoolTakeoverTransfer(source, source.maximumPartialCommitment + 1n)).toBeUndefined()
})

test('partial repair safety uses backing after its proportional takeover reward', () => {
	const band = { ...snapshot, timestamp: 1900n, conservativePrice: 4421052631578947369n, liquidationPrice: 4n * unit, totalCommitmentRawCollateral: 200n * unit, demandRawCollateral: 200n * unit }
	const source = securityPoolTakeoverSource(band, { rep: 400n * unit, commitment: 100n * unit, batch: 0n, targetCommitment: 0n, liquidationStarted: 1000n })
	expect(source.maximumTakeoverReward).toBe(100n * unit)
	expect(securityPoolTakeoverTransfer(source, 10n * unit)).toBe(10n * unit)
	expect(securityPoolTakeoverTransfer(source, 20n * unit)).toBeUndefined()
	expect(securityPoolTakeoverTransfer(source, 100n * unit)).toBe(source.maximumTakeoverCommitment)
})

test('a proportional fill that fully repairs the source after rounding remains valid', () => {
	const state = { ...snapshot, timestamp: 4600n, conservativePrice: unit, liquidationPrice: unit, securityMultiplierBps: 10_500n, totalCommitmentRawCollateral: 101n * unit, demandRawCollateral: 101n * unit }
	const source = securityPoolTakeoverSource(state, { ...position, rep: 105n * unit - 1n, commitment: 100n * unit, liquidationStarted: 1000n })
	expect(securityPoolTakeoverTransfer(source, 50n * unit)).toBe(50n * unit)
})

test('rounded proportional fills check exact backing even below the partial search bound', () => {
	const state = { ...snapshot, conservativePrice: (101n * unit) / 100n, liquidationPrice: unit, securityMultiplierBps: 10_500n, totalCommitmentRawCollateral: 100n, demandRawCollateral: 100n, economics: { minimumCommitmentRawCollateral: 1n } }
	const source = securityPoolTakeoverSource(state, { ...position, rep: 104n, commitment: 100n, liquidationElapsed: 3600n })
	expect(source.maximumPartialCommitment).toBeGreaterThan(60n)
	expect(securityPoolTakeoverTransfer(source, 60n)).toBeUndefined()
	expect(securityPoolTakeoverTransfer(source, source.maximumPartialCommitment)).toBe(source.maximumPartialCommitment)
})

test('a later report and spare cannot reprice or erase an active takeover preview', () => {
	const target = { ...position, commitment: 100n * unit, rep: 105n * unit, liquidationTerms: [2n * unit, 2n * unit, 10n * unit] as const, liquidationElapsed: 1800n }
	for (const price of [unit, 3n * unit]) {
		const quote = securityPoolTakeoverSource({ ...snapshot, conservativePrice: price, liquidationPrice: price, demandRawCollateral: 0n }, target)
		expect(quote).toMatchObject({ removed: 10n * unit, healthy: false, maximumTakeoverCommitment: 65n * unit, maximumTakeoverReward: (105n * unit) / 2n })
	}
})
