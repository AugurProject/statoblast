/** A dedicated security pool question accrues a funded, constant stream denominated in raw collateral units. */
export type LinearFeeState = Readonly<{ rateRawCollateralPerSecond: bigint; rateScale?: bigint; endTime: bigint }>

/** Mirrors the native checkpoint, including the question/fork cutoff and funded stream end. */
export function previewLinearFeeCheckpoint(parameters: { linearFee: LinearFeeState; currentTimestamp: bigint; feeEndTimestamp: bigint; lastFeeCheckpointNativeTime: bigint; settlementRawCollateral: bigint }) {
	const { linearFee, currentTimestamp, feeEndTimestamp, lastFeeCheckpointNativeTime, settlementRawCollateral } = parameters
	if (linearFee.rateRawCollateralPerSecond < 0n || linearFee.endTime < 0n || settlementRawCollateral < 0n) return undefined
	const cutoff = currentTimestamp < feeEndTimestamp ? currentTimestamp : feeEndTimestamp
	const end = cutoff < linearFee.endTime ? cutoff : linearFee.endTime
	const elapsed = end > lastFeeCheckpointNativeTime ? end - lastFeeCheckpointNativeTime : 0n
	const scale = linearFee.rateScale ?? 1n
	if (scale <= 0n) return undefined
	const estimatedRetentionFeeRawCollateral = (elapsed * linearFee.rateRawCollateralPerSecond) / scale
	if (estimatedRetentionFeeRawCollateral > settlementRawCollateral) return undefined
	return { estimatedRetentionFeeRawCollateral, settlementAfterFeesRawCollateral: settlementRawCollateral - estimatedRetentionFeeRawCollateral }
}
