import { auditFuzzSeeds, positiveFuzzInteger } from './auditFuzzBudget'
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
// the index does: reduction requests, owner-targeted service, batch promotion, splits and
// merges, unbacked removals, claims and liquidation clocks. Trees hold up to a few hundred leaves with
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
const STATUS = ['NoRequest', 'ImportsOpen', 'DemandExceedsHealthy', 'EarlierRequests', 'InsufficientSpare', 'Ready', 'Liquidating'] as const

const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)
const abs = (a: bigint) => (a < 0n ? -a : a)
const ascending = (a: bigint, b: bigint) => {
	if (a < b) return -1
	return a > b ? 1 : 0
}

class ModelRevert extends Error {
	constructor(readonly reason: string) {
		super(reason)
	}
}
const requireModel = (condition: boolean, reason: string) => {
	if (!condition) throw new ModelRevert(reason)
}

type Position = { id: bigint; order: bigint; batch: bigint; rep: bigint; k: bigint; price: bigint; remaining: bigint; released: boolean; repClaimed: boolean; boundary: number; pinned?: number; feesRawCollateral: bigint; dust: bigint; paidRep: bigint; paidEth: bigint }
type Model = {
	now: bigint
	lastOrder: bigint
	positions: Position[]
	currentBatch: bigint
	nextBatch: bigint
	lastBatch: bigint
	history: { price: bigint; time: bigint }[]
	importsOpen: boolean
	imported: boolean
	released: bigint
	reducedCommitment: bigint
	creditedEth: bigint
	unassignedRawCollateral: bigint
}

const find = (m: Model, id: bigint) => (id === 0n ? undefined : m.positions[Number(id) - 1])
const inTree = (p: Position) => !p.released && p.k !== 0n
const live = (m: Model) => m.positions.filter(inTree)
const batchMembers = (m: Model, batch: bigint) =>
	live(m)
		.filter(p => p.batch === batch)
		.sort((a, b) => ascending(a.price, b.price) || ascending(a.id, b.id))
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
	let retained = 0n
	let requested = 0n
	let activeUnits = 0n
	let activeMembers = 0n
	for (const p of live(m)) {
		if (p.batch !== 0n) {
			requested += p.k - p.remaining
			retained += p.price >= price ? p.remaining : -1n
		} else if (p.price >= price) retained += p.k
		else {
			activeUnits += unitsOf(p)
			activeMembers += 1n
		}
	}
	// Keep any negative rounding balance until after adding retained targets.
	if (activeMembers !== 0n) retained += (activeUnits * WAD) / price - (activeMembers - 1n)
	return max(0n, max(retained, eligible(m, price) - requested))
}
const trigger = (m: Model, p: Position) => {
	// Equal trigger and conservative prices in this harness. Walk the
	// uninterrupted adverse suffix instead of querying indexed history.
	let first = m.history.length
	while (first > p.boundary && (m.history[first - 1]?.price ?? 0n) > p.price) first--
	if ((m.history.at(-1)?.price ?? 0n) <= p.price) return -1
	if (first === p.boundary && p.pinned !== undefined) return p.pinned
	return first === m.history.length ? -1 : first
}
const resolve = (m: Model, p: Position) => {
	p.boundary = m.history.length
	delete p.pinned
}
const started = (m: Model, p: Position) => (inTree(p) ? (m.history[trigger(m, p)]?.time ?? 0n) : 0n)
const operational = (m: Model) => requireModel(!m.importsOpen, 'Commitment imports are open')
const known = (m: Model, id: bigint) => {
	const p = find(m, id)
	if (p === undefined) throw new ModelRevert('Unknown commitment position')
	return p
}
const reinsert = (p: Position) => {
	if (p.remaining !== 0n && p.k <= p.remaining) {
		p.remaining = 0n
		p.batch = 0n
	}
}
const create = (m: Model, batch: bigint, rep: bigint, k: bigint, price: bigint, remaining: bigint, importedOrder = 0n) => {
	requireModel(k !== 0n, 'Invalid commitment position')
	const id = BigInt(m.positions.length + 1)
	const order = batch === 0n ? 0n : importedOrder || m.lastOrder + 1n
	if (order > m.lastOrder) m.lastOrder = order
	m.positions.push({ id, order, batch, rep, k, price, remaining, released: false, repClaimed: false, boundary: m.history.length, feesRawCollateral: 0n, dust: 0n, paidRep: 0n, paidEth: 0n })
	return id
}
const replace = (m: Model, id: bigint, rep: bigint, k: bigint, price: bigint) => {
	operational(m)
	const p = known(m, id)
	requireModel(inTree(p), 'Position is not live')
	if (p.batch === m.currentBatch && m.currentBatch !== 0n) requireModel(k <= p.k, 'Closed reduction commitment cannot increase')
	p.rep = rep
	p.k = k
	p.price = price
	if (k === 0n) requireModel(rep === 0n, 'Uncommitted REP must leave index')
	reinsert(p)
}
const promote = (m: Model) => {
	if (m.currentBatch !== 0n && batchMembers(m, m.currentBatch).length !== 0) return
	m.currentBatch = 0n
	if (batchMembers(m, m.nextBatch).length === 0) return
	m.currentBatch = m.nextBatch
	m.nextBatch = ++m.lastBatch
}
/** Price after REP loses the 20% safety buffer. */
const bufferedPrice = (price: bigint) => (price * 5n + 3n) / 4n
/** Accepted prices stay far below the point where applying the buffer overflows. */
const exitPrice = (random: Random, wide: boolean) => min(randomPrice(random, wide), MAX_UINT / 2n)
const preview = (m: Model, id: bigint, price: bigint, demand: bigint) => {
	let effective = m.currentBatch
	if (effective === 0n || batchMembers(m, effective).length === 0) effective = batchMembers(m, m.nextBatch).length === 0 ? 0n : m.nextBatch
	const p = find(m, id)
	if (p === undefined || !inTree(p) || p.batch === 0n) return { status: 'NoRequest' as const, reduction: 0n, ahead: 0n, effective }
	const reduction = p.k - p.remaining
	const buffered = bufferedPrice(price)
	const healthy = eligible(m, buffered)
	const spare = max(0n, healthy - demand)
	const ahead = live(m)
		.filter(q => q.batch !== 0n && q.order < p.order)
		.reduce((sum, q) => sum + q.k - q.remaining, 0n)
	const statusOf = (): (typeof STATUS)[number] => {
		if (m.importsOpen) return 'ImportsOpen'
		const smallExit = p.remaining === 0n && supportAt(p, price) < INDEX_MINIMUM && healthy >= demand
		if (!smallExit && trigger(m, p) >= 0) return 'Liquidating'
		if (healthy < demand) return 'DemandExceedsHealthy'
		if (spare < ahead) return 'EarlierRequests'
		const total = live(m).reduce((sum, p) => sum + p.k, 0n)
		return spare - ahead < max(0n, supportAt(p, buffered) - p.remaining) || total - demand < ahead + reduction ? 'InsufficientSpare' : 'Ready'
	}
	const status = statusOf()
	return { status, reduction, ahead, effective }
}
const tryExecuteReduction = (m: Model, price: bigint, demand: bigint, id: bigint) => {
	operational(m)
	const result = preview(m, id, price, demand)
	if (result.status === 'NoRequest') return
	promote(m)
	if (result.status !== 'Ready') return
	const p = known(m, id)
	m.reducedCommitment += result.reduction
	if (p.remaining === 0n) {
		m.released += p.rep
		p.released = true
	} else {
		p.k = p.remaining
		resolve(m, p)
		reinsert(p)
	}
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
	const batches = [...new Set(positions.map(p => p.batch))].map(batch => {
		const members = batchMembers(m, batch)
		return { members, ...coverage(members, price) }
	})
	const share = batches.reduce((sum, batch) => sum + batch.covered, 0n)
	// The index harness reports zero demand. Any positive backing earns the entire credit.
	const earned = eligible(m, price) === 0n ? 0n : eth
	m.unassignedRawCollateral += eth - earned
	// Model fractional credits directly per member, independent of AVL
	// shape, deferred pushes, and the ordering of price/batch partitions.
	for (const batch of batches) {
		for (const p of batch.members) {
			const partialWeight = batch.units === 0n ? 0n : (batch.partial * unitsOf(p) * SCALE) / batch.units
			const weight = p.price >= price ? p.k * SCALE : partialWeight
			if (weight === 0n) continue
			p.feesRawCollateral += (earned * weight) / share
			p.dust += DUST_PER_CREDIT
		}
	}
	m.creditedEth += earned
}

type Operation =
	| { c: 'create'; rep: bigint; k: bigint; price: bigint }
	| { c: 'updatePosition'; id: bigint; rep: bigint; k: bigint; price: bigint; recover: boolean }
	| { c: 'request'; id: bigint; remaining: bigint; minimum: bigint }
	| { c: 'tryExecuteReduction'; id: bigint; price: bigint; demand: bigint }
	| { c: 'transferToNewPosition'; id: bigint; rep: bigint; k: bigint; oldPrice: bigint; newPrice: bigint; minimum?: bigint }
	| { c: 'transfer'; from: bigint; to: bigint; rep: bigint; k: bigint; oldPrice: bigint; newPrice: bigint; minimum?: bigint }
	| { c: 'removeUnbacked'; id: bigint; price: bigint; multiplier: bigint; minimum: bigint; demand: bigint; target: bigint; ownerExit: boolean }
	| { c: 'observe'; first: bigint; second: bigint | undefined }
	| { c: 'credit'; eth: bigint }
	| { c: 'claim'; id: bigint }
	| { c: 'initBatches' }
	| { c: 'import'; order: bigint; rep: bigint; k: bigint; price: bigint; batch: bigint; remaining: bigint }
	| { c: 'seal' }

const apply = (m: Model, op: Operation) => {
	switch (op.c) {
		case 'create':
			operational(m)
			create(m, 0n, op.rep, op.k, op.price, 0n)
			return
		case 'updatePosition':
			replace(m, op.id, op.rep, op.k, op.price)
			if (op.recover) resolve(m, known(m, op.id))
			return
		case 'request': {
			operational(m)
			const p = known(m, op.id)
			requireModel(p.batch === 0n && inTree(p), 'Position is not active')
			requireModel(op.remaining < p.k, 'Reduction must lower commitment')
			requireModel(op.remaining === 0n || (op.remaining >= op.minimum && p.k - op.remaining >= op.minimum), 'Reduction below economic minimum')
			p.batch = m.nextBatch
			p.order = ++m.lastOrder
			p.remaining = op.remaining
			return
		}
		case 'tryExecuteReduction':
			tryExecuteReduction(m, op.price, op.demand, op.id)
			return
		case 'transferToNewPosition': {
			operational(m)
			const source = known(m, op.id)
			requireModel(!source.released && op.k !== 0n && op.k <= source.k && op.rep <= source.rep, 'Invalid commitment transfer')
			requireModel(op.k !== source.k || op.rep === source.rep, 'Residual REP has no commitment')
			const batch = source.batch
			source.rep -= op.rep
			source.k -= op.k
			source.price = op.oldPrice
			let transferred = 0n
			if (source.remaining > source.k) {
				transferred = source.remaining - source.k
				source.remaining = source.k
			}
			reinsert(source)
			create(m, batch, op.rep, op.k, op.newPrice, transferred < (op.minimum ?? 0n) ? 0n : transferred)
			return
		}
		case 'transfer': {
			operational(m)
			requireModel(op.from !== op.to, 'Same commitment position')
			const source = known(m, op.from)
			const receiver = known(m, op.to)
			requireModel(receiver.batch === 0n || source.batch === receiver.batch, 'Commitment batches differ')
			requireModel(!source.released && inTree(receiver), 'Position is not live')
			requireModel(op.k !== 0n && op.k <= source.k && op.rep <= source.rep, 'Invalid commitment transfer')
			requireModel(op.k !== source.k || op.rep === source.rep, 'Residual REP has no commitment')
			source.rep -= op.rep
			source.k -= op.k
			source.price = op.oldPrice
			if (receiver.batch !== 0n) receiver.order = ++m.lastOrder
			receiver.rep += op.rep
			receiver.k += op.k
			receiver.price = op.newPrice
			if (source.remaining > source.k) {
				const combined = receiver.remaining + source.remaining - source.k
				if (receiver.batch !== 0n && combined >= (op.minimum ?? 0n)) receiver.remaining = combined
				source.remaining = source.k
			}
			reinsert(source)
			reinsert(receiver)
			resolve(m, receiver)
			return
		}
		case 'removeUnbacked': {
			operational(m)
			const p = find(m, op.id)
			if (p === undefined || !inTree(p) || !(p.k > op.target)) throw new ModelRevert('Position is not live')
			const epoch = trigger(m, p)
			const report = m.history.at(-1)
			const price = report?.price ?? 0n
			const supported = (((p.rep * BPS) / op.multiplier) * WAD) / (epoch >= 0 ? price : op.price)
			if (supported >= p.k) {
				resolve(m, p)
				return
			}
			const total = live(m).reduce((sum, q) => sum + q.k, 0n)
			const backed = eligible(m, price)
			const available = max(0n, total - op.demand)
			let spare = backed >= op.demand ? available : 0n
			if (epoch >= 0) {
				const missing = max(0n, p.k - (((p.rep * BPS) / INDEX_MULTIPLIER) * WAD) / price)
				// Owners queue their requests during a shortage. Only the cut
				// preceding a takeover can spend a share of the live spare.
				if (backed >= op.demand) spare = missing
				else if (!op.ownerExit && op.target === 0n) spare = (missing * available) / (total - backed)
				if (op.ownerExit) spare = min(spare, max(0n, p.k - op.minimum))
			}
			if (epoch >= 0 && !op.ownerExit && op.target === 0n && supported < op.minimum) requireModel(spare < p.k - supported, 'Backing already covers demand')
			if ((op.ownerExit || op.target !== 0n) && p.k - supported < op.minimum) return
			const reduction = p.k - supported
			let removed = min(p.k - op.target, min(reduction, spare))
			const takeover = !op.ownerExit && op.target === 0n
			if (takeover && (p.rep !== 0n || removed !== p.k)) removed = min(removed, max(0n, p.k - op.minimum))
			else if (removed < op.minimum && removed !== reduction) removed = 0n
			const rest = p.k - op.target - removed
			if (!takeover && !op.ownerExit && rest !== 0n && rest < op.minimum) {
				removed = removed >= op.minimum + (op.minimum - rest) ? removed - (op.minimum - rest) : 0n
			}
			if (!takeover && p.rep !== 0n && removed === p.k) removed = 0n
			const remaining = p.k - removed
			if (removed !== 0n) {
				if (remaining === 0n) replace(m, p.id, 0n, 0n, 0n)
				else replace(m, p.id, p.rep, remaining, (((p.rep * BPS) / op.multiplier) * WAD) / remaining)
			}
			if (removed !== 0n) {
				if (remaining <= supported) resolve(m, p)
				else if (epoch >= 0) {
					p.pinned = epoch
					p.boundary = m.history.length
				}
			}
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
		case 'claim': {
			operational(m)
			const p = known(m, op.id)
			if (p.released && !p.repClaimed) {
				p.repClaimed = true
				p.paidRep += p.rep
			}
			// Paid fees are read back from the chain; the model keeps the lifetime total.
			return
		}
		case 'initBatches':
			requireModel(!m.imported && m.positions.length === 0, 'Commitment imports already initialized')
			m.currentBatch = 1n
			m.nextBatch = 2n
			m.lastBatch = 2n
			m.imported = true
			m.importsOpen = true
			return
		case 'import':
			requireModel(m.importsOpen, 'Commitment imports are sealed')
			requireModel(op.batch === 0n || op.batch === m.currentBatch || op.batch === m.nextBatch, 'Unknown imported batch')
			requireModel(op.remaining < op.k && (op.batch !== 0n || op.remaining === 0n), 'Invalid imported reduction target')
			create(m, op.batch, op.rep, op.k, op.price, op.remaining, op.order)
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
	'Backing already covers demand',
	'Unknown commitment position',
	'Position is not live',
	'Closed reduction commitment cannot increase',
	'Uncommitted REP must leave index',
	'Invalid commitment position',
	'Position is not active',
	'Reduction must lower commitment',
	'Reduction below economic minimum',
	'Invalid commitment transfer',
	'Residual REP has no commitment',
	'Same commitment position',
	'Commitment batches differ',
	'Commitment imports are open',
	'Commitment imports are sealed',
	'Commitment imports already initialized',
	'Unknown imported batch',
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
	const queued = alive.filter(p => p.batch !== 0n)
	const active = alive.filter(p => p.batch === 0n)
	const anyId = () => (m.positions.length === 0 || random.chance(0.03) ? BigInt(random.int(m.positions.length + 3)) : random.pick(m.positions).id)
	const liveId = () => (alive.length === 0 || random.chance(0.05) ? anyId() : random.pick(alive).id)
	const price = () => randomPrice(random, wide)
	if (m.importsOpen) {
		if (random.chance(0.04)) return { c: 'seal' }
		const k = randomCommitment(random)
		const batch = BigInt(random.int(4))
		const strayRemaining = () => (random.chance(0.05) ? 1n : 0n)
		// Disjoint ranges preserve uniqueness even when a failing trace is shrunk.
		const order = batch === 0n ? 0n : BigInt(m.positions.length + 1) + (random.chance(0.5) ? 1n << 48n : 0n)
		return { c: 'import', order, rep: k * BigInt(random.int(9)), k, price: price(), batch, remaining: batch !== 0n && random.chance(0.5) ? (k * BigInt(random.int(1001))) / 1000n : strayRemaining() }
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
		if (p === undefined) return { c: 'request', id: anyId(), remaining: 0n, minimum: 1n }
		const partial = random.chance(0.5)
		return { c: 'request', id: p.id, remaining: partial ? (p.k * BigInt(random.int(1001))) / 1000n : 0n, minimum: random.pick([1n, 1n, 1n, 2n, 10n]) }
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
		return { c: 'transferToNewPosition', id: p.id, rep, k, oldPrice: price(), newPrice: price(), minimum: random.pick([1n, k / 2n, k]) }
	}
	if (roll < 80) {
		const source = find(m, liveId())
		if (source === undefined) return { c: 'transfer', from: anyId(), to: anyId(), rep: 0n, k: 1n, oldPrice: 0n, newPrice: 0n }
		const peers = alive.filter(p => p.batch === source.batch && p.id !== source.id)
		const receiver = peers.length !== 0 && random.chance(0.9) ? random.pick(peers).id : liveId()
		const k = random.chance(0.3) ? source.k : (source.k * BigInt(1 + random.int(1000))) / 1000n
		const rep = k === source.k && random.chance(0.9) ? source.rep : (source.rep * BigInt(random.int(1001))) / 1000n
		return { c: 'transfer', from: source.id, to: receiver, rep, k, oldPrice: price(), newPrice: price(), minimum: random.pick([1n, k / 2n, k]) }
	}
	if (roll < 84) {
		const p = find(m, liveId())
		const total = alive.reduce((sum, q) => sum + q.k, 0n)
		return {
			c: 'removeUnbacked',
			id: p === undefined ? anyId() : p.id,
			price: WAD * BigInt(1 + random.int(12)),
			multiplier: random.pick([10_000n, 10_500n, 20_000n]),
			minimum: random.pick([1n, 2n, 5n]),
			demand: (total * BigInt(random.int(1100))) / 1000n,
			target: p === undefined || random.chance(0.6) ? 0n : (p.k * BigInt(random.int(1001))) / 1000n,
			ownerExit: random.chance(0.3),
		}
	}
	if (roll < 90) return { c: 'observe', first: price(), second: random.chance(0.25) ? price() : undefined }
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
					return encodeFunctionData({ abi, functionName: 'requestWithMinimum', args: [op.id, op.remaining, op.minimum] })
				case 'tryExecuteReduction':
					return encodeFunctionData({ abi, functionName: 'tryExecutePositionReduction', args: [op.id, op.price, op.demand] })
				case 'transferToNewPosition':
					return encodeFunctionData({ abi, functionName: 'transferToNewPosition', args: [op.id, owner, op.rep, op.k, op.oldPrice, op.newPrice, op.minimum ?? 0n] })
				case 'transfer':
					return encodeFunctionData({ abi, functionName: 'transferToExistingPosition', args: [op.from, op.to, op.rep, op.k, op.oldPrice, op.newPrice, op.minimum ?? 0n] })
				case 'removeUnbacked':
					return encodeFunctionData({ abi, functionName: 'removeUnbackedCommitment', args: [op.id, op.price, op.multiplier, op.minimum, op.demand, op.target, op.ownerExit] })
				case 'observe':
					return op.second === undefined ? encodeFunctionData({ abi, functionName: 'recordObservation', args: [op.first] }) : encodeFunctionData({ abi, functionName: 'recordObservationTwice', args: [op.first, op.second] })
				case 'credit':
					return encodeFunctionData({ abi, functionName: 'credit', args: [op.eth] })
				case 'claim':
					return encodeFunctionData({ abi, functionName: 'claim', args: [op.id] })
				case 'initBatches':
					return encodeFunctionData({ abi, functionName: 'initBatches', args: [1n, 2n] })
				case 'import':
					return encodeFunctionData({ abi, functionName: 'importPartial', args: [owner, op.rep, op.k, op.price, op.batch, op.remaining, op.order] })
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
		const scalars = (['currentBatch', 'nextBatch', 'lastPositionId'] as const).map(functionName =>
			add(
				index,
				cached(functionName, () => encodeFunctionData({ abi: indexAbi, functionName })),
			),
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
			scalars: scalars.map(first),
			tallies: tallies.map(first),
			eligible: eligibleAt.map(first),
			active: activeAt.map(first),
			snapshots,
			orders: orders.map(first),
			previews: previews.map(offset => {
				const bytes = data(offset).returnData
				return { status: STATUS[Number(word(bytes, 0))], effective: word(bytes, 1), ahead: word(bytes, 4), reduction: word(bytes, 5) }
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
		let m: Model = { now: genesis, lastOrder: 0n, positions: [], currentBatch: 0n, nextBatch: 1n, lastBatch: 1n, history: [], importsOpen: false, imported: false, released: 0n, reducedCommitment: 0n, creditedEth: 0n, unassignedRawCollateral: 0n }
		const trace: Operation[] = []
		const total = fixed === undefined ? steps : fixed.length
		for (let step = 0; step < total; step++) {
			const fresh = (): Operation => (step === 0 && imports ? { c: 'initBatches' } : generate(m, random, wide, capacity))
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
			const queued = live(m).filter(p => p.batch !== 0n)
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
				check('BATCH.current', a.scalars[0], m.currentBatch)
				check('BATCH.next', a.scalars[1], m.nextBatch)
				check('POSITIONS.count', a.scalars[2], BigInt(m.positions.length))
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
					check(`${tag}.released`, account.releasedRep, p.released && !p.repClaimed ? p.rep : 0n)
					check(`${tag}.price`, account.maxHealthyPrice, p.price)
					check(`${tag}.remaining`, account.targetCommitment, p.remaining)
					if (inTree(p)) check(`${tag}.batch`, account.batch, p.batch)
					check(`LIQUIDATION[${p.id}]`, snapshot.started, started(m, p))
					check(`${tag}.paidRep`, snapshot.paidRep, p.paidRep)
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
					check(`PREVIEW[${probe.id}].effective`, actualPreview?.effective, expectedPreview.effective)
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

	test('zero pooled backing burns all fees even when one batch retains one raw unit', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 2n, k: 10n, price: WAD / 10n },
			{ c: 'create', rep: 1n, k: 10n, price: 0n },
			{ c: 'request', id: 2n, remaining: 0n, minimum: 1n },
			{ c: 'observe', first: WAD, second: undefined },
			{ c: 'credit', eth: 10n },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const result = await read(2, [WAD], [])
		expect(result.eligible).toEqual([0n])
		expect(result.tallies[2]).toBe(10n)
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
			{ c: 'removeUnbacked', id: 1n, price, multiplier: INDEX_MULTIPLIER, minimum: INDEX_MINIMUM, demand: 0n, target: 0n, ownerExit: false },
		]
		const outcome = await run(3, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const restored = await read(1, [price, price + 1n], [])
		expect(restored.eligible).toEqual([50n, 49n])
		expect(restored.active).toEqual([50n, 49n])
	})

	test('at zero demand only a complete absence of backing burns the fee credit', async () => {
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
		expect(tallies[2]).toBe(10n)
		expect(snapshots[0]?.account.feesRawCollateral).toBe(20n)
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
			trace.push({ c: 'observe', first: WAD / 4n, second: WAD * BigInt(1 + random.int(6)) }, { c: 'credit', eth: WAD }, { c: 'updatePosition', id, rep, k, price: (((rep * BPS) / INDEX_MULTIPLIER) * WAD) / k, recover: true }, { c: 'request', id, remaining: k / 2n, minimum: 1n }, { c: 'claim', id })
		}
		const outcome = await run(535, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
	})

	test('a live shortage queues voluntary reductions and limits the takeover cut to its current fraction', async () => {
		baseline = ''
		const price = 2n * WAD
		const trace: Operation[] = [
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'create', rep: 105n, k: 100n, price: WAD },
			{ c: 'observe', first: price, second: undefined },
			{ c: 'removeUnbacked', id: 1n, price, multiplier: INDEX_MULTIPLIER, minimum: INDEX_MINIMUM, demand: 150n, target: 60n, ownerExit: false },
			{ c: 'request', id: 1n, remaining: 60n, minimum: INDEX_MINIMUM },
			{ c: 'removeUnbacked', id: 2n, price, multiplier: INDEX_MULTIPLIER, minimum: INDEX_MINIMUM, demand: 150n, target: 0n, ownerExit: true },
			{ c: 'observe', first: price, second: undefined },
			{ c: 'removeUnbacked', id: 2n, price, multiplier: INDEX_MULTIPLIER, minimum: INDEX_MINIMUM, demand: 150n, target: 0n, ownerExit: false },
		]
		const outcome = await run(19, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const { snapshots } = await read(2, [price], [])
		expect(snapshots[0]?.account).toMatchObject({ commitment: 100n, targetCommitment: 60n })
		// 50 available units, 101 unsupported including the rounding bound.
		expect(snapshots[1]?.account).toMatchObject({ commitment: 100n - (50n * 50n) / 101n, rep: 105n })
	})

	test('#1255 transfers into active capital discard acquired reduction requests in the reference model', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'request', id: 1n, remaining: 4n, minimum: 1n },
			{ c: 'transfer', from: 1n, to: 2n, rep: 70n, k: 7n, oldPrice: 10n, newPrice: 10n },
			{ c: 'create', rep: 100n, k: 10n, price: 10n },
			{ c: 'request', id: 3n, remaining: 3n, minimum: 1n },
			{ c: 'transfer', from: 3n, to: 2n, rep: 20n, k: 2n, oldPrice: 10n, newPrice: 10n },
			{ c: 'transfer', from: 2n, to: 3n, rep: 10n, k: 1n, oldPrice: 10n, newPrice: 10n },
			{ c: 'transfer', from: 3n, to: 2n, rep: 80n, k: 8n, oldPrice: 10n, newPrice: 10n },
		]
		const outcome = await run(1, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
	})

	test('#1463 a takeover cut leaves the minimum commitment and keeps the pledged REP (seed 120000)', async () => {
		baseline = ''
		const trace: Operation[] = [
			{ c: 'create', rep: 138n, k: 34n, price: 1n },
			{ c: 'updatePosition', id: 1n, rep: 10n, k: 10n, price: 8n, recover: false },
			{ c: 'create', rep: 573773600000000001n, k: 71721700000000000n, price: 11n },
			{ c: 'removeUnbacked', id: 1n, price: 5n * WAD, multiplier: 20_000n, minimum: 5n, demand: 2853080884168020n, target: 0n, ownerExit: false },
		]
		const outcome = await run(1, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
		const { snapshots } = await read(2, [WAD], [])
		expect(snapshots[0]?.account).toMatchObject({ commitment: 5n, rep: 10n })
	})

	test('#1463 an owner exit with a sub-minimum deficit keeps its commitment', async () => {
		baseline = ''
		// Supported commitment is 9 of 10; the deficit of 1 is below the minimum of 2 and spare would allow a cut.
		const trace: Operation[] = [
			{ c: 'create', rep: 18n * WAD, k: 10n, price: 2n * WAD },
			{ c: 'create', rep: 1000n * WAD, k: 100n, price: 2n * WAD },
			{ c: 'removeUnbacked', id: 1n, price: 2n * 10n ** 36n, multiplier: 10_000n, minimum: 2n, demand: 0n, target: 0n, ownerExit: true },
		]
		const outcome = await run(1, trace.length, trace)
		expect(outcome.failure).toBeUndefined()
	})

	test.each(auditFuzzSeeds([1, 2, 3, 6, 19, 37, 54]))('random index operations keep every aggregate, batch, fee, clock and preview equal to the reference model (seed %i)', async seed => {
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
		const seeds = auditFuzzSeeds([1, 2, 3, 6, 19, 37, 54])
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
