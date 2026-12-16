import type { Configuration } from '#config/configuration'
import { erc20Abi, openOracleAbi } from '#contracts/abi'
import type { BatchReader } from '#core/batch-read'
import type { ExecutionCandidate, Pool, ReadClient } from '#core/operator-types'
import { requiredBigint, requiredHash } from '#core/rpc-validation'
import { adjustedNetProfitWeth, positionRiskLimitMismatch, lifecycleProfitReserveAttoWeth, type RiskLimits } from '#core/safety-controls'
import { gameFee, calculateNextAmount1, deriveTokenToSwap, evaluateBuyRep, evaluateSellRep, fundedCapitalAtRiskAttoWeth, hedgeReferenceToken1, hedgeSlippageReserveToken1, hedgeWethLimitAttoEth, type ArbitrageQuote } from '#core/strategy'
import { attoWethValue, type CollateralValuation } from '#core/collateral-valuation'
import { resolveCollateralValuation } from '#monitoring/collateral-valuation'
import type { Venue } from '#core/venue-strategy'
import { selectBestExecution, settledExecutionSnapshotWithQuorum } from '#execution/execution-orchestration'
import { endpointLabel } from '@zoltar/bot-shared/monitoring/connectivity'
import { replacementWithinTwap } from './replacement-reference.ts'
import { loadV3Pool } from '#monitoring/execution-pools'
import { executableVenueQuotes, quoteVenue } from '#monitoring/venue-quotes'
import type { PositionRecord } from '#state/position-store'
import { readContractAtBlock, type Address } from '@zoltar/bot-shared/ethereum'
import type { MarketConsensusObservation } from '@zoltar/bot-shared/monitoring/market-consensus'
import type { OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'

export function candidateRiskMismatch(candidate: ExecutionCandidate, positions: readonly PositionRecord[], limits: RiskLimits, now = new Date(), archivedDailyGasSpentAttoWeth = 0n) {
	return positionRiskLimitMismatch({ archivedDailyGasSpentAttoWeth, capitalAtRiskAttoWeth: candidate.capitalAtRiskAttoWeth, positions, projectedGasCostAttoWeth: candidate.projectedGasCostAttoWeth }, limits, now)
}

/** A rounded-up one-base-unit buy limit cannot be extrapolated to a whole replacement stake.
 * For sub-basis-point buys with less than one basis point of price precision, value the
 * inventory at the replacement marginal price plus the full impact and slippage bounds.
 * Funding still includes the exact signed maximum for the buy itself. */
export function disputeCapitalAtRisk(funding: { token1: bigint; token2: bigint }, quote: ArbitrageQuote, hedgeLimit: bigint, replacementAmount1: bigint, maxImpactBps: bigint, maxSlippageBps: bigint) {
	const price = hedgeReferenceToken1(quote)
	// The fallback sells one replacement stake. Charge at least its marginal value,
	// even when swap fees reduce the quoted proceeds. Never count the surplus as funding.
	if (quote.partialSell) return attoWethValue(quote.valuation, funding.token1 + (price > replacementAmount1 ? price : replacementAmount1), 'up')
	if (quote.direction === 'buy-rep' && price < 10_000n && hedgeLimit * 10_000n < replacementAmount1) {
		const inventoryCost = (replacementAmount1 * (10_000n + maxImpactBps) + 9_999n) / 10_000n
		return attoWethValue(quote.valuation, funding.token1 + hedgeWethLimitAttoEth('buy-rep', inventoryCost, maxSlippageBps), 'up')
	}
	return fundedCapitalAtRiskAttoWeth(funding, quote.hedgeAmountAttoRep, price, hedgeLimit, quote.valuation)
}

export function safetyAdjustedQuote(quote: ArbitrageQuote, gasCost: bigint, lifecycleGasReserveAttoWeth: bigint, config: Pick<Configuration, 'maxHedgeSlippageBps'>) {
	const slippageReserveAttoWeth = attoWethValue(quote.valuation, hedgeSlippageReserveToken1(quote.direction, hedgeReferenceToken1(quote), config.maxHedgeSlippageBps), 'up')
	return {
		...quote,
		netProfitAttoWeth: adjustedNetProfitWeth({
			entryGasCostAttoWeth: gasCost,
			hedgeSlippageReserveAttoWeth: slippageReserveAttoWeth,
			lifecycleGasReserveAttoWeth,
			profitBeforeGasAttoWeth: quote.profitBeforeGasAttoWeth,
		}),
	}
}

export type EvaluationConfiguration = Pick<Configuration, 'maxPriceImpactBps' | 'maxHedgeSlippageBps' | 'network' | 'riskLimits' | 'submission' | 'router' | 'v2Router' | 'v4PoolManager' | 'v4Quoter'>

/** `full` quotes the whole report-token side first. `replacement-stake` never sells more than the replacement stake. */
type SaleSize = 'full' | 'replacement-stake'

/** If the full sale exceeds depth or the caller's limits, sell only the replacement stake. OpenOracle
 * credits the surplus directly to the disputer. It contributes zero modeled proceeds. */
async function disputeQuotes(client: BatchReader, config: Parameters<typeof quoteVenue>[1], pool: Pool, game: OpenOracleStatePreimage['game'], block: bigint, size: SaleSize) {
	const replacementAmount1 = calculateNextAmount1(game)
	const sellAmount = game.currentAmount2
	const buyAmount = sellAmount + gameFee(game, sellAmount, game.feePercentage) + gameFee(game, sellAmount, game.protocolFee)
	const quotes = await quoteVenue(client, config, pool, { sellAmount, buyAmount, replacementAmount1 }, block)
	const stake = quotes.replacement
	if ((size === 'replacement-stake' || !quotes.sellValid) && quotes.replacementValid && stake !== undefined && stake < sellAmount && deriveTokenToSwap(game, replacementAmount1, stake) === game.token1) {
		const sized = await quoteVenue(client, config, pool, { sellAmount: stake, buyAmount: stake, replacementAmount1 }, block)
		if (sized.sellValid && sized.replacement === stake) return { ...sized, sellAmount: stake, buyAmount: stake }
		if (sized.failureCause !== undefined) return { ...sized, sellAmount, buyAmount }
	}
	if (size === 'replacement-stake') return { ...quotes, sellValid: false, buyValid: false, failure: quotes.failure ?? 'Replacement-stake sale is unavailable', sellAmount, buyAmount }
	return { ...quotes, sellAmount, buyAmount }
}

/**
 * Quotes one pool against the report's collateral. Profits are valued in WETH with `valuation`; only WETH-quoted pools
 * contribute REP/ETH market observations, because a collateral pool's price would depend on the valuation pool rather
 * than being independent evidence.
 */
export async function evaluate(client: BatchReader, config: EvaluationConfiguration, report: OpenOracleStatePreimage, pool: Pool, gasPrice: bigint, marketBlock: { hash: `0x${string}`; number: bigint; observedAt: number }, valuation: CollateralValuation, size: SaleSize = 'full') {
	const game = report.game
	const quotes = await disputeQuotes(client, config, pool, game, marketBlock.number, size)
	const reserve = lifecycleProfitReserveAttoWeth(game.callbackGasLimit, gasPrice, game.settlerRewardAttoEth, config.riskLimits.lifecycleGasReserveAttoWeth)
	const adjusted = (quote: ArbitrageQuote) => safetyAdjustedQuote(quote, gasPrice * 1_200_000n, reserve, config)
	const sell = quotes.sell === undefined ? undefined : adjusted(evaluateSellRep(game, quotes.sell, 0n, valuation, quotes.sellAmount))
	const buy = quotes.buy === undefined ? undefined : adjusted(evaluateBuyRep(game, quotes.buy, 0n, valuation))
	const observations: MarketConsensusObservation[] = []
	if (pool.quoteToken.toLowerCase() === config.network.weth.toLowerCase() && sell !== undefined && buy !== undefined && sell.grossProceedsToken1 > 0n && buy.hedgeCostToken1 > 0n)
		observations.push({
			assetId: game.token2,
			askDepthAttoEth: buy.hedgeCostToken1,
			bidDepthAttoEth: sell.grossProceedsToken1,
			blockHash: marketBlock.hash,
			blockNumber: marketBlock.number,
			chainId: config.network.chain.id,
			kind: 'dex',
			marketId: pool.address,
			observationId: `${config.network.chain.id.toString()}:${marketBlock.number.toString()}:${marketBlock.hash.toLowerCase()}`,
			observedAt: marketBlock.observedAt,
			priceRepPerEth: ((quotes.sellAmount * 10n ** 18n) / sell.grossProceedsToken1 + (quotes.buyAmount * 10n ** 18n) / buy.hedgeCostToken1) / 2n,
			sourceId: pool.venue,
		})
	const replacementToken = quotes.replacement === undefined ? undefined : deriveTokenToSwap(game, calculateNextAmount1(game), quotes.replacement)
	const quote = selectBestExecution(
		[...(sell === undefined ? [] : [sell]), ...(buy === undefined ? [] : [buy])].filter(candidate => candidate.tokenToSwap.toLowerCase() === replacementToken?.toLowerCase()),
		candidate => candidate.netProfitAttoWeth,
	)
	return {
		candidate: quote === undefined || executableVenueQuotes(quotes, quote.direction) === undefined ? undefined : { hedgeFee: pool.fee, hedgePool: pool.address, quote, venue: pool.venue },
		observations,
		replacementAmount2: quotes.replacement,
		replacementQuoteFailure: quotes.failure,
		replacementTooThin: quotes.replacementTooThin,
		quoteFailureSummary: quotes.failureSummary,
	}
}

export async function executionReadQuorum(
	clients: readonly ReadClient[],
	config: Pick<Configuration, 'collateralTokens' | 'network' | 'router' | 'v2Router' | 'v4PoolManager' | 'v4Quoter' | 'connectivity' | 'quorumRpcUrls' | 'rpcQuorum' | 'executor' | 'openOracle' | 'twapSeconds' | 'maxPriceImpactBps' | 'maxSpotTwapTicks'>,
	report: OpenOracleStatePreimage,
	pool: Pool,
	hedgeVenue: Venue,
	hedgeFee: Pool['fee'],
	blockNumber: bigint,
	account: Address,
	/** The size the scan selected: a partial sale chosen to fit the risk limits must not grow back to the full sale. */
	size: SaleSize,
) {
	const endpoints = [config.connectivity.readRpcUrl, ...config.quorumRpcUrls]
	const executor = config.executor
	if (executor === undefined) throw new Error('Execution quorum requires the authenticated executor')
	const game = report.game
	const newAmount1 = calculateNextAmount1(game)
	const observations = clients.map(async (readClient, index) => {
		if (pool.venue !== hedgeVenue || pool.fee !== hedgeFee) throw new Error('Execution venue does not match the selected pool')
		if (pool.quoteToken.toLowerCase() !== game.token1.toLowerCase()) throw new Error('Execution pool does not trade the report collateral')
		const collateral = await resolveCollateralValuation(readClient, config, game.token1, blockNumber)
		if (collateral.kind !== 'valued') throw new Error(`Report collateral cannot be valued: ${collateral.reason}`)
		const quotes = await disputeQuotes(readClient, config, pool, game, blockNumber, size)
		const buy = quotes.replacement !== undefined && deriveTokenToSwap(game, newAmount1, quotes.replacement) === game.token2
		const executable = executableVenueQuotes(quotes, buy ? 'buy-rep' : 'sell-rep')
		if (executable === undefined) throw new Error(`Selected venue quote failed: ${quotes.failure ?? 'missing quote'}`, { cause: quotes.failureCause })
		const ownHistory = pool.venue === 'uniswap-v3'
		const reference = pool.reference ?? (ownHistory ? pool : undefined)
		if (reference === undefined) throw new Error('Missing V3 TWAP reference for replacement')
		const [block, stateHash, referenceState, ownState, nonce, eth, token1, token, allowance1, allowance2, internalAllowance1, internalAllowance2] = await Promise.all([
			readClient.getBlock({ blockNumber }),
			readContractAtBlock(readClient, { address: config.openOracle, abi: openOracleAbi, functionName: 'oracleGame', args: [report.helper.reportId] }, blockNumber),
			loadV3Pool(readClient, reference.address, pool.token, pool.quoteToken, reference.fee, config.twapSeconds, blockNumber),
			ownHistory && pool.reference !== undefined ? loadV3Pool(readClient, pool.address, pool.token, pool.quoteToken, pool.fee, config.twapSeconds, blockNumber) : undefined,
			readClient.getTransactionCount({ address: account, blockNumber }),
			readClient.getBalance({ address: account, blockNumber }),
			readContractAtBlock(readClient, { address: game.token1, abi: erc20Abi, functionName: 'balanceOf', args: [account] }, blockNumber),
			readContractAtBlock(readClient, { address: game.token2, abi: erc20Abi, functionName: 'balanceOf', args: [account] }, blockNumber),
			readContractAtBlock(readClient, { address: game.token1, abi: erc20Abi, functionName: 'allowance', args: [account, executor] }, blockNumber),
			readContractAtBlock(readClient, { address: game.token2, abi: erc20Abi, functionName: 'allowance', args: [account, executor] }, blockNumber),
			readContractAtBlock(readClient, { address: config.openOracle, abi: openOracleAbi, functionName: 'internalAllowance', args: [account, executor, game.token1] }, blockNumber),
			readContractAtBlock(readClient, { address: config.openOracle, abi: openOracleAbi, functionName: 'internalAllowance', args: [account, executor, game.token2] }, blockNumber),
		])
		const historyState = ownHistory && pool.reference !== undefined ? ownState : referenceState
		if (block.hash == null || referenceState === undefined || historyState === undefined) throw new Error('RPC quorum snapshot is missing a canonical block or active pool')
		const matches = (state: typeof referenceState) => replacementWithinTwap(state, newAmount1, executable.replacement, config.maxSpotTwapTicks)
		const partialSale = quotes.sellAmount < game.currentAmount2
		if ((pool.reference !== undefined && !matches(referenceState)) || (ownHistory && partialSale && !matches(historyState))) throw new Error('Replacement exceeds the final V3 TWAP limit')
		return {
			endpoint: endpointLabel(endpoints[index] ?? ''),
			value: {
				allowance1: requiredBigint(allowance1, 'Executor token1 allowance'),
				allowance2: requiredBigint(allowance2, 'Executor token2 allowance'),
				internalAllowance1: requiredBigint(internalAllowance1, 'Executor internal token1 allowance'),
				internalAllowance2: requiredBigint(internalAllowance2, 'Executor internal token2 allowance'),
				baseFeePerGas: block.baseFeePerGas ?? 0n,
				blockHash: block.hash,
				blockTimestamp: block.timestamp,
				buyHedgeQuote: executable.buy,
				eth: requiredBigint(eth, 'Execution account ETH balance'),
				nonce,
				v3State: historyState,
				replacementAmount2: executable.replacement,
				sellHedgeQuote: executable.sell,
				sellAmount: quotes.sellAmount,
				stateHash: requiredHash(stateHash, 'OpenOracle report state'),
				token: requiredBigint(token, 'Execution account report-token balance'),
				token1: requiredBigint(token1, 'Execution account collateral balance'),
				valuation: collateral.valuation,
			},
		}
	})
	return settledExecutionSnapshotWithQuorum(blockNumber, observations, config.rpcQuorum)
}
