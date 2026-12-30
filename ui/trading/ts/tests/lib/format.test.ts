import { expect, test } from 'bun:test'
import { formatCollateralAmountPair, formatRoundedUnits } from '../../lib/format.js'

test('rounds displayed collateral amounts and marks the inexact ones', () => {
	expect(formatCollateralAmountPair(10_000n * 10n ** 18n, 9_500n * 10n ** 18n)).toBe('10\u00a0000.00 / 9\u00a0500.00 ETH')
	expect(formatRoundedUnits(999_999_996_848_000_000n)).toBe('≈ 1.00')
	expect(formatRoundedUnits(4_999_500_000_000_000n)).toBe('≈ 0.0050')
	expect(formatRoundedUnits(4_949_999_999_999_999n)).toBe('≈ 0.0049')
	expect(formatRoundedUnits(-4_999_500_000_000_000n)).toBe('≈ -0.0050')
	expect(formatRoundedUnits(123n, 18, 18)).toBe('0.000000000000000123')
})
