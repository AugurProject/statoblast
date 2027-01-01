import { acknowledgeMigration } from '../../copy/settlement.js'
import { estimateMintCheckpoint } from '@zoltar/ui-statoblast-shared/features/markets/lib/trading.js'
import { liveMarketFixture } from '../support/liveMarketFixture.js'
import { expect, test } from 'bun:test'
import { attoSharesToRawCollateral, averagePriceBps, formatCompleteSetQuantity, formatCompleteSetWithValue, formatLpQuantity, formatLpWithValue, formatOutcomeQuantity, formatOutcomeWithValue, formatShareCollateralValue, rawCollateralToAttoShares } from '../../lib/shareValue.js'

test('holding fees change backing without changing displayed token quantities', () => {
	const amount = 10n ** 18n
	for (const settlementRawCollateral of [10n ** 18n, 984_200_000_000_000_000n, 0n]) {
		const rate = { shareTokenSupplyAttoShares: amount, settlementRawCollateral }
		expect(attoSharesToRawCollateral(amount, rate)).toBe(settlementRawCollateral)
		expect(formatOutcomeQuantity(amount, 'YES')).toBe('1.00 Yes')
		expect(formatCompleteSetQuantity(amount)).toBe('1.00 complete set')
		expect(formatLpQuantity(amount)).toBe('1.00 LP')
	}
})

test('fee valuation stops at the epoch end', () => {
	const accounting = { linearFee: { rateRawCollateralPerSecond: 10n ** 17n, endTime: 100n }, feeEndTimestamp: 2n, lastFeeCheckpointNativeTime: 1n, settlementRawCollateral: 10n ** 18n }
	expect(estimateMintCheckpoint({ ...accounting, currentTimestamp: 100n })?.settlementAfterFeesRawCollateral).toBe(900_000_000_000_000_000n)
	expect(estimateMintCheckpoint({ ...accounting, currentTimestamp: 1n })?.estimatedRetentionFeeRawCollateral).toBe(0n)
})

test('LP display matches ERC-20 decimals independently of collateral (#1716)', () => {
	const collateral = { token: '0x1111111111111111111111111111111111111111', symbol: 'USDC', decimals: 6, native: false } as const
	expect(formatLpQuantity(1_250_000_000_000_000_000n, 2, 'nearest', { collateral })).toBe('1.25 LP')
})

test('does not label a nonzero token balance as zero at display precision', () => {
	expect(formatOutcomeQuantity(1n, 'YES')).toBe('0.000000000000000001 Yes')
	expect(formatOutcomeQuantity(0n, 'YES')).toBe('0.00 Yes')
})

test('shows current ETH backing beside share quantities without changing the quantity', () => {
	const market = { shareTokenSupplyAttoShares: 10n ** 18n, settlementRawCollateral: 9n * 10n ** 17n }
	expect(formatOutcomeWithValue(10n ** 18n, 'YES', market)).toBe('1.00 Yes (0.90 ETH if the question resolves Yes)')
	expect(formatOutcomeWithValue(10n ** 12n, 'YES', market)).toBe('0.0000010 Yes (0.00000090 ETH if the question resolves Yes)')
	expect(formatOutcomeWithValue(0n, 'YES', market)).toBe('0.00 Yes (0.00 ETH)')
	expect(formatOutcomeWithValue(10n ** 18n, 'YES', { ...market, questionOutcome: 2 })).toBe('1.00 Yes (0 ETH · lost)')
	expect(formatOutcomeWithValue(10n ** 18n, 'YES', { ...market, questionOutcome: 1 })).toBe('1.00 Yes (0.90 WETH · winning payout; redemption unavailable)')
	expect(formatOutcomeWithValue(10n ** 18n, 'YES', { ...market, loadError: 'offline' })).toBe('1.00 Yes (Payout unavailable)')
	expect(formatCompleteSetWithValue(10n ** 18n, market)).toBe('1.00 complete set (0.90 ETH)')
	expect(formatCompleteSetWithValue(10n ** 18n, { ...market, loadError: 'offline' })).toBe('1.00 complete set (Payout unavailable)')
})

test('values LP tokens from their reserve claims, including resolved and unavailable markets', () => {
	const market = liveMarketFixture({ yesReserve: 2n * 10n ** 18n, noReserve: 3n * 10n ** 18n, lpTotalSupply: 10n ** 18n })
	expect(formatLpWithValue(10n ** 18n, { ...market, noReserve: market.yesReserve })).toBe('1.00 LP (2.00 ETH if the question resolves Yes or No)')
	expect(formatLpWithValue(10n ** 18n, market)).toBe('1.00 LP (2.00 ETH if the question resolves Yes; 3.00 ETH if the question resolves No)')
	expect(formatLpWithValue(10n ** 18n, { ...market, questionOutcome: 2 })).toBe('1.00 LP (3.00 WETH winning payout)')
	expect(formatLpWithValue(10n ** 18n, { ...market, questionOutcome: 0 })).toBe('1.00 LP (0.00 WETH winning payout)')
	expect(formatLpWithValue(10n ** 18n, { ...market, loadError: 'offline' })).toBe('1.00 LP (Value unavailable)')
})

test('#1758 migration acknowledgment explains per-child top-ups', () => {
	expect(acknowledgeMigration('10 YES', 'YES')).toContain('already migrated')
	expect(acknowledgeMigration('10 YES', 'YES')).not.toContain('mints 10 YES in each')
})

test('separates fixed share quantities from settlement-collateral values', () => {
	// Quantities use 18 decimal places; only ETH values use the current backing.
	const genesis = { settlementRawCollateral: 0n, shareTokenSupplyAttoShares: 0n }
	expect(attoSharesToRawCollateral(5n * 10n ** 15n, genesis)).toBe(5n * 10n ** 15n)
	expect(rawCollateralToAttoShares(5n * 10n ** 15n, genesis)).toBe(5n * 10n ** 15n)
	const rate = { settlementRawCollateral: 9n * 10n ** 18n, shareTokenSupplyAttoShares: 10n * 10n ** 18n }
	expect(attoSharesToRawCollateral(10n ** 18n, rate)).toBe(9n * 10n ** 17n)
	expect(rawCollateralToAttoShares(9n * 10n ** 17n, rate)).toBe(10n ** 18n)
	expect(rawCollateralToAttoShares(1n, rate)).toBe(1n)
	expect(rawCollateralToAttoShares(1n, { settlementRawCollateral: 0n, shareTokenSupplyAttoShares: 1n })).toBeUndefined()
	expect(() => attoSharesToRawCollateral(-1n, rate)).toThrow('cannot be negative')
	expect(formatOutcomeQuantity(10n ** 18n, 'YES')).toBe('1.00 Yes')
	expect(formatCompleteSetQuantity(10n ** 18n)).toBe('1.00 complete set')
	// Exactly 0.005 ETH of shares under a rate that no longer divides evenly still reads as 0.005, while limits round down.
	const drifted = { settlementRawCollateral: 9_999_999_999_999_999n, shareTokenSupplyAttoShares: 10n * 10n ** 18n }
	const shares = rawCollateralToAttoShares(5n * 10n ** 15n, drifted)
	if (shares === undefined) throw new Error('Drifted rate must convert')
	expect(formatOutcomeQuantity(shares, 'YES')).toBe('≈ 5.00 Yes')
	expect(formatOutcomeQuantity(shares, 'YES', 4, 'down')).toBe('5 Yes')
	expect(formatShareCollateralValue(shares, drifted, 'down')).toBe('0.0049 ETH')
	expect(formatShareCollateralValue(shares, drifted)).toBe('≈ 0.0050 ETH')
	expect(formatLpQuantity(10n ** 18n)).toBe('1.00 LP')
	expect(averagePriceBps(6n * 10n ** 17n, 10n ** 18n, rate)).toBe(6_666n)
	expect(averagePriceBps(1n, 0n, rate)).toBeUndefined()
})
