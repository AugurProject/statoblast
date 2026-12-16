import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'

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
 * Largest partial that stays legal while holding fees accrue for `seconds`. Lower demand frees spare commitment,
 * so the cure removes more of the source and a partial sized from stored demand can strand it. Keeping today's
 * takeover reward is conservative: a growing reward only moves the remainder further below the liquidation price.
 */
export function securityPoolMaximumPartial(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const stored = securityPoolCureOutcome(observation, position).maximumPartialCommitment
	const projected = securityPoolTakeoverSource({ ...observation.snapshot, demandAttoEth: demandAfterHoldingFees(observation, seconds) }, position).maximumPartialCommitment
	return projected < stored ? projected : stored
}
