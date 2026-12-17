import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'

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

/**
 * Caps a requested partial so the ledger still fills it in full after `seconds` of holding fees. Lower demand frees
 * spare commitment, so the ledger first removes more of the source, which shrinks both the full repair and the largest
 * partial that leaves the source its minimum commitment. A full repair needs no cap: the ledger sizes it at inclusion.
 * This reserves the size only. A partial's reward share still drops if vesting turns the full repair into the whole
 * commitment before inclusion, and the signed minimum reward then rejects the takeover.
 */
export function securityPoolStableFill(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const { snapshot } = observation
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const stored = securityPoolUnbackedRemovalOutcome(observation, position)
	const projected = securityPoolTakeoverSource({ ...snapshot, demandRawCollateral: demandAfterHoldingFees(observation, seconds) }, position)
	const largestRemainder = projected.commitment > minimum ? projected.commitment - minimum : 0n
	const largestPartial = largestRemainder < projected.maximumTakeoverCommitment ? largestRemainder : projected.maximumTakeoverCommitment
	return (requested: bigint) => {
		const { commitment } = securityPoolTakeoverFill(stored, requested, minimum)
		return commitment === stored.maximumTakeoverCommitment || commitment <= largestPartial ? commitment : largestPartial
	}
}
