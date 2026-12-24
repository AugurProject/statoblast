import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { erc20Abi, openOracleAbi, sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { createPublicClient, createWalletClient, formatUnits, privateKeyToAccount, zeroAddress, type Address, type Hex } from '@zoltar/bot-shared/ethereum'
import { http } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { encodeDeployData, mainnet, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { loadConfiguration } from '#config/configuration'
import { parseOperatorSettings, saveOperatorSettings } from '#config/settings-store'
import { executorArtifact } from '#contracts/artifacts.generated'
import { feedSettlementPayments, executeSettlement } from '#execution/settlement-execution'
import { settlementEconomics, settlementMaxFeePerGas } from '#core/settlement-strategy'
import type { SettlementRecord } from '#state/settlement-store'
import { requiresIndependentSettlement } from '#core/safety-controls'
import { calculateNextAmount1 } from '#core/strategy'
import { processPositionLifecycle } from '#execution/position-lifecycle'
import type { PositionRecord } from '#state/position-store'
import example from '../../config/operator.example.json'
import { deployContract } from '../../../../solidity/ts/testSupport/deployContract'
import { createWriteClient, writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/deployStatoblast'
import { getPendingReportId, loadOpenOracleEventState, requestPriceWithValue, wrapWeth } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../../../solidity/ts/testSupport/simulator/utils/utilities'
import { useSecurityPoolFixture } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { routerArtifact } from '../contracts/harness-artifacts.generated.ts'
import { openPositionFixture } from '../support/position-record.ts'

const unit = 10n ** 18n
const batchAbi = parseAbi(['function requestSecurityPoolPriceWithOperations(uint256 price,uint256 weth,uint256 bounty,uint256 inclusionDeadline,(uint32 gasLimit,uint256 minimumPrice,uint256 maximumPrice,uint48 deadline,(uint32 gasLimit,bytes data)[] operations) batch) payable returns(uint256)'])
const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

/** Serves the fixture chain to the bot's own HTTP transports. */
function serveChain() {
	const ethereum = fixture.base.mockWindow
	return Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const answer = async (body: { id: number; method: string; params?: unknown[] }) => {
				try {
					const result = await ethereum.requestRaw({ method: body.method, params: body.params ?? [] })
					// Anvil returns the hash shortly before the block with its receipt is readable.
					if (body.method === 'eth_sendRawTransaction') for (let attempt = 0; attempt < 400 && (await ethereum.requestRaw({ method: 'eth_getTransactionReceipt', params: [result] })) === null; attempt++) await Bun.sleep(5)
					return { jsonrpc: '2.0', id: body.id, result }
				} catch (error) {
					return { jsonrpc: '2.0', id: body.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }
				}
			}
			const body = await request.json()
			return Response.json(Array.isArray(body) ? await Promise.all(body.map(answer)) : await answer(body))
		},
	})
}

// A sponsor picks the batch gas: 600,000 is a small batch and 6,000,000 the largest a shared feed accepts.
test.each([{ batchGas: 600_000n }, { batchGas: 6_000_000n }])('#2035: the bot corrects, settles and recovers a report that carries a $batchGas gas sponsor batch', async ({ batchGas }) => {
	const sponsor = fixture.owner()
	const ethereum = fixture.base.mockWindow
	const { openOracle } = getInfraContractAddresses()
	const { priceFeed } = fixture.poolFor(fixture.base.questionId)
	const rep = getRepTokenAddress(fixture.base.genesisUniverse)
	const executor = await deployContract(sponsor, encodeDeployData({ abi: executorArtifact.abi, bytecode: `0x${executorArtifact.evm.bytecode.object}` }))
	const router = await deployContract(sponsor, encodeDeployData({ abi: routerArtifact.abi, bytecode: `0x${routerArtifact.evm.bytecode.object}` }))
	const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
	await ethereum.impersonateAccount(account.address)
	await ethereum.setBalance(account.address, 1_000n * unit)
	const bot = createWriteClient(ethereum, BigInt(account.address))

	const directory = await mkdtemp(join(tmpdir(), 'sponsor-batch-settlement-'))
	const server = serveChain()
	try {
		const endpoint = `http://127.0.0.1:${server.port}`
		const settingsFile = join(directory, 'operator.json')
		const runtime = { ...example.runtime, historyFile: join(directory, 'history.jsonl'), positionFile: join(directory, 'positions.json'), priceHistoryFile: join(directory, 'prices.jsonl') }
		await saveOperatorSettings(settingsFile, parseOperatorSettings({ ...example, network: 'mainnet', networkConfigured: true, connectivity: { publicRpcUrls: [endpoint], quorumRpcUrls: [], readRpcUrl: endpoint }, submission: { ...example.submission, mode: 'public' }, runtime }))
		const config = { ...(await loadConfiguration(settingsFile)), executor, openOracle }
		const weth = config.network.weth
		const balance = (token: Address) => bot.readContract({ abi: erc20Abi, address: token, functionName: 'balanceOf', args: [account.address] })
		const transfer = (token: Address, to: Address, amount: bigint) => writeContractAndWait(sponsor, () => sponsor.writeContract({ abi: erc20Abi, address: token, functionName: 'transfer', args: [to, amount] }))

		// The swap harness trades one REP for one WETH, which is the true price here.
		await transfer(weth, router, 100n * unit)
		await transfer(rep, account.address, 20n * unit)
		await wrapWeth(bot, 20n * unit)
		for (const token of [weth, rep]) {
			await approveToken(sponsor, token, priceFeed)
			await approveToken(bot, token, executor)
			await writeContractAndWait(bot, () => bot.writeContract({ abi: openOracleAbi, address: openOracle, functionName: 'approveInternal', args: [executor, token, 2n ** 256n - 1n] }))
		}

		// The sponsor reports 1.5 REP per WETH and attaches a batch, which raises the callback limit.
		const bounty = unit / 2n
		const timestamp = (await sponsor.getBlock()).timestamp
		const inclusionDeadline = timestamp + 120n
		const deadline = timestamp + 100_000n
		await writeContractAndWait(sponsor, () =>
			sponsor.writeContract({
				abi: batchAbi,
				address: priceFeed,
				functionName: 'requestSecurityPoolPriceWithOperations',
				args: [(3n * unit) / 2n, unit, bounty, inclusionDeadline, { gasLimit: batchGas, minimumPrice: 1n, maximumPrice: 2n ** 200n, deadline, operations: [{ gasLimit: 1n, data: '0x00000000' }] }],
				value: bounty,
				gas: 9_000_000n,
			}),
		)
		const reportId = await getPendingReportId(sponsor, priceFeed)
		const report = (await loadOpenOracleEventState(sponsor, reportId)).latest
		expect(report.game.callbackGasLimit).toBe(4_000_000n + batchGas)
		expect(requiresIndependentSettlement(report.game.callbackGasLimit)).toBeFalse()

		// Correct: hedge the mispriced REP and replace the report at the true price.
		await ethereum.advanceTime(12n)
		const stake = calculateNextAmount1(report.game)
		const before = { rep: await balance(rep), weth: await balance(weth) }
		const { hash: parentHash, number: parentNumber, timestamp: parentTimestamp } = await bot.getBlock()
		if (parentHash == null || parentNumber === undefined) throw new Error('Parent block missing')
		await writeContractAndWait(bot, () =>
			bot.writeContract({
				abi: executorArtifact.abi,
				address: executor,
				functionName: 'hedgeAndDispute',
				args: [
					{ expectedParentBlockHash: parentHash, hedgeWethLimitAttoEth: report.game.currentAmount2, newAmount1: stake, newAmount2: stake, openOracle, partialSell: false, poolFee: 3_000, router, swapDeadline: parentTimestamp + 1_000n, venue: 0 },
					getOpenOracleGameTuple(report.game),
					getOpenOracleHelperTuple(report.helper),
					{ blockNumber: parentNumber, blockNumberBound: 0n, blockTimestamp: 0n, blockTimestampBound: 0n },
				],
			}),
		)
		const corrected = (await loadOpenOracleEventState(sponsor, reportId)).latest.game
		expect(corrected.currentReporter.toLowerCase()).toBe(account.address.toLowerCase())
		expect(corrected.callbackGasLimit).toBe(report.game.callbackGasLimit)

		// Settle: the production lifecycle signs one settle-and-withdraw transaction without another settler.
		const primary = createPublicClient({ chain: mainnet, transport: http(endpoint) })
		const wallet = createWalletClient({ account, chain: mainnet, transport: http(endpoint) })
		let position: PositionRecord = openPositionFixture({
			account: account.address,
			lockedToken: formatUnits(stake, 18),
			lockedWeth: formatUnits(stake, 18),
			reportAmount1: stake.toString(),
			reportAmount2: stake.toString(),
			reportDisputeIndex: (corrected.numReports - 1n).toString(),
			reportFeePercentage: corrected.feePercentage.toString(),
			reportId: reportId.toString(),
			token: rep,
		})
		const overdue: boolean[] = []
		const run = async () =>
			processPositionLifecycle(
				primary,
				[primary],
				wallet,
				config,
				position,
				await primary.getBlockNumber(),
				async updated => {
					position = updated
				},
				() => {},
				() => false,
				waiting => overdue.push(waiting),
			)
		expect(await run()).toBe('waiting')
		await ethereum.advanceTime(corrected.settlementTime)
		const ethBeforeSettlement = await bot.getBalance({ address: account.address })
		expect(await run()).toBe('progressed')
		expect(overdue).toEqual([false, false])
		expect(position.status).toBe('closed-pending-finality')

		const hash: Hex | undefined = position.lifecycleTransactionHashes[0]
		if (hash === undefined) throw new Error('Settlement transaction missing')
		const receipt = await primary.getTransactionReceipt({ hash })
		const { gas } = await primary.getTransaction({ hash })
		expect(receipt.status).toBe('success')
		if (receipt.effectiveGasPrice === undefined) throw new Error('Settlement gas price missing')
		expect(gas).toBe(((900_000n + corrected.callbackGasLimit) * 12n) / 10n + 10_000n)
		expect(gas).toBeLessThanOrEqual(2n ** 24n)

		// Recover: the feed took the corrected price, and the stake came back.
		expect((await loadOpenOracleEventState(sponsor, reportId)).latest.game.settlementTimestamp).not.toBe(0n)
		expect(await sponsor.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, functionName: 'lastPrice' })).toBe(unit)
		// 1.5 REP sold for 1.5 WETH pays for the 1 WETH report side; only the 1% and protocol dispute fees are lost.
		expect((await balance(weth)) + (await balance(rep))).toBeGreaterThan(before.weth + before.rep)
		const reward = (await bot.getBalance({ address: account.address })) - ethBeforeSettlement + receipt.gasUsed * receipt.effectiveGasPrice
		// The position's own settlement bypasses the feed, so it earns no bounty and the sponsor gets the whole amount back.
		expect(reward).toBe(0n)
		expect(await bot.readContract({ abi: openOracleAbi, address: openOracle, functionName: 'tokenHolder', args: [sponsor.account.address, zeroAddress] })).toBe(bounty + 1n)

		for (let block = 0; block < 12; block++) await ethereum.request({ method: 'evm_mine', params: [] })
		expect(await run()).toBe('processed')
		expect(position.status).toBe('closed')
	} finally {
		await server.stop(true)
		await rm(directory, { recursive: true, force: true })
	}
}, 600_000)

test('settles a shared-feed report through its feed and earns the payment the feed quotes', async () => {
	const sponsor = fixture.owner()
	const ethereum = fixture.base.mockWindow
	const { openOracle } = getInfraContractAddresses()
	const { priceFeed } = fixture.poolFor(fixture.base.questionId)
	const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
	await ethereum.setBalance(account.address, 1_000n * unit)
	const directory = await mkdtemp(join(tmpdir(), 'feed-settlement-'))
	const server = serveChain()
	try {
		const endpoint = `http://127.0.0.1:${server.port}`
		const settingsFile = join(directory, 'operator.json')
		const runtime = { ...example.runtime, historyFile: join(directory, 'history.jsonl'), positionFile: join(directory, 'positions.json'), priceHistoryFile: join(directory, 'prices.jsonl') }
		await saveOperatorSettings(settingsFile, parseOperatorSettings({ ...example, network: 'mainnet', networkConfigured: true, connectivity: { publicRpcUrls: [endpoint], quorumRpcUrls: [], readRpcUrl: endpoint }, submission: { ...example.submission, mode: 'public' }, runtime }))
		const config = { ...(await loadConfiguration(settingsFile)), openOracle }
		for (const token of [config.network.weth, getRepTokenAddress(fixture.base.genesisUniverse)]) await approveToken(sponsor, token, priceFeed)
		await requestPriceWithValue(sponsor, priceFeed, unit, unit)
		const reportId = await getPendingReportId(sponsor, priceFeed)
		const report = (await loadOpenOracleEventState(sponsor, reportId)).latest
		const client = createPublicClient({ chain: mainnet, transport: http(endpoint) })
		const wallet = createWalletClient({ account, chain: mainnet, transport: http(endpoint) })
		const head = async () => {
			const block = await client.getBlock()
			if (block.number === undefined || block.baseFeePerGas === undefined) throw new Error('Block missing')
			return { baseFeePerGas: block.baseFeePerGas, number: block.number }
		}
		const paymentAt = async (block: { baseFeePerGas: bigint; number: bigint }) => (await feedSettlementPayments([client], config, [report], block)).get(reportId.toString())
		// The payment grows every second, so place both blocks exactly instead of advancing from a clock that may have ticked.
		const eligibleAt = report.game.reportTimestamp + report.game.settlementTime
		await ethereum.setTime(eligibleAt)
		expect(await paymentAt(await head())).toBe(0n)
		await ethereum.setTime(eligibleAt + 150n)
		const block = await head()
		const payment = await paymentAt(block)
		// Half of the ramp offers a quarter of the bounty.
		expect(payment).toBeGreaterThanOrEqual(unit / 4n)
		if (payment === undefined) throw new Error('Payment missing')
		// The feed refuses settlements above the report's base-fee ceiling.
		expect(await paymentAt({ ...block, baseFeePerGas: 10n ** 15n })).toBe(0n)

		const maxFeePerGas = settlementMaxFeePerGas(block.baseFeePerGas, config.settlement)
		const { gas, projectedGasCostAttoEth } = settlementEconomics({ callbackGasLimit: report.game.callbackGasLimit, gasPrice: 1n, maxFeePerGas, rewardAttoEth: payment, settings: config.settlement, throughFeed: true })
		const records: SettlementRecord[] = []
		const record = await executeSettlement(
			{ baseFeePerGas: block.baseFeePerGas, blockNumber: block.number, client, config, isPaused: () => false, maxFeePerGas, persist: async entry => void records.push(entry), readClients: [client], track: () => {}, wallet },
			{ coordinator: priceFeed, gas, projectedGasCostAttoEth, report, rewardAttoEth: payment, target: priceFeed, token: report.game.token2, tokenSymbol: 'REP' },
		)
		expect(record.status).toBe('confirmed')
		expect(record.transactionIntent.to.toLowerCase()).toBe(priceFeed.toLowerCase())
		// OpenOracle keeps a one-unit marker in a balance's first credit, and the payment grew until inclusion.
		const earned = await client.readContract({ abi: openOracleAbi, address: openOracle, functionName: 'tokenHolder', args: [account.address, zeroAddress] })
		expect(earned).toBeGreaterThan(payment)
		expect(earned).toBeLessThan(unit)
	} finally {
		await server.stop(true)
		await rm(directory, { recursive: true, force: true })
	}
}, 600_000)
