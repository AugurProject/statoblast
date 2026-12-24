import { expect, test } from 'bun:test'
import { withdrawableAfterChange } from '@zoltar/ui-statoblast-shared/features/security-pools/lib/capital.js'
import { capitalSnapshot, unit } from './capitalFixture.js'

// The fixture owner pledges 30 REP to 10 collateral, which needs 21 REP at the price of 2 and 26.25 REP after a 20% fall.
const target = (252n * unit) / 10n
const estimate = (overrides: Parameters<typeof capitalSnapshot>[0], commitment = 10n * unit, principal = 30n * unit, required = target) => withdrawableAfterChange(capitalSnapshot(overrides), commitment, principal, required)

test('only the health target limits a withdrawal while the pool has spare buffer', () => {
	expect(estimate({})).toBe((48n * unit) / 10n)
	expect(estimate({ demandRawCollateral: 0n, availableMintCapacityRawCollateral: 0n })).toBe((48n * unit) / 10n)
})

test('the position keeps its own buffer once the pool has none to spare', () => {
	const full = { demandRawCollateral: 20n * unit, availableMintCapacityRawCollateral: 0n }
	expect(estimate(full)).toBe((375n * unit) / 100n)
	expect(estimate(full, 10n * unit, 26n * unit)).toBe(0n)
	// Raising the commitment raises the buffer it needs.
	expect(estimate(full, 11n * unit)).toBe((1_125n * unit) / 1_000n)
})

test('nothing pledged can leave while demand exceeds backing at the accepted price', () => {
	expect(estimate({ demandRawCollateral: 21n * unit, availableMintCapacityRawCollateral: 0n })).toBe(0n)
})
