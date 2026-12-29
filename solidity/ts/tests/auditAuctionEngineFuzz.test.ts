import { waitForRawReceipt } from '../testSupport/waitForRawReceipt'
import { beforeAll, describe, expect, test } from 'bun:test'
import { getContractOutput, loadContractsJson, normalizeStorageLayout } from './contractArtifactHelpers'
import { keccak256, encodeAbiParameters, encodeDeployData, encodeFunctionData, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { addressString } from '../testSupport/simulator/utils/bigint'
import {
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as engineArtifact,
	statoblast_Multicall3_Multicall3 as multicallArtifact,
	test_statoblast_CollateralTestToken_CollateralTestToken as tokenArtifact,
	test_statoblast_RepairAuctionTestHarness_RepairAuctionTestHarness as harnessArtifact,
} from '../types/contractArtifact'
import { fuzzDefault } from './auditFuzzBudget'

// Randomized and exhaustive-small differential test of the repair auction's uniform-price bid book
// against an independent brute-force model (sections A and B of the audit brief). Real auction clones
// run against RepairAuctionTestHarness, which stands in for their pool, underwriter ledger and fork
// coordinator, so every configuration has exact shortfalls, inventories, minimum asks and REP grids.
// Long run: AUDIT_FUZZ_SECONDS=30 (random test budget; the exhaustive test stops after 2.5x that) AUDIT_FUZZ_DEPTH=3 (enumeration depth) AUDIT_FUZZ_SEED=<n> bun ./tooling/testing/bun-test.mts --timeout 600000 solidity/ts/tests/auditAuctionEngineFuzz.test.ts

const SECONDS = Number(process.env['AUDIT_FUZZ_SECONDS'] ?? fuzzDefault('3', '1'))
const DEPTH = Number(process.env['AUDIT_FUZZ_DEPTH'] ?? '2')
let seed = Number(BigInt(process.env['AUDIT_FUZZ_SEED'] ?? '20261113') % 0xffffffffn)
const random = () => {
	seed = (seed + 0x6d2b79f5) | 0
	let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
	return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}
const below = (limit: number) => Math.floor(random() * limit)
const pick = <T>(values: readonly T[]): T => {
	const value = values[below(values.length)]
	if (value === undefined) throw new Error('Cannot pick from an empty list')
	return value
}
const maxOf = (a: bigint, b: bigint) => (a > b ? a : b)
const minOf = (a: bigint, b: bigint) => (a < b ? a : b)
const CLOSE = 1_000_000_000n
const BURN_ADDRESS = '0xDeaDbeefdEAdbeefdEadbEEFdeadbeEFdEaDbeeF'
// Static return data only: every auction view used here returns fixed-size words.
const wordsOf = (data: Hex, count: number) => {
	if (data.length !== 2 + 64 * count) throw new Error(`Expected ${count} return words, got ${(data.length - 2) / 64}`)
	return Array.from({ length: count }, (_, index) => BigInt(`0x${data.slice(2 + 64 * index, 66 + 64 * index)}`))
}
const wordAt = (words: readonly bigint[], index: number) => {
	const word = words[index]
	if (word === undefined) throw new Error('Return word missing')
	return word
}

/** What the fork coordinator gives an auction. */
type Terms = { grid: bigint; minimumLot: bigint; shortfall: bigint; inventory: bigint; repPerCollateral?: bigint }
type Config = { grid: bigint; lot: bigint; target: bigint; inventory: bigint; shortfall: bigint; least: bigint; most: bigint }
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b
/** The lots and limits those terms give. Written from the rules, not from the contract's arithmetic. */
function modelConfig({ grid, minimumLot, shortfall, inventory, repPerCollateral = 0n }: Terms): Config {
	// The largest lot count that respects the minimum lot and leaves 100 grid steps of REP per lot, or a single lot.
	let count = 1n
	if (shortfall >= minimumLot && inventory >= 100n * grid) count = maxOf(1n, minOf(shortfall / minimumLot, inventory / (100n * grid)))
	const lot = maxOf(minimumLot, ceilDiv(shortfall, count))
	const target = ceilDiv(shortfall, lot)
	const most = (inventory / target / grid) * grid
	const least = maxOf(grid, minOf(most, ceilDiv((lot * repPerCollateral) / 10n ** 18n, grid) * grid))
	return { grid, lot, target, inventory, shortfall, least, most }
}
const surplusOf = (config: Config, raised: bigint) => maxOf(raised - config.shortfall, 0n)
type ModelBid = { id: bigint; lots: bigint; min: bigint; bidder: Address }
type ModelClearing = {
	attoRepPerLot: bigint
	filledLots: bigint
	raisedRawCollateral: bigint
	soldAttoRep: bigint
	raiseLimitReached: boolean
	fills: Map<bigint, bigint>
}

const ascending = (a: bigint, b: bigint) => {
	if (a < b) return -1
	return a > b ? 1 : 0
}
const priceOrder = (bids: readonly ModelBid[]) => [...bids].sort((a, b) => ascending(a.min, b.min) || ascending(a.id, b.id))

// Brute force: enumerate every lot, never a tree, never a binary search.
function modelClearing(config: Config, bids: readonly ModelBid[]): ModelClearing {
	const order = priceOrder(bids)
	const lotPrice: bigint[] = []
	for (const bid of order) for (let lot = 0n; lot < bid.lots; lot++) lotPrice.push(bid.min)
	const winning = lotPrice.slice(0, Number(config.target))
	const filled = BigInt(winning.length)
	const fills = new Map<bigint, bigint>()
	for (const bid of bids) fills.set(bid.id, 0n)
	const attoRepPerLot = winning.at(-1)
	if (attoRepPerLot === undefined) return { attoRepPerLot: 0n, filledLots: 0n, raisedRawCollateral: 0n, soldAttoRep: 0n, raiseLimitReached: false, fills }
	// Price-time priority: equal limits fill in submission (id) order.
	let cumulative = 0n
	for (const bid of order) {
		fills.set(bid.id, minOf(bid.lots, maxOf(filled - cumulative, 0n)))
		cumulative += bid.lots
	}
	return { attoRepPerLot, filledLots: filled, raisedRawCollateral: filled * config.lot, soldAttoRep: filled * attoRepPerLot, raiseLimitReached: filled === config.target, fills }
}

// The specification's properties, checked on whatever result is supplied (model or chain).
function specViolations(config: Config, bids: readonly ModelBid[], result: Omit<ModelClearing, 'fills'>, fills: ReadonlyMap<bigint, bigint>): string[] {
	const problems: string[] = []
	const order = priceOrder(bids)
	const total = order.reduce((sum, bid) => sum + bid.lots, 0n)
	// The limit of the last winning lot; bids below it fill fully and bids above it not at all.
	let marginal = 0n
	let covered = 0n
	for (const bid of order) {
		covered += bid.lots
		if (covered >= result.filledLots) {
			marginal = bid.min
			break
		}
	}
	if (result.filledLots !== minOf(config.target, total)) problems.push('fills other than the smaller of target and demand')
	if (result.attoRepPerLot % config.grid !== 0n) problems.push('clearing REP per lot is off the grid')
	// The cap: however few lots win, together they take at most their equal share of the inventory.
	if (result.soldAttoRep * config.target > config.inventory * result.filledLots) problems.push('winners take more than their lots share')
	if (result.soldAttoRep !== result.filledLots * result.attoRepPerLot) problems.push('sold != filled * REP per lot')
	if (result.raisedRawCollateral !== result.filledLots * config.lot) problems.push('raised != filled * lot')
	if (result.filledLots !== 0n) {
		if (result.attoRepPerLot !== marginal) problems.push('winners do not get the highest winning limit')
		if (result.attoRepPerLot < config.least || result.attoRepPerLot > config.most) problems.push('clearing REP per lot is outside the limits')
		if (result.raiseLimitReached !== (result.filledLots === config.target)) problems.push('raise limit flag wrong')
		if (result.filledLots === config.target && result.raisedRawCollateral < config.shortfall) problems.push('a full sale leaves a shortfall')
	} else if (result.soldAttoRep !== 0n || result.attoRepPerLot !== 0n) problems.push('empty clearing sells REP')
	let sum = 0n
	let positionBefore = 0n
	for (const bid of order) {
		const fill = fills.get(bid.id)
		if (fill === undefined) {
			problems.push(`fill missing for bid ${bid.id}`)
			continue
		}
		sum += fill
		if (fill > bid.lots) problems.push(`bid ${bid.id} fills more than it bid`)
		if (fill > 0n && bid.min > result.attoRepPerLot) problems.push(`winner ${bid.id} receives less than its minimum`)
		if (bid.min < marginal && fill !== bid.lots && result.filledLots !== 0n) problems.push(`better bid ${bid.id} is not fully filled`)
		if (bid.min > marginal && fill !== 0n) problems.push(`worse bid ${bid.id} fills`)
		// Time priority: a tied bid fills exactly the part of its lots inside the winning prefix.
		if (fill !== minOf(bid.lots, maxOf(result.filledLots - positionBefore, 0n))) problems.push(`tied bid ${bid.id} breaks price-time priority`)
		positionBefore += bid.lots
	}
	if (sum !== result.filledLots) problems.push('sum of fills != filled lots')
	if (positionBefore !== total) problems.push('model order broken')
	return problems
}

// "Cannot win": behind only the demand that ranks before it (a lower limit, or an equal
// limit submitted earlier), with the whole target, the bid still fills nothing.
function cannotWin(config: Config, bids: readonly ModelBid[], bid: ModelBid) {
	const others = bids.filter(other => other.min < bid.min || (other.min === bid.min && other.id < bid.id))
	return modelClearing(config, [...others, bid]).fills.get(bid.id) === 0n
}

async function sendAuctionTransaction(raw: (method: string, params: unknown[]) => Promise<unknown>, from: Address, to: Address | undefined, data: Hex) {
	// Sends are serial, so use the mined nonce even when Anvil's pending count runs ahead.
	const nonce = await raw('eth_getTransactionCount', [from, 'latest'])
	if (typeof nonce !== 'string') throw new Error(`Missing mined nonce for ${from}`)
	const hash = await raw('eth_sendTransaction', [{ from, to, data, gas: '0x1000000', nonce }])
	return waitForRawReceipt(hash, async () => {
		const receipt = await raw('eth_getTransactionReceipt', [hash])
		if (receipt !== null || (await raw('eth_getTransactionByHash', [hash])) !== null) return receipt
		const latest = await raw('eth_getTransactionCount', [from, 'latest'])
		const pending = await raw('eth_getTransactionCount', [from, 'pending'])
		throw new Error(`Dropped transaction ${String(hash)} from ${from} (latest nonce ${String(latest)}, pending nonce ${String(pending)})`)
	})
}

test('#2103 auction sends use the mined nonce and report dropped transactions immediately', async () => {
	const from = addressString(0xb001n)
	let submitted: unknown
	let receiptReads = 0
	const raw = async (method: string, params: unknown[]) => {
		switch (method) {
			case 'eth_getTransactionCount':
				expect(params[0]).toBe(from)
				return params[1] === 'latest' ? '0x1cb' : '0x1cd'
			case 'eth_sendTransaction':
				submitted = params[0]
				return '0xabc'
			case 'eth_getTransactionReceipt':
				if (++receiptReads > 1) throw new Error('Retried a dropped transaction')
				return null
			case 'eth_getTransactionByHash':
				expect(params).toEqual(['0xabc'])
				return null
			default:
				throw new Error(`Unexpected RPC ${method}`)
		}
	}
	await expect(sendAuctionTransaction(raw, from, undefined, '0x')).rejects.toThrow(`Dropped transaction 0xabc from ${from} (latest nonce 0x1cb, pending nonce 0x1cd)`)
	expect(submitted).toMatchObject({ from, nonce: '0x1cb' })
})

describe('audit fuzz: repair auction bid book versus a brute-force model', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let controller: Address
	let stranger: Address
	let token: Address
	let multicall: Address
	let harness: Address
	let clock = 0n
	const bidderPool = [addressString(0xb001n), addressString(0xb002n), addressString(0xb003n)]

	const raw = (method: string, params: unknown[]) => getAnvilWindowEthereum().requestRaw({ method, params })
	const sendRaw = async (from: Address, to: Address | undefined, data: Hex) => {
		clock += 1n
		await raw('evm_setNextBlockTimestamp', [`0x${clock.toString(16)}`])
		const receipt = await sendAuctionTransaction(raw, from, to, data)
		const created = 'contractAddress' in receipt && typeof receipt.contractAddress === 'string' ? receipt.contractAddress : undefined
		return { succeeded: receipt.status === '0x1', created }
	}
	const send = async (to: Address, data: Hex, from = controller) => {
		const result = await sendRaw(from, to, data)
		if (!result.succeeded) {
			await client.call({ account: from, to, data })
			throw new Error('Transaction reverted without a replayable reason')
		}
	}
	const deploy = async (data: Hex) => {
		const result = await sendRaw(controller, undefined, data)
		if (!result.succeeded || result.created === undefined) throw new Error('Deployment failed')
		return addressString(BigInt(result.created))
	}
	const snapshot = async () => {
		const id = await raw('evm_snapshot', [])
		if (typeof id !== 'string') throw new Error('Snapshot identifier missing')
		return { id, clock }
	}
	const revert = async (saved: { id: string; clock: bigint }) => {
		if ((await raw('evm_revert', [saved.id])) !== true) throw new Error('Snapshot revert failed')
		clock = saved.clock
	}
	const batch = async (target: Address, calls: readonly Hex[]) => {
		const { result } = await client.simulateContract({ abi: multicallArtifact.abi, address: multicall, functionName: 'aggregate3', args: [calls.map(callData => ({ target, allowFailure: true, callData }))] })
		return result
	}
	// The shared codec is slow for tens of thousands of calls: reuse its selectors, append words.
	const selector = {
		preview: encodeFunctionData({ abi: engineArtifact.abi, functionName: 'previewFinalization' }).slice(0, 10),
		earlyRefund: encodeFunctionData({ abi: engineArtifact.abi, functionName: 'earlyRefundRawCollateral', args: [0n] }).slice(0, 10),
		previewBid: encodeFunctionData({ abi: engineArtifact.abi, functionName: 'previewBid', args: [0n] }).slice(0, 10),
		next: encodeFunctionData({ abi: engineArtifact.abi, functionName: 'nextUnclaimedWinningBid', args: [0n] }).slice(0, 10),
	}
	const withWords = (prefix: string, ...values: bigint[]): Hex => `0x${prefix.slice(2)}${values.map(value => value.toString(16).padStart(64, '0')).join('')}`
	const engineCall = {
		preview: () => withWords(selector.preview),
		earlyRefund: (id: bigint) => withWords(selector.earlyRefund, id),
		previewBid: (id: bigint) => withWords(selector.previewBid, id),
		next: (id: bigint) => withWords(selector.next, id),
	}

	type Engine = { address: Address; config: Config; bids: ModelBid[]; everRefundable: Set<bigint>; settledEarly: Set<bigint>; refunded: Map<Address, bigint> }
	const describeEngine = (engine: Engine) =>
		`grid=${engine.config.grid} lot=${engine.config.lot} target=${engine.config.target} shortfall=${engine.config.shortfall} limits=${engine.config.least}..${engine.config.most} inventory=${engine.config.inventory} bids=[${engine.bids.map(bid => `#${bid.id}:${bid.lots}@${bid.min}`).join(' ')}] earlySettled=[${[...engine.settledEarly].join(',')}]`

	const createEngine = async (terms: Terms): Promise<Engine> => {
		const config = modelConfig(terms)
		const args = [CLOSE, terms.inventory, terms.shortfall, terms.minimumLot, terms.repPerCollateral ?? 0n, terms.grid] as const
		const { result: address } = await client.simulateContract({ account: controller, abi: harnessArtifact.abi, address: harness, functionName: 'createWithTerms', args })
		await send(harness, encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'createWithTerms', args }))
		const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'minimumBidAttoRepPerLot' | 'maximumBidAttoRepPerLot') => client.readContract({ abi: engineArtifact.abi, address, functionName })
		expect({ terms, target: await read('targetLots'), lot: await read('lotRawCollateral'), least: await read('minimumBidAttoRepPerLot'), most: await read('maximumBidAttoRepPerLot') }).toEqual({ terms, target: config.target, lot: config.lot, least: config.least, most: config.most })
		// Every bidder approves the auction once, before any snapshot of its book.
		for (const bidder of [controller, ...bidderPool]) await send(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'approve', args: [address, 2n ** 256n - 1n] }), bidder)
		return { address, config, bids: [], everRefundable: new Set(), settledEarly: new Set(), refunded: new Map() }
	}

	// The open auction's projected clearing against the model, plus early refunds and the highest limit a new bid can use.
	const checkOpenState = async (engine: Engine) => {
		const { config, bids } = engine
		const results = await batch(engine.address, [engineCall.preview(), ...bids.map(bid => engineCall.earlyRefund(bid.id))])
		for (const bid of bids) if (!engine.settledEarly.has(bid.id) && cannotWin(config, bids, bid)) engine.everRefundable.add(bid.id)
		const outcome = results[0]
		if (outcome === undefined || !outcome.success) throw new Error(`previewFinalization reverted: ${describeEngine(engine)}`)
		const words = wordsOf(outcome.returnData, 5)
		const actual = { attoRepPerLot: wordAt(words, 0), filledLots: wordAt(words, 1), raisedRawCollateral: wordAt(words, 2), soldAttoRep: wordAt(words, 3), raiseLimitReached: wordAt(words, 4) === 1n }
		const { fills, ...expectedFields } = modelClearing(config, bids)
		const context = describeEngine(engine)
		const modelProblems = specViolations(config, bids, expectedFields, fills)
		if (modelProblems.length !== 0) throw new Error(`MODEL violates the specification (${modelProblems.join('; ')}): ${context}`)
		expect({ context, ...actual }).toEqual({ context, ...expectedFields })
		// A bid that was ever provably excluded never fills, whatever came later.
		for (const id of engine.everRefundable) if (fills.get(id) !== 0n) throw new Error(`EARLY-REFUNDABLE BID FILLS LATER: bid ${id} fills ${fills.get(id)}: ${context}`)
		// The highest limit a new one-lot bid could enter with, found by trying every level that matters.
		const enters = (min: bigint) => !cannotWin(config, [...bids, { id: BigInt(bids.length) + 1n, lots: 1n, min, bidder: controller }], { id: BigInt(bids.length) + 1n, lots: 1n, min, bidder: controller })
		const candidates = [config.most, ...bids.map(bid => bid.min - config.grid)].filter(min => min >= config.least && enters(min))
		const highest = clock < CLOSE ? candidates.reduce(maxOf, 0n) : 0n
		expect({ context, highest: await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'maximumAdmissibleBidAttoRepPerLot' }) }).toEqual({ context, highest })
		bids.forEach((bid, index) => {
			const outcome = results[index + 1]
			if (outcome === undefined || !outcome.success) throw new Error('earlyRefundRawCollateral reverted')
			const refund = wordAt(wordsOf(outcome.returnData, 1), 0)
			const expected = !engine.settledEarly.has(bid.id) && cannotWin(config, bids, bid) ? bid.lots * config.lot : 0n
			if (refund !== expected) throw new Error(`earlyRefundRawCollateral(${bid.id}) = ${refund}, model ${expected}: ${describeEngine(engine)}`)
			if (!engine.settledEarly.has(bid.id) && engine.everRefundable.has(bid.id) && refund === 0n) throw new Error(`early refund of bid ${bid.id} disappeared: ${describeEngine(engine)}`)
		})
	}

	// Returns whether the auction accepted the bid, having asserted that it matches the model.
	const submit = async (engine: Engine, lots: bigint, min: bigint, bidder: Address) => {
		const candidate: ModelBid = { id: BigInt(engine.bids.length) + 1n, lots, min, bidder }
		const excluded = cannotWin(engine.config, [...engine.bids, candidate], candidate)
		const data = encodeFunctionData({ abi: engineArtifact.abi, functionName: 'submitBid', args: [lots, min, MAX_UINT256, MAX_UINT256] })
		if (excluded) {
			let reason = ''
			try {
				await client.call({ account: bidder, to: engine.address, data })
			} catch (error) {
				reason = error instanceof Error ? error.message : String(error)
			}
			if (!reason.includes('Better bids already exclude this bid')) throw new Error(`submitBid accepted (or failed differently: "${reason.slice(0, 120)}") a bid the model excludes: ${lots}@${min} after ${describeEngine(engine)}`)
			return false
		}
		// Exactly the bid's collateral: the final drain check must reach zero.
		await send(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'mint', args: [bidder, lots * engine.config.lot] }))
		const result = await sendRaw(bidder, engine.address, data)
		if (!result.succeeded) throw new Error(`submitBid rejected a bid that can still win: ${lots}@${min} after ${describeEngine(engine)}`)
		engine.bids.push(candidate)
		// The newest bid is last among its ties, so it fills at least one lot right now.
		if (modelClearing(engine.config, engine.bids).fills.get(candidate.id) === 0n) throw new Error(`accepted bid fills nothing: ${describeEngine(engine)}`)
		return true
	}

	const balanceOf = (owner: Address) => client.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [owner] })

	// Pays exactly `amount` to a random recipient and settles the bid for good.
	const refund = async (engine: Engine, bid: ModelBid, amount: bigint, context: string) => {
		const recipient = addressString(0xc000n + BigInt(below(4)))
		const before = await balanceOf(recipient)
		await send(engine.address, encodeFunctionData({ abi: engineArtifact.abi, functionName: 'refundBid', args: [bid.id, recipient] }), bid.bidder)
		if ((await balanceOf(recipient)) - before !== amount) throw new Error(`refundBid(${bid.id}) paid a different amount than ${amount}: ${context}`)
		engine.refunded.set(bid.bidder, (engine.refunded.get(bid.bidder) ?? 0n) + amount)
		const again = await engineReason(engine, encodeFunctionData({ abi: engineArtifact.abi, functionName: 'refundBid', args: [bid.id, recipient] }), bid.bidder)
		if (!again.includes('Auction bid has already been settled')) throw new Error(`refundBid(${bid.id}) paid twice or failed differently: "${again.slice(0, 120)}": ${context}`)
	}
	const engineReason = async (engine: Engine, data: Hex, from = controller) => {
		try {
			await client.call({ account: from, to: engine.address, data })
		} catch (error) {
			return error instanceof Error ? error.message : String(error)
		}
		return 'no revert'
	}
	const settleEarly = async (engine: Engine, bid: ModelBid) => {
		await refund(engine, bid, bid.lots * engine.config.lot, describeEngine(engine))
		engine.settledEarly.add(bid.id)
	}

	// Finalize and compare everything observable.
	const finalizeAndCheck = async (engine: Engine, deep: boolean) => {
		const { config, bids } = engine
		const context = `finalize ${describeEngine(engine)}`
		const expected = modelClearing(config, bids)
		const { fills, ...expectedFields } = expected
		const surplus = surplusOf(config, expected.raisedRawCollateral)
		const net = expected.raisedRawCollateral - surplus
		clock = maxOf(clock, CLOSE)
		const authorityBefore = await balanceOf(harness)
		const burnedBefore = await balanceOf(BURN_ADDRESS)
		await send(harness, encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'finalize', args: [engine.address] }))
		const sale = await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'previewSettlement' })
		expect(sale).toMatchObject({
			gross: expectedFields,
			unsoldAttoRep: config.inventory - expected.soldAttoRep,
			netRawCollateral: net,
			surplusRawCollateral: surplus,
			remainingShortfallRawCollateral: config.shortfall - net,
		})
		// Finalization pays what covers the shortfall straight to the fork authority and burns the rest.
		if ((await balanceOf(harness)) - authorityBefore !== net) throw new Error(`finalize paid the fork authority a different amount than ${net}: ${context}`)
		if ((await balanceOf(BURN_ADDRESS)) - burnedBefore !== surplus) throw new Error(`finalize burned a different amount than ${surplus}: ${context}`)
		const stored = await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'clearing' })
		const [attoRepPerLot, filledLots, raisedRawCollateral, soldAttoRep, raiseLimitReached] = stored
		expect({ context, attoRepPerLot, filledLots, raisedRawCollateral, soldAttoRep, raiseLimitReached }).toEqual({ context, ...expectedFields })

		const order = priceOrder(bids)
		const claimed = new Set<bigint>()
		const expectedNext = (after: bigint) => {
			const start = after === 0n ? 0 : order.findIndex(bid => bid.id === after) + 1
			for (let index = start; index < order.length; index++) {
				const bid = order[index]
				if (bid !== undefined && !claimed.has(bid.id) && (fills.get(bid.id) ?? 0n) > 0n) return bid.id
			}
			return 0n
		}
		const checkCursors = async () => {
			const cursors = [0n, ...bids.map(bid => bid.id)]
			const results = await batch(engine.address, cursors.map(engineCall.next))
			cursors.forEach((cursor, index) => {
				const outcome = results[index]
				if (outcome === undefined || !outcome.success) throw new Error(`nextUnclaimedWinningBid(${cursor}) reverted: ${context}`)
				const next = wordAt(wordsOf(outcome.returnData, 1), 0)
				if (next !== expectedNext(cursor)) throw new Error(`nextUnclaimedWinningBid(${cursor}) = ${next}, model ${expectedNext(cursor)}, claimed [${[...claimed].join(',')}]: ${context}`)
			})
		}
		const fillResults = await batch(
			engine.address,
			bids.map(bid => engineCall.previewBid(bid.id)),
		)
		const chainFills = new Map<bigint, bigint>()
		bids.forEach((bid, index) => {
			const outcome = fillResults[index]
			if (outcome === undefined || !outcome.success) throw new Error(`previewBid(${bid.id}) reverted: ${context}`)
			const fillWords = wordsOf(outcome.returnData, 5)
			const fill = { filledLots: wordAt(fillWords, 1), usedRawCollateral: wordAt(fillWords, 2), principalAttoRep: wordAt(fillWords, 3), refundRawCollateral: wordAt(fillWords, 4) }
			if (wordAt(fillWords, 0) !== BigInt(bid.bidder)) throw new Error(`previewBid(${bid.id}) returns another bid's identity: ${context}`)
			const modelFill = fills.get(bid.id) ?? 0n
			chainFills.set(bid.id, fill.filledLots)
			if (fill.filledLots !== modelFill || fill.usedRawCollateral !== modelFill * config.lot || fill.principalAttoRep !== modelFill * expected.attoRepPerLot || fill.refundRawCollateral !== (bid.lots - modelFill) * config.lot)
				throw new Error(`previewBid(${bid.id}) = fill ${fill.filledLots} used ${fill.usedRawCollateral} principal ${fill.principalAttoRep} refund ${fill.refundRawCollateral}; model fill ${modelFill}: ${context}`)
			if (engine.everRefundable.has(bid.id) && fill.filledLots !== 0n) throw new Error(`EARLY-REFUNDABLE BID FILLS AT FINALIZATION: bid ${bid.id}: ${context}`)
		})
		const chainProblems = specViolations(config, bids, expectedFields, chainFills)
		if (chainProblems.length !== 0) throw new Error(`auction violates the specification (${chainProblems.join('; ')}): ${context}`)
		await checkCursors()
		if (!deep) return

		// Random interleaving of refunds and claims.
		type Step = { kind: 'settle'; bid: ModelBid } | { kind: 'claim'; bid: ModelBid }
		const steps: Step[] = [...bids.filter(bid => !engine.settledEarly.has(bid.id)).map((bid): Step => ({ kind: 'settle', bid })), ...bids.map((bid): Step => ({ kind: 'claim', bid }))]
		for (let index = steps.length - 1; index > 0; index--) {
			const other = below(index + 1)
			const first = steps[index]
			const second = steps[other]
			if (first === undefined || second === undefined) throw new Error('Shuffle index out of range')
			steps[index] = second
			steps[other] = first
		}
		for (const step of steps) {
			if (step.kind === 'settle') {
				const owed = (step.bid.lots - (fills.get(step.bid.id) ?? 0n)) * config.lot
				if (owed !== 0n) await refund(engine, step.bid, owed, context)
				else {
					// A fully winning bid has nothing to refund and stays unsettled.
					const reason = await engineReason(engine, encodeFunctionData({ abi: engineArtifact.abi, functionName: 'refundBid', args: [step.bid.id, addressString(0xc004n)] }), step.bid.bidder)
					if (!reason.includes('Auction bid has no refund')) throw new Error(`refundBid with nothing owed: "${reason.slice(0, 120)}": ${context}`)
				}
			} else {
				const claim = { account: controller, abi: harnessArtifact.abi, address: harness, functionName: 'claimBid', args: [engine.address, step.bid.id] } as const
				const { result } = await client.simulateContract(claim)
				if (result.claimed || result.bidder.toLowerCase() !== step.bid.bidder.toLowerCase() || result.filledLots !== (fills.get(step.bid.id) ?? 0n)) throw new Error(`claimBid(${step.bid.id}) = ${result.filledLots} lots, claimed ${result.claimed}; model fill ${fills.get(step.bid.id) ?? 0n}: ${context}`)
				await send(harness, encodeFunctionData(claim))
				claimed.add(step.bid.id)
				// A repeated claim changes nothing and only reports the earlier claim.
				const { result: again } = await client.simulateContract(claim)
				if (!again.claimed || again.filledLots !== result.filledLots) throw new Error(`claimBid(${step.bid.id}) claimed twice: ${context}`)
				await checkCursors()
			}
		}
		if ((await batch(engine.address, [engineCall.next(0n)]))[0]?.returnData !== withWords('0x', 0n)) throw new Error(`an unclaimed winner remains after every claim: ${context}`)
		// Refunds equal each bidder's unfilled lots; everything leaves the auction.
		const bidders = [...new Set(bids.map(bid => bid.bidder))]
		for (const bidder of bidders) {
			const owed = bids.filter(bid => bid.bidder === bidder).reduce((sum, bid) => sum + (bid.lots - (fills.get(bid.id) ?? 0n)) * config.lot, 0n)
			if ((engine.refunded.get(bidder) ?? 0n) !== owed) throw new Error(`refunds of ${bidder} are ${engine.refunded.get(bidder) ?? 0n}, owed ${owed}: ${context}`)
		}
		const deposited = await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'depositedRawCollateral' })
		if (deposited !== bids.reduce((sum, bid) => sum + bid.lots * config.lot, 0n)) throw new Error(`depositedRawCollateral differs from accepted bids: ${context}`)
		const left = await balanceOf(engine.address)
		if (left !== 0n) throw new Error(`auction keeps ${left} collateral after every withdrawal: ${context}`)
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		controller = addressString(TEST_ADDRESSES[0])
		stranger = addressString(TEST_ADDRESSES[1])
		for (const account of [controller, stranger, ...bidderPool]) {
			await ethereum.impersonateAccount(account)
			await ethereum.setBalance(account, 10n ** 24n)
		}
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		clock = (await client.getBlock()).timestamp
		token = await deploy(encodeDeployData({ abi: tokenArtifact.abi, bytecode: `0x${tokenArtifact.evm.bytecode.object}`, args: [18, false] }))
		multicall = await deploy(`0x${multicallArtifact.evm.bytecode.object}`)
		const implementation = await deploy(`0x${engineArtifact.evm.bytecode.object}`)
		harness = await deploy(encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [token, implementation] }))
		await setBaselineSnapshot()
	})
	const resetClock = async () => {
		clock = (await client.getBlock()).timestamp
	}
	test('the bid deadline is inclusive and the auction close is exclusive for bids and inclusive for settlement', async () => {
		await resetClock()
		const engine = await createEngine({ grid: 7n, minimumLot: 1000n, shortfall: 3000n, inventory: 2100n })
		await send(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'mint', args: [controller, 3000n] }))
		const bid = (deadline: bigint) => encodeFunctionData({ abi: engineArtifact.abi, functionName: 'submitBid', args: [1n, 7n, 1000n, deadline] })
		await send(engine.address, bid(clock + 1n))
		expect(await engineReason(engine, bid(clock - 1n))).toContain('Execution deadline passed')
		const saved = await snapshot()
		clock = CLOSE - 1n
		expect((await sendRaw(controller, engine.address, bid(CLOSE))).succeeded).toBe(false)
		expect(await engineReason(engine, bid(CLOSE))).toContain('bidding window is closed')
		await revert(saved)
		clock = CLOSE - 1n
		await send(harness, encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'finalize', args: [engine.address] }))
		expect((await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'clearing' }))[1]).toBe(1n)
	})

	test('access control and argument validation', async () => {
		await resetClock()
		const engine = await createEngine({ grid: 7n, minimumLot: 1000n, shortfall: 3000n, inventory: 2103n, repPerCollateral: 14n * 10n ** 15n })
		// Bidding opens at creation and must close later, so every auction opens before the shared deadline.
		const empty = await createEngine({ grid: 21n, minimumLot: 10n ** 18n, shortfall: 8n * 10n ** 18n, inventory: 21n * 1000n })
		const reasonOf = async (data: Hex, from = controller, to = engine.address) => {
			try {
				await client.call({ account: from, to, data })
			} catch (error) {
				return error instanceof Error ? error.message : String(error)
			}
			return 'no revert'
		}
		const bidder = bidderPool[0] ?? controller
		const bid = (lots: bigint, min: bigint) => encodeFunctionData({ abi: engineArtifact.abi, functionName: 'submitBid', args: [lots, min, MAX_UINT256, MAX_UINT256] })
		const close = encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'finalize', args: [engine.address] })
		const claimOf = (id: bigint) => encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'claimBid', args: [engine.address, id] })
		const refundOf = (id: bigint, recipient: Address = bidder) => encodeFunctionData({ abi: engineArtifact.abi, functionName: 'refundBid', args: [id, recipient] })
		expect(await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'maximumBidAttoRepPerLot' })).toBe(700n)
		expect(await client.readContract({ abi: engineArtifact.abi, address: engine.address, functionName: 'minimumBidAttoRepPerLot' })).toBe(14n)
		expect(await reasonOf(encodeFunctionData({ abi: engineArtifact.abi, functionName: 'initialize' }), harness)).toContain('initialization unavailable')
		// The bid pulls exactly its collateral from the bidder.
		expect(await reasonOf(bid(1n, 14n), bidder)).not.toBe('no revert')
		await send(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'mint', args: [bidder, 999n] }))
		expect(await reasonOf(bid(1n, 14n), bidder)).not.toBe('no revert')
		await send(token, encodeFunctionData({ abi: tokenArtifact.abi, functionName: 'mint', args: [bidder, 1n] }))
		expect(await reasonOf(bid(1n, 14n), bidder)).toBe('no revert')
		expect(await reasonOf(bid(0n, 14n), bidder)).toContain('exact whole lots')
		expect(await reasonOf(bid(1n, 0n), bidder)).toContain('REP price grid')
		expect(await reasonOf(bid(1n, 7n), bidder)).toContain('REP price grid')
		expect(await reasonOf(bid(1n, 15n), bidder)).toContain('REP price grid')
		expect(await reasonOf(bid(1n, 707n), bidder)).toContain('exceeds the REP share of one lot')
		expect(await reasonOf(encodeFunctionData({ abi: engineArtifact.abi, functionName: 'burnSurplus', args: [1n] }))).toContain('Only the auction can burn its surplus')
		expect(await reasonOf(close, controller, harness)).toContain('closing unavailable')
		expect(await reasonOf(encodeFunctionData({ abi: engineArtifact.abi, functionName: 'finalize' }))).toContain('Only collateral repair auction fork authority')
		expect(await reasonOf(engineCall.previewBid(1n))).toContain('has not been finalized')
		expect(await reasonOf(engineCall.next(0n))).toContain('has not been finalized')
		expect(await reasonOf(refundOf(1n), bidder)).toContain('Auction bid belongs to another bidder')
		expect(await reasonOf(encodeFunctionData({ abi: engineArtifact.abi, functionName: 'claimBid', args: [1n] }), stranger)).toContain('Only auction capital')
		expect(await reasonOf(claimOf(1n), controller, harness)).toContain('has not been finalized')
		await send(engine.address, bid(1n, 14n), bidder)
		engine.bids.push({ id: 1n, lots: 1n, min: 14n, bidder })
		expect(await reasonOf(claimOf(1n), controller, harness)).toContain('has not been finalized')
		expect(await reasonOf(refundOf(1n), bidder)).toContain('Bid may still win')
		expect(await reasonOf(refundOf(1n), stranger)).toContain('Auction bid belongs to another bidder')
		expect(await reasonOf(refundOf(1n, addressString(0n)), bidder)).toContain('Auction refund recipient is required')
		await finalizeAndCheck(engine, false)
		expect(await reasonOf(bid(1n, 14n), bidder)).toContain('bidding window is closed')
		expect(await reasonOf(close, controller, harness)).toContain('closing unavailable')
		expect(await reasonOf(engineCall.next(2n))).toContain('cursor does not exist')
		expect(await reasonOf(engineCall.previewBid(2n))).toContain('bid does not exist')
		expect(await reasonOf(claimOf(2n), controller, harness)).toContain('bid does not exist')
		expect(await reasonOf(claimOf(1n), controller, harness)).toBe('no revert')
		// An auction nobody bid in closes empty and pays nothing.
		await checkOpenState(empty)
		await finalizeAndCheck(empty, true)
	})

	test('exhaustive small configurations', async () => {
		await resetClock()
		const started = Date.now()
		const configurations: { config: Terms; levels: bigint[]; lots: bigint[]; depth: number }[] = [
			{ config: { grid: 1n, minimumLot: 1n, shortfall: 4n, inventory: 400n }, levels: [3n, 4n, 100n], lots: [1n, 2n, 3n], depth: DEPTH },
			// The last lot covers only a part of the shortfall, so a full sale burns collateral.
			{ config: { grid: 7n, minimumLot: 1000n, shortfall: 5400n, inventory: 7n * 500n + 3n, repPerCollateral: 13n * 10n ** 15n }, levels: [21n, 28n, 700n], lots: [1n, 2n, 4n], depth: DEPTH },
			{ config: { grid: 21n, minimumLot: 10n ** 15n, shortfall: 3n * 10n ** 15n, inventory: 21n * 300n }, levels: [21n, 42n], lots: [1n, 2n], depth: DEPTH + 2 },
			// Too little REP for eight lots of 100 steps, so there are three larger ones.
			{ config: { grid: 1n, minimumLot: 3n, shortfall: 24n, inventory: 330n }, levels: [2n, 5n, 110n], lots: [1n, 5n], depth: DEPTH },
		]
		for (const { config, levels, lots, depth } of configurations) {
			const engine = await createEngine(config)
			const options = [...new Set(levels)].flatMap(level => lots.map(count => ({ level, count })))
			const visit = async (remaining: number): Promise<void> => {
				for (const option of options) {
					if (Date.now() - started > SECONDS * 2500) return
					const saved = await snapshot()
					const length = engine.bids.length
					const refundable = new Set(engine.everRefundable)
					if (await submit(engine, option.count, option.level, pick(bidderPool))) {
						await checkOpenState(engine)
						const beforeFinalize = await snapshot()
						await finalizeAndCheck(engine, false)
						await revert(beforeFinalize)
						if (remaining > 1) await visit(remaining - 1)
					}
					await revert(saved)
					engine.bids.length = length
					engine.everRefundable = refundable
				}
			}
			await visit(depth)
		}
	})

	test('random configurations with settlement, claims and drain', async () => {
		await resetClock()
		const started = Date.now()
		let runs = 0
		while (Date.now() - started < SECONDS * 1000) {
			runs++
			const huge = runs % 9 === 0
			const large = !huge && runs % 8 === 0
			const grid = pick([1n, 7n, 21n])
			// Huge: realistic 18-decimal magnitudes up to the protocol's REP cap, with prices near inventory / target.
			const target = large ? BigInt(1 + below(60)) : BigInt(1 + below(8))
			const steps = () => {
				if (huge) return minOf(10n ** BigInt(18 + below(8)) + BigInt(Math.floor(random() * 2 ** 50)), (11_000_000n * 10n ** 18n - (grid - 1n)) / grid - BigInt(below(3)))
				// Often too few REP steps for every lot, which merges lots.
				return below(4) === 0 ? BigInt(1 + below(250)) : target * 100n + BigInt(below(2000))
			}
			const minimumLot = huge ? pick([10n ** 18n, 10n ** 15n, 123_456_789n]) : pick([1n, 1000n, 10n ** 15n])
			// A shortfall that is no multiple of the minimum lot, or below it, sells slightly more than it needs.
			const part = pick([0n, 0n, minimumLot / 3n, minimumLot - 1n])
			const terms: Terms = { grid, minimumLot, shortfall: maxOf(1n, below(6) === 0 ? part : minimumLot * target + part), inventory: grid * steps() + (below(3) === 0 ? BigInt(below(Number(grid))) : 0n) }
			const { lot, most } = modelConfig(terms)
			// No minimum, one inside the range, or one above the maximum.
			if (below(2) === 0) terms.repPerCollateral = (most * BigInt(1 + below(14)) * 10n ** 17n) / lot
			const engine = await createEngine(terms)
			const { config } = engine
			const levelCount = large ? 2 + below(12) : 3 + below(3)
			const range = (config.most - config.least) / grid + 1n
			const levels = Array.from({ length: levelCount }, () => pick([config.least, config.most, config.least + (BigInt(Math.floor(random() * 2 ** 50)) % (below(2) === 0 ? range : minOf(range, 12n))) * grid]))
			const bidCount = large ? 8 + below(40) : 1 + below(7)
			for (let index = 0; index < bidCount; index++) {
				const accepted = await submit(engine, BigInt(1 + below(5)), pick(levels), pick(bidderPool))
				if (!accepted) continue
				if (!large || index % 6 === 0 || index === bidCount - 1) await checkOpenState(engine)
				for (const bid of engine.bids) {
					if (engine.settledEarly.has(bid.id) || !cannotWin(config, engine.bids, bid)) continue
					engine.everRefundable.add(bid.id)
					if (below(2) === 0) await settleEarly(engine, bid)
				}
			}
			if (engine.bids.length === 0) continue
			const saved = await snapshot()
			await finalizeAndCheck(engine, true)
			await revert(saved)
		}
	})
	test('early refunds identify all excluded bids, which can be claimed before closing', async () => {
		await resetClock()
		const engine = await createEngine({ minimumLot: 3n, shortfall: 39n, inventory: 1300n, grid: 1n })
		for (const [minimum, lots] of [
			[11n, 4n],
			[9n, 2n],
			[7n, 5n],
			[6n, 2n],
			[5n, 6n],
			[2n, 4n],
		] as const)
			expect(await submit(engine, lots, minimum, controller)).toBe(true)
		const target = { abi: engineArtifact.abi, address: engine.address }
		const refunds = await Promise.all(engine.bids.map(bid => client.readContract({ ...target, functionName: 'earlyRefundRawCollateral', args: [bid.id] })))
		// Only an excluded bid that was refunded can be claimed before closing, and it claims no lots.
		const excluded = engine.bids.find((_, index) => (refunds[index] ?? 0n) > 0n)
		if (excluded === undefined) throw new Error('Expected an excluded bid')
		await settleEarly(engine, excluded)
		const claim = (id: bigint) => ({ account: controller, abi: harnessArtifact.abi, address: harness, functionName: 'claimBid', args: [engine.address, id] }) as const
		const { result: earlyClaim } = await client.simulateContract(claim(excluded.id))
		expect(earlyClaim).toEqual({ bidder: controller, filledLots: 0n, claimed: false })
		await send(harness, encodeFunctionData(claim(excluded.id)))
		clock = CLOSE
		await send(harness, encodeFunctionData({ abi: harnessArtifact.abi, functionName: 'finalize', args: [engine.address] }))
		const winners: bigint[] = []
		for (const [index, bid] of engine.bids.entries()) {
			const { filledLots } = await client.readContract({ ...target, functionName: 'previewBid', args: [bid.id] })
			expect(refunds[index]).toBe(filledLots === 0n ? bid.lots * 3n : 0n)
			if (filledLots > 0n) winners.push(bid.id)
		}
		expect(winners.length).toBe(4)
		// Every winner sweeps in price order and leaves the sweep once claimed, in any order.
		const sweep = async () => {
			const found: bigint[] = []
			for (let next = await client.readContract({ ...target, functionName: 'nextUnclaimedWinningBid', args: [0n] }); next !== 0n; next = await client.readContract({ ...target, functionName: 'nextUnclaimedWinningBid', args: [next] })) found.push(next)
			return found
		}
		expect(await sweep()).toEqual(
			priceOrder(engine.bids)
				.map(bid => bid.id)
				.filter(id => winners.includes(id)),
		)
		for (const first of winners) {
			const saved = await snapshot()
			const order = [first, ...winners.filter(id => id !== first).reverse()]
			for (const [index, id] of order.entries()) {
				await send(harness, encodeFunctionData(claim(id)))
				expect(new Set(await sweep())).toEqual(new Set(order.slice(index + 1)))
			}
			await revert(saved)
		}
	})

	test('rotated bid trees preserve node heights, sorted priority and subtree lot ownership', async () => {
		await resetClock()
		const name = 'SecurityPoolRepairAuction'
		const layout = normalizeStorageLayout(getContractOutput(loadContractsJson(import.meta.dir), 'contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol', name))
		const root = layout.find(entry => entry.label === 'root')
		const nodes = layout.find(entry => entry.label === 'nodes')
		if (!root || !nodes) throw new Error('Missing auction tree storage layout')
		for (const prices of [
			[1, 2, 3, 4, 5, 6, 7, 8],
			[8, 7, 6, 5, 4, 3, 2, 1],
			[5, 3, 4, 7, 6, 5, 5, 8],
		]) {
			const engine = await createEngine({ minimumLot: 1n, shortfall: 100n, inventory: 10000n, grid: 1n })
			const word = async (slot: bigint) => {
				const result = await raw('eth_getStorageAt', [engine.address, '0x' + slot.toString(16), 'latest'])
				if (typeof result !== 'string') throw new Error('Missing auction storage word')
				return BigInt(result)
			}
			for (const [i, price] of prices.entries()) {
				expect(await submit(engine, BigInt(1 + (i % 3)), BigInt(price), controller)).toBe(true)
				const order: bigint[] = [],
					seen = new Set<bigint>()
				const visit = async (id: bigint): Promise<readonly [number, bigint]> => {
					if (id === 0n) return [0, 0n]
					expect(seen.has(id)).toBe(false)
					seen.add(id)
					const bid = engine.bids[Number(id) - 1]
					if (!bid) throw new Error('Unregistered bid in tree')
					const slot = BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [id, BigInt(nodes.slot)])))
					const packed = await word(slot)
					const [lh, ll] = await visit(BigInt.asUintN(96, packed))
					order.push(id)
					const [rh, rl] = await visit(BigInt.asUintN(96, packed >> 96n))
					const height = 1 + Math.max(lh, rh),
						lots = bid.lots + ll + rl
					expect(Math.abs(lh - rh)).toBeLessThanOrEqual(1)
					expect(Number(BigInt.asUintN(8, packed >> 192n))).toBe(height)
					expect(BigInt.asUintN(128, await word(slot + 1n))).toBe(lots)
					return [height, lots]
				}
				await visit(BigInt.asUintN(96, (await word(BigInt(root.slot))) >> BigInt(8 * root.offset)))
				expect(order).toEqual(priceOrder(engine.bids).map(bid => bid.id))
			}
		}
	})
})
