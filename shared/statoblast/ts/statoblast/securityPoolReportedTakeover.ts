import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import type { Hex } from '@zoltar/core-shared/evm/ethereum'
import { SECURITY_POOL_REPORT_INCLUSION_SECONDS, buildSecurityPoolPriceOperationsRequest, type SecurityPoolPriceSnapshot } from './securityPoolPrice.js'
import type { SecurityPoolReporterBudget } from './securityPoolTakeover.js'

const UNIT = 10n ** 18n
const BPS = 10_000n
const ORACLE_PERCENTAGE_PRECISION = 10_000_000n

/** The feed's dispatch overhead for one attached operation. */
const OPERATION_DISPATCH_GAS = 100_000n
/** Gas budget of a report with one takeover, for a funder without an uncollected share of leftover REP. The takeover gas
 * regression measures about 3.1M at 512 owners when the takeover also collects the source owner's share. */
export const SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS = 3_500_000n + OPERATION_DISPATCH_GAS
/** The same budget when the takeover must also collect the funder's own share. */
export const SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS = SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS + 1_000_000n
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
 * now: the report then starts its reward clock, so only the reporter fee is due. The report judges the position by its
 * collected REP. The takeover then first adds `leftoverAttoRep`, the owner's uncollected share of the branch's unsold REP.
 */
export function securityPoolReportedPosition<T extends { rep: bigint; commitment: bigint; maxHealthyPrice: bigint; liquidationStarted: bigint; leftoverAttoRep?: bigint }>(
	pool: { securityMultiplierBps: bigint; totalCommitmentRawCollateral: bigint },
	position: T,
	reported: { conservativePrice: bigint; liquidationPrice: bigint; demandRawCollateral: bigint; healthyCommitmentRawCollateral: bigint; settlementTimestamp: bigint; reporterBudget: SecurityPoolReporterBudget },
) {
	const { conservativePrice, liquidationPrice, demandRawCollateral, healthyCommitmentRawCollateral, settlementTimestamp, reporterBudget } = reported
	const total = pool.totalCommitmentRawCollateral
	const spare = total > demandRawCollateral ? total - demandRawCollateral : 0n
	// A new liquidation needs the lower price bound to breach. An open one continues until the upper bound recovers.
	const trigger = position.liquidationStarted === 0n ? liquidationPrice : conservativePrice
	const rep = position.rep + (position.leftoverAttoRep ?? 0n)
	const support = (pledged: bigint) => (((pledged * BPS) / pool.securityMultiplierBps) * UNIT) / conservativePrice
	const supported = support(rep)
	if (trigger <= position.maxHealthyPrice || position.commitment <= supported) return { ...position, rep, liquidationStarted: 0n, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, liquidationTerms: [0n, 0n, 0n] as const }
	const deficit = position.commitment - supported
	// A short position still backs what its REP supports, so collecting the share raises the pool's backing too.
	const healthy = healthyCommitmentRawCollateral + supported - support(position.rep)
	const allowance = healthy >= demandRawCollateral ? deficit : (deficit * spare) / (total - healthy)
	return { ...position, rep, liquidationStarted: settlementTimestamp, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, reporterBudget, liquidationTerms: [liquidationPrice, conservativePrice, allowance] as const }
}

/** Open a report that runs one encoded takeover when it settles, unless disputes move the price outside the tolerance. */
export function buildSecurityPoolPriceTakeoverRequest(snapshot: SecurityPoolPriceSnapshot, price: bigint, amountRawCollateral: bigint, uncertainty: bigint, takeover: Hex, batchGas: bigint) {
	const { observation } = snapshot
	if (observation === undefined) throw new Error('Prepare the branch price feed first.')
	return buildSecurityPoolPriceOperationsRequest(snapshot, price, amountRawCollateral, {
		gasLimit: batchGas,
		// Disputes can move the final price. Outside the dispute tolerance the decision is no longer the one evaluated here.
		minimumPrice: (price * (ORACLE_PERCENTAGE_PRECISION - uncertainty)) / ORACLE_PERCENTAGE_PRECISION,
		maximumPrice: ceilDiv(price * (ORACLE_PERCENTAGE_PRECISION + uncertainty), ORACLE_PERCENTAGE_PRECISION),
		deadline: snapshot.timestamp + SECURITY_POOL_REPORT_INCLUSION_SECONDS + observation.settlementSeconds + observation.validitySeconds,
		operations: [{ gasLimit: batchGas - OPERATION_DISPATCH_GAS, data: takeover }],
	})
}
