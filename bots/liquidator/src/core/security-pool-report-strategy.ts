import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { fullyFundedTakeoverPlan, securityPoolTakeoverPlan, type SecurityPoolTakeover } from './security-pool-strategy.ts'

const UNIT = 10n ** 18n
const BPS = 10_000n

/** Gas for one attached takeover. The takeover gas regression measures about 3.2M at 512 owners. */
const REPORT_TAKEOVER_GAS = 3_500_000n
/** The feed charges 100,000 gas of dispatch overhead for each attached operation. */
export const REPORT_OPERATIONS_GAS = REPORT_TAKEOVER_GAS + 100_000n
/**
 * At most one report per pool in this period, because a report whose takeover fails still costs its bounty. A deposit
 * made for a report also waits this long for a viable report, so changing fees cannot cause repeated deposits.
 */
export const REPORT_INTERVAL_SECONDS = 86_400n
// Holding fees keep lowering the reward while the report waits. The signed floor allows a little of that.
const REPORT_REWARD_TOLERANCE_BPS = 100n

/** The pool as the ledger will see it when the report is accepted at the price it proposes. */
export type ReportedPoolState = {
	price: bigint
	conservativePrice: bigint
	liquidationPrice: bigint
	/** Active demand at settlement, after holding fees and claims that are final by then. */
	demandRawCollateral: bigint
	healthyCommitmentRawCollateral: bigint
	settlementTimestamp: bigint
	validUntil: bigint
}

/** WETH and REP locked in the report, and the ETH paid to whoever settles it. */
export type ReportFunding = { rawCollateral: bigint; attoRep: bigint; bountyAttoEth: bigint; missingApprovals: bigint }

export type SecurityPoolReportPlan = { position: SecurityPoolPosition; takeover: SecurityPoolTakeover; signedMinimumReward: bigint; netRewardAttoEth: bigint }

/**
 * Positions whose liquidation this report would start. A target already liquidating during a shortage needs no report:
 * the ordinary takeover path can take it at the last accepted price. Unclaimed auction bids are left to that path too.
 */
export function reportCandidates({ snapshot, positions }: SecurityPoolObservation, price: bigint) {
	const covered = snapshot.healthyCommitmentRawCollateral >= snapshot.demandRawCollateral
	return positions.filter(position => position.auctionTarget === undefined && position.owner !== snapshot.owner && position.commitment > 0n && price > position.maxHealthyPrice && (position.liquidationStarted === 0n || covered))
}

/** @internal Apply an accepted report to the observation, so the ordinary takeover planner can price a target at that moment. */
export function projectReportedPool(observation: SecurityPoolObservation, reported: ReportedPoolState): SecurityPoolObservation {
	const { snapshot } = observation
	const { conservativePrice, liquidationPrice, demandRawCollateral, healthyCommitmentRawCollateral, settlementTimestamp } = reported
	const total = snapshot.totalCommitmentRawCollateral
	const spare = total > demandRawCollateral ? total - demandRawCollateral : 0n
	const project = <T extends { rep: bigint; commitment: bigint; maxHealthyPrice: bigint; liquidationStarted: bigint }>(position: T) => {
		// A new liquidation needs the lower price bound to breach. An open one continues until the upper bound recovers.
		const trigger = position.liquidationStarted === 0n ? liquidationPrice : conservativePrice
		if (position.commitment === 0n || trigger <= position.maxHealthyPrice) return { ...position, liquidationStarted: 0n, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, liquidationTerms: [0n, 0n, 0n] as const }
		const supported = (((position.rep * BPS) / snapshot.securityMultiplierBps) * UNIT) / conservativePrice
		const deficit = position.commitment > supported ? position.commitment - supported : 0n
		const allowance = healthyCommitmentRawCollateral >= demandRawCollateral ? deficit : (deficit * spare) / (total - healthyCommitmentRawCollateral)
		// The report starts the reward clock of every candidate, so nothing has vested beyond the starting share.
		return { ...position, liquidationStarted: settlementTimestamp, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n, liquidationTerms: [liquidationPrice, conservativePrice, allowance] as const }
	}
	return {
		...observation,
		acceptedPriceEpoch: observation.acceptedPriceEpoch + 1n,
		// The projected demand already includes fees. Future fee income cannot justify opening a report.
		holdingFees: { accruedRawCollateral: 0n, elapsedSeconds: 0n },
		positions: observation.positions.map(project),
		snapshot: {
			...snapshot,
			timestamp: settlementTimestamp,
			acceptedPrice: reported.price,
			conservativePrice,
			liquidationPrice,
			ownerConservativePrice: conservativePrice,
			priceValid: true,
			priceValidUntil: reported.validUntil,
			demandRawCollateral,
			healthyCommitmentRawCollateral,
			positions: snapshot.positions.map(project),
		},
	}
}

/**
 * Choose the target whose starting reward best covers opening the report. The settlement bounty counts as spent, because
 * anyone can settle and collect it. The report's own stake counts toward the same exposure and wallet limits as principal.
 */
export function securityPoolReportPlan(observation: SecurityPoolObservation, reported: ReportedPoolState, funding: ReportFunding, settings: OperatorSettings, totalPrincipal: bigint | undefined, ledgerAllowance: bigint): { reason: string; plan?: undefined } | { plan: SecurityPoolReportPlan } {
	const policy = settings.securityPoolPolicy
	if (observation.walletRep < funding.attoRep + settings.strategy.walletAttoRepReserve) return { reason: 'Wallet REP does not cover the report and its reserve' }
	if (observation.walletAttoEth < funding.bountyAttoEth) return { reason: 'Wallet ETH does not cover the settlement bounty' }
	const stake = funding.attoRep + (funding.rawCollateral * reported.price) / UNIT
	const projected = projectReportedPool(observation, reported)
	const pool: SecurityPoolObservation = {
		...projected,
		managedPrincipalAttoRep: (observation.managedPrincipalAttoRep ?? observation.snapshot.ownerPrincipalAttoRep) + stake,
		walletRep: observation.walletRep - funding.attoRep,
		walletAttoEth: observation.walletAttoEth - funding.bountyAttoEth,
	}
	const candidates = new Set(reportCandidates(observation, reported.price).map(position => position.id))
	// The planner deducts gas for the takeover itself. A report must also pay its bounty and missing approvals.
	const reportCost = funding.bountyAttoEth + funding.missingApprovals * settings.strategy.maximumGasCostAttoEth
	const reportSettings = { ...settings, securityPoolPolicy: { ...policy, minimumNetRewardAttoEth: policy.minimumNetRewardAttoEth + reportCost } }
	const total = totalPrincipal === undefined ? undefined : totalPrincipal + stake
	// Funding the full repair takes up to two more transactions, so it must beat a smaller prefunded one by their cost.
	const fundingCost = 2n * settings.strategy.maximumGasCostAttoEth
	let best: SecurityPoolReportPlan | undefined
	let reason = 'The report would not start a liquidation'
	for (const position of pool.positions) {
		if (!candidates.has(position.id) || position.liquidationStarted === 0n) continue
		const result = securityPoolTakeoverPlan(pool, position, reportSettings, total, true, undefined, ledgerAllowance)
		const full = fullyFundedTakeoverPlan(pool, position, reportSettings, total, ledgerAllowance)
		const takeover = full.plan !== undefined && (result.plan === undefined || full.plan.netRewardAttoEth > result.plan.netRewardAttoEth + fundingCost) ? full.plan : result.plan
		if (takeover === undefined) {
			;({ reason } = full)
			continue
		}
		if (takeover.minimumTakeoverReward === 0n) continue
		const netRewardAttoEth = takeover.netRewardAttoEth - reportCost
		if (best === undefined || netRewardAttoEth > best.netRewardAttoEth) best = { position, takeover, netRewardAttoEth, signedMinimumReward: (takeover.minimumTakeoverReward * (BPS - REPORT_REWARD_TOLERANCE_BPS)) / BPS }
	}
	return best === undefined ? { reason } : { plan: best }
}
