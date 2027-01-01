import { bigintToSafeNumber, formatEther, formatUnits, type Address } from '@zoltar/bot-shared/ethereum'
import { OPEN_ORACLE_FLAG_TIME_TYPE, type OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import type { Configuration } from '#config/configuration'
import { opportunityDecision } from '#execution/execution-orchestration'
import { gamePolicyMismatch, type CoordinatorGamePolicy } from '#core/game-policy'
import { decimalSignedEth } from '#state/operator-state'
import { MAXIMUM_INFORMATION_LENGTH } from '#state/public-operation-value'
import { boundedErrorText } from '@zoltar/bot-shared/infrastructure/bounded-error-text'
import type { EvaluatedOpportunitySnapshot } from '#state/opportunity-snapshot'
import { formatTokenAmount } from '#monitoring/market-monitor'
import type { MarketConsensusObservation } from '@zoltar/bot-shared/monitoring/market-consensus'
import { independentSettlementMismatch, positionRiskLimitMismatch, projectedLifecycleGasReserveAttoWeth } from '#core/safety-controls'
import { calculateNextAmount1, deriveTokenToSwap, executableDexPriceRepPerEth, executorFunding, hedgeReferenceToken1, hedgeWethLimitAttoEth, isSelfReport, meetsProfitThreshold, spotTwapDeviationWithinLimit, type ArbitrageQuote } from '#core/strategy'
import { allowlistedCollateral, unlistedCollateralReason } from '#core/collateral-valuation'
import { resolveCollateralValuation } from '#monitoring/collateral-valuation'
import { venueLabel, type Venue } from '#core/venue-strategy'
import type { PositionRecord } from '#state/position-store'
import { dateFromBlockTimestamp } from '#execution/recovery-support'
import type { Pool, RawBalances, ReportInspection, SkippedReport, WriteClient } from '#core/operator-types'
import type { BatchReader } from '#core/batch-read'
import { replacementWithinTwap } from './replacement-reference.ts'
import { disputeCapitalAtRisk, evaluate, type EvaluationConfiguration } from '#monitoring/opportunity-evaluation'
import { STANDARD_UNISWAP_FEES } from '#core/uniswap-v4'

const FEES = STANDARD_UNISWAP_FEES

type PoolEvaluation = Awaited<ReturnType<typeof evaluate>>

export type ReportInspectionConfiguration = EvaluationConfiguration & { operatorSettings?: { runtime: { allowIndependentSettlement?: boolean } } } & Pick<
		Configuration,
		'collateralTokens' | 'execute' | 'maxSpotTwapTicks' | 'twapSeconds' | 'minimumProfitAttoWeth' | 'minimumProfitBps' | 'minimumRemainingBlocks' | 'minimumRemainingSeconds' | 'openOracle'
	>

export async function inspectReport(
	client: BatchReader,
	wallet: Pick<WriteClient, 'account'> | undefined,
	config: ReportInspectionConfiguration,
	report: OpenOracleStatePreimage,
	pools: readonly Pool[],
	blockNumber: bigint,
	blockHash: `0x${string}`,
	blockTimestamp: bigint,
	gasPrice: bigint,
	balances: RawBalances | undefined,
	tokenMetadata: { decimals: number; symbol: string },
	executionTokenIsAllowed: boolean,
	executionReady: boolean,
	paused: boolean,
	coordinatorPolicies: readonly CoordinatorGamePolicy[],
	recordDecision: (message: string, reason: string, details?: string | undefined, level?: 'info' | 'warning') => void,
	/** Metadata of a non-WETH report collateral; WETH needs none. */
	collateralMetadata?: { decimals: number; symbol: string } | undefined,
	hasTrackedReport = false,
	/** Open positions, so the sale can be sized to the capital the risk limits still allow. The caller applies the final gate. */
	positions: readonly PositionRecord[] = [],
): Promise<ReportInspection | undefined> {
	if (isSelfReport(wallet?.account.address, report.game.currentReporter) && !hasTrackedReport) recordDecision('Wallet attributed to an untracked report', 'Reporter attribution is permissionless; correction remains enabled', undefined, 'warning')
	const game = report.game
	const reportId = report.helper.reportId.toString()
	const timeType = (game.flags & OPEN_ORACLE_FLAG_TIME_TYPE) !== 0n
	const windowUnit = timeType ? 'seconds' : 'blocks'
	const currentTime = timeType ? blockTimestamp : blockNumber
	const settlementDeadline = game.reportTimestamp + game.settlementTime
	// A report past its settlement deadline, off its coordinator template, or collateralized by a token the operator did not allowlist is never an opportunity, so it stays log-only.
	if (currentTime >= settlementDeadline) {
		recordDecision('Skipped report', 'Report is outside its dispute window')
		return
	}
	const policyMismatch = gamePolicyMismatch(report, coordinatorPolicies, config.openOracle)
	if (policyMismatch !== undefined) {
		recordDecision('Skipped report', policyMismatch)
		return
	}
	const wethCollateral = game.token1.toLowerCase() === config.network.weth.toLowerCase()
	if (!wethCollateral && allowlistedCollateral(config.collateralTokens, game.token1) === undefined) {
		recordDecision('Skipped report', unlistedCollateralReason(game.token1))
		return
	}
	const collateral = wethCollateral ? { decimals: 18, symbol: 'WETH' } : collateralMetadata
	const timeRemaining = settlementDeadline - currentTime
	// Every later skip is a live report on supported collateral; it stays visible in the scan with its reason instead of surviving only in the operation log.
	const skipped = (unboundedReason: string, unboundedDetails?: string | undefined): SkippedReport => {
		// Failed quotes and valuations put the error text of an RPC endpoint here.
		const reason = boundedErrorText(unboundedReason, MAXIMUM_INFORMATION_LENGTH)
		const reasonDetails = unboundedDetails === undefined ? undefined : boundedErrorText(unboundedDetails, MAXIMUM_INFORMATION_LENGTH)
		recordDecision('Skipped report', reason, reasonDetails)
		return {
			candidate: undefined,
			dexObservations: [],
			opportunity: {
				...(wethCollateral || collateral === undefined ? {} : { collateralSymbol: collateral.symbol }),
				decision: 'skipped',
				reason,
				...(reasonDetails === undefined ? {} : { reasonDetails }),
				reportId,
				token: game.token2,
				tokenSymbol: tokenMetadata.symbol,
				timeRemaining: timeRemaining.toString(),
				windowUnit,
			},
		}
	}
	if (collateral === undefined) return skipped(`Collateral token ${game.token1} metadata is unavailable`)
	// Position journals store collateral amounts as decimals with at most 18 places.
	if (collateral.decimals > 18) return skipped(`Collateral token ${collateral.symbol} has more than 18 decimals`)
	const tokenPools = pools.filter(pool => pool.token.toLowerCase() === game.token2.toLowerCase() && pool.quoteToken.toLowerCase() === game.token1.toLowerCase())
	if (tokenPools.length === 0) return skipped(wethCollateral ? `No configured pool can price ${tokenMetadata.symbol}` : `No configured pool can price ${tokenMetadata.symbol} against ${collateral.symbol}`)
	if (config.execute && !executionTokenIsAllowed) return skipped('Report token was observed permissionlessly and is not in the execution allowlist')
	const settlementMismatch = independentSettlementMismatch(game.callbackGasLimit, config.operatorSettings?.runtime.allowIndependentSettlement)
	if (config.execute && settlementMismatch !== undefined) return skipped(settlementMismatch)
	const disputableAt = game.reportTimestamp + game.disputeDelay
	if (currentTime < disputableAt) return skipped(`Dispute delay has not elapsed; disputable in ${(disputableAt - currentTime).toString()} ${windowUnit}`)
	const minimumRemaining = timeType ? config.minimumRemainingSeconds : config.minimumRemainingBlocks
	if (timeRemaining < minimumRemaining) {
		console.log(`report=${reportId} skipped=insufficient-inclusion-window remaining=${timeRemaining.toString()}`)
		return skipped(`Only ${timeRemaining.toString()} ${windowUnit} remain; the strategy requires at least ${minimumRemaining.toString()}`)
	}
	const valuation = await resolveCollateralValuation(client, config, game.token1, blockNumber)
	if (valuation.kind !== 'valued') return skipped(valuation.reason)
	const projectedGasCostAttoWeth =
		gasPrice * 1_200_000n +
		projectedLifecycleGasReserveAttoWeth({
			callbackGasLimit: BigInt(game.callbackGasLimit),
			configuredReserveAttoWeth: config.riskLimits.lifecycleGasReserveAttoWeth,
			gasPrice,
			submissionMode: config.submission.mode,
		})
	const exposure = (quote: ArbitrageQuote, replacementAmount2: bigint) => {
		const hedgeLimit = hedgeWethLimitAttoEth(quote.direction, hedgeReferenceToken1(quote), config.maxHedgeSlippageBps)
		const funding = executorFunding(game, newAmount1, replacementAmount2, quote.direction === 'buy-rep' ? hedgeLimit : 0n, quote.partialSell)
		return { capitalAtRiskAttoWeth: disputeCapitalAtRisk(funding, quote, hedgeLimit, newAmount1, config.maxPriceImpactBps ?? 100n, config.maxHedgeSlippageBps), funding }
	}
	const withinRiskLimits = (capitalAtRiskAttoWeth: bigint) => positionRiskLimitMismatch({ capitalAtRiskAttoWeth, positions, projectedGasCostAttoWeth }, config.riskLimits, dateFromBlockTimestamp(blockTimestamp)) === undefined
	const sizeFits = ({ candidate, replacementAmount2 }: PoolEvaluation) => candidate !== undefined && replacementAmount2 !== undefined && withinRiskLimits(exposure(candidate.quote, replacementAmount2).capitalAtRiskAttoWeth)
	const executable = (evaluation: PoolEvaluation) => evaluation.candidate !== undefined && meetsProfitThreshold(evaluation.candidate.quote, config.minimumProfitAttoWeth, config.minimumProfitBps) && sizeFits(evaluation)
	/** Falls back to the replacement-stake sale when the full sale is too large for the risk limits and the smaller one passes them. */
	const evaluatePool = async (pool: Pool) => {
		const full = await evaluate(client, config, report, pool, gasPrice, marketBlock, valuation.valuation)
		// A limit that no size can satisfy, such as an occupied position slot, needs no second quote.
		if (full.candidate?.quote.direction !== 'sell-rep' || full.candidate.quote.partialSell || sizeFits(full) || !withinRiskLimits(0n)) return full
		const stake = await evaluate(client, config, report, pool, gasPrice, marketBlock, valuation.valuation, 'replacement-stake')
		return executable(stake) ? { ...stake, observations: full.observations } : full
	}
	let best: { fits: boolean; hedgeFee: (typeof FEES)[number]; hedgePool: Address; pool: Pool; quote: ArbitrageQuote; replacementAmount2: bigint | undefined; replacementQuoteFailure: string | undefined; venue: Venue } | undefined
	const dexObservations: MarketConsensusObservation[] = []
	const marketBlock = { hash: blockHash, number: blockNumber, observedAt: bigintToSafeNumber(blockTimestamp * 1_000n, 'Report block timestamp') }
	const newAmount1 = calculateNextAmount1(game)
	const stablePools = tokenPools.filter(pool => pool.venue !== 'uniswap-v3' || spotTwapDeviationWithinLimit(pool.spotTick, pool.twapTick, config.maxSpotTwapTicks))
	const evaluations = await Promise.all(stablePools.map(async pool => ({ evaluation: await evaluatePool(pool), pool })))
	// Choose by active liquidity before comparing prices so a skewed venue cannot pick its own reference. Liquidity in a
	// narrow range is large yet nearly worthless, so a pool that cannot trade the replacement ranks below any that can.
	let ranked: { pool: Extract<Pool, { venue: 'uniswap-v3' }>; tooThin: boolean } | undefined
	for (const { evaluation, pool } of evaluations) {
		if (pool.venue !== 'uniswap-v3') continue
		const tooThin = evaluation.replacementTooThin
		if (ranked === undefined || (tooThin === ranked.tooThin ? pool.liquidity > ranked.pool.liquidity : ranked.tooThin)) ranked = { pool, tooThin }
	}
	const reference = ranked?.pool
	for (const { evaluation, pool } of evaluations) {
		dexObservations.push(...evaluation.observations)
		if (evaluation.candidate === undefined) continue
		if (pool.venue === 'uniswap-v3' && evaluation.candidate.quote.partialSell && (evaluation.replacementAmount2 === undefined || !replacementWithinTwap(pool, newAmount1, evaluation.replacementAmount2, config.maxSpotTwapTicks))) continue
		let selected = pool
		// A V3 tier's own history proves only that its price is steady, so a tier other than the reference must agree with it too.
		if (pool.venue === 'uniswap-v3' ? pool !== reference : config.execute) {
			if (reference === undefined || evaluation.replacementAmount2 === undefined || !replacementWithinTwap(reference, newAmount1, evaluation.replacementAmount2, config.maxSpotTwapTicks)) {
				evaluation.quoteFailureSummary = 'Replacement lacks a matching V3 TWAP'
				evaluation.replacementQuoteFailure = evaluation.quoteFailureSummary
				continue
			}
			selected = { ...pool, reference: { address: reference.address, fee: reference.fee } }
		}
		const fits = executable(evaluation)
		// An oversized hedge has more profit but cannot be sent, so it never displaces one the limits allow.
		if (best === undefined || (fits === best.fits ? evaluation.candidate.quote.netProfitAttoWeth > best.quote.netProfitAttoWeth : fits)) best = { ...evaluation.candidate, fits, pool: selected, replacementAmount2: evaluation.replacementAmount2, replacementQuoteFailure: evaluation.replacementQuoteFailure }
	}
	if (best === undefined) {
		console.log(`report=${reportId} skipped=no-trusted-liquid-pool`)
		const failure = noVenueReason(tokenPools.length, evaluations, config.maxSpotTwapTicks)
		return skipped(failure.reason, failure.details)
	}
	const replacementAmount2 = best.replacementAmount2
	if (replacementAmount2 === undefined) throw new Error(`Uniswap replacement exact-input quote failed for pool ${best.pool.address}: ${best.replacementQuoteFailure ?? 'unknown failure'}`)
	const replacementTokenToSwap = deriveTokenToSwap(game, newAmount1, replacementAmount2)
	if (replacementTokenToSwap.toLowerCase() !== best.quote.tokenToSwap.toLowerCase()) {
		console.log(`report=${reportId} skipped=replacement-ratio-direction-mismatch`)
		return skipped('Replacement ratio selected a different swap direction')
	}
	const { capitalAtRiskAttoWeth, funding } = exposure(best.quote, replacementAmount2)
	const tokenBalance = balances?.tokens.get(game.token2.toLowerCase())
	const collateralBalance = wethCollateral ? balances?.attoWeth : balances?.tokens.get(game.token1.toLowerCase())
	const hasRequiredInventory = collateralBalance === undefined || tokenBalance === undefined ? undefined : collateralBalance >= funding.token1 && tokenBalance >= funding.token2
	const profitable = meetsProfitThreshold(best.quote, config.minimumProfitAttoWeth, config.minimumProfitBps)
	const decision = opportunityDecision({
		account: wallet?.account.address,
		hasTrackedReport,
		execute: config.execute,
		executionReady,
		hasRequiredInventory,
		paused,
		profitable,
	})
	const executablePriceRepPerEth = executableDexPriceRepPerEth(best.quote)
	console.log([`report=${reportId}`, `direction=${best.quote.direction}`, `venue=${best.venue}`, `pool=${best.hedgePool}`, `fee=${best.hedgeFee.toString()}`, `profitWeth=${formatEther(best.quote.netProfitAttoWeth)}`, `decision=${decision}`].join(' '))
	const opportunity = {
		centralizedPriceDeviationBps: undefined,
		...(wethCollateral ? {} : { collateralSymbol: collateral.symbol }),
		decision,
		direction: best.quote.direction,
		estimatedNetProfitWeth: decimalSignedEth(best.quote.netProfitAttoWeth),
		executablePriceRepPerEth: decimalSignedEth(executablePriceRepPerEth),
		hasRequiredInventory,
		pool: best.hedgePool,
		poolFee: best.hedgeFee,
		reportId,
		requiredToken: formatTokenAmount(funding.token2, tokenMetadata.decimals),
		requiredWeth: formatUnits(funding.token1, collateral.decimals),
		token: game.token2,
		tokenSymbol: tokenMetadata.symbol,
		timeRemaining: timeRemaining.toString(),
		venue: best.venue,
		windowUnit,
	} satisfies EvaluatedOpportunitySnapshot
	const candidate = decision === 'eligible' ? { capitalAtRiskAttoWeth, hedgeFee: best.hedgeFee, hedgePool: best.hedgePool, hedgeVenue: best.venue, opportunity, pool: best.pool, projectedGasCostAttoWeth, quote: best.quote, report } : undefined
	return { candidate, dexObservations, opportunity }
}

/** Names the concrete gate that left a report without an executable venue so the operator can act on it. */
function noVenueReason(tokenPoolCount: number, evaluations: readonly { evaluation: PoolEvaluation; pool: Pool }[], maxSpotTwapTicks: bigint) {
	const drifted = tokenPoolCount - evaluations.length
	const driftedReason = drifted === 0 ? [] : [`${drifted.toString()} ${drifted === 1 ? 'pool exceeds' : 'pools exceed'} the ${maxSpotTwapTicks.toString()} tick spot/TWAP limit`]
	const failures = evaluations.map(({ evaluation, pool }) => `${venueLabel(pool.venue)} ${pool.address} (fee ${pool.fee.toString()}): ${evaluation.replacementQuoteFailure ?? 'no executable quote'}`)
	const summaries = [...new Set(evaluations.map(({ evaluation, pool }) => `${venueLabel(pool.venue)}: ${evaluation.quoteFailureSummary ?? 'No executable quote'}`))]
	return {
		reason: [...summaries, ...driftedReason].join('; '),
		details: failures.length === 0 ? undefined : failures.join('\n'),
	}
}
