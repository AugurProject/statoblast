import { expect, test } from 'bun:test'
import { withdrawableAfterChange } from '@zoltar/ui-statoblast-shared/features/security-pools/lib/capital.js'
import { capitalSnapshot, unit } from './capitalFixture.js'

// The fixture owner pledges 30 REP to 10 collateral, which needs 21 REP at the price of 2 and 26.25 REP after a 20% fall.
const target = (252n * unit) / 10n
const estimate = (overrides: Parameters<typeof capitalSnapshot>[0], commitment = 10n * unit, principal = 30n * unit, required = target) => withdrawableAfterChange(capitalSnapshot(overrides), commitment, principal, required)

test('the position keeps its own safety buffer whatever the pool can spare', () => {
	for (const overrides of [{}, { demandRawCollateral: 0n }, { demandRawCollateral: 20n * unit, availableMintCapacityRawCollateral: 0n }]) {
		expect(estimate(overrides)).toBe((375n * unit) / 100n)
		expect(estimate(overrides, 10n * unit, 26n * unit)).toBe(0n)
		// Raising the commitment raises the buffer it needs.
		expect(estimate(overrides, 11n * unit)).toBe((1_125n * unit) / 1_000n)
	}
})

test('a health target above the safety buffer decides what must stay', () => {
	expect(estimate({}, 10n * unit, 30n * unit, 28n * unit)).toBe(2n * unit)
})

test('nothing pledged can leave while demand exceeds backing at the accepted price', () => {
	expect(estimate({ demandRawCollateral: 21n * unit, availableMintCapacityRawCollateral: 0n })).toBe(0n)
})
