// A small AMM market with funded liquidity, trades, and a direct purchase, seeded into temporary tables, plus the API reads its tests share.
import { registerShareIds } from '../../src/share-token-ids.ts'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { expect } from 'bun:test'
import { SQL } from 'bun'
import { handleApi } from '../../src/api.ts'
import { initializeSchema } from '../../src/schema.ts'
import { requirePostgresUrl } from './postgres-fixtures.ts'
import { encodedAmmPairTransfer } from './amm-pair-transfer.ts'

export const chainId = 1
export const zero = `0x${'0'.repeat(40)}`
export const address = (digit: string) => `0x${digit.repeat(40)}`
export const hash = (value: number) => `0x${value.toString(16).padStart(64, '0')}`
export const router = address('a')
export const pair = address('b')
export const otherPair = `0x${'ab'.repeat(20)}`
export const securityPool = address('e')
export const services = address('f')
export const settlement = address('7')
export const weth = address('8')
export const pool = address('c')
export const shareToken = address('d')
export const trader = address('1')
export const liquidityProvider = address('2')
export const swapper = address('3')
export const settler = address('4')
export const directBuyer = address('5')
export const now = 1_767_225_600
// LP transfers are decoded through the pair ABI, so the stored payload keys follow the compiled ERC-20 event.
export const lpTransfer = (from: string, to: string, value: bigint) => encodedAmmPairTransfer(from, to, value).arguments
export const blocks = [
	{ number: 1, hash: hash(1001), timestamp: now - 200_000 },
	{ number: 2, hash: hash(1002), timestamp: now - 100 },
	{ number: 3, hash: hash(1003), timestamp: now },
] as const

export type LogFixture = { readonly block: 1 | 2 | 3; readonly tx: number; readonly logIndex: number; readonly emitter: string; readonly name: string; readonly data: Record<string, unknown> }

export const batch = (from: string, to: string, ids: readonly number[], values: readonly number[]) => ({ operator: router, from, to, ids: ids.map(outcome => getShareId(0n, outcome).toString()), values: values.map(String) })
export const single = (from: string, to: string, outcome: number, value: number, universe = 0n) => ({ operator: router, from, to, id: getShareId(universe, outcome).toString(), value: String(value) })
export const swap = (sender: string, yesForNo: boolean, exactOutput: boolean, amountIn: number, amountOut: number) => ({ sender, recipient: sender, yesForNo, exactOutput, amountIn: String(amountIn), amountOut: String(amountOut), feeBps: '0', resultingYesReserve: '1000', resultingNoReserve: '1000' })

// Router-funded liquidity, a router enter and exit, a direct share swap, and a settlement redemption.
const poolAndShareLogs: readonly LogFixture[] = [
	{ block: 1, tx: 1, logIndex: 1, emitter: pool, name: 'CompleteSetCreated', data: { creator: services, settlementProvidedRawCollateral: String(100n), completeSetsMintedAttoShares: String(100n), resultingShareTokenSupplyAttoShares: String(100n), resultingSettlementRawCollateral: String(100n) } },
	{ block: 1, tx: 1, logIndex: 2, emitter: shareToken, name: 'TransferBatch', data: { ...batch(zero, router, [0, 1, 2], [100, 100, 100]), operator: pool } },
	{ block: 1, tx: 1, logIndex: 3, emitter: securityPool, name: 'CompleteSetsFunded', data: { universeId: '0', questionId: '42', recipient: router, cashRawCollateral: String(100n), shares: '100', purchaseFeeRawCollateral: String(5n) } },
	{ block: 1, tx: 1, logIndex: 4, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 1, 100) },
	{ block: 1, tx: 1, logIndex: 5, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 2, 100) },
	{ block: 1, tx: 1, logIndex: 9, emitter: shareToken, name: 'TransferBatch', data: batch(router, liquidityProvider, [0, 1, 2], [100, 0, 0]) },
	{ block: 1, tx: 2, logIndex: 11, emitter: pool, name: 'CompleteSetCreated', data: { creator: services, settlementProvidedRawCollateral: String(10n), completeSetsMintedAttoShares: String(10n), resultingShareTokenSupplyAttoShares: String(110n), resultingSettlementRawCollateral: String(110n) } },
	{ block: 1, tx: 2, logIndex: 12, emitter: shareToken, name: 'TransferBatch', data: { ...batch(zero, router, [0, 1, 2], [10, 10, 10]), operator: pool } },
	{ block: 1, tx: 2, logIndex: 13, emitter: securityPool, name: 'CompleteSetsFunded', data: { universeId: '0', questionId: '42', recipient: router, cashRawCollateral: String(10n), shares: '10', purchaseFeeRawCollateral: String(3n) } },
	{ block: 1, tx: 2, logIndex: 14, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 2, 10) },
	{ block: 1, tx: 2, logIndex: 15, emitter: shareToken, name: 'TransferSingle', data: single(pair, router, 1, 6) },
	{ block: 1, tx: 2, logIndex: 17, emitter: shareToken, name: 'TransferBatch', data: batch(router, trader, [0, 1], [10, 16]) },
	{ block: 2, tx: 3, logIndex: 20, emitter: shareToken, name: 'TransferBatch', data: batch(trader, router, [0, 1], [4, 16]) },
	{ block: 2, tx: 3, logIndex: 21, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 1, 6) },
	{ block: 2, tx: 3, logIndex: 22, emitter: shareToken, name: 'TransferSingle', data: single(pair, router, 2, 4) },
	{ block: 2, tx: 3, logIndex: 24, emitter: shareToken, name: 'TransferBatch', data: batch(router, zero, [0, 1, 2], [4, 4, 4]) },
	{ block: 2, tx: 3, logIndex: 25, emitter: pool, name: 'CompleteSetRedeemed', data: { redeemer: router, completeSetsBurnedAttoShares: String(4n), settlementRedeemedRawCollateral: String(4n), resultingShareTokenSupplyAttoShares: String(1000n), resultingSettlementRawCollateral: String(1000n) } },
	{ block: 2, tx: 3, logIndex: 26, emitter: shareToken, name: 'TransferSingle', data: single(router, trader, 1, 6) },
	{ block: 1, tx: 6, logIndex: 50, emitter: shareToken, name: 'TransferSingle', data: single(zero, settler, 1, 2) },
	{ block: 1, tx: 9, logIndex: 61, emitter: pool, name: 'CompleteSetCreated', data: { creator: services, settlementProvidedRawCollateral: String(7n), completeSetsMintedAttoShares: String(7n), resultingShareTokenSupplyAttoShares: String(117n), resultingSettlementRawCollateral: String(117n) } },
	{ block: 1, tx: 9, logIndex: 62, emitter: shareToken, name: 'TransferBatch', data: { ...batch(zero, directBuyer, [0, 1, 2], [7, 7, 7]), operator: pool } },
	{ block: 1, tx: 9, logIndex: 63, emitter: securityPool, name: 'CompleteSetsFunded', data: { universeId: '0', questionId: '42', recipient: directBuyer, cashRawCollateral: String(7n), shares: '7', purchaseFeeRawCollateral: String(2n) } },
]

// The settlement redemption closes trading, so only the tests about a resolved market insert it.
export const settlementLogs: readonly LogFixture[] = [
	{ block: 2, tx: 5, logIndex: 40, emitter: shareToken, name: 'TransferSingle', data: single(settler, zero, 1, 2) },
	{ block: 2, tx: 5, logIndex: 41, emitter: pool, name: 'SharesRedeemed', data: { redeemer: settler, winningSharesBurnedAttoShares: String(2n), settlementRedeemedRawCollateral: String(2n), resultingShareTokenSupplyAttoShares: String(1000n), resultingSettlementRawCollateral: String(1000n) } },
]

const pairLogs: readonly LogFixture[] = [
	{ block: 1, tx: 1, logIndex: 6, emitter: pair, name: 'Transfer', data: lpTransfer(zero, `0x${'0'.repeat(39)}1`, 1n) },
	{ block: 1, tx: 1, logIndex: 8, emitter: pair, name: 'LiquidityInitialized', data: { provider: router, recipient: liquidityProvider, yesAmount: '100', noAmount: '100', liquidity: '99' } },
	{ block: 1, tx: 1, logIndex: 7, emitter: pair, name: 'Transfer', data: lpTransfer(zero, liquidityProvider, 99n) },
	{ block: 1, tx: 2, logIndex: 16, emitter: pair, name: 'Swap', data: swap(router, false, false, 10, 6) },
	{ block: 2, tx: 3, logIndex: 23, emitter: pair, name: 'Swap', data: swap(router, true, true, 6, 4) },
	{ block: 2, tx: 4, logIndex: 30, emitter: pair, name: 'Swap', data: swap(swapper, true, false, 3, 2) },
	{ block: 2, tx: 4, logIndex: 31, emitter: pair, name: 'Sync', data: { yesReserve: '1000', noReserve: '1000' } },
]

const blockHashes = { 1: blocks[0].hash, 2: blocks[1].hash, 3: blocks[2].hash }

type Row = Record<string, unknown>
type MarketDetail = { readonly data: { readonly summary: Row; readonly activity: { readonly items: Row[]; readonly hasMore: boolean; readonly nextCursor: string }; readonly lpPositions: Row[] } }
type MarketCatalog = { readonly data: { readonly items: Row[] } }
type AccountPositions = { readonly data: { readonly lp_positions: Row[]; readonly trading_pnl: { readonly items: Row[]; readonly truncated: boolean } } }

const openMarket = async (connection: SQL) => {
	const fundingTransaction = async (id: number, payer: string, to: string, functionName: string, value = 0n) => {
		await connection`INSERT INTO transactions (chain_id, block_hash, hash, block_number, transaction_index, from_address, to_address, value, canonical, status)
				VALUES (${chainId}, ${blocks[0].hash}, ${hash(id)}, 1, ${id}, ${payer}, ${to}, ${value.toString()}, true, 'success')`
		await connection`INSERT INTO actions (chain_id, block_hash, tx_hash, contract_address, function_name, decode_status)
				VALUES (${chainId}, ${blocks[0].hash}, ${hash(id)}, ${to}, ${functionName}, 'decoded')`
	}
	const insertLogs = async (items: readonly LogFixture[]) => {
		for (const item of items)
			await connection`
					INSERT INTO logs (chain_id, tx_hash, block_hash, block_number, transaction_index, log_index, emitter_address, event_name, arguments, decode_status, canonical)
					VALUES (${chainId}, ${hash(item.tx)}, ${blockHashes[item.block]}, ${item.block}, ${item.tx}, ${item.logIndex}, ${item.emitter}, ${item.name}, ${JSON.stringify(item.data)}::text::jsonb, 'decoded', true)
				`
		for (const item of items.filter(log => log.emitter === pair || log.emitter === otherPair))
			await connection`
					INSERT INTO amm_trade_events (chain_id, block_hash, tx_hash, log_index, block_number, market_address, event_name, event_data, canonical)
					VALUES (${chainId}, ${blockHashes[item.block]}, ${hash(item.tx)}, ${item.logIndex}, ${item.block}, ${item.emitter}, ${item.name}, ${JSON.stringify(item.data)}::text::jsonb, true)
				`
		for (const item of items.filter(log => log.emitter === pool))
			await connection`
					INSERT INTO pool_state_events (chain_id, block_hash, tx_hash, log_index, block_number, pool_address, event_name, state, canonical)
					VALUES (${chainId}, ${blockHashes[item.block]}, ${hash(item.tx)}, ${item.logIndex}, ${item.block}, ${pool}, ${item.name},
						${JSON.stringify({ shareTokenSupplyAttoShares: item.data['resultingShareTokenSupplyAttoShares'], resultingSettlementRawCollateral: item.data['resultingSettlementRawCollateral'] })}::text::jsonb, true)
				`
	}
	const read = async (path: string) => {
		const response = await handleApi(new Request(`http://localhost/api/v1/state/${path}`), connection)
		expect(response?.status).toBe(200)
		return await response?.json()
	}
	const account = async (owner: string) => (await read(`address-security-pool?chainId=${chainId}&address=${owner}`)) as AccountPositions
	const pnl = async (owner: string) => (await account(owner)).data.trading_pnl
	return {
		connection,
		fundingTransaction,
		insertLogs,
		account,
		pnl,
		/** The account's first position. */
		position: async (owner: string) => (await pnl(owner)).items[0],
		detail: async (query = '', market = pair) => (await read(`trading/${chainId}/${market}${query}`)) as MarketDetail,
		catalog: async () => (await read(`trading?chainId=${chainId}`)) as MarketCatalog,
		samplePool: async (block: (typeof blocks)[number], state: Row) => {
			await connection`INSERT INTO entity_state_snapshots (chain_id, entity_type, entity_identity, block_number, block_hash, read_status, read_result, canonical, observed_at)
					VALUES (${chainId}, 'pool', ${pool}, ${block.number}, ${block.hash}, 'success', ${JSON.stringify(state)}::text::jsonb, true, now())`
		},
		forkUniverse: async (block: (typeof blocks)[number]) => {
			await connection`INSERT INTO universe_events (chain_id, block_hash, tx_hash, log_index, block_number, universe_id, event_name, canonical)
					VALUES (${chainId}, ${block.hash}, ${hash(8)}, 90, ${block.number}, 0, 'UniverseForked', true)`
		},
		addMarket: async (tx: number, block: (typeof blocks)[number], market: { readonly pair: string; readonly pool: string; readonly universe: number; readonly feeBps: number }) => {
			await connection`INSERT INTO amm_markets (chain_id, block_hash, tx_hash, log_index, block_number, pair_address, pool_address, share_token_address, universe_id, fee_bps, canonical)
					VALUES (${chainId}, ${block.hash}, ${hash(tx)}, 74, ${block.number}, ${market.pair}, ${market.pool}, ${shareToken}, ${market.universe}, ${market.feeBps}, true)`
		},
	}
}

export type TradingMarket = Awaited<ReturnType<typeof openMarket>>

/** Seeds the market into temporary tables, which vanish with the connection, and runs the test against it. */
export const withTradingMarket = async (run: (market: TradingMarket) => Promise<void>) => {
	const sql = new SQL(requirePostgresUrl(), { max: 1 })
	await initializeSchema(sql)
	const connection = await sql.reserve()
	try {
		const tables = await connection`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'share_token_ids'`
		await connection`CREATE TEMP TABLE share_token_ids (LIKE public.share_token_ids INCLUDING INDEXES)`
		await registerShareIds(connection, '0')
		await registerShareIds(connection, '1')
		for (const { tablename } of tables) await connection.unsafe(`CREATE TEMP TABLE ${tablename} AS SELECT * FROM public.${tablename} WITH NO DATA`)
		await connection`
			INSERT INTO networks (chain_id, id, name, explorer_base_url, start_block, indexed_block, indexed_hash, indexed_timestamp, observed_block, phase)
			VALUES (${chainId}, 'fixture', 'Fixture', 'https://example.invalid', 0, 3, ${blocks[2].hash}, to_timestamp(${now}), 3, 'live')
		`
		for (const block of blocks) await connection`INSERT INTO blocks (chain_id, number, hash, timestamp, canonical) VALUES (${chainId}, ${block.number}, ${block.hash}, to_timestamp(${block.timestamp}), true)`
		await connection`INSERT INTO contracts (chain_id, address, kind, canonical) VALUES (${chainId}, ${shareToken}, 'shareToken', true), (${chainId}, ${securityPool}, 'securityPool', true), (${chainId}, ${router}, 'ammRouter', true), (${chainId}, ${services}, 'securityPoolCollateralCustody', true)`
		await connection`INSERT INTO amm_markets (chain_id, block_hash, tx_hash, log_index, block_number, pair_address, pool_address, share_token_address, universe_id, fee_bps, canonical) VALUES (${chainId}, ${blocks[0].hash}, ${hash(1)}, 0, 1, ${pair}, ${pool}, ${shareToken}, 0, 30, true)`
		await connection`INSERT INTO pools (chain_id, block_hash, tx_hash, log_index, block_number, pool_address, question_id, canonical) VALUES (${chainId}, ${blocks[0].hash}, ${hash(1)}, 0, 1, ${pool}, 42, true)`
		await connection`INSERT INTO questions (chain_id, block_hash, tx_hash, log_index, block_number, question_id, title, end_time, canonical) VALUES (${chainId}, ${blocks[0].hash}, ${hash(1)}, 0, 1, 42, 'Fixture question', ${now + 86_400}, true)`
		const market = await openMarket(connection)
		const { fundingTransaction, insertLogs } = market
		await fundingTransaction(1, liquidityProvider, router, 'provideLiquidity', 1n)
		await fundingTransaction(2, trader, router, 'enterPosition', 1n)
		await fundingTransaction(9, directBuyer, securityPool, 'createCompleteSet')
		await insertLogs([...poolAndShareLogs, ...pairLogs])
		await connection`INSERT INTO amm_price_snapshots (chain_id, block_hash, tx_hash, log_index, block_number, pair_address, yes_reserve_atto_shares, no_reserve_atto_shares, conditional_yes_bps, conditional_no_bps, canonical) VALUES (${chainId}, ${blocks[1].hash}, ${hash(4)}, 31, 2, ${pair}, 1000, 1000, 5000, 5000, true)`
		await run(market)
	} finally {
		connection.release()
		await sql.close()
	}
}
