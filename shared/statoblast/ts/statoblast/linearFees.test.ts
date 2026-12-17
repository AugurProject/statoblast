import { expect, test } from 'bun:test'
import { previewLinearFeeCheckpoint } from './linearFees.js'

const state = { linearFee: { rateRawCollateralPerSecond: 3n, endTime: 100n }, currentTimestamp: 30n, feeEndTimestamp: 90n, lastFeeCheckpointNativeTime: 10n, settlementRawCollateral: 300n }

test('linear fees debit the fixed funded slope without exponential decay or checkpoint-frequency bias', () => {
	const full = previewLinearFeeCheckpoint(state)
	expect(full).toEqual({ estimatedRetentionFeeRawCollateral: 60n, settlementAfterFeesRawCollateral: 240n })
	const first = previewLinearFeeCheckpoint({ ...state, currentTimestamp: 20n })
	if (first === undefined) throw new Error('Expected valid funded fees')
	expect(previewLinearFeeCheckpoint({ ...state, settlementRawCollateral: first.settlementAfterFeesRawCollateral, lastFeeCheckpointNativeTime: 20n })?.settlementAfterFeesRawCollateral).toBe(full?.settlementAfterFeesRawCollateral)
})

test('linear projection stops at both funded expiry and the earlier question or fork cutoff', () => {
	expect(previewLinearFeeCheckpoint({ ...state, currentTimestamp: 1000n })?.estimatedRetentionFeeRawCollateral).toBe(240n)
	expect(previewLinearFeeCheckpoint({ ...state, currentTimestamp: 1000n, feeEndTimestamp: 1000n })?.estimatedRetentionFeeRawCollateral).toBe(270n)
	expect(previewLinearFeeCheckpoint({ ...state, currentTimestamp: 5n })?.estimatedRetentionFeeRawCollateral).toBe(0n)
	expect(previewLinearFeeCheckpoint({ ...state, linearFee: { rateRawCollateralPerSecond: 0n, endTime: 0n } })?.estimatedRetentionFeeRawCollateral).toBe(0n)
	expect(previewLinearFeeCheckpoint({ ...state, settlementRawCollateral: 59n })).toBeUndefined()
})

test('fixed-point rates preserve fractional raw collateral per second', () => {
	expect(previewLinearFeeCheckpoint({ ...state, linearFee: { rateRawCollateralPerSecond: 950_000_000n, rateScale: 1_000_000_000n, endTime: 100n } })?.estimatedRetentionFeeRawCollateral).toBe(19n)
})
