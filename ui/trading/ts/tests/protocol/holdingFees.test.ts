import { expect, test } from 'bun:test'
import { liquidityHoldingFeeBlocker, sellHoldingFeeBlocker } from '../../protocol/holdingFees.js'
import { liveMarketFixture } from '../support/liveMarketFixture.js'

const unit = 10n ** 18n
const accountingWithoutStream = { settlementRawCollateral: unit, totalUnderwritingLimitRawCollateral: unit, healthyUnderwritingLimitRawCollateral: unit, lastFeeCheckpointNativeTime: 1n }
const accounting = { ...accountingWithoutStream, linearFee: { rateRawCollateralPerSecond: unit / 10n, endTime: 2n } }
const market = liveMarketFixture({ valuation: { timestamp: 1n, feeEndTime: 2n, projectedRawCollateral: (unit * 9n) / 10n, feeAccounting: accounting } })

test('caps projection at fee end and leaves zero-slippage transactions available without fee decay', () => {
	expect(sellHoldingFeeBlocker(market, unit, (unit * 9n) / 10n, 100n)).toBeUndefined()
	expect(sellHoldingFeeBlocker(market, unit, unit, 2n)).toContain('Holding fees')
	const noFees = liveMarketFixture()
	expect(sellHoldingFeeBlocker(noFees, unit, unit, 1_000n)).toBeUndefined()
	expect(liquidityHoldingFeeBlocker(noFees, unit, unit, unit, 1_000n, { completeSetShares: unit, yesUsed: unit, noUsed: unit })).toBeUndefined()
})

test('uses the simulated deposit mix instead of cached reserves and covers its discarded fraction', () => {
	const staleReserves = { ...market, yesReserve: 100n * unit, noReserve: unit }
	const deposits = { completeSetShares: unit, yesUsed: unit, noUsed: unit }
	expect(liquidityHoldingFeeBlocker(staleReserves, unit, unit, unit, 2n, deposits)).toContain('Holding fees')
	expect(liquidityHoldingFeeBlocker(staleReserves, unit, 2n * unit, 2n * unit, 2n, deposits)).toBeUndefined()
	// A minority output of 1 from 3 input shares hides a fractional reserve ratio below 2/3.
	// Minting 4 shares later can require 2 of the minority share, not floor(1 * 4 / 3).
	const small = {
		...market,
		shareTokenSupplyAttoShares: 3n,
		settlementRawCollateral: 3n,
		valuation: { timestamp: 1n, feeEndTime: 2n, projectedRawCollateral: 2n, feeAccounting: { ...accounting, settlementRawCollateral: 3n, totalUnderwritingLimitRawCollateral: 3n, healthyUnderwritingLimitRawCollateral: 3n, linearFee: { rateRawCollateralPerSecond: 1n, endTime: 2n } } },
	}
	expect(liquidityHoldingFeeBlocker(small, 3n, 1n, 20n, 2n, { completeSetShares: 3n, yesUsed: 1n, noUsed: 3n })).toContain('Holding fees')
})

test('requires a fee checkpoint when fees accrue and blocks zero projected payouts even if minimum rounds to zero', () => {
	expect(sellHoldingFeeBlocker(liveMarketFixture({ valuation: { timestamp: 1n, feeEndTime: 2n, projectedRawCollateral: unit, feeAccounting: accountingWithoutStream } }), unit, unit, 2n)).toContain('projection unavailable')
	const depleted = { ...market, valuation: { ...market.valuation, timestamp: 1n, feeEndTime: 100n, projectedRawCollateral: 0n, feeAccounting: { ...accounting, linearFee: { rateRawCollateralPerSecond: unit, endTime: 100n } } } }
	expect(sellHoldingFeeBlocker(depleted, unit, 0n, 2n)).toContain('Holding fees')
})

test('linear portfolio fee bounds stop at funded expiry for signed returns and liquidity', () => {
	const linear = { ...market, valuation: { timestamp: 1n, feeEndTime: 100n, projectedRawCollateral: (unit * 8n) / 10n, feeAccounting: { ...accounting, linearFee: { rateRawCollateralPerSecond: unit / 100n, endTime: 21n } } } }
	expect(sellHoldingFeeBlocker(linear, unit, (unit * 8n) / 10n, 1000n)).toBeUndefined()
	expect(sellHoldingFeeBlocker(linear, unit, (unit * 8n) / 10n + 1n, 1000n)).toContain('Holding fees')
	expect(liquidityHoldingFeeBlocker(linear, unit, (unit * 125n) / 100n, (unit * 125n) / 100n, 1000n, { completeSetShares: unit, yesUsed: unit, noUsed: unit })).toBeUndefined()
})

test('central snapshots project only future eligible time without charging past pauses twice', () => {
	const central = { ...market, valuation: { timestamp: 100n, feeEndTime: 21n, projectedRawCollateral: unit, feeAccounting: { ...accounting, centralSettlement: true, centralCheckpointTimestamp: 100n, linearFee: { rateRawCollateralPerSecond: unit / 100n, endTime: 21n } } } }
	expect(sellHoldingFeeBlocker(central, unit, unit, 100n)).toBeUndefined()
	expect(sellHoldingFeeBlocker(central, unit, unit, 101n)).toContain('Holding fees')
	expect(sellHoldingFeeBlocker(central, unit, (unit * 8n) / 10n, 1_000n)).toBeUndefined()
	expect(liquidityHoldingFeeBlocker(central, unit, unit, unit, 101n, { completeSetShares: unit, yesUsed: unit, noUsed: unit })).toContain('Holding fees')
})

test('#1675 passive projection continues after price expiry through the signed deadline', () => {
	const expiring = { ...market, valuation: { timestamp: 100n, feeEndTime: 1000n, projectedRawCollateral: unit, feeAccounting: { ...accounting, centralSettlement: true, centralCheckpointTimestamp: 100n, priceValidUntil: 101n, linearFee: { rateRawCollateralPerSecond: unit / 100n, endTime: 1000n } } } }
	expect(sellHoldingFeeBlocker(expiring, unit, (unit * 98n) / 100n, 102n)).toBeUndefined()
	expect(sellHoldingFeeBlocker(expiring, unit, (unit * 98n) / 100n + 1n, 102n)).toContain('Holding fees')
})
