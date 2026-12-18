/**
 * The ledger removes unbacked commitment, within spare capacity, before quoting a takeover. No REP leaves the target and
 * nobody is paid in that step. It measures health at the conservative repair price; `healthy` means the removal alone
 * restores the position and settles the takeover with no transfer. `snapshot.conservativePrice` is the ledger's latest
 * conservative price: the removal never cuts commitment that it still backs.
 * A smaller fill leaves the auction open until the source meets the conservative repair price.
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
	let spare = allowance !== undefined && allowance < available ? allowance : available
	// The cut keeps commitment that the latest conservative price still backs, even when the price has recovered (#2086).
	if (snapshot.conservativePrice > 0n) {
		const currentlySupported = (backing * 10n ** 18n) / snapshot.conservativePrice
		const currentDeficit = position.commitment > currentlySupported ? position.commitment - currentlySupported : 0n
		if (currentDeficit < spare) spare = currentDeficit
	}
	let removed = 0n
	if (supported < position.commitment) {
		const reduction = position.commitment - supported
		removed = reduction < spare ? reduction : spare
		// A cut below the minimum is allowed only when it covers the exact deficit (#2053).
		if (removed < minimum && removed !== reduction) removed = 0n
		// What the removal leaves stays the owner's live commitment, so the cut shrinks to leave at least the minimum.
		const rest = position.commitment - removed
		if (rest !== 0n && rest < minimum) removed = removed >= 2n * minimum - rest ? removed - (minimum - rest) : 0n
	}
	if (position.rep !== 0n && removed === position.commitment) removed = 0n
	const commitment = position.commitment - removed
	const reductionFulfilled = removed !== 0n && position.targetCommitment !== 0n && commitment <= position.targetCommitment
	const started = position.liquidationStarted ?? 0n
	const elapsed = position.liquidationElapsed ?? (started === 0n || snapshot.timestamp === undefined || snapshot.timestamp <= started ? 0n : snapshot.timestamp - started)
	const takeoverRewardPaidAttoRep = position.takeoverRewardPaidAttoRep ?? 0n
	const vestedTakeoverReward = ((position.rep + takeoverRewardPaidAttoRep) * (elapsed < 3600n ? elapsed : 3600n)) / 3600n
	const healthy = commitment <= supported
	const maximumTakeoverReward = !healthy && vestedTakeoverReward > takeoverRewardPaidAttoRep ? vestedTakeoverReward - takeoverRewardPaidAttoRep : 0n
	const repairSupported = ((((position.rep - maximumTakeoverReward) * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / conservativePrice
	let maximumTakeoverCommitment = commitment > repairSupported ? commitment - repairSupported : 0n
	if (maximumTakeoverCommitment !== 0n && commitment - maximumTakeoverCommitment < minimum) maximumTakeoverCommitment = commitment
	// A partial fill keeps a remainder that the latest conservative price backs healthy at it (#2086).
	const currentlyHealthy = snapshot.conservativePrice > 0n && commitment !== 0n && (backing * 10n ** 18n) / commitment >= snapshot.conservativePrice
	return {
		removed,
		maximumTakeoverCommitment,
		maximumTakeoverReward,
		commitment,
		rep: position.rep,
		batch: reductionFulfilled ? 0n : position.batch,
		targetCommitment: reductionFulfilled ? 0n : position.targetCommitment,
		healthy,
		keepHealthyAt: currentlyHealthy ? { conservativePrice: snapshot.conservativePrice, securityMultiplierBps: snapshot.securityMultiplierBps } : undefined,
	}
}

const ceilDiv = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator

/** Clamp a requested fill to a legal source remainder and allocate only its share of the current takeover reward. */
export function securityPoolTakeoverFill(source: { commitment: bigint; maximumTakeoverCommitment: bigint; maximumTakeoverReward: bigint; rep?: bigint; keepHealthyAt?: { conservativePrice: bigint; securityMultiplierBps: bigint } | undefined }, requested: bigint, minimum: bigint) {
	let commitment = requested < source.maximumTakeoverCommitment ? requested : source.maximumTakeoverCommitment
	if (source.commitment - commitment !== 0n && source.commitment - commitment < minimum) commitment = source.commitment > minimum ? source.commitment - minimum : 0n
	let takeoverReward = source.maximumTakeoverCommitment === 0n ? 0n : (source.maximumTakeoverReward * commitment) / source.maximumTakeoverCommitment
	// The ledger trims the few base units that flooring would cost a remainder the latest price backs (#2086).
	const keep = source.keepHealthyAt
	if (keep !== undefined && source.rep !== undefined && commitment !== 0n && commitment !== source.commitment) {
		const kept = ceilDiv(ceilDiv(ceilDiv((source.commitment - commitment) * keep.conservativePrice, 10n ** 18n) * keep.securityMultiplierBps, 10_000n) * 10_000n, 10_000n)
		const rest = source.rep - takeoverReward
		if (rest < kept) takeoverReward -= kept - rest < takeoverReward ? kept - rest : takeoverReward
	}
	return { commitment, takeoverReward }
}
