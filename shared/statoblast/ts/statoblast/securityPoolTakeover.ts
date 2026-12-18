/**
 * Quote a full takeover after the available unpaid cut. A cut that restores backing needs no transfer.
 * For a paid transfer, use securityPoolTakeoverFill to determine whether the cut actually applies.
 */
export function securityPoolTakeoverSource(
	snapshot: { timestamp?: bigint; conservativePrice: bigint; securityMultiplierBps: bigint; totalCommitmentRawCollateral: bigint; demandRawCollateral: bigint; economics: { minimumCommitmentRawCollateral: bigint } },
	position: { rep: bigint; commitment: bigint; batch: bigint; targetCommitment: bigint; liquidationTerms?: readonly [bigint, bigint, bigint, bigint?] | undefined; liquidationStarted?: bigint; takeoverRewardPaidAttoRep?: bigint; liquidationElapsed?: bigint },
) {
	const [, conservativePrice, allowance] = position.liquidationTerms?.[0] ? position.liquidationTerms : [undefined, snapshot.conservativePrice, undefined]
	if (conservativePrice <= 0n || snapshot.securityMultiplierBps <= 0n) throw new Error('Takeover requires a valid collateral price and multiplier')
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const backing = (position.rep * 10_000n) / snapshot.securityMultiplierBps
	const supported = (backing * 10n ** 18n) / conservativePrice
	const available = snapshot.totalCommitmentRawCollateral > snapshot.demandRawCollateral ? snapshot.totalCommitmentRawCollateral - snapshot.demandRawCollateral : 0n
	const spare = allowance !== undefined && allowance < available ? allowance : available
	// Only the owner can close a fully covered position too small to repair.
	const minimumBlocked = allowance !== undefined && supported < minimum && supported < position.commitment && spare >= position.commitment - supported
	let removed = 0n
	if (!minimumBlocked && supported < position.commitment) {
		const reduction = position.commitment - supported
		removed = reduction < spare ? reduction : spare
		// What the removal leaves stays the owner's live commitment, so the cut shrinks to leave at least the minimum.
		const rest = position.commitment - removed
		if (rest !== 0n && rest < minimum) removed = position.commitment > minimum ? position.commitment - minimum : 0n
	}
	if (position.rep !== 0n && removed === position.commitment) removed = 0n
	const commitment = position.commitment - removed
	const reductionFulfilled = removed !== 0n && position.targetCommitment !== 0n && commitment <= position.targetCommitment
	const started = position.liquidationStarted ?? 0n
	const elapsed = position.liquidationElapsed ?? (started === 0n || snapshot.timestamp === undefined || snapshot.timestamp <= started ? 0n : snapshot.timestamp - started)
	const takeoverRewardPaidAttoRep = position.takeoverRewardPaidAttoRep ?? 0n
	const pledge = position.rep + takeoverRewardPaidAttoRep
	// Use all available relief before trimming a cut to the position minimum.
	// A larger mandatory transfer must not inflate the reward. Round up at each conversion.
	const rewardCommitment = position.commitment > spare ? position.commitment - spare : 0n
	const base = (rewardCommitment * conservativePrice + 10n ** 18n - 1n) / 10n ** 18n
	const required = (base * snapshot.securityMultiplierBps + 9999n) / 10_000n
	const shortfall = required > position.rep ? required - position.rep : 0n
	const firstHour = position.liquidationTerms?.[3] || (shortfall > position.rep ? position.rep : shortfall)
	const vestedTakeoverReward = elapsed <= 3600n ? (firstHour * elapsed) / 3600n : firstHour + ((pledge - firstHour) * (elapsed < 7200n ? elapsed - 3600n : 3600n)) / 3600n
	const healthy = commitment <= supported
	const unpaid = !minimumBlocked && !healthy && vestedTakeoverReward > takeoverRewardPaidAttoRep ? vestedTakeoverReward - takeoverRewardPaidAttoRep : 0n
	// Earlier fills have already been paid from the vesting schedule. Only the remaining quote is capped.
	const maximumTakeoverReward = unpaid < 2n * shortfall ? unpaid : 2n * shortfall
	const repairSupported = ((((position.rep - maximumTakeoverReward) * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / conservativePrice
	let maximumTakeoverCommitment = !minimumBlocked && commitment > repairSupported ? commitment - repairSupported : 0n
	if (maximumTakeoverCommitment !== 0n && commitment - maximumTakeoverCommitment < minimum) maximumTakeoverCommitment = commitment
	return {
		removed,
		originalBatch: position.batch,
		originalTargetCommitment: position.targetCommitment,
		maximumTakeoverCommitment,
		maximumTakeoverReward,
		commitment,
		rep: position.rep,
		batch: reductionFulfilled ? 0n : position.batch,
		targetCommitment: reductionFulfilled ? 0n : position.targetCommitment,
		healthy,
		minimumBlocked,
	}
}

/** Clamp a requested fill to a legal source remainder and allocate only its share of the current takeover reward. */
export function securityPoolTakeoverFill(source: ReturnType<typeof securityPoolTakeoverSource>, requested: bigint, minimum: bigint) {
	let commitment = requested < source.maximumTakeoverCommitment ? requested : source.maximumTakeoverCommitment
	if (source.commitment - commitment !== 0n && source.commitment - commitment < minimum) commitment = source.commitment > minimum ? source.commitment - minimum : 0n
	const takeoverReward = source.maximumTakeoverCommitment === 0n ? 0n : (source.maximumTakeoverReward * commitment) / source.maximumTakeoverCommitment
	// A partial keeps the same reward denominator but defers the entire cut.
	// Batch and target describe the source immediately before the paid transfer.
	const partial = commitment < source.maximumTakeoverCommitment
	return {
		commitment,
		takeoverReward,
		removed: partial ? 0n : source.removed,
		batch: partial ? source.originalBatch : source.batch,
		targetCommitment: partial ? source.originalTargetCommitment : source.targetCommitment,
		remainingCommitment: source.commitment + (partial ? source.removed : 0n) - commitment,
	}
}
