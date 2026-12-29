import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { securityPoolReportedPosition, securityPoolReportedRewardFloor, securityPoolReporterBudgetAttoRep } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { fullyFundedTakeoverPlan, securityPoolTakeoverPlan, type SecurityPoolTakeover } from './security-pool-strategy.ts'

const UNIT = 10n ** 18n
const BPS = 10_000n

/**
 * At most one report per pool in this period, because a report whose takeover fails still costs its gas and settlement. A deposit
 * made for a report also waits this long for a viable report, so changing fees cannot cause repeated deposits.
 */
export const REPORT_INTERVAL_SECONDS = 86_400n

/** Gas to settle a report through its feed: the callback, the gas each relay call keeps back, and the fixed work around it. */
export function reportSettlementGas(callbackGas: bigint) {
	const settle = callbackGas + callbackGas / 63n + 350_000n
	return settle + settle / 63n + 60_000n
}

/** The pool as the ledger will see it when the report is accepted at the price it proposes. */
export type ReportedPoolState = {
	price: bigint
	conservativePrice: bigint
	liquidationPrice: bigint
	/** Active demand at settlement, after holding fees and claims that are final by then. */
	demandRawCollateral: bigint
	healthyCommitmentRawCollateral: bigint
	/** Minimum report collateral, which caps the reporter fee. */
	minimumReportRawCollateral: bigint
	settlementTimestamp: bigint
	validUntil: bigint
}

/**
 * WETH and REP locked in the report, and the ETH bounty deposited with it. The bot aims to settle its own report in
 * the first eligible block, and the feed refunds what it does not pay out, so the bounty costs about one settlement.
 */
export type ReportFunding = { rawCollateral: bigint; attoRep: bigint; bountyAttoEth: bigint; settlementCostAttoEth: bigint; missingApprovals: bigint }

export type SecurityPoolReportPlan = { position: SecurityPoolPosition; takeover: SecurityPoolTakeover; signedMinimumReward: bigint; netRewardAttoEth: bigint }

/**
 * Positions whose liquidation this report would start. A target already liquidating during a shortage needs no report:
 * the ordinary takeover path can take it at the last accepted price. Unclaimed auction bids are left to that path too.
 * A position that only an uncollected REP share backs is already liquidating in the index, so the report would not be
 * a valid start for it until someone collects that share.
 */
export function reportCandidates({ snapshot, positions }: SecurityPoolObservation, price: bigint) {
	const covered = snapshot.healthyCommitmentRawCollateral >= snapshot.demandRawCollateral
	return positions.filter(position => position.auctionTarget === undefined && position.backedByUncollectedRep !== true && position.owner !== snapshot.owner && position.commitment > 0n && price > position.maxHealthyPrice && (position.liquidationStarted === 0n || covered))
}

/** The pool's backing at `price` once a takeover has collected the target's uncollected REP share, which the index leaves out. */
function healthyAfterCollection(healthy: bigint, { rep, commitment, uncollectedAttoRep = 0n }: Pick<SecurityPoolPosition, 'rep' | 'commitment' | 'uncollectedAttoRep'>, multiplierBps: bigint, price: bigint) {
	const backed = (pledged: bigint) => {
		const support = (((pledged * BPS) / multiplierBps) * UNIT) / price
		return support < commitment ? support : commitment
	}
	return healthy + backed(rep) - backed(rep - uncollectedAttoRep)
}

/** @internal Apply an accepted report to the observation, so the ordinary takeover planner can price a target at that moment. */
export function projectReportedPool(observation: SecurityPoolObservation, reported: ReportedPoolState): SecurityPoolObservation {
	const { snapshot } = observation
	const { conservativePrice, liquidationPrice, demandRawCollateral, healthyCommitmentRawCollateral, settlementTimestamp } = reported
	// This wallet funds the report, so it also earns the reporter fee from every position whose clock the report starts.
	const reporterBudget = { reporter: snapshot.owner, attoRep: securityPoolReporterBudgetAttoRep(reported.minimumReportRawCollateral, reported.price) }
	const project = <T extends { rep: bigint; commitment: bigint; maxHealthyPrice: bigint; liquidationStarted: bigint }>(position: T, healthy = healthyCommitmentRawCollateral) => securityPoolReportedPosition(snapshot, position, { ...reported, healthyCommitmentRawCollateral: healthy, reporterBudget })
	return {
		...observation,
		acceptedPriceEpoch: observation.acceptedPriceEpoch + 1n,
		// The projected demand already includes fees. Future fee income cannot justify opening a report.
		holdingFees: { accruedRawCollateral: 0n, elapsedSeconds: 0n },
		positions: observation.positions.map(position => {
			const poolHealthyRawCollateral = healthyAfterCollection(healthyCommitmentRawCollateral, position, snapshot.securityMultiplierBps, conservativePrice)
			return { ...project(position, poolHealthyRawCollateral), poolHealthyRawCollateral }
		}),
		snapshot: {
			...snapshot,
			timestamp: settlementTimestamp,
			acceptedPrice: reported.price,
			conservativePrice,
			liquidationPrice,
			priceValid: true,
			priceValidUntil: reported.validUntil,
			demandRawCollateral,
			healthyCommitmentRawCollateral,
			positions: snapshot.positions.map(position => project(position)),
		},
	}
}

/**
 * Choose the target whose reporter fee best covers opening the report. The wallet must hold the whole bounty, but only the
 * settlement cost counts as spent. The report's own stake counts toward the same exposure and wallet limits as principal.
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
	// The planner deducts gas for the takeover itself. A report must also pay for its settlement and missing approvals.
	const reportCost = funding.settlementCostAttoEth + funding.missingApprovals * settings.strategy.maximumGasCostAttoEth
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
		if (best === undefined || netRewardAttoEth > best.netRewardAttoEth) best = { position, takeover, netRewardAttoEth, signedMinimumReward: securityPoolReportedRewardFloor(takeover.minimumTakeoverReward) }
	}
	return best === undefined ? { reason } : { plan: best }
}
