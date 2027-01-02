import { describe, expect, test } from 'bun:test'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import { createPublicClient, encodeAbiParameters, getAddress, type Address, type EIP1193Provider, type Hex } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { OPEN_ORACLE_REPORT_DISPUTED_TOPIC, type OpenOracleStatePreimage } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { replacementDisputeWithQuorum } from '#execution/recovery-support'
import { calculateNextAmount1 } from '#core/strategy'
import { packedStatePreimage } from '../support/packed-state.ts'

const feed = getAddress('0x0000000000000000000000000000000000000001')
const openOracle = getAddress('0x0000000000000000000000000000000000000003')
const signer = getAddress('0x0000000000000000000000000000000000000004')
const rival = getAddress('0x0000000000000000000000000000000000000005')
const reportId = 7n
const ownBlock = 100n
const head = 120n

const transactionHash = (round: number): Hex => `0x${round.toString(16).padStart(64, '0')}`
const blockHash = (block: bigint, fork = 'a'): Hex => `0x${fork}${block.toString(16).padStart(63, '0')}`
const quantity = (value: bigint | number): Hex => `0x${value.toString(16)}`
const ownHash = transactionHash(1)

type Game = OpenOracleStatePreimage['game']
type Round = { amount2: bigint; block: bigint; logIndex?: number; reporter: Address }

/** The report right after creation. */
function createdReport(overrides: Partial<Game> = {}): OpenOracleStatePreimage {
	return {
		game: {
			callbackContract: feed,
			callbackGasLimit: 1_000_000n,
			currentAmount1: 1_000n,
			currentAmount2: 2_000n,
			currentReporter: rival,
			disputeDelay: 0n,
			escalationHalt: 1_000_000n,
			feePercentage: 20n,
			flags: 5n,
			lastReportOppoTime: 0n,
			multiplier: 140n,
			numReports: 0n,
			protocolFee: 30n,
			protocolFeeRecipient: feed,
			reportTimestamp: 1_000n,
			settlementTime: 300n,
			settlementTimestamp: 0n,
			settlerRewardAttoEth: 1n,
			token1: getAddress('0x0000000000000000000000000000000000000006'),
			token2: getAddress('0x0000000000000000000000000000000000000007'),
			...overrides,
		},
		helper: { blockNumber: 90n, blockTimestamp: 1_000n, creator: feed, reportId },
	}
}

function disputedLog(state: OpenOracleStatePreimage, { block, fork, index, hash }: { block: bigint; fork?: string; hash: Hex; index: number }) {
	return {
		address: openOracle,
		blockHash: blockHash(block, fork),
		blockNumber: quantity(block),
		data: packedStatePreimage(state),
		logIndex: quantity(index),
		removed: false,
		topics: [OPEN_ORACLE_REPORT_DISPUTED_TOPIC, encodeAbiParameters([{ type: 'uint256' }], [reportId])],
		transactionHash: hash,
		transactionIndex: '0x0',
	}
}

type Log = ReturnType<typeof disputedLog>

/** Applies OpenOracle's escalation round by round; round 1 is the position's own dispute. */
function disputes(rounds: readonly Round[], overrides?: Partial<Game>) {
	let stored = createdReport(overrides)
	const states: OpenOracleStatePreimage[] = []
	const logs = rounds.map((round, index) => {
		const game = { ...stored.game, currentAmount1: calculateNextAmount1(stored.game), currentAmount2: round.amount2, currentReporter: round.reporter, lastReportOppoTime: round.block, reportTimestamp: 1_000n + round.block }
		stored = { ...stored, game }
		states.push(stored)
		return disputedLog(stored, { block: round.block, hash: transactionHash(index + 1), index: round.logIndex ?? index })
	})
	const [ownState] = states
	if (ownState === undefined) throw new Error('Expected the own dispute')
	const own = { account: signer, amount1: ownState.game.currentAmount1, amount2: ownState.game.currentAmount2, blockNumber: ownBlock, transactionHash: ownHash }
	return { logs, own, states, stored }
}

type ReaderOptions = { changesDuringRead?: boolean; failure?: Error; headHash?: Hex; ignoresFilter?: boolean; requests?: { address: unknown; fromBlock: bigint; toBlock: bigint; topics: unknown }[] }

function reader(logs: () => readonly Log[], { changesDuringRead = false, failure, headHash = blockHash(head), ignoresFilter = false, requests }: ReaderOptions = {}) {
	let blockReads = 0
	const provider: EIP1193Provider = {
		request: async ({ method, params }) => {
			if (!Array.isArray(params)) throw new Error(`Missing parameters for ${method}`)
			if (method === 'eth_getBlockByNumber') {
				blockReads++
				return { baseFeePerGas: '0x1', hash: changesDuringRead && blockReads > 1 ? blockHash(head, 'c') : headHash, number: params[0], timestamp: '0x64', transactions: [] }
			}
			if (method !== 'eth_getLogs') throw new Error(`Unexpected RPC method ${method}`)
			if (failure !== undefined) throw failure
			const filter = params[0]
			const fromBlock = BigInt(filter.fromBlock)
			const toBlock = BigInt(filter.toBlock)
			requests?.push({ address: filter.address, fromBlock, toBlock, topics: filter.topics })
			return ignoresFilter ? logs() : logs().filter(log => BigInt(log.blockNumber) >= fromBlock && BigInt(log.blockNumber) <= toBlock)
		},
	}
	return createPublicClient({ chain: mainnet, transport: custom(provider) })
}

const endpoints = ['https://one.example', 'https://two.example', 'https://three.example']

function search(readers: readonly ReturnType<typeof reader>[], chain: Pick<ReturnType<typeof disputes>, 'own' | 'stored'>, rpcQuorum: 1 | 2 = 1, atBlock = head) {
	const [readRpcUrl = '', ...quorumRpcUrls] = endpoints.slice(0, readers.length)
	return replacementDisputeWithQuorum(readers, { connectivity: { publicRpcUrls: [readRpcUrl], readRpcUrl }, openOracle, quorumRpcUrls, rpcQuorum }, chain.stored, chain.own, atBlock)
}

const own: Round = { amount2: 2_500n, block: ownBlock, reporter: signer }

describe('replacement dispute search', () => {
	test('reads the only replacement from the filtered events of its one report', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		const requests: NonNullable<ReaderOptions['requests']> = []
		const result = await search([reader(() => chain.logs, { requests })], chain)
		expect(result).toEqual({ blockHash: blockHash(head), dispute: { amount1: 1_960n, amount2: 1_900n, blockHash: blockHash(104n), blockNumber: 104n, logIndex: 1n } })
		expect(requests).toEqual([{ address: openOracle, fromBlock: ownBlock, toBlock: head, topics: [OPEN_ORACLE_REPORT_DISPUTED_TOPIC, encodeAbiParameters([{ type: 'uint256' }], [reportId])] }])
	})

	test('uses the first of two replacements', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }, { amount2: 3_000n, block: 110n, reporter: signer }])
		expect((await search([reader(() => chain.logs)], chain)).dispute).toMatchObject({ amount1: 1_960n, amount2: 1_900n })
	})

	test('follows log order when the disputes share a block', async () => {
		const chain = disputes([
			{ ...own, logIndex: 4 },
			{ amount2: 1_900n, block: ownBlock, logIndex: 9, reporter: rival },
			{ amount2: 3_000n, block: ownBlock, logIndex: 12, reporter: rival },
		])
		expect((await search([reader(() => [...chain.logs].reverse())], chain)).dispute).toMatchObject({ amount1: 1_960n, amount2: 1_900n, logIndex: 9n })
	})

	test('ignores an earlier dispute in the block of the own dispute', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		const earlier = disputedLog(createdReport({ currentReporter: signer }), { block: ownBlock, hash: transactionHash(99), index: 0 })
		const logs = [earlier, ...chain.logs.map((log, index) => ({ ...log, logIndex: quantity(index + 1) }))]
		expect((await search([reader(() => logs)], chain)).dispute).toMatchObject({ amount1: 1_960n, amount2: 1_900n })
	})

	test('separates two disputes by the same signer by their transactions', async () => {
		const chain = disputes([own, { amount2: 2_500n, block: 104n, reporter: signer }, { amount2: 3_000n, block: 110n, reporter: rival }])
		expect((await search([reader(() => chain.logs)], chain)).dispute).toMatchObject({ amount1: 1_960n, amount2: 2_500n })
		const [, second] = chain.states
		if (second === undefined) throw new Error('Expected the second dispute')
		const secondOwn = { account: signer, amount1: second.game.currentAmount1, amount2: second.game.currentAmount2, blockNumber: 104n, transactionHash: transactionHash(2) }
		expect((await search([reader(() => chain.logs)], { ...chain, own: secondOwn })).dispute).toMatchObject({ amount1: 2_744n, amount2: 3_000n })
	})

	test.each([
		{ escalationHalt: 1_000_000n, label: 'before the halt', replaced: 1_960n },
		{ escalationHalt: 1_500n, label: 'up to the halt', replaced: 1_500n },
		{ escalationHalt: 1_400n, label: 'by one unit at the halt', replaced: 1_401n },
		{ escalationHalt: 500n, label: 'by one unit after the halt', replaced: 1_002n },
	])('accepts a replacement that escalates $label', async ({ escalationHalt, replaced }) => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }], { escalationHalt })
		expect((await search([reader(() => chain.logs)], chain)).dispute).toMatchObject({ amount1: replaced, amount2: 1_900n })
	})

	test('finds a replacement beyond the first log range and stops there', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 400n, reporter: rival }, { amount2: 3_000n, block: 900n, reporter: rival }])
		const requests: NonNullable<ReaderOptions['requests']> = []
		expect((await search([reader(() => chain.logs, { requests })], chain, 1, 1_000n)).dispute).toMatchObject({ amount2: 1_900n, blockNumber: 400n })
		expect(requests.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])).toEqual([
			[100n, 355n],
			[356n, 611n],
		])
	})

	test.each([
		{ label: 'every event', present: () => false },
		{ label: 'the own event', present: (index: number) => index > 0 },
		{ label: 'the events after the own one', present: (index: number) => index === 0 },
	])('waits while providers lack $label and succeeds once the logs are available', async ({ present }) => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }, { amount2: 3_000n, block: 110n, reporter: rival }])
		let complete = false
		const logs = () => chain.logs.filter((_log, index) => complete || present(index))
		const readers = [reader(logs), reader(logs)]
		await expect(search(readers, chain)).rejects.toThrow('replacement dispute event is not yet available')
		complete = true
		expect((await search(readers, chain)).dispute).toMatchObject({ amount1: 1_960n, amount2: 1_900n })
	})

	test('never takes a later replacement for the missing first one', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }, { amount2: 3_000n, block: 110n, reporter: rival }])
		await expect(search([reader(() => chain.logs.filter((_log, index) => index !== 1))], chain)).rejects.toThrow("does not directly follow the position's dispute")
	})

	test('a provider without the event does not count toward the quorum', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		const complete = () => reader(() => chain.logs)
		const empty = () => reader(() => [])
		expect((await search([complete(), empty()], chain)).dispute).toMatchObject({ amount2: 1_900n })
		expect((await search([complete(), empty(), complete()], chain, 2)).dispute).toMatchObject({ amount2: 1_900n })
		const failure = search([complete(), empty()], chain, 2)
		await expect(failure).rejects.toThrow('not yet available from enough read RPC endpoints')
		await expect(failure).rejects.not.toBeInstanceOf(ConnectivityDegradedError)
	})

	test('a provider whose logs are pruned has no event, while an unreachable one is a connectivity failure', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		const pruned = () => reader(() => [], { failure: Object.assign(new Error('Pruned history unavailable'), { code: 4444 }) })
		const offline = () => reader(() => [], { failure: new ConnectivityDegradedError('RPC connection unavailable') })
		await expect(search([pruned()], chain)).rejects.toThrow('not yet available')
		await expect(search([offline()], chain)).rejects.toBeInstanceOf(ConnectivityDegradedError)
		expect((await search([reader(() => chain.logs), pruned(), offline()], chain)).dispute).toMatchObject({ amount2: 1_900n })
	})

	test('rejects providers that return different events', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }, { amount2: 3_000n, block: 110n, reporter: rival }])
		const other = disputes([own, { amount2: 1_901n, block: 104n, reporter: rival }, { amount2: 3_000n, block: 110n, reporter: rival }])
		await expect(search([reader(() => chain.logs), reader(() => other.logs)], chain)).rejects.toThrow('RPC disagreement')
	})

	test('rejects a reorganization during or between the reads', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		await expect(search([reader(() => chain.logs, { changesDuringRead: true })], chain)).rejects.toThrow('changed during replacement dispute snapshot')
		await expect(search([reader(() => chain.logs), reader(() => chain.logs, { headHash: blockHash(head, 'c') })], chain)).rejects.toThrow('RPC disagreement')
		const moved = chain.logs.map(log => ({ ...log, blockHash: blockHash(BigInt(log.blockNumber), 'c') }))
		await expect(search([reader(() => chain.logs), reader(() => moved)], chain)).rejects.toThrow('RPC disagreement')
		const atHead = disputes([own, { amount2: 1_900n, block: head, reporter: rival }])
		const orphaned = atHead.logs.map(log => ({ ...log, blockHash: blockHash(BigInt(log.blockNumber), 'c') }))
		await expect(search([reader(() => orphaned)], atHead)).rejects.toThrow('different canonical block')
		await expect(search([reader(() => chain.logs.map(log => ({ ...log, removed: true })))], chain)).rejects.toThrow('is not canonical')
	})

	test('rejects an event that contradicts the journal or the stored report', async () => {
		const chain = disputes([own, { amount2: 1_900n, block: 104n, reporter: rival }])
		const [ownLog, nextLog] = chain.logs
		const [, nextState] = chain.states
		if (ownLog === undefined || nextLog === undefined || nextState === undefined) throw new Error('Expected two disputes')
		const withNext = (changes: Partial<Log>) => [reader(() => [ownLog, { ...nextLog, ...changes }], { ignoresFilter: true })]
		const withGame = (changes: Partial<Game>) => withNext({ data: packedStatePreimage({ ...nextState, game: { ...nextState.game, ...changes } }) })
		await expect(search(withNext({ address: feed }), chain)).rejects.toThrow('outside the requested filter')
		await expect(search(withNext({ topics: [OPEN_ORACLE_REPORT_DISPUTED_TOPIC, encodeAbiParameters([{ type: 'uint256' }], [8n])] }), chain)).rejects.toThrow('outside the requested filter')
		await expect(search(withNext({ blockNumber: quantity(head + 1n) }), chain)).rejects.toThrow('outside the requested filter')
		await expect(search(withNext({ data: '0x1234' }), chain)).rejects.toThrow('235 bytes')
		for (const changes of [{ token2: feed }, { feePercentage: 21n }, { currentAmount2: 0n }, { settlementTimestamp: 1n }]) await expect(search(withGame(changes), chain)).rejects.toThrow('does not match the stored report')
		for (const changes of [{ currentAmount1: 1_961n }, { currentAmount2: 1_901n }, { currentReporter: signer }]) await expect(search(withGame(changes), chain)).rejects.toThrow("does not directly follow the position's dispute")
		for (const changes of [{ amount1: 1_399n }, { amount2: 2_501n }, { account: rival }]) await expect(search([reader(() => chain.logs)], { ...chain, own: { ...chain.own, ...changes } })).rejects.toThrow('does not match the position journal')
	})
})
