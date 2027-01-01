import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { encodeFunctionData, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { encodeTakeoverLeg, type SecurityPoolTakeoverLeg } from './securityPoolCapital.js'
import { SECURITY_POOL_REPORT_INCLUSION_SECONDS, buildSecurityPoolPriceRequest, quoteSecurityPoolPriceFunding, type SecurityPoolPriceSnapshot } from './securityPoolPrice.js'
import type { SecurityPoolReporterBudget } from './securityPoolTakeover.js'

const UNIT = 10n ** 18n
const BPS = 10_000n
const ORACLE_PERCENTAGE_PRECISION = 10_000_000n

const abi = parseAbi([
	'function requestSecurityPoolPriceWithTakeovers(uint256 price,uint256 amountRawCollateral,uint256 bounty,uint256 inclusionDeadline,(uint48 deadline,uint256 minimumPrice,uint256 maximumPrice,(uint96 positionId,uint32 gasLimit,(uint256 commitment,uint256 minimumReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch) bounds) request)[] takeovers) attached) payable returns (uint256)',
])
/** Callback gas the feed adds to each attached takeover's own limit. */
const TAKEOVER_DISPATCH_GAS = 100_000n
/** Callback gas that an attached takeover adds to a report. The takeover gas regression measures it at 512 owners. */
export const SECURITY_POOL_REPORT_TAKEOVER_CALLBACK_GAS = 3_500_000n + TAKEOVER_DISPATCH_GAS
// Holding fees keep lowering the reward while the report waits. The default floor allows a little of that.
export const SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS = 100n

/** Smallest reward to sign for a takeover quoted at `reward` before its report settles. */
export function securityPoolReportedRewardFloor(reward: bigint) {
	return (reward * (BPS - SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS)) / BPS
}

/** Smallest reward to sign by default for a direct takeover. Without this margin, the owner could cancel each
 * attempt by depositing a trace of REP first. A positive quote keeps a positive floor. */
export function securityPoolTakeoverRewardFloor(reward: bigint) {
	const floor = securityPoolReportedRewardFloor(reward)
	return floor === 0n && reward > 0n ? 1n : floor
}

/** Price bounds the ledger will use when it accepts this report. The feed derives the price from the rounded token amounts. */
export function securityPoolReportedPrices(funding: { amountRawCollateral: bigint; rep: bigint }, uncertainty: bigint) {
	const price = (funding.rep * UNIT) / funding.amountRawCollateral
	return {
		price,
		conservativePrice: ceilDiv(price * ORACLE_PERCENTAGE_PRECISION, ORACLE_PERCENTAGE_PRECISION - uncertainty),
		liquidationPrice: (price * ORACLE_PERCENTAGE_PRECISION) / (ORACLE_PERCENTAGE_PRECISION + uncertainty),
	}
}

/**
 * Apply an accepted report to one position. Valid for a position that is not liquidating, or whose pool covers demand
 * now: the report then starts its reward clock, so only the reporter fee is due.
 */
export function securityPoolReportedPosition<T extends { rep: bigint; commitment: bigint; maxHealthyPrice: bigint; liquidationStarted: bigint }>(
	pool: { securityMultiplierBps: bigint; totalCommitmentRawCollateral: bigint },
	position: T,
	reported: { conservativePrice: bigint; liquidationPrice: bigint; demandRawCollateral: bigint; healthyCommitmentRawCollateral: bigint; settlementTimestamp: bigint; reporterBudget: SecurityPoolReporterBudget },
) {
	const { conservativePrice, liquidationPrice, demandRawCollateral, healthyCommitmentRawCollateral, settlementTimestamp, reporterBudget } = reported
	const total = pool.totalCommitmentRawCollateral
	const spare = total > demandRawCollateral ? total - demandRawCollateral : 0n
	// A new liquidation needs the lower price bound to breach. An open one continues until the upper bound recovers.
	const trigger = position.liquidationStarted === 0n ? liquidationPrice : conservativePrice
	const supported = (((position.rep * BPS) / pool.securityMultiplierBps) * UNIT) / conservativePrice
	if (trigger <= position.maxHealthyPrice || position.commitment <= supported) return { ...position, liquidationStarted: 0n, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, liquidationTerms: [0n, 0n, 0n] as const }
	const deficit = position.commitment - supported
	const allowance = healthyCommitmentRawCollateral >= demandRawCollateral ? deficit : (deficit * spare) / (total - healthyCommitmentRawCollateral)
	return { ...position, liquidationStarted: settlementTimestamp, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, reporterBudget, liquidationTerms: [liquidationPrice, conservativePrice, allowance] as const }
}

/** Open a report that runs one takeover when it settles, unless disputes move the price outside the tolerance. */
export function buildSecurityPoolPriceTakeoverRequest(snapshot: SecurityPoolPriceSnapshot, price: bigint, amountRawCollateral: bigint, uncertainty: bigint, takeover: SecurityPoolTakeoverLeg) {
	const { observation } = snapshot
	if (observation === undefined) throw new Error('Prepare the branch price feed first.')
	const request = buildSecurityPoolPriceRequest(snapshot, price, amountRawCollateral)
	const funding = quoteSecurityPoolPriceFunding(snapshot, price, amountRawCollateral, SECURITY_POOL_REPORT_TAKEOVER_CALLBACK_GAS)
	if (snapshot.ethBalanceAttoEth < funding.bounty) throw new Error('Insufficient ETH for the settlement bounty.')
	const [positionId, terms] = encodeTakeoverLeg(takeover)
	const attached = [
		snapshot.timestamp + SECURITY_POOL_REPORT_INCLUSION_SECONDS + observation.settlementSeconds + observation.validitySeconds,
		// Disputes can move the final price. Outside the dispute tolerance the decision is no longer the one evaluated here.
		(funding.price * (ORACLE_PERCENTAGE_PRECISION - uncertainty)) / ORACLE_PERCENTAGE_PRECISION,
		ceilDiv(funding.price * (ORACLE_PERCENTAGE_PRECISION + uncertainty), ORACLE_PERCENTAGE_PRECISION),
		[[positionId, SECURITY_POOL_REPORT_TAKEOVER_CALLBACK_GAS - TAKEOVER_DISPATCH_GAS, terms]],
	] as const
	const args = [funding.price, funding.amountRawCollateral, funding.bounty, snapshot.timestamp + SECURITY_POOL_REPORT_INCLUSION_SECONDS, attached] as const
	return { ...request, value: funding.bounty, data: encodeFunctionData({ abi, functionName: 'requestSecurityPoolPriceWithTakeovers', args }) }
}
