import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverSource, securityPoolTakeoverTransfer } from '@zoltar/statoblast-shared/statoblast/securityPool'

const BPS_SECONDS_PER_YEAR = 10_000n * 31_536_000n

/** Match the authenticated index's unpaid removal of unbacked commitment that starts every takeover. */
export function securityPoolUnbackedRemovalOutcome(observation: SecurityPoolObservation, position: SecurityPoolPosition) {
	return securityPoolTakeoverSource(observation.snapshot, position)
}

/**
 * Lower bound on demand after the fee checkpoint of a takeover that lands `seconds` after the snapshot.
 * Streams charge original principal, which can exceed remaining demand, so the annual fee on demand alone
 * can be too low. Between checkpoints the charge only slows as streams end, so the observed average bounds
 * it. When the ledger was checkpointed in the snapshot block, only the annual fee is known.
 */
function demandAfterHoldingFees({ snapshot, holdingFees }: SecurityPoolObservation, seconds: bigint) {
	const demand = snapshot.demandRawCollateral - holdingFees.accruedRawCollateral
	const { annualFeeBps } = snapshot.economics
	if (annualFeeBps === 0n || seconds === 0n) return demand
	const annual = ceilDiv(demand * annualFeeBps * seconds, BPS_SECONDS_PER_YEAR)
	// The ledger carries less than one attoETH of fees between checkpoints.
	const observed = holdingFees.elapsedSeconds === 0n ? 0n : ceilDiv((holdingFees.accruedRawCollateral + 1n) * seconds, holdingFees.elapsedSeconds)
	const fees = (annual > observed ? annual : observed) + 1n
	return demand > fees ? demand - fees : 0n
}

/** Whether a partial restores the source's conservative backing after its share of the takeover reward leaves. */
function restoresSource(source: ReturnType<typeof securityPoolTakeoverSource>, fill: bigint) {
	if (source.maximumTakeoverCommitment === 0n) return false
	const backing = ((source.rep - (source.maximumTakeoverReward * fill) / source.maximumTakeoverCommitment) * 10_000n) / source.securityMultiplierBps
	return source.commitment - fill <= (backing * 10n ** 18n) / source.conservativePrice
}

/**
 * Adjusts a requested fill to one that stays legal for `seconds` while holding fees accrue and the takeover reward vests.
 * A partial may leave the source liquidatable. Lower demand frees spare commitment, so the ledger removes more of the
 * source and can strand such a partial. Vesting is not modeled for it: the reward normally grows, which moves the remainder
 * further below the liquidation price, but its share drops if vesting turns the full repair into the whole commitment.
 * A larger partial may instead restore the source's conservative backing. A growing reward takes REP from that source and
 * can strand it, while lower demand only helps.
 */
export function securityPoolLegalFill(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const { snapshot } = observation
	const elapsed = position.liquidationElapsed ?? (snapshot.timestamp > position.liquidationStarted ? snapshot.timestamp - position.liquidationStarted : 0n)
	const stored = securityPoolUnbackedRemovalOutcome(observation, position)
	const projected = securityPoolTakeoverSource({ ...snapshot, demandRawCollateral: demandAfterHoldingFees(observation, seconds) }, position)
	const vested = securityPoolTakeoverSource(snapshot, { ...position, liquidationElapsed: elapsed + seconds })
	const boundary = projected.maximumPartialCommitment < stored.maximumPartialCommitment ? projected.maximumPartialCommitment : stored.maximumPartialCommitment
	return (requested: bigint) => {
		const allowed = securityPoolTakeoverTransfer(stored, requested)
		if (allowed === undefined) return boundary
		if (allowed === stored.maximumTakeoverCommitment || allowed <= boundary) return allowed
		// Fees can shrink the source, which lowers the largest partial that leaves it the minimum commitment.
		const largest = projected.commitment - projected.minimumCommitment
		const restoring = allowed < largest ? allowed : largest
		if (restoring <= stored.maximumPartialCommitment || restoring >= projected.maximumTakeoverCommitment) return boundary
		const legal = [stored, projected].every(source => securityPoolTakeoverTransfer(source, restoring) === restoring)
		return legal && restoresSource(vested, restoring) ? restoring : boundary
	}
}
