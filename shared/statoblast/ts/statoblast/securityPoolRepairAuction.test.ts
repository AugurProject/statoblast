import { describe, expect, test } from 'bun:test'
import { decodeFunctionData, parseAbi, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	buildSecurityPoolAuctionBidRequest,
	buildSecurityPoolAuctionOpenRequest,
	buildSecurityPoolAuctionMaterializeRequest,
	buildSecurityPoolAuctionClaimAllRequest,
	MAX_REPAIR_AUCTION_CLAIM_BATCH,
	securityPoolAuctionClaimBatch,
	loadSecurityPoolAuctionClaimableBidIds,
	securityPoolAuctionClaimReason,
	buildSecurityPoolAuctionRefundRequest,
	quoteSecurityPoolAuctionRefund,
	loadSecurityPoolAuctionSnapshot,
	securityPoolAuctionOpeningReason,
	quoteSecurityPoolAuctionBid,
	securityPoolAuctionCurrentBackingPerLot,
} from './securityPool.js'

const bidder: Address = '0x0000000000000000000000000000000000000001'
const securityPool: Address = '0x0000000000000000000000000000000000000002'
const factory: Address = '0x0000000000000000000000000000000000000003'
const zoltar: Address = '0x0000000000000000000000000000000000000004'
const controller: Address = '0x0000000000000000000000000000000000000005'
const capital: Address = '0x0000000000000000000000000000000000000006'
const feed: Address = '0x0000000000000000000000000000000000000007'
const rep: Address = '0x0000000000000000000000000000000000000008'
const auction: Address = '0x0000000000000000000000000000000000000009'
const unit = 10n ** 18n
const hash: Hex = `0x${'11'.repeat(32)}`
const abi = parseAbi([
	'function open()',
	'function submitBid(uint256 lots,uint256 minimumAttoRepPerLot,uint256 maximumCash,uint256 deadline) returns (uint256 bidId)',
	'function refundBid(uint256 bidId,address recipient) returns (uint256)',
	'function claimRepairAuctionBids(uint256[] bidIds) returns (uint96[] positionIds)',
])
function fixture(overrides: Record<string, unknown> = {}, options: { timestamp?: bigint; walletAttoEth?: bigint; finalized?: boolean; opened?: boolean; losingBid?: bigint } = {}) {
	const calls: { functionName: string; address: Address; blockNumber: bigint; args?: readonly unknown[] }[] = []
	const opened = options.opened ?? true
	const finalized = options.finalized ?? false
	const values: Record<string, unknown> = {
		collateralToken: rep,
		factory,
		forkController: controller,
		securityPool,
		zoltar,
		repairAuctions: auction,
		underwriterLedger: capital,
		priceFeed: feed,
		oracleExposure: 20n * unit,
		getRepToken: rep,
		getForkTime: 0n,
		branches: [0n, 1n, 0n, 0n, 0n, true, true, zeroAddress, 0n],
		forkAuthority: controller,
		capital,
		unclaimedRepairAuctionBids: 3n,
		importing: false,
		ownerAccount: [0n, 0n, 12_000n, 0n],
		isolatedBidPosition: 0n,
		repToken: rep,
		universeId: 42n,
		closesAt: 100_000n,
		inventoryAttoRep: 18n * unit + 1n,
		shortfallRawCollateral: 10n * unit,
		lotRawCollateral: unit,
		minimumCommitmentRawCollateral: unit,
		targetLots: 10n,
		repGrid: 2n,
		openingConservativePrice: 2n * unit,
		minimumCollateralAttoRepPerLot: 4n * unit,
		opened,
		finalized,
		maximumBidAttoRepPerLot: 18n * unit,
		maximumAdmissibleBidAttoRepPerLot: 18n * unit,
		depositedRawCollateral: 6n * unit,
		securityMultiplierBps: 20_000n,
		conservativePrice: 2n * unit,
		priceValidUntil: 1_100n,
		lastSettlementTimestamp: 90n,
		acceptedExposureLimitRawCollateral: 20n * unit,
		acceptedRepExposureLimitAttoRep: 100n * unit,
		earlyRefundRawCollateral: 0n,
		bidderBidCount: 3n,
		balanceOf: options.walletAttoEth ?? 100n * unit,
		allowance: 100n * unit,
		clearing: [6n * unit, 3n, 3n * unit, 18n * unit, false],
		...overrides,
	}
	const client: Parameters<typeof loadSecurityPoolAuctionSnapshot>[0]['client'] = {
		getChainId: async () => 1,
		getBlock: async () => ({ number: 10n, hash, timestamp: options.timestamp ?? 100n }),
		getBalance: async () => options.walletAttoEth ?? 100n * unit,
		readContract: async parameters => {
			calls.push(parameters)
			const scoped = `${parameters.address}:${parameters.functionName}`
			if (scoped in overrides) return overrides[scoped]
			if (parameters.functionName === 'repairAuctionPosition') throw new Error('Use repairAuctionPositions')
			if (parameters.functionName in overrides) return overrides[parameters.functionName]
			if (parameters.functionName === 'lens') return capital
			const id = parameters.args?.[parameters.functionName === 'repairAuctionPositions' ? 1 : 0]
			if (parameters.functionName === 'bidderBidId') return BigInt(String(parameters.args?.[1])) + 1n
			if (parameters.functionName === 'bids' && typeof id === 'bigint') return [bidder, false, false, 2n, 5n * unit]
			if (parameters.functionName === 'previewBid' && id === options.losingBid) return [bidder, 0n, 0n, 0n, 2n * unit]
			if (parameters.functionName === 'previewBid' && typeof id === 'bigint') return [bidder, 1n, unit, 6n * unit, unit]
			if (parameters.functionName === 'repairAuctionPositions' && Array.isArray(id)) return id.map(bid => (bid === options.losingBid ? [bidder, 0n, 0n, 0n, false, 0n] : (overrides['repairAuctionPosition'] ?? [bidder, 6n * unit, unit, 30n, false, 7n])))
			if (!(parameters.functionName in values)) throw new Error(`Unexpected auction read ${parameters.functionName}`)
			return values[parameters.functionName]
		},
	}
	return { client, calls }
}
const load = (source: ReturnType<typeof fixture>, bidStart = 0n, bidCount = 16) => loadSecurityPoolAuctionSnapshot({ client: source.client, securityPool, bidder, universeId: 42n, bidStart, bidCount })
const bidTerms = { lots: 2n, minimumAttoRepPerLot: 5n * unit }

describe('security pool collateral repair auction SDK', () => {
	test('#1493: opening accounts for lot resizing before checking inventory', async () => {
		const snapshot = await load(fixture({ lotRawCollateral: 100n, targetLots: 8n, shortfallRawCollateral: 800n, inventoryAttoRep: 150n, repGrid: 101n, securityMultiplierBps: 10_000n, conservativePrice: unit }, { opened: false }))
		expect(securityPoolAuctionOpeningReason(snapshot)).toContain('cannot back one collateral lot')
	})
	test('#1495: an unopened finalized auction remains readable', async () => {
		const snapshot = await load(fixture({ bidderBidCount: 0n }, { opened: false, finalized: true }))
		expect(snapshot.auction?.opened).toBe(false)
		expect(snapshot.auction?.finalized).toBe(true)
	})
	test('Collateral bids need token approval but no existing REP and pledge only purchased collateral', async () => {
		const source = fixture()
		const snapshot = await load(source)
		const quote = quoteSecurityPoolAuctionBid(snapshot, { ...bidTerms, minimumAttoRepPerLot: 5n * unit })
		expect(buildSecurityPoolAuctionBidRequest(snapshot, quote).value).toBe(0n)
		expect(quote.minimumPrincipalAttoRep).toBe(10n * unit)
		expect(quote).not.toHaveProperty('topUpAttoRep')
		expect(quote).not.toHaveProperty('executionReserveAttoEth')
		expect(source.calls.some(call => ['refundCreditAttoRep', 'minimumExecutionReservePerLot', 'bidReservePerLotRawCollateral'].includes(call.functionName))).toBe(false)
	})
	test('#1371 rejects an excluded bid before asking for collateral approval', async () => {
		const snapshot = await load(fixture())
		if (snapshot.auction === undefined) throw new Error('Auction snapshot missing')
		const blocked = { ...snapshot, collateralAllowance: 0n, auction: { ...snapshot.auction, maximumAdmissibleBidAttoRepPerLot: (49n * unit) / 10n } }
		expect(() => quoteSecurityPoolAuctionBid(blocked, bidTerms)).toThrow('Better funded bids exclude this limit')
		expect(() => buildSecurityPoolAuctionBidRequest(blocked, bidTerms)).toThrow('Better funded bids exclude this limit')
	})

	test('#1371 explains when no new bid can meet the book and backing limits', async () => {
		const snapshot = await load(fixture())
		if (snapshot.auction === undefined) throw new Error('Auction snapshot missing')
		const full = { ...snapshot, auction: { ...snapshot.auction, maximumAdmissibleBidAttoRepPerLot: 0n } }
		expect(() => quoteSecurityPoolAuctionBid(full, bidTerms)).toThrow('Better funded bids leave no admissible new limit')
	})

	test('authenticates canonical modules and each bidder bid at one block without enumerating other bidders', async () => {
		const source = fixture({ bidderBidCount: 1_000_000n })
		const snapshot = await load(source, 123n, 2)
		expect(snapshot).toMatchObject({ securityPool, bidder, controller, underwriterLedger: capital, repToken: rep, universeId: 42n })
		expect(snapshot.auction?.bids.map(bid => [bid.id, bid.bidder])).toEqual([
			[124n, bidder],
			[125n, bidder],
		])
		expect(snapshot.auction?.bids[0]).not.toHaveProperty('vault')
		expect(snapshot.auction?.bids[0]).not.toHaveProperty('targetHealthFactorBps')
		expect(snapshot.auction).toMatchObject({ totalBidCount: 1_000_000n, bidStart: 123n, unclaimedBidCount: 3n })
		expect(snapshot.auction).not.toHaveProperty('maximumBidsPerBidder')
		expect(snapshot.auction).not.toHaveProperty('vaultImplementation')
		expect(new Set(source.calls.map(call => call.blockNumber))).toEqual(new Set([10n]))
		expect(source.calls.filter(call => call.functionName === 'bidderBidId')).toHaveLength(2)
		expect(source.calls.filter(call => call.functionName === 'bids')).toHaveLength(2)
		await expect(load(source, 0n, 65)).rejects.toThrow('64 bids')
	})
	test('missing auctions stay readable without touching zero-address capital and preserve an explicit empty state', async () => {
		const source = fixture({ repairAuctions: zeroAddress, underwriterLedger: zeroAddress, getRepToken: zeroAddress, priceFeed: zeroAddress })
		const snapshot = await load(source)
		expect(snapshot.auction).toBeUndefined()
		expect(source.calls.some(call => call.address === zeroAddress || call.functionName === 'oracleExposure')).toBe(false)
		expect(securityPoolAuctionOpeningReason(snapshot)).toContain('Start a branch')
		expect(() => quoteSecurityPoolAuctionBid(snapshot, bidTerms)).toThrow('no repair auction')
	})
	test('rejects mismatched route, ledger, auction and bid owner bindings before funding', async () => {
		for (const [address, name, value, expectedError] of [
			[controller, 'securityPool', bidder, 'The fork contract for this auction belongs to another security pool.'],
			[auction, 'capital', bidder, 'Auction identities do not match the selected branch.'],
			[capital, 'forkAuthority', bidder, 'Auction identities do not match the selected branch.'],
			[auction, 'forkAuthority', bidder, 'Auction identities do not match the selected branch.'],
			[auction, 'universeId', 7n, 'Auction identities do not match the selected branch.'],
		] as const) {
			await expect(load(fixture({ [`${address}:${name}`]: value }))).rejects.toThrow(expectedError)
		}
		await expect(load(fixture({ bids: [securityPool, false, false, 2n, 5n * unit] }))).rejects.toThrow('another wallet')
		await expect(load(fixture({ previewBid: [securityPool, 1n, unit, 6n * unit, unit] }, { finalized: true }))).rejects.toThrow('fill identity')
		await expect(load(fixture({ repairAuctionPosition: [securityPool, 6n * unit, unit, 30n, false, 7n] }, { finalized: true }))).rejects.toThrow('capital position identity')
	})
	test('a native fork of the auction universe neither blocks opening nor bidding', async () => {
		// The child's own fork phases start at its branch activation, so the sale runs to its fixed close.
		const unopened = await load(fixture({ getForkTime: 1n }, { opened: false }))
		expect(securityPoolAuctionOpeningReason(unopened)).toBeUndefined()
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionOpenRequest(unopened).data })).toEqual({ functionName: 'open', args: [] })
		const open = await load(fixture({ getForkTime: 1n }))
		const quote = quoteSecurityPoolAuctionBid(open, { ...bidTerms, minimumAttoRepPerLot: 5n * unit })
		expect(buildSecurityPoolAuctionBidRequest(open, quote).value).toBe(0n)
	})
	test('opening needs both funded exposure budgets, a fresh observation and the immutable deadline', async () => {
		const snapshot = await load(fixture({}, { opened: false }))
		expect(securityPoolAuctionOpeningReason(snapshot)).toBeUndefined()
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionOpenRequest(snapshot).data })).toEqual({ functionName: 'open', args: [] })
		for (const [patch, expectedError] of [
			[{ lastSettlementTimestamp: 0n }, 'Accept a fresh branch REP price report first.'],
			[{ priceValidUntil: 100n }, 'Accept a fresh branch REP price report first.'],
			[{ acceptedExposureLimitRawCollateral: unit }, 'The price report must cover the branch collateral exposure and auction REP inventory.'],
			[{ acceptedRepExposureLimitAttoRep: unit }, 'The price report must cover the branch collateral exposure and auction REP inventory.'],
		] as const) {
			const blocked = await load(fixture(patch, { opened: false }))
			expect(securityPoolAuctionOpeningReason(blocked)).toBe(expectedError)
			expect(() => buildSecurityPoolAuctionOpenRequest(blocked)).toThrow(expectedError)
		}
		expect(securityPoolAuctionOpeningReason(await load(fixture({}, { opened: false, timestamp: 100_000n })))).toContain('closed')
		expect(securityPoolAuctionOpeningReason(await load(fixture({ inventoryAttoRep: 3n * unit }, { opened: false })))).toContain('cannot back one collateral lot')
	})
	test('#1331 opening quotes reserve a full day for competing bidders', async () => {
		const snapshot = await load(fixture({}, { opened: false, timestamp: 13_601n }))
		expect(securityPoolAuctionOpeningReason(snapshot)).toContain('1 day')
		expect(() => buildSecurityPoolAuctionOpenRequest(snapshot)).toThrow('1 day')
	})

	test('#1371 better funded bids block both the quote and its approval amount', async () => {
		const snapshot = await load(fixture({ maximumAdmissibleBidAttoRepPerLot: 4n * unit }))
		expect(() => quoteSecurityPoolAuctionBid(snapshot, bidTerms)).toThrow('Better funded bids')
		expect(() => buildSecurityPoolAuctionBidRequest(snapshot, bidTerms)).toThrow('Better funded bids')
	})

	test('#1371 a full book reports when no grid point is admissible', async () => {
		const snapshot = await load(fixture({ maximumAdmissibleBidAttoRepPerLot: 0n }))
		expect(() => quoteSecurityPoolAuctionBid(snapshot, bidTerms)).toThrow('no admissible new limit')
	})

	test('bids below the opening requirement remain eligible on the REP grid', async () => {
		const snapshot = await load(fixture({ openingConservativePrice: 3n, securityMultiplierBps: 10_000n, repGrid: 2n, minimumCollateralAttoRepPerLot: 4n }))
		const quote = quoteSecurityPoolAuctionBid(snapshot, { ...bidTerms, minimumAttoRepPerLot: 4n })
		expect(quote.requiredPrincipalPerLotAttoRep).toBe(2n)
		expect(quote.minimumPrincipalAttoRep).toBe(8n)
		expect(quote).not.toHaveProperty('targetHealthFactorBps')
		expect(quoteSecurityPoolAuctionBid(snapshot, { ...bidTerms, minimumAttoRepPerLot: 2n }).minimumPrincipalAttoRep).toBe(4n)
	})
	test('the current backing per lot follows the latest price on the REP grid, not the opening requirement', async () => {
		const terms = { lotRawCollateral: unit, securityMultiplierBps: 10_500n, repGrid: 21n, minimumCollateralAttoRepPerLot: 42n }
		const backing = async (conservativePrice: bigint) => securityPoolAuctionCurrentBackingPerLot(await load(fixture({ ...terms, conservativePrice })))
		expect(await backing(20n)).toBe(21n)
		expect(await backing(21n)).toBe(42n)
		expect(await backing(0n)).toBeUndefined()
		expect(securityPoolAuctionCurrentBackingPerLot(await load(fixture({ priceFeed: zeroAddress })))).toBeUndefined()
	})
	test('one account can place any number of bids', async () => {
		for (const count of [8n, 9n, 100n]) expect(quoteSecurityPoolAuctionBid(await load(fixture({ bidderBidCount: count })), bidTerms).lots).toBe(2n)
	})
	test('quotes exact collateral funding and purchased collateral with two-argument bid terms', async () => {
		const snapshot = await load(fixture())
		const quote = quoteSecurityPoolAuctionBid(snapshot, bidTerms)
		expect(quote).toMatchObject({
			bidRawCollateral: 2n * unit,
			requiredPrincipalPerLotAttoRep: 2n,
			minimumPrincipalAttoRep: 10n * unit,
			maximumPrice: { rawCollateral: unit, attoRep: 5n * unit },
		})
		const request = buildSecurityPoolAuctionBidRequest(snapshot, quote)
		expect(request).toMatchObject({ account: bidder, to: auction, value: 0n })
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'submitBid', args: [2n, 5n * unit, 2n * unit, 100_000n] })
		expect(quoteSecurityPoolAuctionBid(snapshot, { ...bidTerms, minimumAttoRepPerLot: 4n * unit }).minimumPrincipalAttoRep).toBe(8n * unit)
		for (const [patch, expectedError] of [
			[{ lots: 0n }, 'Use positive whole lots and an exact REP price-grid multiple.'],
			[{ minimumAttoRepPerLot: 1n }, 'Use positive whole lots and an exact REP price-grid multiple.'],
			[{ minimumAttoRepPerLot: 101n * unit }, 'The minimum REP per lot exceeds the auction inventory.'],
			[{ minimumAttoRepPerLot: 0n }, 'Use positive whole lots and an exact REP price-grid multiple.'],
			[{ lots: 1n << 128n }, 'Bid collateral is out of range.'],
		] as const) {
			expect(() => quoteSecurityPoolAuctionBid(snapshot, { ...bidTerms, ...patch })).toThrow(expectedError)
		}
	})
	test('Collateral balance and closing deadline block submission without increasing signed funding', async () => {
		const snapshot = await load(fixture({}, { walletAttoEth: 2n * unit - 1n }))
		expect(() => buildSecurityPoolAuctionBidRequest(snapshot, bidTerms)).toThrow('Insufficient collateral')
		const closed = await load(fixture({}, { timestamp: 100_000n }))
		expect(() => buildSecurityPoolAuctionBidRequest(closed, bidTerms)).toThrow('not accepting')
		expect(buildSecurityPoolAuctionBidRequest(await load(fixture({}, { walletAttoEth: 2n * unit })), bidTerms).value).toBe(0n)
	})
	test('a bidder refunds one provably losing bid before closing, or its unfilled lots after closing, once', async () => {
		const early = await load(fixture({ earlyRefundRawCollateral: 2n * unit }))
		expect(quoteSecurityPoolAuctionRefund(early, 1n)).toBe(2n * unit)
		const request = buildSecurityPoolAuctionRefundRequest(early, 1n, bidder)
		expect(request).toMatchObject({ account: bidder, to: auction, value: 0n })
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'refundBid', args: [1n, bidder] })
		const refunded = await load(fixture({ bids: [bidder, true, false, 2n, 5n * unit], bidderBidCount: 1n }))
		expect(() => quoteSecurityPoolAuctionRefund(refunded, 1n)).toThrow('already refunded')
		const pending = await load(fixture())
		expect(() => quoteSecurityPoolAuctionRefund(pending, 1n)).toThrow('may still win')
		expect(() => quoteSecurityPoolAuctionRefund(early, 100n)).toThrow('page')
		expect(() => buildSecurityPoolAuctionRefundRequest(early, 1n, zeroAddress)).toThrow('recipient')
		const closed = await load(fixture({}, { finalized: true }))
		expect(quoteSecurityPoolAuctionRefund(closed, 1n)).toBe(unit)
		const fullWinner = await load(fixture({ previewBid: [bidder, 2n, 2n * unit, 12n * unit, 0n], bidderBidCount: 1n }, { finalized: true }))
		expect(() => buildSecurityPoolAuctionRefundRequest(fullWinner, 1n, bidder)).toThrow('no unused collateral')
	})
	test('early refund reads reject partial amounts and keep potential winners committed', async () => {
		const pending = await load(fixture())
		expect(pending.auction?.bids[0]?.earlyRefundRawCollateral).toBe(0n)
		expect(() => buildSecurityPoolAuctionRefundRequest(pending, 1n, bidder)).toThrow('may still win')
		await expect(load(fixture({ earlyRefundRawCollateral: unit }))).rejects.toThrow('early auction refund accounting')
		const source = fixture({ bids: [bidder, true, false, 2n, 5n * unit], bidderBidCount: 1n })
		const refunded = await load(source)
		expect(() => buildSecurityPoolAuctionRefundRequest(refunded, 1n, bidder)).toThrow('already refunded')
		expect(source.calls.some(call => call.functionName === 'earlyRefundRawCollateral')).toBe(false)
	})
	test('partial fills expose original principal while unused bid refunds remain separate transactions', async () => {
		const snapshot = await load(fixture({}, { finalized: true }))
		expect(snapshot.auction?.bids[0]?.fill).toEqual({ filledLots: 1n, usedRawCollateral: unit, refundRawCollateral: unit, principalAttoRep: 6n * unit })
		expect(snapshot.auction).toMatchObject({ clearing: { soldAttoRep: 18n * unit } })
		expect(snapshot.auction?.bids[0]).toMatchObject({ claimed: false })
		expect(snapshot.auction?.bids[0]?.position).toMatchObject({ principalAttoRep: 6n * unit, commitmentRawCollateral: unit, liquidationStarted: 30n, earnedRawCollateral: 7n })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionRefundRequest(snapshot, 1n, bidder).data })).toEqual({ functionName: 'refundBid', args: [1n, bidder] })
		expect(buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n])).toMatchObject({ account: bidder, to: capital, value: 0n })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n, 2n]).data })).toEqual({ functionName: 'claimRepairAuctionBids', args: [[1n, 2n]] })
		const joined = await load(fixture({ bids: [bidder, false, true, 2n, 5n * unit], repairAuctionPosition: [bidder, 6n * unit, unit, 0n, true, 0n] }, { finalized: true }))
		expect(joined.auction?.bids[0]).toMatchObject({ claimed: true, position: { principalAttoRep: 6n * unit } })
		const separate = { bids: [bidder, false, true, 2n, 5n * unit], isolatedBidPosition: 5n }
		const pending = await load(fixture(separate, { finalized: true }))
		expect(securityPoolAuctionClaimReason(pending, 1n)).toBeUndefined()
		expect(pending.auction?.bids[0]?.repeatClaim).toBe('primary')
		const settled = await load(fixture({ ...separate, repairAuctionPosition: [bidder, 0n, 0n, 0n, false, 0n] }, { finalized: true }))
		expect(securityPoolAuctionClaimReason(settled, 1n)).toBeUndefined()
		// A mismatched claim flag requires a real isolated position.
		await expect(load(fixture({ bids: [bidder, false, true, 2n, 5n * unit], repairAuctionPosition: [bidder, 6n * unit, unit, 0n, false, 0n] }, { finalized: true }))).rejects.toThrow('identity mismatch')
		expect(securityPoolAuctionClaimReason(joined, 1n)).toBe('This bid is claimed.')
		expect(() => buildSecurityPoolAuctionMaterializeRequest(joined, [1n])).toThrow('This bid is claimed.')
		// A losing bid still needs a claim before its bidder can choose a fork branch.
		const lost = await load(fixture({ previewBid: [bidder, 0n, 0n, 0n, 2n * unit], repairAuctionPosition: [bidder, 0n, 0n, 0n, false, 0n] }, { finalized: true }))
		expect(lost.auction?.bids[0]).toMatchObject({ claimable: true, claimed: false, position: undefined })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionMaterializeRequest(lost, [1n]).data })).toEqual({ functionName: 'claimRepairAuctionBids', args: [[1n]] })
		expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [])).toThrow('at least one bid')
		expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n, 1n])).toThrow('each bid once')
		// A claim transaction carries at most one batch, so it always fits in a block.
		const many = Array.from({ length: MAX_REPAIR_AUCTION_CLAIM_BATCH + 4 }, (_, index) => BigInt(index + 1))
		expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, many)).toThrow(`at most ${MAX_REPAIR_AUCTION_CLAIM_BATCH} bids`)
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionClaimAllRequest(snapshot, many).data })).toEqual({ functionName: 'claimRepairAuctionBids', args: [many.slice(0, MAX_REPAIR_AUCTION_CLAIM_BATCH)] })
		expect(securityPoolAuctionClaimBatch(many)).toEqual({ bidIds: many.slice(0, MAX_REPAIR_AUCTION_CLAIM_BATCH), completes: false })
		expect(securityPoolAuctionClaimBatch(many.slice(0, MAX_REPAIR_AUCTION_CLAIM_BATCH))).toEqual({ bidIds: many.slice(0, MAX_REPAIR_AUCTION_CLAIM_BATCH), completes: true })
		expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [100n])).toThrow('page')
		expect(() => buildSecurityPoolAuctionRefundRequest(snapshot, 100n, bidder)).toThrow('page')
	})
	test('rejects reorgs after bidder authentication and malformed fill accounting', async () => {
		const source = fixture()
		source.client.getBlock = async parameters => ({ number: 10n, timestamp: 100n, hash: parameters?.blockNumber === undefined ? hash : `0x${'22'.repeat(32)}` })
		await expect(load(source)).rejects.toThrow('state changed')
		await expect(load(fixture({ previewBid: [bidder, 3n, unit, 2n * unit, unit] }, { finalized: true }))).rejects.toThrow('fill')
	})
	test('a bidder can claim a distressed remainder individually only with sufficient pledged backing at the fresh owner price', async () => {
		const pledged = (86n * unit) / 10n + 5n
		const isolated = {
			bids: [bidder, false, true, 2n, 5n * unit],
			isolatedBidPosition: 5n,
			repairAuctionPosition: [bidder, unit, unit, 30n, false, 7n],
			ownerAccount: [unit, 0n, 12_000n, 9n],
			liquidationStarted: 0n,
			ownerCollateral: [pledged + unit, unit, 0n],
			conservativePrice: 2n * unit + 1n,
			isPriceValid: true,
		}
		const source = fixture(isolated, { finalized: true })
		const snapshot = await load(source)
		expect(snapshot.auction?.bids[0]).toMatchObject({ repeatClaim: 'merge', claimable: true })
		expect(buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n]).account).toBe(bidder)
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)).toEqual([])
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, await load(source, 0n, 1))).toEqual([])
		const read = async (changed: Record<string, unknown>) => load(fixture({ ...isolated, ...changed }, { finalized: true }))
		expect(securityPoolAuctionClaimReason(await read({ ownerCollateral: [pledged + unit - 1n, unit, 0n] }), 1n)).toContain('health target')
		expect(securityPoolAuctionClaimReason(await read({ isPriceValid: false }), 1n)).toContain('fresh price')
		expect(securityPoolAuctionClaimReason(await read({ liquidationStarted: 30n }), 1n)).toContain('liquidation ends')
		expect((await read({ ownerCollateral: [unit, 0n, unit], isPriceValid: false })).auction?.bids[0]?.repeatClaim).toBe('primary')
		expect(securityPoolAuctionClaimReason(await read({ getForkTime: 50n, isPriceValid: false }), 1n)).toBeUndefined()
	})
	test('a fully transferred isolated win waits for the primary liquidation to end before collecting fees', async () => {
		const separate = { bids: [bidder, false, true, 2n, 5n * unit], isolatedBidPosition: 5n, repairAuctionPosition: [bidder, 0n, 0n, 0n, false, 7n], ownerAccount: [0n, 0n, 12_000n, 9n], liquidationStarted: 30n }
		const source = fixture(separate, { finalized: true })
		const snapshot = await load(source)
		expect(securityPoolAuctionClaimReason(snapshot, 1n)).toContain('liquidation ends')
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)).toEqual([])
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, await load(source, 0n, 1))).toEqual([])
		const forked = await load(fixture({ ...separate, getForkTime: 50n }, { finalized: true }))
		expect(securityPoolAuctionClaimReason(forked, 1n)).toBeUndefined()
	})

	test('#1999 healthy wins cannot merge into liquidation even with a fresh price', async () => {
		const stale = { repairAuctionPosition: [bidder, 6n * unit, unit, 0n, false, 7n], isPriceValid: false, ownerAccount: [0n, 0n, 12_000n, 9n], liquidationStarted: 30n }
		const options = { finalized: true, losingBid: 2n }
		const source = fixture(stale, options)
		const snapshot = await load(source)
		expect(securityPoolAuctionClaimReason(snapshot, 1n)).toContain('liquidation ends')
		expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n, 2n])).toThrow('liquidation ends')
		expect(securityPoolAuctionClaimReason(snapshot, 2n)).toBeUndefined()
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)).toEqual([2n])
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, await load(source, 0n, 1))).toEqual([2n])
		expect(securityPoolAuctionClaimReason(await load(fixture({ ...stale, isPriceValid: true }, options)), 1n)).toContain('liquidation ends')
		{
			const allowed = fixture({ ...stale, getForkTime: 50n }, options)
			const fresh = await load(allowed)
			expect(securityPoolAuctionClaimReason(fresh, 1n)).toBeUndefined()
			expect(await loadSecurityPoolAuctionClaimableBidIds(allowed.client, fresh)).toEqual([1n, 2n, 3n])
		}
	})
	test('distressed wins can split separately in the same batch', async () => {
		for (const positionId of [0n, 9n]) {
			const source = fixture({ isPriceValid: false, ownerAccount: [0n, 0n, 12_000n, positionId], liquidationStarted: 0n }, { finalized: true, losingBid: 2n })
			const snapshot = await load(source)
			expect(securityPoolAuctionClaimReason(snapshot, 3n)).toBeUndefined()
			expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n, 2n, 3n])).not.toThrow()
			expect(() => buildSecurityPoolAuctionMaterializeRequest(snapshot, [1n, 2n])).not.toThrow()
			expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)).toEqual([2n, 1n, 3n])
			expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, await load(source, 1n, 1))).toEqual([2n, 1n, 3n])
		}
	})
	test('claims read every page bid in one ledger call and only bids that can be claimed now', async () => {
		const open = fixture()
		const pending = await load(open)
		expect(pending.auction?.bids.map(bid => [bid.claimable, bid.claimed])).toEqual([
			[false, false],
			[false, false],
			[false, false],
		])
		expect(open.calls.some(call => call.functionName === 'repairAuctionPositions')).toBe(false)
		expect(securityPoolAuctionClaimReason(pending, 1n)).toContain('after the auction closes')
		expect(() => buildSecurityPoolAuctionMaterializeRequest(pending, [1n])).toThrow('after the auction closes')
		const excluded = await load(fixture({ bids: [bidder, true, false, 2n, 5n * unit], repairAuctionPosition: [bidder, 0n, 0n, 0n, false, 0n] }))
		expect(excluded.auction?.bids.map(bid => [bid.claimable, bid.claimed])).toEqual([
			[true, false],
			[true, false],
			[true, false],
		])
		const finalized = fixture({}, { finalized: true })
		const snapshot = await load(finalized)
		expect(finalized.calls.filter(call => call.functionName === 'repairAuctionPositions').map(call => call.args)).toEqual([[capital, [1n, 2n, 3n]]])
		expect(await loadSecurityPoolAuctionClaimableBidIds(finalized.client, snapshot)).toEqual([1n, 2n, 3n])
		expect(decodeFunctionData({ abi, data: buildSecurityPoolAuctionClaimAllRequest(snapshot, [1n, 2n, 3n]).data })).toEqual({ functionName: 'claimRepairAuctionBids', args: [[1n, 2n, 3n]] })
		expect(() => buildSecurityPoolAuctionClaimAllRequest(snapshot, [])).toThrow('No bids')
		if (snapshot.auction === undefined) throw new Error('Missing auction')
		const importing = { ...snapshot, auction: { ...snapshot.auction, capitalImporting: true } }
		expect(() => buildSecurityPoolAuctionMaterializeRequest(importing, [1n])).toThrow('importing')
	})
	test('a partial page with no claimable bids does not discover the capital lens', async () => {
		const source = fixture({ bidderBidCount: 70n })
		const snapshot = await load(source, 0n, 2)
		source.calls.length = 0
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)).toEqual([])
		expect(source.calls.some(call => call.functionName === 'lens')).toBe(false)
	})
	test('claiming all bids scans every page only when the loaded page is partial', async () => {
		const source = fixture({ bidderBidCount: 70n }, { finalized: true })
		const snapshot = await load(source, 0n, 2)
		source.calls.length = 0
		const ids = await loadSecurityPoolAuctionClaimableBidIds(source.client, snapshot)
		expect(ids).toHaveLength(70)
		expect(source.calls.filter(call => call.functionName === 'lens')).toHaveLength(1)
		expect(source.calls.filter(call => call.functionName === 'repairAuctionPositions').map(call => (Array.isArray(call.args?.[1]) ? call.args[1].length : 0))).toEqual([64, 6])
		expect(new Set(source.calls.map(call => call.blockNumber))).toEqual(new Set([10n]))
		const none = await load(fixture({ unclaimedRepairAuctionBids: 0n }, { finalized: true }))
		expect(await loadSecurityPoolAuctionClaimableBidIds(source.client, none)).toEqual([])
	})
})

test.each([
	// One 20-attoETH lot needs 21 attoREP and would fit; default rounding selects one 60-attoETH lot.
	['even when an intermediate lot count is viable', { shortfallRawCollateral: 60n, minimumCommitmentRawCollateral: 15n, lotRawCollateral: 15n, targetLots: 4n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit, inventoryAttoRep: 21n }],
	['instead of searching lower REP grid bands', { shortfallRawCollateral: 58n, minimumCommitmentRawCollateral: 5n, lotRawCollateral: 6n, targetLots: 10n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit, inventoryAttoRep: 42n }],
	['instead of retrying the commitment minimum', { shortfallRawCollateral: 61n, minimumCommitmentRawCollateral: 20n, lotRawCollateral: 21n, targetLots: 3n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit, inventoryAttoRep: 21n }],
])('opening rejects an unaffordable default lot %s', async (_case, terms) => {
	const snapshot = await load(fixture(terms, { opened: false }))
	expect(securityPoolAuctionOpeningReason(snapshot)).toContain('cannot back one collateral lot')
	expect(() => buildSecurityPoolAuctionOpenRequest(snapshot)).toThrow('cannot back one collateral lot')
})

test('#1634 opening coverage must include the final rounded lot product', async () => {
	const snapshot = await load(fixture({ shortfallRawCollateral: 58n, minimumCommitmentRawCollateral: 1n, lotRawCollateral: 1n, targetLots: 58n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit, oracleExposure: 58n, acceptedExposureLimitRawCollateral: 58n }, { opened: false }))
	expect(securityPoolAuctionOpeningReason(snapshot)).toContain('final auction collateral exposure')
})

test('#1652 preflight identifies cumulative escrow exhaustion before bid ranking', async () => {
	const snapshot = await load(fixture({ depositedRawCollateral: (1n << 128n) - 1n, maximumAdmissibleBidAttoRepPerLot: 0n }))
	expect(() => quoteSecurityPoolAuctionBid(snapshot, bidTerms)).toThrow('Total bid collateral')
})

test('#1634 final coverage also reserves the branch chosen commitment', async () => {
	const snapshot = await load(
		fixture(
			{ shortfallRawCollateral: 58n, minimumCommitmentRawCollateral: 1n, lotRawCollateral: 1n, targetLots: 58n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit, oracleExposure: 258n, acceptedExposureLimitRawCollateral: 258n, branches: [0n, 1n, 0n, 200n, 0n, true, true, zeroAddress, 0n] },
			{ opened: false },
		),
	)
	expect(securityPoolAuctionOpeningReason(snapshot)).toContain('final auction collateral exposure')
})

test('#2029 opening counts rounding to whole REP units when it resizes dust lots', async () => {
	// Each 19,001-unit lot needs 19.95105 REP units at 0.001 REP per token, so a
	// 21-unit floor already exceeds 1%. The contract merges both lots, which then need 42.
	const terms = { shortfallRawCollateral: 38_002n, minimumCommitmentRawCollateral: 19_001n, lotRawCollateral: 19_001n, targetLots: 2n, securityMultiplierBps: 10_500n, repGrid: 21n, conservativePrice: unit / 1_000n }
	expect(securityPoolAuctionOpeningReason(await load(fixture({ ...terms, inventoryAttoRep: 41n }, { opened: false })))).toContain('cannot back one collateral lot')
	expect(securityPoolAuctionOpeningReason(await load(fixture({ ...terms, inventoryAttoRep: 42n }, { opened: false })))).toBeUndefined()
})
