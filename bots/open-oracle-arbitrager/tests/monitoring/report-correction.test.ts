import { expect, test } from 'bun:test'
import { createPublicClient, decodeFunctionData, encodeAbiParameters, getAddress, privateKeyToAccount, type Address } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { uniswapV3QuoterAbi } from '@zoltar/core-shared/evm/uniswapAbis'
import type { OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { networkConfiguration } from '#config/network'
import { constantProductPairAbi, erc20Abi, openOracleAbi, poolAbi } from '#contracts/abi'
import type { Pool, RawBalances } from '#core/operator-types'
import type { RiskLimits } from '#core/safety-controls'
import { candidateRiskMismatch, executionReadQuorum } from '#monitoring/opportunity-evaluation'
import { inspectReport, type ReportInspectionConfiguration } from '#monitoring/report-inspection'
import { quoteVenue } from '#monitoring/venue-quotes'
import type { PositionRecord } from '#state/position-store'
import { multicallProvider } from '../helpers/multicall-provider.ts'
import { openPositionFixture } from '../support/position-record.ts'

const unit = 10n ** 18n
const mainnet = networkConfiguration('mainnet')
const weth = mainnet.weth
// Sorts before WETH, so a pool tick is log1.0001(WETH per REP).
const rep = getAddress('0x0000000000000000000000000000000000000100')
const network = { ...mainnet, rep }
const pair = getAddress('0x0000000000000000000000000000000000000600')
const oracle = getAddress('0x0000000000000000000000000000000000000700')
const reporter = getAddress('0x0000000000000000000000000000000000000800')
const executor = getAddress('0x0000000000000000000000000000000000000900')
const account = privateKeyToAccount(`0x${'22'.repeat(32)}`)
const blockHash = `0x${'ab'.repeat(32)}` as const
/** 0.01 WETH per REP, the true price in every case below. */
const trueTick = -46_054n
const reportWeth = (115n * unit) / 100n
const riskLimits: RiskLimits = { lifecycleGasReserveAttoWeth: 10n ** 16n, maxConcurrentPositions: 2, maxDailyGasSpendAttoWeth: 5n * 10n ** 16n, maxPositionNotionalAttoWeth: 5n * unit, maxTotalLockedAttoWeth: 10n * unit }

type Tier = { fee: 500 | 3000 | 10_000; repPerWeth?: bigint; depthWeth: bigint; liquidity?: bigint; tick?: bigint; unreadable?: boolean }
const tierAddress = (fee: number) => getAddress(`0x${fee.toString().padStart(40, '0')}`)
const tierPool = (tier: Tier): Extract<Pool, { venue: 'uniswap-v3' }> => ({ venue: 'uniswap-v3', address: tierAddress(tier.fee), fee: tier.fee, liquidity: tier.liquidity ?? 10n ** 22n, quoteToken: weth, token: rep, spotTick: tier.tick ?? trueTick, twapTick: tier.tick ?? trueTick })
const v2Pool: Pool = { venue: 'uniswap-v2', address: pair, fee: 3000, quoteToken: weth, token: rep }

const divideUp = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor
function squareRoot(value: bigint) {
	let root = value
	for (let next = (root + 1n) / 2n; next < root; next = (root + value / root) / 2n) root = next
	return root
}

/** V3 tiers with constant-product depth and the real rounding: the swap input and then the fee are each rounded up. */
function marketClient(tiers: readonly Tier[], v2DepthWeth = 0n) {
	const tierAt = (address: Address) => tiers.find(tier => tierAddress(tier.fee) === address)
	const provider = multicallProvider(
		network.multicall3,
		({ data, to }) => {
			if (to === pair) {
				const call = decodeFunctionData({ abi: constantProductPairAbi, data })
				return call.functionName === 'token0' ? encodeAbiParameters([{ type: 'address' }], [rep]) : encodeAbiParameters([{ type: 'uint112' }, { type: 'uint112' }, { type: 'uint32' }], [v2DepthWeth * 100n, v2DepthWeth, 0n])
			}
			const tier = tierAt(to)
			if (tier !== undefined) {
				const call = decodeFunctionData({ abi: poolAbi, data })
				if (tier.unreadable === true) throw new Error('Pool state is unavailable')
				const { liquidity, spotTick, twapTick } = tierPool(tier)
				if (call.functionName === 'liquidity') return encodeAbiParameters([{ type: 'uint128' }], [liquidity])
				if (call.functionName === 'observe')
					return encodeAbiParameters(
						[{ type: 'int56[]' }, { type: 'uint160[]' }],
						[
							[0n, twapTick * 1800n],
							[0n, 0n],
						],
					)
				return encodeAbiParameters([{ type: 'uint160' }, { type: 'int24' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint8' }, { type: 'bool' }], [squareRoot(2n ** 192n / (tier.repPerWeth ?? 100n)), spotTick, 0n, 1n, 1n, 0n, true])
			}
			if (to.toLowerCase() === network.quoter.toLowerCase()) {
				const call = decodeFunctionData({ abi: uniswapV3QuoterAbi, data })
				const fee = BigInt(call.args[0].fee)
				const quoted = tiers.find(candidate => BigInt(candidate.fee) === fee)
				if (quoted === undefined) throw new Error('Unknown fee tier')
				const depthRep = quoted.depthWeth * (quoted.repPerWeth ?? 100n)
				const [input, output] = call.args[0].tokenIn.toLowerCase() === rep.toLowerCase() ? [depthRep, quoted.depthWeth] : [quoted.depthWeth, depthRep]
				let amount: bigint
				if (call.functionName === 'quoteExactOutputSingle') {
					const net = divideUp(call.args[0].amount * input, output - call.args[0].amount)
					amount = net + divideUp(net * fee, 1_000_000n - fee)
				} else {
					const net = (call.args[0].amountIn * (1_000_000n - fee)) / 1_000_000n
					amount = (net * output) / (input + net)
				}
				return encodeAbiParameters(uniswapV3QuoterAbi[0].outputs, [amount, 0n, 0n, 0n])
			}
			if (to === oracle) return decodeFunctionData({ abi: openOracleAbi, data }).functionName === 'oracleGame' ? encodeAbiParameters([{ type: 'bytes32' }], [blockHash]) : encodeAbiParameters([{ type: 'uint256' }], [10n ** 24n])
			decodeFunctionData({ abi: erc20Abi, data })
			return encodeAbiParameters([{ type: 'uint256' }], [10n ** 24n])
		},
		({ method }) => {
			if (method === 'eth_getBlockByNumber') return { hash: blockHash, number: '0x3e8', timestamp: '0x3f4', baseFeePerGas: '0x1', transactions: [] }
			if (method === 'eth_getTransactionCount') return '0x0'
			if (method === 'eth_getBalance') return '0x100000000000000000000'
			throw new Error(`Unexpected RPC ${method}`)
		},
	)
	return createPublicClient({ chain: network.chain, transport: custom(provider) })
}

const config: ReportInspectionConfiguration & Parameters<typeof executionReadQuorum>[1] = {
	collateralTokens: [],
	connectivity: { publicRpcUrls: [], readRpcUrl: 'https://one.example' },
	execute: true,
	executor,
	maxHedgeSlippageBps: 50n,
	maxPriceImpactBps: 100n,
	maxSpotTwapTicks: 100n,
	minimumProfitAttoWeth: 10n ** 16n,
	minimumProfitBps: 100n,
	minimumRemainingBlocks: 3n,
	minimumRemainingSeconds: 36n,
	network,
	openOracle: oracle,
	quorumRpcUrls: [],
	riskLimits,
	router: tierAddress(1),
	rpcQuorum: 1,
	submission: { minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: [] },
	twapSeconds: 1800,
	v2Router: pair,
	v4PoolManager: undefined,
	v4Quoter: undefined,
}

function reportOf(repPerWeth: bigint, amount2 = reportWeth * repPerWeth): OpenOracleStatePreimage {
	return {
		game: {
			callbackContract: reporter,
			callbackGasLimit: 4_000_000n,
			currentAmount1: reportWeth,
			currentAmount2: amount2,
			currentReporter: reporter,
			disputeDelay: 0n,
			escalationHalt: 100n * unit,
			feePercentage: 10_000n,
			flags: 7n,
			lastReportOppoTime: 0n,
			multiplier: 115n,
			numReports: 2n,
			protocolFee: 100_000n,
			protocolFeeRecipient: reporter,
			reportTimestamp: 1_000n,
			settlementTime: 480n,
			settlementTimestamp: 0n,
			settlerRewardAttoEth: 10n ** 16n,
			token1: weth,
			token2: rep,
		},
		helper: { blockNumber: 1n, blockTimestamp: 1_000n, creator: reporter, reportId: 1n },
	}
}

async function inspect(report: OpenOracleStatePreimage, market: { tiers: readonly Tier[]; v2DepthWeth?: bigint }, overrides: { limits?: Partial<RiskLimits>; minimumProfitAttoWeth?: bigint; positions?: readonly PositionRecord[] } = {}) {
	const limits = { ...riskLimits, ...overrides.limits }
	const settings = { ...config, riskLimits: limits, minimumProfitAttoWeth: overrides.minimumProfitAttoWeth ?? config.minimumProfitAttoWeth }
	const balances: RawBalances = { attoWeth: 1_000n * unit, ethAttoEth: 1_000n * unit, repAttoRep: 10n ** 24n, tokens: new Map([[rep.toLowerCase(), 10n ** 24n]]) }
	const pools = [...(market.v2DepthWeth === undefined ? [] : [v2Pool]), ...market.tiers.map(tierPool)]
	const inspection = await inspectReport(
		marketClient(market.tiers, market.v2DepthWeth),
		{ account },
		settings,
		report,
		pools,
		1_000n,
		blockHash,
		1_012n,
		2n * 10n ** 9n,
		balances,
		{ decimals: 18, symbol: 'REP' },
		true,
		true,
		false,
		[{ ...report.game, coordinator: reporter, openOracle: oracle }],
		() => {},
		undefined,
		false,
		overrides.positions ?? [],
	)
	const candidate = inspection?.candidate
	return { candidate, inspection, risk: candidate === undefined ? undefined : candidateRiskMismatch(candidate, overrides.positions ?? [], limits) }
}

const refresh = (report: OpenOracleStatePreimage, tiers: readonly Tier[], pool: Pool, size: 'full' | 'replacement-stake' = 'full', v2DepthWeth?: bigint) => executionReadQuorum([marketClient(tiers, v2DepthWeth)], config, report, pool, pool.venue, pool.fee, 1_000n, account.address, size)

const deepV3: Tier = { fee: 3000, depthWeth: 3_000n * unit }
const replacementWeth = (reportWeth * 115n) / 100n

test.each([{ multiple: 3n }, { multiple: 5n }, { multiple: 10n }])('#2033: a report $multiple times too high is corrected with the sale that fits the position cap', async ({ multiple }) => {
	const report = reportOf(100n * multiple)
	const market = { tiers: [deepV3], v2DepthWeth: 3_000n * unit }
	const { candidate, risk } = await inspect(report, market)
	if (candidate === undefined) throw new Error('Expected a correction')
	expect(candidate.quote.partialSell).toBeTrue()
	expect(candidate.quote.hedgeAmountAttoRep).toBe(replacementWeth * 100n)
	expect(candidate.capitalAtRiskAttoWeth).toBeLessThanOrEqual(riskLimits.maxPositionNotionalAttoWeth)
	expect(candidate.quote.netProfitAttoWeth).toBeGreaterThanOrEqual(config.minimumProfitAttoWeth)
	expect(risk).toBeUndefined()
	// The final quote keeps the size that fits even though the venue can still absorb the full sale.
	expect((await refresh(report, market.tiers, candidate.pool, 'replacement-stake', market.v2DepthWeth)).sellAmount).toBe(replacementWeth * 100n)
	expect((await refresh(report, market.tiers, candidate.pool, 'full', market.v2DepthWeth)).sellAmount).toBe(report.game.currentAmount2)
	// A cap that admits the full sale keeps it.
	const uncapped = await inspect(report, market, { limits: { maxPositionNotionalAttoWeth: 100n * unit, maxTotalLockedAttoWeth: 100n * unit } })
	expect(uncapped.candidate?.quote.partialSell).toBeUndefined()
	expect(uncapped.candidate?.quote.hedgeAmountAttoRep).toBe(report.game.currentAmount2)
})

test('#2033: the smaller sale never bypasses a risk limit', async () => {
	const report = reportOf(500n)
	const market = { tiers: [deepV3] }
	expect((await inspect(report, market, { limits: { maxPositionNotionalAttoWeth: 3n * unit } })).risk).toBe('Maximum position notional exceeded')
	const open = openPositionFixture({ capitalAtRiskWeth: '5.5', reportId: '9' })
	const sized = await inspect(report, market, { positions: [open], limits: { maxPositionNotionalAttoWeth: 8n * unit } })
	expect(sized.candidate?.quote.partialSell).toBeTrue()
	expect(sized.risk).toBeUndefined()
	expect((await inspect(report, market, { positions: [{ ...open, capitalAtRiskWeth: '8' }] })).risk).toBe('Maximum position notional exceeded')
	const occupied = await inspect(report, market, { positions: [open], limits: { maxConcurrentPositions: 1 } })
	expect(occupied.risk).toBe('Maximum concurrent position limit reached')
	expect(occupied.candidate?.quote.partialSell).toBeUndefined()
	// An unprofitable smaller sale is not a correction.
	expect((await inspect(report, market, { minimumProfitAttoWeth: unit })).risk).toBe('Maximum position notional exceeded')
})

test('#2033: the smaller V3 sale still needs the pool history to confirm its replacement', async () => {
	const report = reportOf(500n)
	// Spot and average agree with each other but not with the price the pool quotes.
	const market = { tiers: [{ ...deepV3, tick: trueTick + 300n }] }
	expect((await inspect(report, market)).candidate).toBeUndefined()
	await expect(refresh(report, market.tiers, tierPool(market.tiers[0] ?? deepV3), 'replacement-stake')).rejects.toThrow('final V3 TWAP')
})

test('#2033: an oversized sale on one venue does not hide a fitting one on another', async () => {
	// The 0.3% pair earns the larger full-sale profit, but only the 0.05% tier clears this floor with the smaller sale.
	const report = reportOf(500n)
	const floor = 138n * 10n ** 15n
	const pairOnly = await inspect(report, { tiers: [deepV3], v2DepthWeth: 3_000n * unit }, { minimumProfitAttoWeth: floor })
	expect(pairOnly.risk).toBe('Maximum position notional exceeded')
	const market = { tiers: [{ fee: 500, depthWeth: 2_000n * unit } satisfies Tier], v2DepthWeth: 3_000n * unit }
	const { candidate, risk } = await inspect(report, market, { minimumProfitAttoWeth: floor })
	expect(risk).toBeUndefined()
	expect(candidate?.quote.partialSell).toBeTrue()
	expect(candidate?.quote.netProfitAttoWeth).toBeGreaterThanOrEqual(floor)
})

const skewedTier: Tier = { fee: 500, repPerWeth: 108n, depthWeth: 300n * unit, liquidity: 10n ** 21n, tick: trueTick - 770n }

test('#2034: a smaller V3 tier held at another price cannot make a correct report look wrong', async () => {
	const correct = reportOf(100n)
	const { candidate, inspection } = await inspect(correct, { tiers: [deepV3, skewedTier], v2DepthWeth: 1_000n * unit })
	expect(candidate).toBeUndefined()
	expect(inspection?.opportunity.decision).toBe('unprofitable')
	// The tier order must not decide which pool is the reference.
	expect((await inspect(correct, { tiers: [skewedTier, deepV3] })).candidate).toBeUndefined()
	const pool = { ...tierPool(skewedTier), reference: { address: tierAddress(3000), fee: 3000 as const } }
	await expect(refresh(correct, [deepV3, skewedTier], pool)).rejects.toThrow('final V3 TWAP')
})

test('#2034: a wrong report stays correctable from a lone V3 pool and from a smaller tier that agrees', async () => {
	const wrong = reportOf(150n)
	const lone = await inspect(wrong, { tiers: [deepV3] })
	expect(lone.candidate?.pool).toEqual(tierPool(deepV3))
	const cheaper: Tier = { fee: 500, depthWeth: 2_000n * unit, liquidity: 10n ** 21n, tick: trueTick + 40n }
	const { candidate } = await inspect(wrong, { tiers: [deepV3, cheaper] })
	expect(candidate?.pool).toMatchObject({ fee: 500, reference: { address: tierAddress(3000), fee: 3000 } })
	if (candidate === undefined) throw new Error('Expected a correction')
	// The quorum snapshot still carries the hedged tier's own state for its spot/TWAP check.
	expect((await refresh(wrong, [deepV3, cheaper], candidate.pool)).v3State).toMatchObject({ address: tierAddress(500), twapTick: trueTick + 40n })
})

test('#2034: a tier too thin to trade the replacement cannot become the reference and block honest pools', async () => {
	// Active liquidity in one 0.05% tick range costs little, so it can exceed a deep pool's while holding almost no value.
	const concentrated: Tier = { fee: 500, repPerWeth: 108n, depthWeth: unit / 20n, liquidity: 10n ** 23n, tick: trueTick - 770n }
	const wrong = reportOf(150n)
	for (const tiers of [
		[deepV3, concentrated],
		[concentrated, deepV3],
	]) {
		const { candidate, inspection } = await inspect(wrong, { tiers })
		expect(inspection?.opportunity.decision).toBe('eligible')
		expect(candidate?.pool).toEqual(tierPool(deepV3))
	}
	// A 1% tier can never pass the impact limit itself, but its depth still makes it the reference.
	const deepOnePercent: Tier = { ...deepV3, fee: 10_000 }
	expect((await inspect(reportOf(100n), { tiers: [deepOnePercent, skewedTier] })).candidate).toBeUndefined()
	const paired = await inspect(wrong, { tiers: [deepOnePercent, concentrated], v2DepthWeth: 1_000n * unit })
	expect(paired.candidate?.pool).toMatchObject({ venue: 'uniswap-v2', reference: { fee: 10_000 } })
	// With no tier able to trade the replacement, the most liquid one still confirms other venues.
	const thin: Tier = { fee: 3000, depthWeth: unit / 10n }
	const fallback = await inspect(wrong, { tiers: [thin, { ...concentrated, liquidity: 10n ** 21n }], v2DepthWeth: 1_000n * unit })
	expect(fallback.candidate?.pool).toMatchObject({ venue: 'uniswap-v2', reference: { fee: 3000 } })
})

test('#2034: an unreadable V3 pool stays the reference instead of yielding to a skewed tier', async () => {
	const unreadable: Tier = { ...deepV3, unreadable: true }
	for (const tiers of [
		[unreadable, skewedTier],
		[skewedTier, unreadable],
	]) {
		const { candidate, inspection } = await inspect(reportOf(100n), { tiers })
		expect(candidate).toBeUndefined()
		expect(inspection?.opportunity).toMatchObject({ decision: 'skipped', reason: expect.stringContaining('Replacement lacks a matching V3 TWAP') })
	}
})

test('#2037: V3 rounding on a dust purchase is not price impact', async () => {
	const market = { tiers: [{ fee: 3000, depthWeth: 1_000n * unit } satisfies Tier] }
	for (const amount2 of [1n, 10n, 99n, 100n, 101n, 1_000n, 5_000n, 9_000n, 9_794n, 12_000n, 20_000n, 1_000_000n]) {
		const { candidate, risk } = await inspect(reportOf(0n, amount2), market)
		expect({ amount2, direction: candidate?.quote.direction, risk }).toEqual({ amount2, direction: 'buy-rep', risk: undefined })
	}
})

test('#2037: the purchase allowance is two base units and nothing more', async () => {
	const quote = async (buyAmount: bigint, cost: bigint) => {
		const provider = multicallProvider(network.multicall3, ({ data, to }) => {
			if (to === tierAddress(3000)) return encodeAbiParameters([{ type: 'uint160' }, { type: 'int24' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint8' }, { type: 'bool' }], [2n ** 96n, 0n, 0n, 1n, 1n, 0n, true])
			const call = decodeFunctionData({ abi: uniswapV3QuoterAbi, data })
			return encodeAbiParameters(uniswapV3QuoterAbi[0].outputs, [call.functionName === 'quoteExactOutputSingle' ? cost : call.args[0].amountIn, 0n, 0n, 0n])
		})
		return (await quoteVenue(createPublicClient({ chain: network.chain, transport: custom(provider) }), config, tierPool(deepV3), { sellAmount: buyAmount, buyAmount, replacementAmount1: unit }, 1_000n)).buyValid
	}
	for (const [amount, highest] of [
		[1n, 3n],
		[100n, 103n],
		[10_000n, 10_102n],
		[unit, unit + unit / 100n + 2n],
	] as const) {
		expect(await quote(amount, highest)).toBeTrue()
		expect(await quote(amount, highest + 1n)).toBeFalse()
	}
	// A purchase far below the marginal price stays rejected.
	expect(await quote(unit, unit - unit / 50n)).toBeFalse()
})
