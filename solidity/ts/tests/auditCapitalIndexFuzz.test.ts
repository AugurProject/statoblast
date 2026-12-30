import { auditFuzzSeeds, fuzzDefault, positiveFuzzInteger } from './auditFuzzBudget'
import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, encodeFunctionData, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_Multicall3_Multicall3 as multicallArtifact,
	test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact,
	test_statoblast_CapitalFeeStreamsHarness_CapitalFeeStreamsHarness as streamsHarnessArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamsArtifact,
} from '../types/contractArtifact'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'

// Seeded stateful fuzz of the commitment index and the fee streams on their own harnesses.
//
// `securityPoolCommitmentIndex.test.ts` already compares create, replace, observation and fee
// credits with a naive live ledger over 80 steps. This extends that model to everything else
// the index does: reduction requests, owner-targeted service, splits and
// merges, free cuts, claims and liquidation clocks. Trees hold up to a few hundred leaves with
// clustered, equal and full-width keys, prices and demand are arbitrary per call, and the
// harness's structural validator runs after every step.
// Long run: AUDIT_FUZZ_SEEDS=<n> AUDIT_FUZZ_SEED_START=1 AUDIT_FUZZ_STEPS=260 AUDIT_FUZZ_SHRINK=0 (skip shrinking) bun ./tooling/testing/bun-test.mts --timeout 3600000 solidity/ts/tests/auditCapitalIndexFuzz.test.ts

const MAX_UINT = (1n << 256n) - 1n
const SCALE = 1n << 96n
const WAD = 10n ** 18n
const BPS = 10_000n
const INDEX_MINIMUM = 1n
const INDEX_MULTIPLIER = 10_500n
// Tolerated base units of tree rounding per credit event a position takes part in.
const DUST_PER_CREDIT = 24n
const STATUS = ['NoRequest', 'ImportsOpen', 'DemandExceedsHealthy', 'EarlierRequests', 'InsufficientSpare', 'Ready'] as const

const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)
const abs = (a: bigint) => (a < 0n ? -a : a)

class ModelRevert extends Error {
	constructor(readonly reason: string) {
		super(reason)
	}
}
const requireModel = (condition: boolean, reason: string) => {
	if (!condition) throw new ModelRevert(reason)
}

type Position = { id: bigint; order: bigint; queued: boolean; rep: bigint; k: bigint; price: bigint; remaining: bigint; boundary: number; pinned: number; startThreshold: bigint; changed: number; feesRawCollateral: bigint; dust: bigint }
type Model = {
	now: bigint
	lastOrder: bigint
	positions: Position[]
	history: { price: bigint; time: bigint }[]
	importsOpen: boolean
	imported: boolean
	released: bigint
	reducedCommitment: bigint
	creditedEth: bigint
	unassignedRawCollateral: bigint
}

/** Accepted reports that the index keeps. */
const PRICE_HISTORY = 32
const MAX_REPORT_PRICE = 2n ** 192n - 1n

const find = (m: Model, id: bigint) => (id === 0n ? undefined : m.positions[Number(id) - 1])
const inTree = (p: Position) => p.k !== 0n
const live = (m: Model) => m.positions.filter(inTree)
// Only authentic health keys imply collateral-backed shortfalls. Deliberately
// synthetic ordering keys retain all-or-nothing coverage in this harness.
const unitsOf = (p: Position) => {
	const units = (p.rep * BPS) / INDEX_MULTIPLIER
	return (units * WAD) / p.k === p.price ? units : 0n
}
const supportAt = (p: Position, price: bigint) => (p.price >= price ? p.k : (unitsOf(p) * WAD) / price)
const coverage = (positions: Position[], price: bigint) => {
	const full = positions.filter(p => p.price >= price).reduce((sum, p) => sum + p.k, 0n)
	const short = positions.filter(p => p.price < price)
	const units = short.reduce((sum, p) => sum + unitsOf(p), 0n)
	const commitment = short.reduce((sum, p) => sum + p.k, 0n)
	const partial = short.length === 0 ? 0n : min(commitment, max(0n, (units * WAD) / price - BigInt(short.length - 1)))
	return { covered: full + partial, full, partial, units }
}
const eligible = (m: Model, price: bigint) => coverage(live(m), price).covered
const eligibleActive = (m: Model, price: bigint) => {
	const requested = live(m).reduce((sum, p) => sum + (p.queued ? p.k - p.remaining : 0n), 0n)
	return max(0n, eligible(m, price) - requested)
}
const latestPrice = (m: Model) => m.history.at(-1)?.price ?? 0n
const isShort = (m: Model, p: Position) => inTree(p) && latestPrice(m) > p.price
const trigger = (m: Model, p: Position) => {
	// Equal trigger and conservative prices in this harness. The latest price decides whether
	// liquidation is open; scan from the last resolution instead of querying indexed history.
	if (!isShort(m, p)) return -1
	const recovered = recoveredThrough(m, p)
	if (recovered === 0 && p.pinned >= 0) return p.pinned
	const threshold = recovered !== 0 || p.startThreshold === 0n ? p.price : p.startThreshold
	return m.history.findIndex((report, index) => index >= Math.max(p.boundary, recovered, dropped(m)) && report.price > threshold)
}
/** Number of reports that the index no longer keeps. */
const dropped = (m: Model) => Math.max(0, m.history.length - PRICE_HISTORY)
/** Number of reports up to the last kept one since the position's last change that fully backed it, or zero. */
const recoveredThrough = (m: Model, p: Position) => m.history.findLastIndex((report, index) => index >= Math.max(p.boundary, p.changed, dropped(m)) && report.price <= p.price) + 1 || unseenThrough(m, p)
/** A dropped report may have backed the position since its last change, so nothing up to it can start a liquidation. */
const unseenThrough = (m: Model, p: Position) => (Math.max(p.boundary, p.changed) < dropped(m) ? dropped(m) : 0)
const applyRecovery = (m: Model, p: Position) => {
	const recovered = recoveredThrough(m, p)
	if (recovered !== 0) resolve(m, p, recovered)
}
const resolve = (m: Model, p: Position, boundary = m.history.length) => {
	p.boundary = boundary
	p.pinned = -1
	p.startThreshold = 0n
}
const started = (m: Model, p: Position) => {
	const start = trigger(m, p)
	// Safety holds against the full history: a report that fully backed the position ended every earlier start.
	const backed = m.history.findLastIndex((report, index) => index >= Math.max(p.boundary, p.changed) && report.price <= p.price)
	if (start >= 0 && start <= backed) throw new Error('A liquidation started before the position was last fully backed')
	return start < 0 ? 0n : (m.history[Math.max(start, dropped(m))]?.time ?? 0n)
}
const operational = (m: Model) => requireModel(!m.importsOpen, 'Commitment imports are open')
const known = (m: Model, id: bigint) => {
	const p = find(m, id)
	if (p === undefined) throw new ModelRevert('Unknown commitment position')
	return p
}
const reinsert = (m: Model, p: Position, previousPrice: bigint) => {
	if (p.queued && p.k <= p.remaining) {
		p.remaining = 0n
		p.queued = false
	}
	if (p.price >= latestPrice(m)) resolve(m, p)
	else {
		p.changed = m.history.length
		if (p.pinned < 0 && p.startThreshold === 0n && p.price > previousPrice && m.history.some((report, index) => index >= Math.max(p.boundary, dropped(m)) && report.price > previousPrice)) p.startThreshold = previousPrice === 0n ? 1n : previousPrice
	}
}
const create = (m: Model, queued: boolean, rep: bigint, k: bigint, price: bigint, remaining: bigint, importedOrder = 0n) => {
	requireModel(k !== 0n, 'Invalid commitment position')
	const id = BigInt(m.positions.length + 1)
	const order = queued ? importedOrder || m.lastOrder + 1n : 0n
	if (order > m.lastOrder) m.lastOrder = order
	m.positions.push({ id, order, queued, rep, k, price, remaining, boundary: m.history.length, pinned: -1, startThreshold: 0n, changed: 0, feesRawCollateral: 0n, dust: 0n })
	return id
}
const replace = (m: Model, id: bigint, rep: bigint, k: bigint, price: bigint) => {
	operational(m)
	const p = known(m, id)
	requireModel(inTree(p), 'Position is not live')
	if (p.queued) requireModel(k <= p.k, 'Queued commitment cannot increase')
	if (k === 0n) requireModel(rep === 0n, 'Uncommitted REP must leave index')
	applyRecovery(m, p)
	const previousPrice = p.price
	p.rep = rep
	p.k = k
	p.price = price
	reinsert(m, p, previousPrice)
}
/** Move commitment to a new position when `to` is zero, or to an active one. The source's open liquidation is pinned to its start. */
const takeOver = (m: Model, op: { from: bigint; to: bigint; rep: bigint; k: bigint; oldPrice: bigint; newPrice: bigint }, owned: boolean) => {
	operational(m)
	requireModel(op.from !== op.to, 'Same commitment position')
	const source = known(m, op.from)
	requireModel(op.k !== 0n && op.k <= source.k && op.rep <= source.rep, 'Invalid commitment transfer')
	requireModel(op.k !== source.k || op.rep === source.rep, 'Residual REP has no commitment')
	const previousPrice = source.price
	const start = trigger(m, source)
	applyRecovery(m, source)
	source.pinned = start
	source.rep -= op.rep
	source.k -= op.k
	source.price = op.oldPrice
	reinsert(m, source, previousPrice)
	if (op.to === 0n) {
		requireModel(owned, 'Invalid commitment position')
		create(m, false, op.rep, op.k, op.newPrice, 0n)
		return
	}
	requireModel(find(m, op.to)?.queued !== true, 'Receiver reduction pending')
	const receiver = known(m, op.to)
	replace(m, op.to, receiver.rep + op.rep, receiver.k + op.k, op.newPrice)
}
/** Price after REP loses the 20% safety buffer. */
const bufferedPrice = (price: bigint) => (price * 5n + 3n) / 4n
/** Accepted prices stay far below the point where applying the buffer overflows. */
const exitPrice = (random: Random, wide: boolean) => min(randomPrice(random, wide), MAX_UINT / 2n)
const preview = (m: Model, id: bigint, price: bigint, demand: bigint) => {
	const p = find(m, id)
	if (p === undefined || !inTree(p) || !p.queued) return { status: 'NoRequest' as const, reduction: 0n, ahead: 0n }
	const reduction = p.k - p.remaining
	const buffered = bufferedPrice(price)
	const healthy = eligible(m, buffered)
	const spare = max(0n, healthy - demand)
	const ahead = live(m)
		.filter(q => q.queued && q.order < p.order)
		.reduce((sum, q) => sum + q.k - q.remaining, 0n)
	const statusOf = (): (typeof STATUS)[number] => {
		if (m.importsOpen) return 'ImportsOpen'
		if (healthy < demand) return 'DemandExceedsHealthy'
		if (spare < ahead) return 'EarlierRequests'
		const total = live(m).reduce((sum, p) => sum + p.k, 0n)
		return spare - ahead < max(0n, supportAt(p, buffered) - p.remaining) || total - demand < ahead + reduction ? 'InsufficientSpare' : 'Ready'
	}
	const status = statusOf()
	return { status, reduction, ahead }
}
const tryExecuteReduction = (m: Model, price: bigint, demand: bigint, id: bigint) => {
	operational(m)
	const result = preview(m, id, price, demand)
	if (result.status === 'NoRequest') return
	if (result.status !== 'Ready') return
	const p = known(m, id)
	m.reducedCommitment += result.reduction
	applyRecovery(m, p)
	if (p.remaining === 0n) {
		m.released += p.rep
		p.rep = 0n
	}
	// The harness keeps the health key, so a short position stays short on the same clock.
	p.k = p.remaining
	reinsert(m, p, p.price)
}

const credit = (m: Model, eth: bigint) => {
	const positions = live(m)
	const total = positions.reduce((sum, p) => sum + p.k, 0n)
	if (total === 0n) {
		m.unassignedRawCollateral += eth
		return
	}
	operational(m)
	const price = m.history.at(-1)?.price ?? 0n
	const covered = positions.filter(p => p.price >= price)
	const earning = covered.length === 0 ? positions : covered
	const weight = earning.reduce((sum, p) => sum + p.k, 0n)
	// Model fractional credits directly per member, independent of AVL
	// shape, deferred pushes, and the ordering of prices.
	for (const p of earning) {
		p.feesRawCollateral += (eth * p.k * SCALE) / weight
		p.dust += DUST_PER_CREDIT
	}
	m.creditedEth += eth
}

type Operation =
	| { c: 'create'; rep: bigint; k: bigint; price: bigint }
	| { c: 'updatePosition'; id: bigint; rep: bigint; k: bigint; price: bigint; recover: boolean }
	| { c: 'request'; id: bigint; remaining: bigint }
	| { c: 'tryExecuteReduction'; id: bigint; price: bigint; demand: bigint }
	| { c: 'transferToNewPosition'; id: bigint; rep: bigint; k: bigint; oldPrice: bigint; newPrice: bigint }
	| { c: 'transfer'; from: bigint; to: bigint; rep: bigint; k: bigint; oldPrice: bigint; newPrice: bigint }
	| { c: 'settleFreeCut'; id: bigint; demand: bigint; target: bigint }
	| { c: 'observe'; first: bigint; second: bigint | undefined }
	| { c: 'credit'; eth: bigint }
	| { c: 'claim'; id: bigint }
	| { c: 'beginImports' }
	| { c: 'import'; order: bigint; rep: bigint; k: bigint; price: bigint; remaining: bigint }
	| { c: 'seal' }

const apply = (m: Model, op: Operation) => {
	switch (op.c) {
		case 'create':
			operational(m)
			create(m, false, op.rep, op.k, op.price, 0n)
			return
		case 'updatePosition':
			replace(m, op.id, op.rep, op.k, op.price)
			if (op.recover) resolve(m, known(m, op.id))
			return
		case 'request': {
			operational(m)
			const p = find(m, op.id)
			if (p === undefined || p.queued || !inTree(p)) throw new ModelRevert('Position is not active')
			requireModel(op.remaining < p.k, 'Reduction must lower commitment')
			p.queued = true
			p.order = ++m.lastOrder
			p.remaining = op.remaining
			return
		}
		case 'tryExecuteReduction':
			tryExecuteReduction(m, op.price, op.demand, op.id)
			return
		case 'transferToNewPosition':
			takeOver(m, { from: op.id, to: 0n, rep: op.rep, k: op.k, oldPrice: op.oldPrice, newPrice: op.newPrice }, true)
			return
		case 'transfer':
			takeOver(m, op, false)
			return
		case 'settleFreeCut': {
			const p = find(m, op.id)
			if (p === undefined || !isShort(m, p) || eligible(m, latestPrice(m)) < op.demand) return
			const units = (p.rep * BPS) / INDEX_MULTIPLIER
			const remaining = max((units * WAD) / latestPrice(m), max(op.target, INDEX_MINIMUM))
			if (remaining < p.k) replace(m, p.id, p.rep, remaining, (units * WAD) / remaining)
			return
		}
		case 'observe':
			operational(m)
			for (const price of op.second === undefined ? [op.first] : [op.first, op.second]) {
				m.history.push({ price, time: m.now })
			}
			return
		case 'credit':
			credit(m, op.eth)
			return
		case 'claim':
			operational(m)
			known(m, op.id)
			// Paid fees are read back from the chain; the model keeps the lifetime total.
			return
		case 'beginImports':
			requireModel(!m.imported && m.positions.length === 0, 'Commitment imports already started')
			m.imported = true
			m.importsOpen = true
			return
		case 'import':
			requireModel(m.importsOpen, 'Commitment imports are sealed')
			requireModel(op.remaining < op.k && (op.order !== 0n || op.remaining === 0n), 'Invalid imported reduction target')
			create(m, op.order !== 0n, op.rep, op.k, op.price, op.remaining, op.order)
			return
		case 'seal':
			requireModel(m.importsOpen, 'Commitment imports are sealed')
			m.importsOpen = false
			return
		default:
			throw new Error('Unknown operation')
	}
}

const REVERTS = [
	'Unknown commitment position',
	'Position is not live',
	'Queued commitment cannot increase',
	'Uncommitted REP must leave index',
	'Invalid commitment position',
	'Position is not active',
	'Reduction must lower commitment',
	'Invalid commitment transfer',
	'Residual REP has no commitment',
	'Same commitment position',
	'Receiver reduction pending',
	'Commitment imports are open',
	'Commitment imports are sealed',
	'Commitment imports already started',
	'Invalid imported reduction target',
] as const
const reasonOf = (error: unknown) => {
	const message = error instanceof Error ? error.message : String(error)
	for (const reason of REVERTS) if (message.includes(reason)) return reason
	return `UNKNOWN: ${message.slice(0, 200)}`
}

type Random = { next: () => number; int: (bound: number) => number; chance: (probability: number) => boolean; pick: <T>(values: readonly T[]) => T }
const createRandom = (seed: number): Random => {
	let state = (seed * 0x9e3779b1 + 0x7f4a7c15) >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let value = state
		value = Math.imul(value ^ (value >>> 15), value | 1)
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
		return (value ^ (value >>> 14)) >>> 0
	}
	const int = (bound: number) => next() % bound
	return {
		next,
		int,
		chance: probability => next() / 4294967296 < probability,
		pick: values => {
			const value = values[int(values.length)]
			if (value === undefined) throw new Error('Empty random choice')
			return value
		},
	}
}
const stringify = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

/** Clustered, equal, boundary and full-width health keys. */
const randomPrice = (random: Random, wide: boolean) => {
	const mode = random.int(10)
	if (mode < 5) return BigInt(1 + random.int(12))
	if (mode < 7) return BigInt(random.int(1000))
	if (!wide) return BigInt(random.int(40))
	if (mode === 7) return BigInt(1 + random.int(100)) << BigInt(random.int(250))
	if (mode === 8) return MAX_UINT - BigInt(random.int(3))
	return 0n
}
const randomCommitment = (random: Random) => (random.chance(0.8) ? BigInt(1 + random.int(60)) : BigInt(1 + random.int(1_000_000)) * 10n ** BigInt(random.int(15)))

const generate = (m: Model, random: Random, wide: boolean, capacity: number): Operation => {
	const alive = live(m)
	const queued = alive.filter(p => p.queued)
	const active = alive.filter(p => !p.queued)
	const anyId = () => (m.positions.length === 0 || random.chance(0.03) ? BigInt(random.int(m.positions.length + 3)) : random.pick(m.positions).id)
	const liveId = () => (alive.length === 0 || random.chance(0.05) ? anyId() : random.pick(alive).id)
	const price = () => randomPrice(random, wide)
	if (m.importsOpen) {
		if (random.chance(0.04)) return { c: 'seal' }
		const k = randomCommitment(random)
		const strayRemaining = () => (random.chance(0.05) ? 1n : 0n)
		// Disjoint ranges preserve uniqueness even when a failing trace is shrunk.
		const order = random.chance(0.25) ? 0n : BigInt(m.positions.length + 1) + (random.chance(0.5) ? 1n << 48n : 0n)
		return { c: 'import', order, rep: k * BigInt(random.int(9)), k, price: price(), remaining: order !== 0n && random.chance(0.5) ? (k * BigInt(random.int(1001))) / 1000n : strayRemaining() }
	}
	const roll = random.int(100)
	const createBelow = () => {
		if (alive.length < capacity / 2) return 45
		return alive.length < capacity ? 26 : 4
	}
	if (roll < createBelow()) {
		const k = randomCommitment(random)
		return { c: 'create', rep: k * BigInt(random.int(9)) + BigInt(random.int(3)), k: random.chance(0.02) ? 0n : k, price: price() }
	}
	if (roll < 38) {
		const p = find(m, liveId())
		const near = (k: bigint) => (random.chance(0.5) ? k : max(0n, k - BigInt(random.int(5))))
		const k = p === undefined || random.chance(0.4) ? randomCommitment(random) : near(p.k)
		return { c: 'updatePosition', id: p === undefined ? anyId() : p.id, rep: k === 0n && random.chance(0.9) ? 0n : k * BigInt(random.int(9)), k, price: price(), recover: random.chance(0.3) }
	}
	if (roll < 50) {
		const p = active.length === 0 || random.chance(0.08) ? find(m, liveId()) : random.pick(active)
		if (p === undefined) return { c: 'request', id: anyId(), remaining: 0n }
		const partial = random.chance(0.5)
		return { c: 'request', id: p.id, remaining: partial ? (p.k * BigInt(random.int(1001))) / 1000n : 0n }
	}
	if (roll < 64) {
		const capacityAt = min(price(), MAX_UINT / 2n)
		const healthy = eligible(m, random.chance(0.8) ? bufferedPrice(capacityAt) : capacityAt)
		const demand = random.pick([0n, 0n, healthy, healthy + 1n, (healthy * BigInt(random.int(1001))) / 1000n, (healthy * BigInt(900 + random.int(101))) / 1000n])
		const targeted = queued.length !== 0 && !random.chance(0.06)
		return { c: 'tryExecuteReduction', id: targeted ? random.pick(queued).id : anyId(), price: capacityAt, demand }
	}
	if (roll < 72) {
		const p = find(m, liveId())
		if (p === undefined) return { c: 'transferToNewPosition', id: anyId(), rep: 0n, k: 1n, oldPrice: 0n, newPrice: 0n }
		const partial = (k: bigint) => (random.chance(0.05) ? k + 1n : (k * BigInt(1 + random.int(1000))) / 1000n)
		const k = random.chance(0.3) ? p.k : partial(p.k)
		const rep = k === p.k && random.chance(0.9) ? p.rep : (p.rep * BigInt(random.int(1001))) / 1000n
		return { c: 'transferToNewPosition', id: p.id, rep, k, oldPrice: price(), newPrice: price() }
	}
	if (roll < 80) {
		const source = find(m, liveId())
		if (source === undefined) return { c: 'transfer', from: anyId(), to: anyId(), rep: 0n, k: 1n, oldPrice: 0n, newPrice: 0n }
		const peers = alive.filter(p => !p.queued && p.id !== source.id)
		const receiver = peers.length !== 0 && random.chance(0.9) ? random.pick(peers).id : liveId()
		const k = random.chance(0.3) ? source.k : (source.k * BigInt(1 + random.int(1000))) / 1000n
		const rep = k === source.k && random.chance(0.9) ? source.rep : (source.rep * BigInt(random.int(1001))) / 1000n
		return { c: 'transfer', from: source.id, to: receiver, rep, k, oldPrice: price(), newPrice: price() }
	}
	if (roll < 84) {
		const p = find(m, liveId())
		const healthy = eligible(m, latestPrice(m))
		return {
			c: 'settleFreeCut',
			id: p === undefined ? anyId() : p.id,
			demand: random.pick([0n, healthy, healthy + 1n, (healthy * BigInt(random.int(1001))) / 1000n]),
			target: p === undefined || random.chance(0.6) ? 0n : (p.k * BigInt(random.int(1001))) / 1000n,
		}
	}
	if (roll < 90) return { c: 'observe', first: min(price(), MAX_REPORT_PRICE), second: random.chance(0.25) ? min(price(), MAX_REPORT_PRICE) : undefined }
	if (roll < 96) return { c: 'credit', eth: BigInt(1 + random.int(1_000_000)) * 10n ** BigInt(random.int(12)) }
	return { c: 'claim', id: anyId() }
}

type Call = { from: Address; to: Address; data: `0x${string}` }
const word = (data: string, offset: number) => {
	if (data.length < 2 + 64 * (offset + 1)) throw new Error('Return data too short')
	return BigInt(`0x${data.slice(2 + 64 * offset, 66 + 64 * offset)}`)
}

describe('audit fuzz: commitment index and fee streams against naive reference models', () => {
	const node = useIsolatedAnvilNode()
	let admin: WriteClient | undefined
	let harness: Address = addressString(0n)
	let index: Address = addressString(0n)
	let multicall: Address = addressString(0n)
	const streamHarnesses: { address: Address; streams: Address; duration: bigint; deployedAt: bigint }[] = []
	let baseline = ''
	let genesis = 0n
	const client = () => {
		if (admin === undefined) throw new Error('Fuzz client missing')
		return admin
	}
	const latest = async () => (await client().getBlock()).timestamp
	const transact = async (call: Call, next: bigint) => {
		const ethereum = node.getAnvilWindowEthereum()
		await ethereum.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${next.toString(16)}`] })
		const transaction = { from: call.from, to: call.to, data: call.data, value: '0x0', gas: '0x1000000', gasPrice: '0x0' }
		const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [transaction] })
		for (let attempt = 0; attempt < 20_000; attempt++) {
			const receipt = await ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] })
			if (typeof receipt === 'object' && receipt !== null && 'status' in receipt) {
				if (receipt.status === '0x1') return
				await ethereum.request({ method: 'eth_call', params: [transaction, 'latest'] })
				throw new Error('Transaction reverted without a replayable reason')
			}
			await new Promise(resolve => setTimeout(resolve, 0))
		}
		throw new Error('Transaction receipt missing')
	}
	const deployContract = async (data: `0x${string}`) => {
		const receipt = await client().waitForTransactionReceipt({ hash: await client().sendTransaction({ data }) })
		if (receipt.contractAddress === undefined || receipt.contractAddress === null) throw new Error('Fuzz deployment failed')
		return receipt.contractAddress
	}
	const reset = async () => {
		const ethereum = node.getAnvilWindowEthereum()
		if (baseline !== '') await ethereum.anvilRevert(baseline)
		baseline = await ethereum.anvilSnapshot()
	}

	beforeAll(async () => {
		const ethereum = node.getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		admin = createWriteClient(ethereum, TEST_ADDRESSES[0])
		harness = await deployContract(`0x${harnessArtifact.evm.bytecode.object}`)
		index = await client().readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'index' })
		multicall = await deployContract(`0x${multicallArtifact.evm.bytecode.object}`)
		for (const duration of [1n, 2n, 7n, 100n, 3_600n, 86_400n]) {
			const address = await deployContract(encodeDeployData({ abi: streamsHarnessArtifact.abi, bytecode: `0x${streamsHarnessArtifact.evm.bytecode.object}`, args: [Number(duration), Number(duration)] }))
			streamHarnesses.push({ address, streams: await client().readContract({ abi: streamsHarnessArtifact.abi, address, functionName: 'streams' }), duration, deployedAt: await latest() })
		}
		genesis = await latest()
		await node.setBaselineSnapshot()
	})

	const send = async (op: Operation, timestamp: bigint) => {
		const abi = harnessArtifact.abi
		const from = client().account.address
		const owner = addressString(0xabcdn)
		const data = (() => {
			switch (op.c) {
				case 'create':
					return encodeFunctionData({ abi, functionName: 'create', args: [owner, op.rep, op.k, op.price] })
				case 'updatePosition':
					return encodeFunctionData({ abi, functionName: op.recover ? 'recover' : 'updatePosition', args: [op.id, op.rep, op.k, op.price] })
				case 'request':
					return encodeFunctionData({ abi, functionName: 'requestPartial', args: [op.id, op.remaining] })
				case 'tryExecuteReduction':
					return encodeFunctionData({ abi, functionName: 'tryExecutePositionReduction', args: [op.id, op.price, op.demand] })
				case 'transferToNewPosition':
					return encodeFunctionData({ abi, functionName: 'transferToNewPosition', args: [op.id, owner, op.rep, op.k, op.oldPrice, op.newPrice] })
				case 'transfer':
					return encodeFunctionData({ abi, functionName: 'transferToExistingPosition', args: [op.from, op.to, op.rep, op.k, op.oldPrice, op.newPrice] })
				case 'settleFreeCut':
					return encodeFunctionData({ abi, functionName: 'settleFreeCut', args: [op.id, op.demand, op.target] })
				case 'observe':
					return op.second === undefined ? encodeFunctionData({ abi, functionName: 'recordObservation', args: [op.first] }) : encodeFunctionData({ abi, functionName: 'recordObservationTwice', args: [op.first, op.second] })
				case 'credit':
					return encodeFunctionData({ abi, functionName: 'credit', args: [op.eth] })
				case 'claim':
					return encodeFunctionData({ abi, functionName: 'claim', args: [op.id] })
				case 'beginImports':
					return encodeFunctionData({ abi, functionName: 'beginImports' })
				case 'import':
					return encodeFunctionData({ abi, functionName: 'importPartial', args: [owner, op.rep, op.k, op.price, op.remaining, op.order] })
				case 'seal':
					return encodeFunctionData({ abi, functionName: 'sealImports' })
				default:
					throw new Error('Unknown operation')
			}
		})()
		await transact({ from, to: harness, data }, timestamp)
	}

	const encoded = new Map<string, `0x${string}`>()
	const cached = (key: string, encode: () => `0x${string}`) => {
		const hit = encoded.get(key)
		if (hit !== undefined) return hit
		const data = encode()
		encoded.set(key, data)
		return data
	}
	type Probe = { id: bigint; price: bigint; demand: bigint }
	const read = async (positions: number, prices: bigint[], probes: Probe[]) => {
		const indexAbi = indexArtifact.abi
		const harnessAbi = harnessArtifact.abi
		const batch: { target: Address; allowFailure: boolean; callData: `0x${string}` }[] = []
		const add = (target: Address, callData: `0x${string}`) => batch.push({ target, allowFailure: true, callData }) - 1
		const clock = add(
			multicall,
			cached('clock', () => encodeFunctionData({ abi: multicallArtifact.abi, functionName: 'getCurrentBlockTimestamp' })),
		)
		const validate = add(
			harness,
			cached('validate', () => encodeFunctionData({ abi: harnessAbi, functionName: 'validateAll' })),
		)
		const totals = add(
			index,
			cached('totals', () => encodeFunctionData({ abi: indexAbi, functionName: 'totals' })),
		)
		const positionCount = add(
			index,
			cached('lastPositionId', () => encodeFunctionData({ abi: indexAbi, functionName: 'lastPositionId' })),
		)
		const tallies = (['releasedRep', 'reducedCommitment', 'unassignedRawCollateral'] as const).map(functionName =>
			add(
				harness,
				cached(functionName, () => encodeFunctionData({ abi: harnessAbi, functionName })),
			),
		)
		const eligibleAt = prices.map(price => add(index, encodeFunctionData({ abi: indexAbi, functionName: 'healthyCommitment', args: [price] })))
		const activeAt = prices.map(price => add(index, encodeFunctionData({ abi: indexAbi, functionName: 'healthyCommitmentForNewDemand', args: [price] })))
		const orders = probes.map(probe => add(index, encodeFunctionData({ abi: indexAbi, functionName: 'reductionOrder', args: [probe.id] })))
		const previews = probes.map(probe => add(index, encodeFunctionData({ abi: indexAbi, functionName: 'previewReduction', args: [probe.id, probe.price, probe.demand] })))
		const [returned, snapshots] = await Promise.all([client().readContract({ abi: multicallArtifact.abi, address: multicall, functionName: 'aggregate3', args: [batch] }), client().readContract({ abi: harnessAbi, address: harness, functionName: 'positionSnapshots', args: [BigInt(positions)] })])
		const data = (offset: number) => {
			const entry = returned[offset]
			if (entry === undefined) throw new Error('Aggregate entry missing')
			if (!entry.success && offset !== validate) throw new Error(`Aggregate call ${offset} failed`)
			return entry
		}
		const first = (offset: number) => word(data(offset).returnData, 0)
		return {
			structure: data(validate).success,
			rep: word(data(totals).returnData, 0),
			commitment: word(data(totals).returnData, 1),
			positionCount: first(positionCount),
			tallies: tallies.map(first),
			eligible: eligibleAt.map(first),
			active: activeAt.map(first),
			snapshots,
			orders: orders.map(first),
			previews: previews.map(offset => {
				const bytes = data(offset).returnData
				return { status: STATUS[Number(word(bytes, 0))], ahead: word(bytes, 3), reduction: word(bytes, 4) }
			}),
			timestamp: first(clock),
		}
	}

	const within = (actual: bigint, scaled: bigint, dust: bigint) => abs(actual * SCALE - scaled) <= (dust + 1n) * SCALE

	const run = async (seed: number, steps: number, fixed: Operation[] | undefined) => {
		await reset()
		const random = createRandom(seed)
		const wide = random.chance(0.5)
		const capacity = random.pick([6, 20, 60, 150, 300])
		const imports = random.chance(0.25)
		let m: Model = { now: genesis, lastOrder: 0n, positions: [], history: [], importsOpen: false, imported: false, released: 0n, reducedCommitment: 0n, creditedEth: 0n, unassignedRawCollateral: 0n }
		const trace: Operation[] = []
		const total = fixed === undefined ? steps : fixed.length
		for (let step = 0; step < total; step++) {
			const fresh = (): Operation => (step === 0 && imports ? { c: 'beginImports' } : generate(m, random, wide, capacity))
			const op = fixed === undefined ? fresh() : fixed[step]
			if (op === undefined) throw new Error('Replay operation missing')
			trace.push(op)
			const next = structuredClone(m)
			next.now += 1n
			let expected: string | undefined
			try {
				apply(next, op)
			} catch (error) {
				if (!(error instanceof ModelRevert)) throw error
				expected = error.reason
			}
			let actual: string | undefined
			try {
				await send(op, next.now)
			} catch (error) {
				actual = reasonOf(error)
			}
			const issues: string[] = []
			if (actual?.startsWith('UNKNOWN')) issues.push(`UNKNOWN-REVERT: ${op.c} reverted with ${actual}`)
			else if (expected === undefined && actual !== undefined) issues.push(`LIVENESS: ${op.c} must succeed but reverted with '${actual}'`)
			else if (expected !== undefined && actual === undefined) issues.push(`UNEXPECTED-SUCCESS: ${op.c} must revert with '${expected}'`)
			else if (expected !== undefined && actual !== undefined && expected !== actual) issues.push(`REVERT-REASON: ${op.c} reverted with '${actual}', model expects '${expected}'`)
			if (actual === undefined && expected === undefined) m = next
			else {
				m = structuredClone(m)
				m.now += 1n
			}
			const prices = [0n, randomPrice(random, wide), randomPrice(random, wide), MAX_UINT, m.history.at(-1)?.price ?? WAD]
			const queued = live(m).filter(p => p.queued)
			const probes: Probe[] = []
			for (let probe = 0; probe < 4 && queued.length !== 0; probe++) {
				const price = exitPrice(random, wide)
				const healthy = eligible(m, bufferedPrice(price))
				probes.push({ id: random.pick(queued).id, price, demand: random.pick([0n, healthy, (healthy * BigInt(random.int(1001))) / 1000n]) })
			}
			const a = await read(m.positions.length, prices, probes)
			const check = (tag: string, actualValue: unknown, expectedValue: unknown) => {
				if (actualValue !== expectedValue) issues.push(`${tag}: actual ${String(actualValue)} expected ${String(expectedValue)}`)
			}
			if (issues.length === 0) {
				check('CLOCK', a.timestamp, m.now)
				for (const [i, probe] of probes.entries()) check('ORDER', a.orders[i], known(m, probe.id).order)
				check('STRUCTURE', a.structure, true)
				check(
					'TOTALS.rep',
					a.rep,
					live(m).reduce((sum, p) => sum + p.rep, 0n),
				)
				check(
					'TOTALS.commitment',
					a.commitment,
					live(m).reduce((sum, p) => sum + p.k, 0n),
				)
				check('POSITIONS.count', a.positionCount, BigInt(m.positions.length))
				check('RETIRED.rep', a.tallies[0], m.released)
				check('RETIRED.commitment', a.tallies[1], m.reducedCommitment)
				check('FEES.unassignedRawCollateral', a.tallies[2], m.unassignedRawCollateral)
				prices.forEach((price, offset) => {
					// Bound actual capacity by summing individually rounded positions.
					// These inequalities are independent of the aggregate formula.
					const exact = live(m).reduce((sum, p) => sum + supportAt(p, price), 0n)
					const rounding = BigInt(Math.max(0, live(m).filter(p => p.price < price).length - 1))
					const reported = a.eligible[offset]
					if (reported === undefined || reported > exact || reported + rounding < exact) issues.push(`BACKING[${price}]: reported ${reported}, exact ${exact}, rounding ${rounding}`)
					check(`ELIGIBLE[${price}]`, a.eligible[offset], eligible(m, price))
					check(`ELIGIBLE.active[${price}]`, a.active[offset], eligibleActive(m, price))
				})
				let feesEth = 0n
				for (const p of m.positions) {
					const snapshot = a.snapshots[Number(p.id) - 1]
					if (snapshot === undefined) throw new Error('Account read missing')
					const { account, paidEth } = snapshot
					const tag = `POSITION[${p.id}]`
					check(`${tag}.rep`, account.rep, inTree(p) ? p.rep : 0n)
					check(`${tag}.commitment`, account.commitment, inTree(p) ? p.k : 0n)
					check(`${tag}.price`, account.maxHealthyPrice, p.price)
					check(`${tag}.remaining`, account.targetCommitment, p.remaining)
					if (inTree(p)) check(`${tag}.queued`, account.queued, p.queued)
					check(`LIQUIDATION[${p.id}]`, snapshot.started, started(m, p))
					if (!within(paidEth + account.feesRawCollateral, p.feesRawCollateral, p.dust)) issues.push(`FEES.eth[${p.id}]: actual ${paidEth + account.feesRawCollateral} model ${p.feesRawCollateral / SCALE} dust ${p.dust}`)
					feesEth += paidEth + account.feesRawCollateral
				}
				// Every credited unit belongs to exactly one position: tree rounding creates and loses nothing.
				check('FEES.conservedEth', feesEth, m.creditedEth)
				probes.forEach((probe, offset) => {
					const actualPreview = a.previews[offset]
					const expectedPreview = preview(m, probe.id, probe.price, probe.demand)
					check(`PREVIEW[${probe.id}].status`, actualPreview?.status, expectedPreview.status)
					check(`PREVIEW[${probe.id}].ahead`, actualPreview?.ahead, expectedPreview.ahead)
					check(`PREVIEW[${probe.id}].reduction`, actualPreview?.reduction, expectedPreview.reduction)
				})
			}
			if (issues.length !== 0) return { failure: { tag: (issues[0] ?? 'UNKNOWN').split(/[:[.]/)[0] ?? 'UNKNOWN', issues, step }, trace }
		}
		return { failure: undefined, trace }
	}
	const shrink = async (seed: number, steps: number, trace: Operation[], tag: string) => {
		let current = trace
		let attempts = 0
		for (let chunk = Math.max(1, Math.floor(current.length / 2)); chunk >= 1 && attempts < 500; chunk = Math.floor(chunk / 2)) {
			for (let start = 0; start < current.length && attempts < 500; ) {
				attempts++
				const outcome = await run(seed, steps, [...current.slice(0, start), ...current.slice(start + chunk)])
				if (outcome.failure !== undefined && outcome.failure.tag === tag) current = outcome.trace.slice(0, outcome.failure.step + 1)
				else start += chunk
			}
			if (chunk === 1) break
		}
		return current
	}

	test('zero pooled backing shares fees by commitment even when one position retains one raw unit', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 2n, k: 10n, price: WAD / 10n },
			{ c: 'create', rep: 1n, k: 10n, price: 0n },
			{ c: 'request', id: 2n, remaining: 0n },
			{ c: 'observe', first: WAD, second: undefined },
			{ c: 'credit', eth: 10n },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const result = await read(2, [WAD], [])
		expect(result.eligible).toEqual([0n])
		expect(result.tallies[2]).toBe(0n)
		expect(result.snapshots.map(snapshot => snapshot.account.feesRawCollateral)).toEqual([5n, 5n])
	})

	test('extreme prices still credit support to the last raw collateral unit (seed 3)', async () => {
		baseline = ''
		const price = 268741927248384633117301079539712n
		const trace: Operation[] = [
			{ c: 'create', rep: 331253400000000000001n, k: 55208900000000000000n, price: (((331253400000000000001n * BPS) / INDEX_MULTIPLIER) * WAD) / 55208900000000000000n },
			{ c: 'observe', first: price, second: undefined },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const pending = await read(1, [price, price + 1n], [])
		expect(pending.eligible).toEqual([1173912n, 1173912n])
		expect(pending.active).toEqual([1173912n, 1173912n])
	})

	test('a restored position has no double credit and reprices at the next raw unit', async () => {
		baseline = ''
		const price = 2n * WAD
		const trace: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: price, second: undefined },
			{ c: 'settleFreeCut', id: 1n, demand: 0n, target: 0n },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const restored = await read(1, [price, price + 1n], [])
		expect(restored.eligible).toEqual([50n, 49n])
		expect(restored.active).toEqual([50n, 49n])
	})

	test('a lone position earns the whole credit with partial and with full backing', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: 101n * WAD, second: undefined },
			{ c: 'credit', eth: 10n },
			{ c: 'observe', first: 100n * WAD, second: undefined },
			{ c: 'credit', eth: 20n },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const { snapshots, tallies } = await read(1, [100n * WAD], [])
		expect(tallies[2]).toBe(0n)
		expect(snapshots[0]?.account.feesRawCollateral).toBe(30n)
	})

	test('real health keys preserve rounded backing and fees through rekeys, queue moves, recovery and relapse', async () => {
		baseline = ''
		const random = createRandom(535)
		const trace: Operation[] = []
		for (let i = 0; i < 12; ++i) {
			const k = 100n + BigInt(random.int(1000))
			const rep = k * BigInt(1 + random.int(6)) + 1n
			trace.push({ c: 'create', rep, k, price: (((rep * BPS) / INDEX_MULTIPLIER) * WAD) / k })
		}
		for (let i = 0; i < 12; ++i) {
			const id = BigInt(i + 1)
			const rep = 500n + BigInt(random.int(500))
			const k = 500n + BigInt(random.int(500))
			trace.push({ c: 'observe', first: WAD / 4n, second: WAD * BigInt(1 + random.int(6)) }, { c: 'credit', eth: WAD }, { c: 'updatePosition', id, rep, k, price: (((rep * BPS) / INDEX_MULTIPLIER) * WAD) / k, recover: true }, { c: 'request', id, remaining: k / 2n }, { c: 'claim', id })
		}
		const outcome = await run(535, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
	})

	test('a live shortage queues an owner reduction instead of cutting it', async () => {
		baseline = ''
		const price = 2n * WAD
		const trace: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: price, second: undefined },
			{ c: 'settleFreeCut', id: 1n, demand: 150n, target: 60n },
			{ c: 'request', id: 1n, remaining: 60n },
		]
		const outcome = await run(19, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const { snapshots } = await read(2, [price], [])
		expect(snapshots[0]?.account).toMatchObject({ commitment: 100n, targetCommitment: 60n })
	})

	test('partial repairs keep the liquidation start', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: 4n * WAD, second: undefined },
			{ c: 'updatePosition', id: 1n, rep: 210n, k: 100n, price: 2n * WAD, recover: false },
			{ c: 'observe', first: 5n * WAD, second: undefined },
			{ c: 'updatePosition', id: 1n, rep: 315n, k: 100n, price: 3n * WAD, recover: false },
		]
		expect((await run(1, trace.length, trace)).failure).toBeUndefined()
		// The first report started the liquidation and still does after two deposits.
		expect((await read(1, [WAD], [])).snapshots[0]?.started).toBe(genesis + 2n)
	})

	test('a long shortage starts at the oldest kept report, also after a partial repair', async () => {
		baseline = ''
		const reports = Array.from({ length: PRICE_HISTORY + 3 }, (): Operation => ({ c: 'observe', first: 4n * WAD, second: undefined }))
		const trace: Operation[] = [{ c: 'create', rep: 105n, k: 100n, price: WAD }, ...reports, { c: 'updatePosition', id: 1n, rep: 210n, k: 100n, price: 2n * WAD, recover: false }, ...reports]
		expect((await run(1, trace.length, trace)).failure).toBeUndefined()
	})

	test('a repair that reaches full backing ends the liquidation', async () => {
		baseline = ''
		const repaired: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: 5n * WAD, second: undefined },
			{ c: 'updatePosition', id: 1n, rep: 315n, k: 100n, price: 3n * WAD, recover: false },
			{ c: 'updatePosition', id: 1n, rep: 525n, k: 100n, price: 5n * WAD, recover: false },
		]
		expect((await run(1, repaired.length, repaired)).failure).toBeUndefined()
		expect((await read(1, [WAD], [])).snapshots[0]?.started).toBe(0n)
	})

	test('#1255 transfers into active capital discard acquired reduction requests in the reference model', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'request', id: 1n, remaining: 4n },
			{ c: 'transfer', from: 1n, to: 2n, rep: 70n, k: 7n, oldPrice: 10n, newPrice: 10n },
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'request', id: 3n, remaining: 3n },
			{ c: 'transfer', from: 3n, to: 2n, rep: 20n, k: 2n, oldPrice: 10n, newPrice: 10n },
			{ c: 'transfer', from: 2n, to: 3n, rep: 10n, k: 1n, oldPrice: 10n, newPrice: 10n },
			{ c: 'transfer', from: 3n, to: 2n, rep: 80n, k: 8n, oldPrice: 10n, newPrice: 10n },
		]
		const outcome = await run(1, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
	})

	test('#1463 a free cut leaves the minimum commitment and keeps the pledged REP', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 10n, k: 100n, price: (9n * WAD) / 100n },
			{ c: 'create', rep: 1050n * WAD, k: 100n, price: 10n * WAD * WAD },
			{ c: 'observe', first: 20n * WAD, second: undefined },
			{ c: 'settleFreeCut', id: 1n, demand: 100n, target: 0n },
		]
		const outcome = await run(1, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const { snapshots } = await read(2, [WAD], [])
		expect(snapshots[0]?.account).toMatchObject({ commitment: INDEX_MINIMUM, rep: 10n })
	})

	test.each(auditFuzzSeeds(fuzzDefault([1, 2, 3, 6, 19, 37, 54], [1, 19, 54])))('random index operations keep every aggregate, batch, fee, clock and preview equal to the reference model (seed %i)', async seed => {
		// The shared fixture reverts to its own snapshot before each test, which consumes ours.
		baseline = ''
		const steps = positiveFuzzInteger('AUDIT_FUZZ_STEPS', 260)
		const outcome = await run(seed, steps, undefined)
		if (outcome.failure === undefined) return
		const failing = outcome.trace.slice(0, outcome.failure.step + 1)
		const minimal = process.env['AUDIT_FUZZ_SHRINK'] === '0' ? failing : await shrink(seed, steps, failing, outcome.failure.tag)
		const replay = await run(seed, steps, minimal)
		const report = [
			`seed ${seed} step ${outcome.failure.step} tag ${outcome.failure.tag}`,
			`Replay: AUDIT_FUZZ_SEEDS=1 AUDIT_FUZZ_SEED_START=${seed} AUDIT_FUZZ_STEPS=${steps} bun ./tooling/testing/bun-test.mts solidity/ts/tests/auditCapitalIndexFuzz.test.ts`,
			...outcome.failure.issues.slice(0, 10),
			`minimal sequence (${minimal.length} operations):`,
			...minimal.map((op, position) => `  ${position}: ${stringify(op)}`),
			'issues on the minimal sequence:',
			...(replay.failure?.issues.slice(0, 10) ?? ['(did not reproduce)']),
		].join('\n')
		throw new Error(`INDEX FUZZ FAILURE\n${report}`)
	})

	test('random funding and release schedules pay each stream exactly its linear amount', async () => {
		baseline = ''
		const from = client().account.address
		const seeds = auditFuzzSeeds(fuzzDefault([1, 2, 3, 6, 19, 37, 54], [1, 19, 54]))
		for (const seed of seeds) {
			await reset()
			const random = createRandom(seed)
			const target = random.pick(streamHarnesses)
			const abi = streamsHarnessArtifact.abi
			const streams: { start: bigint; eth: bigint }[] = []
			const integral = (at: bigint) => {
				let eth = 0n
				for (const stream of streams) {
					if (at >= stream.start + target.duration) {
						eth += stream.eth * target.duration
						continue
					}
					const elapsed = at > stream.start ? at - stream.start : 0n
					eth += stream.eth * elapsed
				}
				return eth / target.duration
			}
			let releasedThrough = target.deployedAt
			const amount = () => (random.chance(0.1) ? 0n : BigInt(1 + random.int(1_000_000)) * 10n ** BigInt(random.int(20)) + BigInt(random.int(100_000)))
			const trace: string[] = []
			for (let step = 0; step < 120; step++) {
				const now = (await latest()) + 1n
				const roll = random.int(100)
				let expected: string | undefined
				let data: `0x${string}`
				if (roll < 25) {
					const jump = random.pick([1n, 2n, target.duration - 1n, target.duration, target.duration + 1n, BigInt(1 + random.int(Number(target.duration) * 3))])
					await node.getAnvilWindowEthereum().setTime(now - 1n + max(1n, jump))
					trace.push(`time +${max(1n, jump)}`)
					continue
				}
				if (roll < 55) {
					const eth = amount()
					if (eth === 0n) expected = 'Empty fee stream'
					else streams.push({ start: now, eth })
					if (expected === undefined) releasedThrough = now
					data = encodeFunctionData({ abi, functionName: 'add', args: [eth] })
					trace.push(`add ${eth} at ${now}`)
				} else if (roll < 70) {
					const values = [amount(), amount()] as const
					if (values[0] === 0n || values[1] === 0n) expected = 'Empty fee stream'
					else {
						streams.push({ start: now, eth: values[0] }, { start: now, eth: values[1] })
						releasedThrough = now
					}
					data = encodeFunctionData({ abi, functionName: 'addTwice', args: [...values] })
					trace.push(`addTwice ${values.join(' ')} at ${now}`)
				} else if (roll < 75) {
					const eth = amount() + 1n
					if (releasedThrough !== now) expected = 'Checkpoint fees before funding'
					else streams.push({ start: now, eth })
					data = encodeFunctionData({ abi, functionName: 'addWithoutCheckpoint', args: [eth] })
					trace.push(`addWithoutCheckpoint ${eth} at ${now}`)
				} else {
					// Split one wall-clock interval at an arbitrary earlier boundary, as the ledger does at a price expiry.
					const until = random.pick([now, now, releasedThrough, releasedThrough + (BigInt(random.next()) * (now - releasedThrough)) / 4294967296n, now + 1n, releasedThrough === 0n ? 0n : releasedThrough - 1n])
					if (until > now) expected = 'Future fee checkpoint'
					else if (until < releasedThrough) expected = 'Fee time moved backwards'
					else releasedThrough = until
					data = encodeFunctionData({ abi, functionName: 'release', args: [Number(until)] })
					trace.push(`release ${until} at ${now}`)
				}
				let actual: string | undefined
				try {
					await transact({ from, to: target.address, data }, now)
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error)
					actual = ['Empty fee stream', 'Checkpoint fees before funding', 'Future fee checkpoint', 'Fee time moved backwards'].find(reason => message.includes(reason)) ?? `UNKNOWN: ${message.slice(0, 160)}`
				}
				const context = `seed ${seed} duration ${target.duration}\n${trace.join('\n')}`
				expect(`${actual}\n${context}`).toBe(`${expected}\n${context}`)
				const releasedRawCollateral = integral(releasedThrough)
				const fundedEth = streams.reduce((sum, stream) => sum + stream.eth, 0n)
				const future = releasedThrough + BigInt(random.int(Number(target.duration) * 2 + 2))
				const futureEth = integral(future)
				const [paidEth, outstandingRawCollateral, through, quote] = await Promise.all([
					client().readContract({ abi, address: target.address, functionName: 'releasedRawCollateral' }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'outstandingRawCollateral', args: [0] }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'releasedThrough' }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'preview', args: [Number(future)] }),
				])
				expect(`${stringify({ paidEth, outstandingRawCollateral, through: BigInt(through), quote })}\n${context}`).toBe(`${stringify({ paidEth: releasedRawCollateral, outstandingRawCollateral: fundedEth - releasedRawCollateral, through: releasedThrough, quote: futureEth - releasedRawCollateral })}\n${context}`)
			}
		}
	})
})
