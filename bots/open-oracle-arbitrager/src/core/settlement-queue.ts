import type { Address } from '@zoltar/bot-shared/ethereum'
import { compareBigint } from '@zoltar/core-shared/math/bigint'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import type { Configuration } from '#config/configuration'
import { gamePolicyMismatch, settlesThroughFeed, type CoordinatorGamePolicy } from '#core/game-policy'
import { settlementDecision, settlementEconomics, settlementEligibilityMismatch, settlementTiming } from '#core/settlement-strategy'
import type { SettlementPlan } from '#execution/settlement-execution'
import type { ActiveReport } from '#monitoring/oracle-log-state'
import { decimalSignedEth, decimalWeth } from '#state/operator-state'
import { inFlightSettlementReportIds, type SettlementCandidateSnapshot, type SettlementRecord } from '#state/settlement-store'

export type SettlementQueueInput = {
	account: Address | undefined
	blockNumber: bigint
	blockTimestamp: bigint
	config: Pick<Configuration, 'execute' | 'openOracle' | 'settlement'>
	coordinatorPolicies: readonly CoordinatorGamePolicy[]
	/** False while position history or receipt recovery has failed; the budget is then incomplete and nothing may sign. */
	executionReady: boolean
	/** Gas already spent on the current UTC day by positions and settlements, and the configured daily ceiling. */
	dailyGas: { limitAttoWeth: bigint; spentAttoWeth: bigint }
	/** What each shared-feed report would pay a settler at this block, by report ID. */
	feedPaymentsAttoEth: ReadonlyMap<string, bigint>
	gasPrice: bigint
	/** The fee ceiling attempts are signed with; profitability and the daily budget are judged against it. */
	maxFeePerGas: bigint
	paused: boolean
	records: readonly SettlementRecord[]
	reports: Iterable<ActiveReport>
	signerReady: boolean
	tokenSymbol: (token: Address) => string | undefined
}

export type SettlementQueue = { plans: Map<string, SettlementPlan>; queue: SettlementCandidateSnapshot[] }

/** Approved, unsettled reports past their window that somebody else holds. */
export function settleableReports(input: Pick<SettlementQueueInput, 'account' | 'blockNumber' | 'blockTimestamp' | 'coordinatorPolicies' | 'reports'> & { config: Pick<Configuration, 'openOracle'> }) {
	return [...input.reports].filter(report => !report.settled && gamePolicyMismatch(report.latest, input.coordinatorPolicies, input.config.openOracle) === undefined && settlementEligibilityMismatch(report.latest.game, input.blockNumber, input.blockTimestamp, input.account) === undefined)
}

/** Pure candidate selection: every unsettled approved-coordinator report past its window, with the gate that keeps it waiting. */
export function settlementQueue(input: SettlementQueueInput): SettlementQueue {
	const queue: SettlementCandidateSnapshot[] = []
	const plans = new Map<string, SettlementPlan>()
	for (const report of settleableReports(input)) {
		const { game, helper } = report.latest
		const reportId = helper.reportId.toString()
		const throughFeed = settlesThroughFeed(report.latest, input.coordinatorPolicies)
		const target = throughFeed ? helper.creator : input.config.openOracle
		const rewardAttoEth = throughFeed ? (input.feedPaymentsAttoEth.get(reportId) ?? 0n) : game.settlerRewardAttoEth
		const inFlight = inFlightSettlementReportIds(input.records, input.blockNumber, target).has(reportId)
		const economics = settlementEconomics({ callbackGasLimit: game.callbackGasLimit, gasPrice: input.gasPrice, maxFeePerGas: input.maxFeePerGas, rewardAttoEth, settings: input.config.settlement, throughFeed })
		const withinDailyGasBudget = input.dailyGas.spentAttoWeth + economics.projectedGasCostAttoEth <= input.dailyGas.limitAttoWeth
		const decision = settlementDecision({ economics, enabled: input.config.settlement.enabled, execute: input.config.execute, executionReady: input.executionReady, inFlight, paused: input.paused, signerReady: input.signerReady, withinDailyGasBudget })
		const timing = settlementTiming(game, input.blockNumber, input.blockTimestamp)
		// Coordinator templates name WETH as token1; any other accepted token1 is allowlisted collateral.
		const wethCollateral = input.coordinatorPolicies.some(policy => sameAddress(policy.token1, game.token1))
		queue.push({
			callbackGasLimit: game.callbackGasLimit.toString(),
			...(wethCollateral ? {} : { collateralSymbol: input.tokenSymbol(game.token1) ?? 'collateral' }),
			coordinator: helper.creator,
			decision,
			elapsed: timing.elapsed.toString(),
			projectedGasCostEth: decimalWeth(economics.projectedGasCostAttoEth),
			projectedNetEth: decimalSignedEth(economics.netAttoEth),
			reportId,
			rewardEth: decimalWeth(rewardAttoEth),
			token: game.token2,
			tokenSymbol: input.tokenSymbol(game.token2) ?? 'token',
			windowUnit: timing.windowUnit,
		})
		if (decision === 'eligible') plans.set(reportId, { coordinator: helper.creator, gas: economics.gas, projectedGasCostAttoEth: economics.projectedGasCostAttoEth, report: report.latest, rewardAttoEth, target, token: game.token2, tokenSymbol: input.tokenSymbol(game.token2) ?? 'token' })
	}
	queue.sort((left, right) => compareBigint(BigInt(right.reportId), BigInt(left.reportId)))
	return { plans, queue }
}

/** Highest projected net first so one poll spends its single settlement slot on the best report. */
export function selectSettlementPlan(plans: ReadonlyMap<string, SettlementPlan>) {
	let best: SettlementPlan | undefined
	for (const plan of plans.values()) {
		if (best === undefined || plan.rewardAttoEth - plan.projectedGasCostAttoEth > best.rewardAttoEth - best.projectedGasCostAttoEth) best = plan
	}
	return best
}
