import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'

const BPS_SECONDS_PER_YEAR = 10_000n * 31_536_000n

/** Match the authenticated index's unpaid removal of unbacked commitment that starts every takeover. */
export function securityPoolUnbackedRemovalOutcome(observation: SecurityPoolObservation, position: SecurityPoolPosition) {
	return securityPoolTakeoverSource(observation.snapshot, position)
}

/** Seconds the target's takeover reward has vested at the snapshot. */
function securityPoolLiquidationElapsed(snapshot: SecurityPoolObservation['snapshot'], position: SecurityPoolPosition) {
	return position.liquidationElapsed ?? (snapshot.timestamp > position.liquidationStarted ? snapshot.timestamp - position.liquidationStarted : 0n)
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
 * Quotes a fill the ledger still accepts after `seconds`. A full repair is quoted as it stands: the ledger sizes it at
 * inclusion and its reward only grows. A partial is held to the size and reward that survive the whole window.
 *
 * Size: holding fees lower demand and free spare commitment, so the ledger first removes more of the source. That shrinks
 * both the full repair and the largest partial that leaves the source its minimum commitment.
 *
 * Reward: a partial's share grows as the reward vests, except when vesting leaves the source too little backing for its
 * minimum commitment. The full repair then becomes the whole commitment and the share drops once. A larger free cut can also shrink the first-hour
 * budget. Bound its effect with the smallest projected reward against the larger stored repair. The highest share,
 * which limits the receiver's principal, comes now, right before the drop or at the end of the window.
 */
export function securityPoolStableFill(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const { snapshot } = observation
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const stored = securityPoolUnbackedRemovalOutcome(observation, position)
	const projectedSnapshot = { ...snapshot, demandRawCollateral: demandAfterHoldingFees(observation, seconds) }
	const projected = securityPoolTakeoverSource(projectedSnapshot, position)
	const largestRemainder = projected.commitment > minimum ? projected.commitment - minimum : 0n
	const largestPartial = largestRemainder < projected.maximumTakeoverCommitment ? largestRemainder : projected.maximumTakeoverCommitment
	const crossing = wholeCommitmentRepairDelay(snapshot, position, seconds)
	const afterCrossing = crossing === undefined ? stored : securityPoolSourceAfter(snapshot, position, crossing)
	const richest = [projected, securityPoolSourceAfter(projectedSnapshot, position, seconds)]
	if (crossing !== undefined && crossing > 0n) richest.push(securityPoolSourceAfter(projectedSnapshot, position, crossing - 1n))
	return (requested: bigint) => {
		const current = securityPoolTakeoverFill(stored, requested, minimum)
		if (current.commitment === stored.maximumTakeoverCommitment) return { ...current, highestTakeoverReward: current.takeoverReward }
		const partial = current.commitment <= largestPartial ? current : securityPoolTakeoverFill(stored, largestPartial, minimum)
		const rewardFrom = (source: typeof stored) => securityPoolTakeoverFill(source, partial.commitment, minimum).takeoverReward
		const later = rewardFrom(afterCrossing)
		const floor = rewardFrom({ ...stored, maximumTakeoverReward: projected.maximumTakeoverReward })
		return {
			commitment: partial.commitment,
			takeoverReward: later < floor ? later : floor,
			highestTakeoverReward: richest.map(rewardFrom).reduce((highest, reward) => (reward > highest ? reward : highest), partial.takeoverReward),
		}
	}
}

/** The source once its takeover reward has vested for another `seconds`. */
export function securityPoolSourceAfter(snapshot: SecurityPoolObservation['snapshot'], position: SecurityPoolPosition, seconds: bigint) {
	return securityPoolTakeoverSource(snapshot, { ...position, liquidationElapsed: securityPoolLiquidationElapsed(snapshot, position) + seconds })
}

/** Seconds, at most `limit`, until the source's full repair becomes its whole commitment. */
export function wholeCommitmentRepairDelay(snapshot: SecurityPoolObservation['snapshot'], position: SecurityPoolPosition, limit: bigint) {
	const isWholeAfter = (seconds: bigint) => {
		const source = securityPoolSourceAfter(snapshot, position, seconds)
		return source.maximumTakeoverCommitment === source.commitment
	}
	if (!isWholeAfter(limit)) return undefined
	// Vesting only lowers the source's backing, so once the full repair is the whole commitment it stays so.
	let low = 0n
	let high = limit
	while (low < high) {
		const middle = (low + high) / 2n
		if (isWholeAfter(middle)) high = middle
		else low = middle + 1n
	}
	return low
}
