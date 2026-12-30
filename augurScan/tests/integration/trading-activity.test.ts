import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { expect } from 'bun:test'
import { handleApi } from '../../src/api.ts'
import { postgresTest } from '../support/postgres-fixtures.ts'
import {
	address,
	batch,
	blocks,
	chainId,
	directBuyer,
	hash,
	liquidityProvider,
	type LogFixture,
	lpTransfer,
	now,
	otherPair,
	pair,
	pool,
	router,
	securityPool,
	services,
	settlement,
	settlementLogs,
	settler,
	shareToken,
	single,
	swap,
	swapper,
	trader,
	type TradingMarket,
	weth,
	withTradingMarket,
	zero,
} from '../support/trading-market.ts'

const [firstBlock, secondBlock, thirdBlock] = blocks

const marketTest = (name: string, run: (market: TradingMarket) => Promise<void>) => postgresTest(name, async () => await withTradingMarket(run))

/** The direct buyer hands two YES shares to an account that never paid for any. */
const giftedAccount = address('6')
const giftShares = (market: TradingMarket) => market.insertLogs([{ block: 2, tx: 10, logIndex: 75, emitter: shareToken, name: 'TransferSingle', data: single(directBuyer, giftedAccount, 1, 2) }])

/** Resolves the question to YES and samples the pool's settlement terms at the newest block. */
const settleMarket = async (market: TradingMarket) => {
	await market.insertLogs(settlementLogs)
	await giftShares(market)
	await market.samplePool(thirdBlock, { systemState: '0', escalationResolved: true, settlementClaim: { outcome: '1', supply: '1000', questionUnits: '999', collateralUnits: '1001', collateralCash: '1000' } })
}

marketTest('values open positions at the exit the reserves allow and leaves the rest unvalued', async market => {
	const traderPnl = await market.pnl(trader)
	expect(traderPnl.truncated).toBe(false)
	// The trader holds 6 INVALID and 6 YES; at 1000/1000 reserves and 30 bps, the largest insured exit is 2 sets at 1 ETH per set.
	expect(traderPnl.items).toEqual([
		expect.objectContaining({
			market_address: pair,
			invalid_atto_shares: '6',
			yes_atto_shares: '6',
			no_atto_shares: '0',
			cost_basis_raw_collateral: '13',
			proceeds_raw_collateral: '4',
			holdings_value_raw_collateral: '2',
			realized_pnl_raw_collateral: '0',
			unrealized_pnl_raw_collateral: '-7',
			net_pnl_raw_collateral: '-7',
			open: true,
			valuation: expect.objectContaining({ status: 'available', partial: true, insured_exit_sets_atto_shares: '2', unvalued_invalid_atto_shares: '4' }),
		}),
	])
	// Removing 99 of 100 LP tokens returns 990 YES and 990 NO, so the 100 INVALID complete 100 sets; 890 YES and NO without INVALID stay unvalued.
	expect((await market.pnl(liquidityProvider)).items).toEqual([
		expect.objectContaining({ lp_tokens: '99', cost_basis_raw_collateral: '105', holdings_value_raw_collateral: '100', net_pnl_raw_collateral: '-5', valuation: expect.objectContaining({ partial: true, unvalued_yes_atto_shares: '890', unvalued_no_atto_shares: '890' }) }),
	])
	expect((await market.pnl(directBuyer)).items).toEqual([expect.objectContaining({ cost_basis_raw_collateral: '9', holdings_value_raw_collateral: '7', net_pnl_raw_collateral: '-2' })])
	// YES without INVALID cannot exit through the router, so it stays unvalued.
	expect((await market.pnl(settler)).items).toEqual([expect.objectContaining({ yes_atto_shares: '2', holdings_value_raw_collateral: '0', valuation: expect.objectContaining({ partial: true, unvalued_yes_atto_shares: '2' }) })])
	expect((await market.pnl(address('9'))).items).toEqual([])
})

marketTest('stops valuing positions when an event newer than the sampled pool closes trading', async market => {
	const { connection } = market
	const valuation = async () => (await market.position(trader))?.['valuation']
	await market.samplePool(firstBlock, { systemState: '0', escalationResolved: false })
	expect(await valuation()).toMatchObject({ status: 'available' })
	await connection`INSERT INTO pool_state_events (chain_id, block_hash, tx_hash, log_index, block_number, pool_address, event_name, state, canonical) VALUES (${chainId}, ${secondBlock.hash}, ${hash(7)}, 60, 2, ${pool}, 'SystemStateSet', ${JSON.stringify({ systemState: '1' })}::text::jsonb, true)`
	expect(await valuation()).toEqual({ status: 'unavailable', reason: 'Trading has closed because the pool is not operational' })
	await connection`DELETE FROM pool_state_events WHERE event_name = 'SystemStateSet'`
	await market.forkUniverse(secondBlock)
	expect(await valuation()).toEqual({ status: 'unavailable', reason: 'Trading has closed because the universe forked' })
})

marketTest('values complete sets at the sampled collateral rate before and after the question ends', async market => {
	await market.samplePool(thirdBlock, { systemState: '0', questionSettlementRawCollateral: '700', shareTokenSupplyAttoShares: '1000' })
	expect(await market.position(directBuyer)).toMatchObject({ holdings_value_raw_collateral: '4', valuation: { settlement_collateral_block: '3', share_supply_block: '3' } })
	await market.connection`UPDATE questions SET end_time = ${now}`
	expect(await market.position(directBuyer)).toMatchObject({ holdings_value_raw_collateral: '4', valuation: { method: 'complete-set-redemption', complete_sets_redeemed_atto_shares: '7', insured_exit_sets_atto_shares: '0' } })
	expect(await market.position(trader)).not.toHaveProperty('holdings_value_raw_collateral')
})

marketTest('derives market volume, activity, and liquidity holders from indexed events', async market => {
	await market.insertLogs(settlementLogs)
	const { data } = await market.detail()
	expect(data.lpPositions).toEqual([{ address: liquidityProvider, received_liquidity: '99', sent_liquidity: '0', balance: '99', observed_balance_delta: '99' }])
	expect(data.summary).toMatchObject({ volume_raw_collateral: '17', volume_24h_raw_collateral: '4', volume_7d_raw_collateral: '17', collateral_trade_count: 2, collateral_trade_count_24h: 1 })
	expect(data.activity.hasMore).toBe(false)
	expect(data.activity.items.map(item => [item['kind'], item['side'], item['account'], item['shares'], item['paid_raw_collateral'], item['received_raw_collateral']])).toEqual([
		['settlement', null, settler, '2', '0', '2'],
		['swap', 'NO', swapper, '2', null, null],
		['exit', 'YES', trader, '10', '0', '4'],
		['mint-complete-sets', null, directBuyer, '7', '9', '0'],
		['enter', 'YES', trader, '16', '13', '0'],
		['add-liquidity', null, liquidityProvider, '99', '105', '0'],
	])
	expect((await market.catalog()).data.items[0]).toMatchObject({ pair_address: pair, volume_raw_collateral: '17', volume_24h_raw_collateral: '4', collateral_trade_count: 2, lp_holder_count: 1 })
	expect((await market.account(liquidityProvider)).data.lp_positions).toEqual([expect.objectContaining({ market_address: pair, balance: '99', transfer_count: 1, pool_address: pool })])
})

marketTest('pages through activity with a cursor that the event list rejects', async market => {
	await market.insertLogs(settlementLogs)
	const firstPage = (await market.detail('?activityLimit=2')).data.activity
	expect(firstPage.items).toHaveLength(2)
	const cursor = encodeURIComponent(firstPage.nextCursor)
	expect((await market.detail(`?activityLimit=2&activityCursor=${cursor}`)).data.activity.items.map(item => item['kind'])).toEqual(['exit', 'mint-complete-sets'])
	const eventCursorResponse = await handleApi(new Request(`http://localhost/api/v1/state/trading/${chainId}/${pair}?cursor=${cursor}`), market.connection)
	expect(eventCursorResponse?.status).toBe(400)
	expect(await eventCursorResponse?.json()).toEqual({ error: 'cursor does not match the requested entity' })
})

marketTest('closes redeemed positions and stops valuing open ones once the question resolves', async market => {
	await market.insertLogs(settlementLogs)
	expect((await market.pnl(settler)).items).toEqual([expect.objectContaining({ cost_basis_status: 'unknown', proceeds_raw_collateral: '2', yes_atto_shares: '0', open: false })])
	// After settlement the pair no longer trades, so the open position is not valued at stale reserves.
	const closedTrader = await market.position(trader)
	expect(closedTrader).toMatchObject({ realized_pnl_raw_collateral: '0', open: true, valuation: { status: 'unavailable', reason: 'Trading has closed because the question resolved' } })
	expect(closedTrader).not.toHaveProperty('holdings_value_raw_collateral')
	expect(closedTrader).not.toHaveProperty('net_pnl_raw_collateral')
})

marketTest('does not claim a cost basis for shares that arrived by transfer', async market => {
	await giftShares(market)
	const gifted = await market.position(giftedAccount)
	expect(gifted).toMatchObject({ cost_basis_status: 'unknown', known_cost_raw_collateral: '0', proceeds_raw_collateral: '0' })
	expect(gifted).not.toHaveProperty('cost_basis_raw_collateral')
	expect(gifted).not.toHaveProperty('realized_pnl_raw_collateral')
})

marketTest('values winning shares at the settlement claim', async market => {
	await settleMarket(market)
	// Six winning shares burn five scaled units, worth four collateral base units after both floors.
	expect(await market.position(trader)).toMatchObject({ holdings_value_raw_collateral: '4', valuation: { method: 'winning-share-settlement', settlement_block: '3' } })
	const gifted = await market.position(giftedAccount)
	expect(gifted).toMatchObject({ holdings_value_raw_collateral: '0', open: true })
	expect(gifted).not.toHaveProperty('net_pnl_raw_collateral')
	expect(await market.position(liquidityProvider)).toMatchObject({ holdings_value_raw_collateral: '988', valuation: { reserve_block: '2' } })
	await market.connection`UPDATE entity_state_snapshots SET read_result = jsonb_set(read_result, '{settlementClaim,outcome}', '"2"')`
	expect(await market.position(trader)).toMatchObject({ invalid_atto_shares: '6', yes_atto_shares: '6', open: false, holdings_value_raw_collateral: '0', realized_pnl_raw_collateral: '-9', unrealized_pnl_raw_collateral: '0', net_pnl_raw_collateral: '-9' })
})

marketTest('counts shares sent to the pair after the last sync in the liquidity value', async market => {
	await settleMarket(market)
	await market.insertLogs([{ block: 3, tx: 19, logIndex: 91, emitter: shareToken, name: 'TransferSingle', data: single(directBuyer, pair, 1, 4) }])
	expect(await market.position(liquidityProvider)).toMatchObject({ holdings_value_raw_collateral: '991', valuation: { reserve_block: '3' } })
	expect(await market.position(trader)).toMatchObject({ holdings_value_raw_collateral: '4' })
	expect(await market.detail()).toMatchObject({ data: { priceBasis: 'sync-events', twap24h: { numerator: '1', denominator: '1' } } })
})

marketTest('uses a settlement claim after a universe fork only when it was sampled at the fork block', async market => {
	await settleMarket(market)
	await market.forkUniverse(thirdBlock)
	expect(await market.position(trader)).toMatchObject({ holdings_value_raw_collateral: '4', valuation: { method: 'winning-share-settlement' } })
	await market.connection`UPDATE entity_state_snapshots SET block_number = 2, block_hash = ${secondBlock.hash}`
	expect(await market.position(trader)).not.toHaveProperty('holdings_value_raw_collateral')
})

marketTest('credits exit proceeds to the account that was paid', async market => {
	const payoutRecipient = address('9')
	await market.insertLogs([{ block: 2, tx: 3, logIndex: 27, emitter: router, name: 'PositionExitedByTransfer', data: { pair, completeSetShares: '4', payoutRecipient } }])
	expect(await market.position(payoutRecipient)).toHaveProperty('proceeds_raw_collateral', '4')
	expect(await market.position(trader)).toHaveProperty('proceeds_raw_collateral', '0')
})

marketTest('reports the sampled collateral token on details, activity, positions, and the catalog', async market => {
	const collateral = { address: address('8'), symbol: 'USDC', decimals: 6 }
	await market.samplePool(thirdBlock, { systemState: '0', collateral })
	expect(await market.detail()).toMatchObject({ data: { summary: { collateral }, activity: { items: expect.arrayContaining([expect.objectContaining({ collateral })]) } } })
	expect(await market.position(trader)).toHaveProperty('collateral', collateral)
	expect(await market.catalog()).toMatchObject({ data: { items: [{ collateral }] } })
})

marketTest('charges a direct purchase to its payer, and to nobody when the payer is unproven', async market => {
	// A direct purchase can mint to somebody other than the person who paid the fee and collateral.
	const sponsor = address('7')
	await market.connection`UPDATE transactions SET from_address = ${sponsor} WHERE hash = ${hash(9)}`
	expect(await market.position(sponsor)).toMatchObject({ known_cost_raw_collateral: '9' })
	expect(await market.detail()).toMatchObject({ data: { activity: { items: expect.arrayContaining([expect.objectContaining({ account: directBuyer, payer_address: sponsor, paid_raw_collateral: '9' })]) } } })
	expect(await market.position(directBuyer)).toMatchObject({ known_cost_raw_collateral: '0', cost_basis_status: 'unknown' })
	// Smart-wallet execution without a direct funding call supplies no independent payer evidence.
	await market.connection`UPDATE transactions SET to_address = ${address('8')} WHERE hash = ${hash(9)}`
	expect((await market.pnl(sponsor)).items).toEqual([])
	expect(await market.position(directBuyer)).toMatchObject({ known_cost_raw_collateral: '0', cost_basis_status: 'unknown' })
})

marketTest('does not infer a cost basis from swap payouts or migrated shares', async market => {
	// A swap can pay a different recipient; a share transfer from the pair does not prove acquisition cost.
	const swapRecipient = address('7')
	await market.insertLogs([
		{ block: 2, tx: 12, logIndex: 76, emitter: shareToken, name: 'TransferSingle', data: single(pair, swapRecipient, 2, 3) },
		{ block: 2, tx: 12, logIndex: 77, emitter: pair, name: 'Swap', data: { ...swap(swapper, true, false, 4, 3), recipient: swapRecipient } },
		{ block: 2, tx: 12, logIndex: 80, emitter: shareToken, name: 'TransferSingle', data: single(pair, swapRecipient, 1, 1) },
		{ block: 2, tx: 12, logIndex: 81, emitter: pair, name: 'Swap', data: swap(swapRecipient, false, false, 2, 1) },
	])
	expect(await market.position(swapRecipient)).toMatchObject({ no_atto_shares: '3', cost_basis_status: 'unknown' })
	// A zero-address mint on migration cannot supply the original position's cost basis.
	const migrant = address('8')
	await market.addMarket(11, secondBlock, { pair: address('6'), pool: address('7'), universe: 1, feeBps: 30 })
	await market.insertLogs([
		{ block: 2, tx: 13, logIndex: 78, emitter: shareToken, name: 'TransferSingle', data: { ...single(zero, migrant, 1, 3, 1n), operator: migrant } },
		{ block: 2, tx: 13, logIndex: 79, emitter: shareToken, name: 'Migrate', data: { migrator: migrant, fromId: getShareId(0n, 1).toString(), toId: getShareId(1n, 1).toString(), amountAttoShares: '3' } },
	])
	expect(await market.position(migrant)).toMatchObject({ yes_atto_shares: '3', cost_basis_status: 'unknown' })
})

marketTest('withholds the liquidity balance of an account whose transfer history is incomplete', async market => {
	const sender = address('8')
	const recipient = address('9')
	await market.insertLogs([{ block: 2, tx: 16, logIndex: 95, emitter: pair, name: 'Transfer', data: lpTransfer(sender, recipient, 5n) }])
	expect(await market.detail()).toMatchObject({ data: { lpPositions: expect.arrayContaining([expect.objectContaining({ address: sender, balance: null, observed_balance_delta: '-5' }), expect.objectContaining({ address: recipient, balance: '5', observed_balance_delta: '5' })]) } })
	expect(await market.catalog()).toMatchObject({ data: { items: expect.arrayContaining([expect.objectContaining({ pair_address: pair, lp_holder_count: 2 })]) } })
	expect(await market.account(sender)).toMatchObject({
		data: {
			lp_positions: [{ balance: null, observed_balance_delta: '-5' }],
			trading_pnl: { items: expect.arrayContaining([expect.objectContaining({ market_address: pair, lp_tokens: null, observed_lp_delta: '-5', valuation: { status: 'unavailable', reason: 'Indexed transfer history is incomplete for this account' } })]) },
		},
	})
})

marketTest('keeps the cost basis when liquidity is removed to its owner, but not for another recipient', async market => {
	await settleMarket(market)
	const otherRecipient = address('9')
	await market.insertLogs([
		{ block: 3, tx: 19, logIndex: 91, emitter: shareToken, name: 'TransferSingle', data: single(directBuyer, pair, 1, 4) },
		{ block: 2, tx: 17, logIndex: 96, emitter: pair, name: 'Transfer', data: lpTransfer(liquidityProvider, router, 2n) },
		{ block: 2, tx: 17, logIndex: 97, emitter: pair, name: 'Transfer', data: lpTransfer(router, zero, 2n) },
		{ block: 2, tx: 17, logIndex: 98, emitter: shareToken, name: 'TransferBatch', data: batch(pair, liquidityProvider, [1, 2], [20, 20]) },
		{ block: 2, tx: 17, logIndex: 99, emitter: pair, name: 'LiquidityRemoved', data: { provider: router, recipient: liquidityProvider, liquidity: '2' } },
		{ block: 2, tx: 17, logIndex: 100, emitter: pair, name: 'Transfer', data: lpTransfer(liquidityProvider, router, 2n) },
		{ block: 2, tx: 17, logIndex: 101, emitter: pair, name: 'Transfer', data: lpTransfer(router, zero, 2n) },
		{ block: 2, tx: 17, logIndex: 102, emitter: shareToken, name: 'TransferBatch', data: batch(pair, otherRecipient, [1, 2], [20, 20]) },
		{ block: 2, tx: 17, logIndex: 103, emitter: pair, name: 'LiquidityRemoved', data: { provider: router, recipient: otherRecipient, liquidity: '2' } },
	])
	await market.connection`UPDATE entity_state_snapshots SET read_result = jsonb_set(read_result, '{settlementClaim,supply}', '"5000"')`
	expect(await market.position(liquidityProvider)).toMatchObject({ cost_basis_status: 'indexed', cost_basis_raw_collateral: '105', lp_tokens: '95', holdings_value_raw_collateral: '193', net_pnl_raw_collateral: '88' })
	const other = await market.position(otherRecipient)
	expect(other).toMatchObject({ cost_basis_status: 'unknown', yes_atto_shares: '20' })
	expect(other).not.toHaveProperty('net_pnl_raw_collateral')
})

/** Marks the custody and WETH contracts, and leaves the trader's entry without attached ETH, so the router pulled collateral tokens. */
const indexNativeCollateral = async ({ connection }: TradingMarket) => {
	await connection`INSERT INTO contracts (chain_id, address, kind, canonical) VALUES (${chainId}, ${settlement}, 'securityPoolCollateralCustody', true), (${chainId}, ${weth}, 'weth', true)`
	await connection`UPDATE transactions SET value = 0 WHERE hash = ${hash(2)}`
}

marketTest('tells native collateral from collateral tokens in activity', async market => {
	const payoutRecipient = address('9')
	await market.insertLogs(settlementLogs)
	await indexNativeCollateral(market)
	await market.connection`UPDATE logs SET log_index = 118 WHERE tx_hash = ${hash(3)} AND emitter_address = ${shareToken} AND log_index = 24`
	await market.connection`UPDATE logs SET log_index = 120 WHERE tx_hash = ${hash(3)} AND emitter_address = ${pool} AND event_name = 'CompleteSetRedeemed'`
	await market.insertLogs([
		{ block: 2, tx: 3, logIndex: 121, emitter: weth, name: 'Withdrawal', data: { src: router, wad: '4' } },
		{ block: 2, tx: 3, logIndex: 122, emitter: router, name: 'PositionExitedByTransfer', data: { pair, completeSetShares: '4', payoutRecipient } },
	])
	expect((await market.detail()).data.activity.items).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: 'exit', received_raw_collateral: '4', native_collateral: true, payout_recipient: payoutRecipient }),
			expect.objectContaining({ kind: 'enter', native_collateral: false }),
			expect.objectContaining({ kind: 'add-liquidity', native_collateral: true, account: liquidityProvider }),
			expect.objectContaining({ kind: 'settlement', native_collateral: false }),
		]),
	)
})

/** One purchase as a router call emits it: either a YES entry for the trader or a liquidity deposit. */
const batchedPurchase = (tx: number, logIndex: number, addLiquidity: boolean): readonly LogFixture[] => {
	const sets = addLiquidity ? 100 : 10
	const recipient = addLiquidity ? liquidityProvider : trader
	return [
		{ block: 2, tx, logIndex, emitter: pool, name: 'CompleteSetCreated', data: { creator: services, settlementProvidedRawCollateral: String(sets), completeSetsMintedAttoShares: String(sets) } },
		{ block: 2, tx, logIndex: logIndex + 1, emitter: shareToken, name: 'TransferBatch', data: { ...batch(zero, router, [0, 1, 2], [sets, sets, sets]), operator: pool } },
		{ block: 2, tx, logIndex: logIndex + 2, emitter: securityPool, name: 'CompleteSetsFunded', data: { universeId: '0', questionId: '42', recipient: router, cashRawCollateral: String(sets), shares: String(sets), purchaseFeeRawCollateral: String(3n) } },
		{ block: 2, tx, logIndex: logIndex + 3, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 2, sets) },
		addLiquidity ? { block: 2, tx, logIndex: logIndex + 4, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 1, sets) } : { block: 2, tx, logIndex: logIndex + 4, emitter: shareToken, name: 'TransferSingle', data: single(pair, router, 1, 6) },
		addLiquidity ? { block: 2, tx, logIndex: logIndex + 5, emitter: pair, name: 'Transfer', data: lpTransfer(zero, liquidityProvider, 99n) } : { block: 2, tx, logIndex: logIndex + 5, emitter: pair, name: 'Sync', data: { yesReserve: '1000', noReserve: '1000' } },
		addLiquidity ? { block: 2, tx, logIndex: logIndex + 6, emitter: pair, name: 'LiquidityAdded', data: { provider: router, recipient, liquidity: '99' } } : { block: 2, tx, logIndex: logIndex + 6, emitter: pair, name: 'Swap', data: swap(router, false, false, 10, 6) },
		addLiquidity ? { block: 2, tx, logIndex: logIndex + 7, emitter: shareToken, name: 'TransferSingle', data: single(router, recipient, 0, sets) } : { block: 2, tx, logIndex: logIndex + 7, emitter: shareToken, name: 'TransferBatch', data: batch(router, recipient, [0, 1], [10, 16]) },
	]
}

marketTest('separates several purchases batched into one transaction', async market => {
	await indexNativeCollateral(market)
	await market.insertLogs([{ block: 2, tx: 21, logIndex: 199, emitter: weth, name: 'Deposit', data: { dst: router, wad: '13' } }, ...batchedPurchase(21, 200, false), ...batchedPurchase(21, 210, true), ...batchedPurchase(22, 220, true), ...batchedPurchase(22, 230, false)])
	const { data } = await market.detail()
	const activityIn = (tx: number) => data.activity.items.filter(item => item['tx_hash'] === hash(tx))
	expect(data.summary).toMatchObject({ collateral_trade_count: 4, volume_raw_collateral: '43' })
	expect(activityIn(21).map(item => item['native_collateral'])).toEqual([false, true])
	const summarize = (tx: number) => activityIn(tx).map(item => [item['kind'], item['shares'], item['account']])
	expect(summarize(21)).toEqual([
		['add-liquidity', '99', liquidityProvider],
		['enter', '16', trader],
	])
	expect(summarize(22)).toEqual([
		['enter', '16', trader],
		['add-liquidity', '99', liquidityProvider],
	])
})

marketTest('keeps two pairs of one pool apart in activity and together in account positions', async market => {
	await market.addMarket(24, firstBlock, { pair: otherPair, pool, universe: 0, feeBps: 5 })
	await market.fundingTransaction(24, trader, router, 'enterPosition', 1n)
	await market.insertLogs(
		batchedPurchase(24, 250, false).map(log => ({
			...log,
			block: 1,
			emitter: log.emitter === pair ? otherPair : log.emitter,
			data: Object.fromEntries(Object.entries(log.data).map(([key, value]) => [key, value === pair ? otherPair : value])),
		})),
	)
	expect((await market.detail()).data.activity.items.some(item => item['tx_hash'] === hash(24))).toBe(false)
	expect((await market.detail('', otherPair)).data.activity.items.map(item => [item['tx_hash'], item['kind'], item['shares']])).toEqual([[hash(24), 'enter', '16']])
	expect((await market.pnl(trader)).items).toEqual([expect.objectContaining({ market_address: pair, yes_atto_shares: '22', known_cost_raw_collateral: '26' })])
	await market.insertLogs([{ block: 2, tx: 25, logIndex: 260, emitter: otherPair, name: 'Transfer', data: lpTransfer(zero, liquidityProvider, 3n) }])
	const groupedLp = (await market.pnl(liquidityProvider)).items
	expect(groupedLp).toEqual([
		expect.objectContaining({
			lp_tokens: null,
			lp_token_positions: [expect.objectContaining({ pair_address: otherPair, balance: '3' }), expect.objectContaining({ pair_address: pair, balance: '99' })],
			valuation: { status: 'unavailable', reason: 'LP tokens are held across multiple pairs' },
		}),
	])
	expect(groupedLp[0]).not.toHaveProperty('holdings_value_raw_collateral')
})

marketTest('attributes redemptions by transfer to the share owner, not the transaction sender', async market => {
	const shareSender = address('8')
	const redeemer = address('9')
	await market.insertLogs([{ block: 2, tx: 16, logIndex: 95, emitter: pair, name: 'Transfer', data: lpTransfer(shareSender, redeemer, 5n) }])
	const previousActionCount = Number((await market.position(redeemer))?.['action_count'])
	await market.connection`INSERT INTO transactions (chain_id, block_hash, hash, block_number, transaction_index, from_address, to_address, canonical, status)
		VALUES (${chainId}, ${secondBlock.hash}, ${hash(26)}, 2, 26, ${redeemer}, ${router}, true, 'success')`
	await market.insertLogs([
		{ block: 2, tx: 26, logIndex: 280, emitter: shareToken, name: 'TransferBatch', data: batch(shareSender, router, [0, 1], [2, 5]) },
		{ block: 2, tx: 26, logIndex: 281, emitter: shareToken, name: 'TransferSingle', data: single(router, pair, 1, 2) },
		{ block: 2, tx: 26, logIndex: 282, emitter: shareToken, name: 'TransferSingle', data: single(pair, router, 2, 2) },
		{ block: 2, tx: 26, logIndex: 283, emitter: pair, name: 'Swap', data: swap(router, true, true, 2, 2) },
		{ block: 2, tx: 26, logIndex: 284, emitter: shareToken, name: 'TransferBatch', data: batch(router, zero, [0, 1, 2], [2, 2, 2]) },
		{ block: 2, tx: 26, logIndex: 285, emitter: pool, name: 'CompleteSetRedeemed', data: { redeemer: router, completeSetsBurnedAttoShares: String(2n), settlementRedeemedRawCollateral: String(2n) } },
		{ block: 2, tx: 26, logIndex: 286, emitter: shareToken, name: 'TransferSingle', data: single(router, shareSender, 1, 1) },
		{ block: 2, tx: 26, logIndex: 287, emitter: router, name: 'PositionExitedByTransfer', data: { pair, completeSetShares: '2', payoutRecipient: directBuyer } },
		{ block: 2, tx: 26, logIndex: 290, emitter: shareToken, name: 'TransferBatch', data: batch(redeemer, router, [0, 1, 2], [3, 3, 3]) },
		{ block: 2, tx: 26, logIndex: 291, emitter: shareToken, name: 'TransferBatch', data: batch(router, zero, [0, 1, 2], [3, 3, 3]) },
		{ block: 2, tx: 26, logIndex: 292, emitter: pool, name: 'CompleteSetRedeemed', data: { redeemer: router, completeSetsBurnedAttoShares: String(3n), settlementRedeemedRawCollateral: String(3n) } },
		{ block: 2, tx: 26, logIndex: 293, emitter: router, name: 'CompleteSetRedeemedByTransfer', data: { questionLedger: pool, completeSetShares: '3', payoutRecipient: directBuyer } },
	])
	expect((await market.detail()).data.activity.items.filter(item => item['tx_hash'] === hash(26)).map(item => [item['kind'], item['account'], item['payout_recipient']])).toEqual([
		['redeem-complete-sets', redeemer, directBuyer],
		['exit', shareSender, directBuyer],
	])
	expect(await market.position(redeemer)).toMatchObject({ action_count: previousActionCount + 1 })
})
