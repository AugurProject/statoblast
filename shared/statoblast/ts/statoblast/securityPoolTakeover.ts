const AUCTION_SECONDS = 7200n
/** Share of the maximum takeover reward available as soon as liquidation starts. */
export const securityPoolStartingRewardBps = 1_000n

/** Share of `amount` vested after `elapsed` seconds: a starting share at once, then linear growth to the whole amount. */
function securityPoolVestedReward(amount: bigint, elapsed: bigint) {
	const seconds = elapsed < AUCTION_SECONDS ? elapsed : AUCTION_SECONDS
	return (amount * (AUCTION_SECONDS * securityPoolStartingRewardBps + seconds * (10_000n - securityPoolStartingRewardBps))) / (AUCTION_SECONDS * 10_000n)
}

/**
 * Quote a full takeover after the available unpaid cut. A cut that restores backing needs no transfer.
 * For a paid transfer, use securityPoolTakeoverFill to determine the proportional cut.
 */
export function securityPoolTakeoverSource(
	snapshot: { timestamp?: bigint; conservativePrice: bigint; securityMultiplierBps: bigint; totalCommitmentRawCollateral: bigint; demandRawCollateral: bigint; economics: { minimumCommitmentRawCollateral: bigint } },
	position: { rep: bigint; commitment: bigint; batch: bigint; targetCommitment: bigint; liquidationTerms?: readonly [bigint, bigint, bigint] | undefined; liquidationStarted?: bigint; takeoverRewardPaidAttoRep?: bigint; liquidationElapsed?: bigint },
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
	const reductionFulfilled = clearsReduction(removed, commitment, position.targetCommitment)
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
	// The pledge ceiling includes earlier payments. The live shortfall already
	// reflects earlier transfers, so its ceiling needs no further deduction.
	const vested = securityPoolVestedReward(pledge, elapsed)
	const unpaid = vested > takeoverRewardPaidAttoRep ? vested - takeoverRewardPaidAttoRep : 0n
	const repairReward = securityPoolVestedReward(2n * shortfall, elapsed)
	const healthy = commitment <= supported
	const cappedReward = unpaid < repairReward ? unpaid : repairReward
	const maximumTakeoverReward = minimumBlocked || healthy ? 0n : cappedReward
	const repairSupported = ((((position.rep - maximumTakeoverReward) * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / conservativePrice
	let maximumTakeoverCommitment = !minimumBlocked && commitment > repairSupported ? commitment - repairSupported : 0n
	if (maximumTakeoverCommitment !== 0n && commitment - maximumTakeoverCommitment < minimum) maximumTakeoverCommitment = commitment
	return {
		removed,
		conservativePrice,
		securityMultiplierBps: snapshot.securityMultiplierBps,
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

function clearsReduction(removed: bigint, commitment: bigint, target: bigint) {
	return removed !== 0n && target !== 0n && commitment <= target
}

/** Clamp a requested fill to a legal source remainder and allocate only its share of the current takeover reward. */
export function securityPoolTakeoverFill(source: ReturnType<typeof securityPoolTakeoverSource>, requested: bigint, minimum: bigint) {
	let commitment = requested < source.maximumTakeoverCommitment ? requested : source.maximumTakeoverCommitment
	if (source.commitment - commitment !== 0n && source.commitment - commitment < minimum) commitment = source.commitment > minimum ? source.commitment - minimum : 0n
	const takeoverReward = source.maximumTakeoverCommitment === 0n ? 0n : (source.maximumTakeoverReward * commitment) / source.maximumTakeoverCommitment
	// The reduction batch depends on the cut applied before the paid transfer.
	const removed = source.maximumTakeoverCommitment === 0n ? source.removed : (source.removed * commitment) / source.maximumTakeoverCommitment
	const beforeTransfer = source.commitment + source.removed - removed
	const fulfilled = clearsReduction(removed, beforeTransfer, source.originalTargetCommitment)
	return {
		commitment,
		takeoverReward,
		removed,
		batch: fulfilled ? 0n : source.originalBatch,
		targetCommitment: fulfilled ? 0n : source.originalTargetCommitment,
		remainingCommitment: beforeTransfer - commitment,
	}
}

// A larger vested payout can leave the owner short even if the transfer still
// clears the receiver's minimum reward. Check the actual rounded transfer.
export function securityPoolFillRestoresSource(source: ReturnType<typeof securityPoolTakeoverSource>, fill: ReturnType<typeof securityPoolTakeoverFill>, minimum: bigint) {
	const units = ((source.rep - fill.takeoverReward) * 10_000n) / source.securityMultiplierBps
	return fill.remainingCommitment > 0n && fill.remainingCommitment >= minimum && fill.remainingCommitment <= (units * 10n ** 18n) / source.conservativePrice
}

/**
 * Find a smaller paid transfer that restores the source instead of closing it.
 * The upper bound must itself restore a legal remainder. Each retained candidate
 * is checked with both integer floors, so rounding can skip a smaller solution
 * but cannot produce an underbacked quote. Receiver limits are checked separately.
 */
export function securityPoolRestorativeFill(source: ReturnType<typeof securityPoolTakeoverSource>, minimum: bigint) {
	if (minimum <= 0n || source.maximumTakeoverCommitment !== source.commitment || source.commitment <= minimum || source.maximumTakeoverReward === 0n) return undefined
	const candidate = (requested: bigint) => {
		const fill = securityPoolTakeoverFill(source, requested, minimum)
		return securityPoolFillRestoresSource(source, fill, minimum) ? fill : undefined
	}
	let best = candidate(source.commitment - minimum)
	if (best === undefined) return undefined
	let low = 1n
	while (low < best.commitment) {
		const middle: bigint = (low + best.commitment) / 2n
		const smaller = candidate(middle)
		if (smaller === undefined) low = middle + 1n
		else best = smaller
	}
	return best.takeoverReward > 0n ? best : undefined
}
