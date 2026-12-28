import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'

const BPS_SECONDS_PER_YEAR = 10_000n * 31_536_000n

/** Quote the full unpaid cut before scaling it to the funded fill. */
export function securityPoolUnbackedRemovalOutcome(observation: SecurityPoolObservation, position: SecurityPoolPosition) {
	return securityPoolTakeoverSource(observation.snapshot, position, observation.snapshot.owner)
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

// Checkpoint fees reduce pool demand, so the position's fraction of spare
// must be recomputed at the projected demand before pricing its reward.
function afterFees(snapshot: SecurityPoolObservation['snapshot'], position: SecurityPoolPosition, demand: bigint): SecurityPoolPosition {
	const terms = position.liquidationTerms
	if (terms === undefined || terms[0] === 0n || demand === snapshot.demandRawCollateral) return position
	const [trigger, price, allowance] = terms
	const supported = (((position.rep * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / price
	if (supported >= position.commitment) return position
	const deficit = position.commitment - supported
	const total = snapshot.totalCommitmentRawCollateral
	const backed = snapshot.healthyCommitmentRawCollateral
	const share = backed >= demand ? deficit : (deficit * (total - demand)) / (total - backed)
	return { ...position, liquidationTerms: [trigger, price, share > allowance ? share : allowance] }
}

/**
 * Holding fees lower demand while a transaction is pending. A larger cut shrinks the
 * live shortfall that limits the reward. Use the projected allowance at
 * the current timestamp to bound the reward from below, even for complete fills.
 * A partial also needs to fit the smaller commitment and survive the drop in its
 * reward share when a full repair starts requiring the entire source.
 */
export function securityPoolStableFill(observation: SecurityPoolObservation, position: SecurityPoolPosition, seconds: bigint) {
	const { snapshot } = observation
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const stored = securityPoolUnbackedRemovalOutcome(observation, position)
	const projectedSnapshot = { ...snapshot, demandRawCollateral: demandAfterHoldingFees(observation, seconds) }
	const projectedPosition = afterFees(snapshot, position, projectedSnapshot.demandRawCollateral)
	const projected = securityPoolTakeoverSource(projectedSnapshot, projectedPosition, projectedSnapshot.owner)
	const largestRemainder = projected.commitment > minimum ? projected.commitment - minimum : 0n
	const largestPartial = largestRemainder < projected.maximumTakeoverCommitment ? largestRemainder : projected.maximumTakeoverCommitment
	const crossing = wholeCommitmentRepairDelay(snapshot, position, seconds)
	const afterCrossing = crossing === undefined ? stored : securityPoolSourceAfter(snapshot, position, crossing)
	const crossingFloor = crossing === undefined ? stored.maximumTakeoverReward : securityPoolSourceAfter(projectedSnapshot, projectedPosition, crossing).maximumTakeoverReward
	const latest = securityPoolSourceAfter(snapshot, position, seconds)
	const richest = [projected, securityPoolSourceAfter(projectedSnapshot, projectedPosition, seconds)]
	if (crossing !== undefined && crossing > 0n) richest.push(securityPoolSourceAfter(projectedSnapshot, projectedPosition, crossing - 1n))
	return (requested: bigint) => {
		const current = securityPoolTakeoverFill(stored, requested, minimum)
		// A fee-only projection must not justify funding a transfer that cannot
		// run after checkpointing or a complete repair that changes the signed queue state.
		if (projected.healthy || projected.minimumBlocked || (current.commitment === stored.maximumTakeoverCommitment && projected.queued !== current.queued)) return { ...securityPoolTakeoverFill(stored, 0n, minimum), highestTakeoverReward: 0n }
		if (current.commitment === stored.maximumTakeoverCommitment) return { ...current, takeoverReward: projected.maximumTakeoverReward < current.takeoverReward ? projected.maximumTakeoverReward : current.takeoverReward, highestTakeoverReward: current.takeoverReward }
		const partial = current.commitment <= largestPartial ? current : securityPoolTakeoverFill(stored, largestPartial, minimum)
		// Fees grow the cut while vesting grows the full repair. Check both
		// extremes before signing the queue state for a fixed-size partial.
		if (position.targetCommitment !== 0n && [projected, latest].some(source => securityPoolTakeoverFill(source, partial.commitment, minimum).queued !== partial.queued)) return { ...securityPoolTakeoverFill(stored, 0n, minimum), highestTakeoverReward: 0n }
		const rewardFrom = (source: typeof stored) => securityPoolTakeoverFill(source, partial.commitment, minimum).takeoverReward
		const later = rewardFrom({ ...afterCrossing, maximumPayout: crossingFloor, maximumReporterFee: 0n })
		const floor = rewardFrom({ ...stored, maximumPayout: projected.maximumTakeoverReward, maximumReporterFee: 0n })
		return {
			...partial,
			takeoverReward: later < floor ? later : floor,
			highestTakeoverReward: richest.map(rewardFrom).reduce((highest, reward) => (reward > highest ? reward : highest), partial.takeoverReward),
		}
	}
}

/** The source once its takeover reward has vested for another `seconds`. */
export function securityPoolSourceAfter(snapshot: SecurityPoolObservation['snapshot'], position: SecurityPoolPosition, seconds: bigint) {
	return securityPoolTakeoverSource(snapshot, { ...position, liquidationElapsed: securityPoolLiquidationElapsed(snapshot, position) + seconds }, snapshot.owner)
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
