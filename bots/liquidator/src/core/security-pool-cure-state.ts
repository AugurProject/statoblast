import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverSource, securityPoolTakeoverTransfer } from '@zoltar/statoblast-shared/statoblast/securityPool'

const BPS_SECONDS_PER_YEAR = 10_000n * 31_536_000n

/** Match the authenticated index's unpaid atomic cure that precedes every takeover. */
export function securityPoolCureOutcome(observation: SecurityPoolObservation, position: SecurityPoolPosition) {
	return securityPoolTakeoverSource(observation.snapshot, position)
}

/**
 * Lower bound on demand after the fee checkpoint of a takeover that lands `seconds` after the snapshot.
 * Streams charge original principal, which can exceed remaining demand, so the annual fee on demand alone
 * can be too low. Between checkpoints the charge only slows as streams end, so the observed average bounds
 * it. When the ledger was checkpointed in the snapshot block, only the annual fee is known.
 */
function demandAfterHoldingFees({ snapshot, holdingFees }: SecurityPoolObservation, seconds: bigint) {
	const demand = snapshot.demandAttoEth - holdingFees.accruedAttoEth
	const { annualFeeBps } = snapshot.economics
	if (annualFeeBps === 0n || seconds === 0n) return demand
	const annual = ceilDiv(demand * annualFeeBps * seconds, BPS_SECONDS_PER_YEAR)
	// The ledger carries less than one attoETH of fees between checkpoints.
	const observed = holdingFees.elapsedSeconds === 0n ? 0n : ceilDiv((holdingFees.accruedAttoEth + 1n) * seconds, holdingFees.elapsedSeconds)
	const fees = (annual > observed ? annual : observed) + 1n
	return demand > fees ? demand - fees : 0n
}

/**
 * Adjusts a requested fill to one that stays legal while holding fees accrue for `seconds`. Lower demand frees spare
 * commitment, so the cure removes more of the source and a partial sized from stored demand can strand it. Keeping
 * today's takeover reward is conservative: a growing reward only moves the remainder further below the liquidation price.
 * Larger partials that restore the source's conservative backing are legal too and must not shrink to that boundary.
 */
export function securityPoolLegalFill(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const stored = securityPoolCureOutcome(observation, position)
	const projected = securityPoolTakeoverSource({ ...observation.snapshot, demandAttoEth: demandAfterHoldingFees(observation, seconds) }, position)
	const boundary = projected.maximumPartialCommitment < stored.maximumPartialCommitment ? projected.maximumPartialCommitment : stored.maximumPartialCommitment
	return (requested: bigint) => {
		const allowed = securityPoolTakeoverTransfer(stored, requested)
		if (allowed === undefined) return boundary
		if (allowed === stored.maximumTakeoverCommitment || allowed <= boundary) return allowed
		// Fees can shrink the source, which lowers the largest partial that leaves it the minimum commitment.
		const largest = projected.commitment - projected.minimumCommitment
		const restoring = allowed < largest ? allowed : largest
		if (restoring <= stored.maximumPartialCommitment || restoring >= projected.maximumTakeoverCommitment) return boundary
		return [stored, projected].every(source => securityPoolTakeoverTransfer(source, restoring) === restoring) ? restoring : boundary
	}
}
