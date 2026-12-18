// Naive reference model of the capital layer, shared with auditUnderwriterLedgerFuzz.test.ts.
// It keeps a flat list of positions and recomputes every aggregate by scanning it.

export const BPS = 10_000n
export const MULTIPLIER = 10_500n
export const MINC = 10n ** 15n
export const WAD = 10n ** 18n
export const PPM = 10_000_000n
export const DAY = 86_400n
export const HOUR = 3_600n
export const MAX_UINT = (1n << 256n) - 1n
export const SCALE = 1n << 96n
// Tolerated deviation, in base units, between tree apportionment and the exact rational for
// each credit event a position takes part in. See the measured maxima printed after a run.
const DUST_PER_CREDIT = 12n
const FEES_PER_LOT_SCALE = 10n ** 18n
export const OWNER_COUNT = 24
export const ADAPTER = -1

export const min = (a: bigint, b: bigint) => (a < b ? a : b)
export const max = (a: bigint, b: bigint) => (a > b ? a : b)
export const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n)
export const abs = (a: bigint) => (a < 0n ? -a : a)
const ascending = (a: bigint, b: bigint) => {
	if (a < b) return -1
	return a > b ? 1 : 0
}

export const requiredRep = (commitment: bigint, price: bigint, health: bigint) => {
	const base = ceilDiv(ceilDiv(commitment * price, WAD) * MULTIPLIER, BPS)
	return ceilDiv(base * health, BPS)
}
export const maxHealthyPrice = (rep: bigint, commitment: bigint) => (commitment === 0n ? MAX_UINT : (((rep * BPS) / MULTIPLIER) * WAD) / commitment)

export class ModelRevert extends Error {
	constructor(readonly reason: string) {
		super(reason)
	}
}
const fail = (reason: string): never => {
	throw new ModelRevert(reason)
}
const requireModel = (condition: boolean, reason: string) => {
	if (!condition) fail(reason)
}

type ModelOwner = {
	free: bigint
	target: bigint
	positionId: bigint
	forkChoiceExported: boolean
	// Repair auction bids of this owner not yet claimed; they block a fork choice.
	unclaimed: bigint
	// Scaled by SCALE: every fee ever settled into the owner account.
	settledEth: bigint
	dust: bigint
	// Actual base units already paid out.
	claimedEth: bigint
	walletRep: bigint
}
export type ModelPosition = {
	id: bigint
	owner: number
	batch: bigint
	rep: bigint
	k: bigint
	price: bigint
	remaining: bigint
	order: bigint
	released: boolean
	repClaimed: boolean
	distress: bigint | undefined
	auctionStart?: bigint | undefined
	trigger?: number
	credit?: bigint
	share?: bigint
	unassigned?: number
	firstHour?: bigint
	takeoverRewardStarted?: bigint
	takeoverRewardPaidAttoRep?: bigint
	feesRawCollateral: bigint
	dust: bigint
}
type ModelBid = { owner: number; lots: bigint; positionId: bigint; claimed: boolean; isolated?: boolean }
export type Model = {
	now: bigint
	accepted: bigint
	cons: bigint
	liq: bigint
	epoch: bigint
	harnessEpoch: bigint
	priceError: bigint
	validUntil: bigint
	demand: bigint
	totalFree: bigint
	retCash: bigint
	frozen: boolean
	importing: boolean
	everImported: boolean
	forkTime: bigint
	frozenBacking: bigint
	backingReleased: boolean
	owners: ModelOwner[]
	positions: ModelPosition[]
	currentBatch: bigint
	nextBatch: bigint
	lastBatch: bigint
	history: { liq: bigint; cons: bigint; slack: bigint; pending: number; time: bigint; credit: bigint }[]
	streams: { start: bigint; end: bigint; eth: bigint }[]
	releasedThrough: bigint
	fundedEth: bigint
	unassignedRawCollateral: bigint
	creditEvents: bigint
	auctionPositionId: bigint
	auctionPositionLots: bigint
	repPerLot: bigint
	commitmentPerLot: bigint
	bids: Record<string, ModelBid>
	auctionPositionUnallocatedEth: bigint
	auctionPositionFeesPerLot: bigint
	auctionPositionFeesPerLotRemainder: bigint
	auctionPositionUnallocatedDust: bigint
	mintedToLedger: bigint
	genesisSupply: bigint
}

export const newModel = (now: bigint, releasedThrough: bigint, wallet: bigint, genesisSupply: bigint): Model => ({
	now,
	accepted: 0n,
	cons: 0n,
	liq: 0n,
	epoch: 0n,
	harnessEpoch: 0n,
	priceError: 0n,
	validUntil: 0n,
	demand: 0n,
	totalFree: 0n,
	retCash: 0n,
	frozen: false,
	importing: false,
	everImported: false,
	forkTime: 0n,
	frozenBacking: 0n,
	backingReleased: false,
	owners: Array.from({ length: OWNER_COUNT }, () => ({ free: 0n, target: 0n, positionId: 0n, forkChoiceExported: false, unclaimed: 0n, settledEth: 0n, dust: 0n, claimedEth: 0n, walletRep: wallet })),
	positions: [],
	currentBatch: 0n,
	nextBatch: 1n,
	lastBatch: 1n,
	history: [],
	streams: [],
	releasedThrough,
	fundedEth: 0n,
	unassignedRawCollateral: 0n,
	creditEvents: 0n,
	auctionPositionId: 0n,
	auctionPositionLots: 0n,
	repPerLot: 0n,
	commitmentPerLot: 0n,
	bids: {},
	auctionPositionUnallocatedEth: 0n,
	auctionPositionFeesPerLot: 0n,
	auctionPositionFeesPerLotRemainder: 0n,
	auctionPositionUnallocatedDust: 0n,
	mintedToLedger: 0n,
	genesisSupply,
})

// ---------------------------------------------------------------- model primitives

export const ownerOf = (m: Model, o: number) => {
	const owner = m.owners[o]
	if (owner === undefined) throw new Error(`Model owner ${o} missing`)
	return owner
}
export const findPosition = (m: Model, id: bigint) => (id === 0n ? undefined : m.positions[Number(id) - 1])
export const positionOf = (m: Model, id: bigint) => {
	const position = findPosition(m, id)
	if (position === undefined) throw new Error(`Model position ${id} missing`)
	return position
}
export const inTree = (p: ModelPosition) => !p.released && p.k !== 0n
export const live = (m: Model) => m.positions.filter(inTree)
const batchMembers = (m: Model, batch: bigint) =>
	live(m)
		.filter(p => p.batch === batch)
		.sort((a, b) => ascending(a.price, b.price) || ascending(a.id, b.id))
const rawEligible = (m: Model, price: bigint) => live(m).reduce((sum, p) => sum + (p.price >= price ? p.k : 0n), 0n)
const activeCommitment = (p: { batch: bigint; k: bigint; remaining: bigint }) => (p.batch === 0n ? p.k : p.remaining)
export const reserved = (m: Model) =>
	live(m).reduce(
		(sum, p) => sum + (p.share ?? 0n),
		m.history.reduce((sum, entry) => sum + (entry.pending > 0 ? entry.slack : 0n), 0n),
	)
const creditedBacking = (m: Model, price: bigint) => m.history.reduce((sum, entry) => sum + (entry.cons >= price ? entry.credit : 0n), 0n)
const unaffectedBacking = (m: Model, price: bigint) => live(m).reduce((sum, p) => sum + (p.price < price || p.distress !== undefined ? 0n : p.k), creditedBacking(m, price))
export const eligible = (m: Model, price: bigint) => max(rawEligible(m, price), unaffectedBacking(m, price))
const afterCuts = (m: Model, price: bigint) => max(rawEligible(m, price) - reserved(m), unaffectedBacking(m, price))
export const eligibleActive = (m: Model, price: bigint) => {
	const active = live(m).reduce((sum, p) => sum + (p.price >= price ? activeCommitment(p) : 0n), 0n)
	const queuedInDistress = live(m).reduce((sum, p) => sum + (p.batch !== 0n && p.distress !== undefined ? p.k : 0n), 0n)
	const unaffected = live(m).reduce((sum, p) => sum + (p.price < price || p.batch !== 0n || p.distress !== undefined ? 0n : p.k), 0n)
	const activeCredit = max(0n, creditedBacking(m, price) - queuedInDistress)
	return min(totalCommitment(m) - reserved(m), max(unaffected + activeCredit, active - reserved(m)))
}
export const totalCommitment = (m: Model) => live(m).reduce((sum, p) => sum + p.k, 0n)
export const totalRep = (m: Model) => live(m).reduce((sum, p) => sum + p.rep, 0n)
export const priceValid = (m: Model) => m.accepted > 0n && m.now < m.validUntil
export const targetOf = (owner: ModelOwner) => (owner.target === 0n ? BPS : owner.target)
export const started = (m: Model, id: bigint) => {
	const p = findPosition(m, id)
	if (p === undefined || !inTree(p)) return 0n
	return p.distress ?? 0n
}
const requireOpen = (m: Model) => requireModel(!m.importing && m.forkTime === 0n && !m.frozen, 'Capital universe inactive')
const requireFresh = (m: Model) => requireModel(priceValid(m), 'Capital price stale')

export const integral = (m: Model, at: bigint) => {
	let eth = 0n
	for (const stream of m.streams) {
		if (at >= stream.end) eth += stream.eth * DAY
		else if (at > stream.start) eth += stream.eth * (at - stream.start)
	}
	return eth / DAY
}
const release = (m: Model, until: bigint) => {
	const before = integral(m, m.releasedThrough)
	m.releasedThrough = until
	return integral(m, until) - before
}
const creditEarnings = (m: Model, eth: bigint) => {
	if (eth === 0n) return
	const total = totalCommitment(m)
	if (total === 0n) {
		m.unassignedRawCollateral += eth
		return
	}
	requireModel(!m.importing, 'Commitment imports are open')
	m.creditEvents++
	const recipients = live(m).filter(p => p.distress === undefined)
	const share = recipients.reduce((sum, p) => sum + p.k, 0n)
	const earned = (eth * share) / total
	m.unassignedRawCollateral += eth - earned
	for (const p of recipients) {
		p.feesRawCollateral += (earned * p.k * SCALE) / share
		p.dust += DUST_PER_CREDIT
	}
}
export const checkpoint = (m: Model) => {
	if (m.importing) return
	if (m.now > m.releasedThrough) {
		creditEarnings(m, release(m, m.now))
	}
}
const settle = (m: Model, o: number) => {
	const owner = ownerOf(m, o)
	if (owner.positionId !== 0n) {
		requireModel(!m.importing, 'Commitment imports are open')
		const p = positionOf(m, owner.positionId)
		if (p.released && !p.repClaimed) {
			p.repClaimed = true
			owner.free += p.rep
			m.totalFree += p.rep
			m.retCash -= p.rep
		}
		owner.settledEth += p.feesRawCollateral
		owner.dust += p.dust
		p.feesRawCollateral = 0n
		p.dust = 0n
		if (!inTree(p)) owner.positionId = 0n
	}
}
const assign = (m: Model, p: ModelPosition) => {
	if (p.unassigned === undefined) return
	const entry = m.history[p.unassigned]
	if (entry === undefined) throw new Error('Missing allocation')
	entry.pending--
	delete p.unassigned
}
const clear = (m: Model, p: ModelPosition) => {
	if (p.credit !== undefined) {
		const entry = m.history[p.trigger ?? -1]
		if (entry === undefined) throw new Error('Missing backing observation')
		entry.credit = max(0n, entry.credit - p.credit)
		delete p.credit
	}
	delete p.share
	p.distress = undefined
	p.auctionStart = undefined
	delete p.trigger
	delete p.firstHour
	delete p.takeoverRewardStarted
	delete p.takeoverRewardPaidAttoRep
}
const reinsert = (p: ModelPosition) => {
	if (p.remaining !== 0n && p.k <= p.remaining) {
		p.remaining = 0n
		p.batch = 0n
	}
}
const indexReplace = (m: Model, id: bigint, rep: bigint, k: bigint, price: bigint) => {
	const p = findPosition(m, id)
	if (p === undefined) return fail('Unknown commitment position')
	requireModel(inTree(p), 'Position is not live')
	if (p.batch === m.currentBatch && m.currentBatch !== 0n) requireModel(k <= p.k, 'Closed reduction commitment cannot increase')
	p.rep = rep
	p.k = k
	p.price = price
	if (k === 0n) requireModel(rep === 0n, 'Uncommitted REP must leave index')
	reinsert(p)
}
const ledgerReplace = (m: Model, id: bigint, rep: bigint, k: bigint) => {
	const price = maxHealthyPrice(rep, k)
	indexReplace(m, id, rep, k, price)
	if (k === 0n || price >= m.liq) clear(m, positionOf(m, id))
}
const create = (m: Model, owner: number, batch: bigint, rep: bigint, k: bigint, price: bigint, remaining: bigint) => {
	requireModel(k !== 0n, 'Invalid commitment position')
	const id = BigInt(m.positions.length + 1)
	const order = batch === 0n ? 0n : m.positions.reduce((last, p) => max(last, p.order), 0n) + 1n
	m.positions.push({ id, owner, batch, rep, k, price, remaining, order, released: false, repClaimed: false, distress: undefined, feesRawCollateral: 0n, dust: 0n })
	return id
}
const promote = (m: Model) => {
	if (m.currentBatch !== 0n && batchMembers(m, m.currentBatch).length !== 0) return
	m.currentBatch = 0n
	if (batchMembers(m, m.nextBatch).length === 0) return
	m.currentBatch = m.nextBatch
	m.nextBatch = ++m.lastBatch
}
type Reduction = { rep: bigint; k: bigint; boundary: bigint }
type Preview = { status: 'NoRequest' | 'DemandExceedsHealthy' | 'EarlierRequests' | 'InsufficientSpare' | 'Ready' | 'Liquidating'; reduction: bigint }
const previewReduction = (m: Model, id: bigint): Preview => {
	const p = findPosition(m, id)
	if (p === undefined || !inTree(p) || p.batch === 0n) return { status: 'NoRequest', reduction: 0n }
	const reduction = p.k - p.remaining
	const healthy = eligible(m, m.cons)
	const spare = max(0n, afterCuts(m, m.cons) - m.demand)
	const ahead = live(m)
		.filter(q => q.batch !== 0n && q.order < p.order)
		.reduce((sum, q) => sum + q.k - q.remaining, 0n)
	if (p.distress !== undefined) return { status: 'Liquidating', reduction }
	if (healthy < m.demand) return { status: 'DemandExceedsHealthy', reduction }
	if (spare < ahead) return { status: 'EarlierRequests', reduction }
	if ((p.price >= m.cons && spare - ahead < reduction) || totalCommitment(m) - reserved(m) - m.demand < reduction + ahead) return { status: 'InsufficientSpare', reduction }
	return { status: 'Ready', reduction }
}
const reduceOne = (m: Model, id: bigint): Reduction => {
	const result = { rep: 0n, k: 0n, boundary: 0n }
	const preview = previewReduction(m, id)
	if (preview.status === 'NoRequest') return result
	promote(m)
	if (preview.status !== 'Ready') return result
	const p = positionOf(m, id)
	result.k = preview.reduction
	if (p.remaining === 0n) {
		result.rep = p.rep
		p.released = true
	} else {
		p.k = p.remaining
		reinsert(p)
		result.boundary = id
	}
	return result
}
// Owner operations execute reductions only on that owner’s position; the public entry point alone rejects the auction position.
export const tryExecuteReduction = (m: Model, id: bigint) => {
	const pending = findPosition(m, id)
	if (id === 0n || pending === undefined || !inTree(pending) || pending.batch === 0n || !priceValid(m) || m.frozen || m.forkTime !== 0n) return
	const result = reduceOne(m, id)
	m.retCash += result.rep
	if (result.boundary !== 0n) {
		const boundary = positionOf(m, result.boundary)
		ledgerReplace(m, boundary.id, boundary.rep, boundary.k)
	}
	return result.k !== 0n
}
// A live pledged position cannot release all its REP through a cut, even
// at zero support. A full allocation still permits a minimum-sized owner exit.
const trimAllowance = (p: ModelPosition, commitment: bigint, supported: bigint) => {
	const spare = p.share ?? 0n
	if (supported >= MINC && commitment - supported <= spare) return
	const usable = min(spare, max(0n, commitment - MINC))
	if (usable < MINC) p.share = 0n
	else if (spare !== commitment) p.share = usable
}

// Owners remove unbacked commitment at the liquidation price; a takeover removes it at the conservative price it repairs to (#1571).
export const removeUnbackedCommitment = (m: Model, id: bigint, target: bigint, ownerExit: boolean, price = m.liq) => {
	requireModel(id !== 0n && id !== m.auctionPositionId, 'Claim an individual repair auction bid')
	const p = findPosition(m, id)
	if (p === undefined || !inTree(p) || !(p.k > target)) return fail('Position is not live')
	const terms = p.trigger === undefined ? undefined : m.history[p.trigger]
	const supported = (((p.rep * BPS) / MULTIPLIER) * WAD) / (terms?.cons ?? price)
	if (supported >= p.k) {
		clear(m, p)
		return 0n
	}
	const total = totalCommitment(m)
	let spare = max(0n, total - m.demand - reserved(m))
	if (terms !== undefined) {
		spare = p.share ?? 0n
		if (ownerExit) spare = min(spare, p.k - min(p.k, MINC))
	}
	const reduction = p.k - supported
	// An owner-initiated reduction with a sub-minimum deficit queues instead of cutting a whole minimum (#1364, #1449).
	if ((ownerExit || target !== 0n) && reduction < MINC) return 0n
	let removed = min(p.k - target, min(reduction, spare))
	// A takeover removes a smaller deficit exactly, or leaves the position to a paid takeover (#2053).
	if (removed < MINC && removed !== reduction) removed = 0n
	const rest = p.k - target - removed
	if (!ownerExit && rest !== 0n && rest < MINC) {
		const shortfall = MINC - rest
		removed = removed >= MINC + shortfall ? removed - shortfall : 0n
	}
	// The removal may not release principal while any commitment remains supported.
	if (p.rep !== 0n && removed === p.k) removed = 0n
	const remaining = p.k - removed
	if (removed !== 0n) {
		assign(m, p)
		if (p.share !== undefined) {
			p.share -= removed
			trimAllowance(p, remaining, supported)
		}
		if (remaining === 0n) {
			const freed = p.rep
			indexReplace(m, id, 0n, 0n, 0n)
			if (p.owner !== ADAPTER) ownerOf(m, p.owner).free += freed
			m.totalFree += freed
		} else indexReplace(m, id, p.rep, remaining, maxHealthyPrice(p.rep, remaining))
	}
	if (remaining <= supported) {
		const next = (p.trigger ?? m.history.length) + 1
		clear(m, p)
		for (let i = next; i < m.history.length; ++i) observePosition(m, p, i)
	}
	return removed
}
const observePosition = (m: Model, p: ModelPosition, i: number) => {
	const entry = m.history[i]
	if (entry === undefined || p.distress !== undefined || p.price >= entry.liq) return
	p.trigger = i
	p.distress = entry.time
	p.auctionStart = entry.time
}
const observe = (m: Model) => {
	// Enumerate individual deficits, independently of the lazy tree.
	const group = live(m).filter(p => p.distress === undefined && p.price < m.liq)
	const k = group.reduce((sum, p) => sum + p.k, 0n)
	const rep = group.reduce((sum, p) => sum + p.rep, 0n)
	const margin = max(0n, BigInt(group.length) - 1n)
	const backing = max(0n, (rep * BPS) / MULTIPLIER - margin)
	const auctionLots = group.some(p => p.id === m.auctionPositionId) ? m.auctionPositionLots : 0n
	const extra = max(0n, auctionLots - 1n)
	const bound = min(k, k - max(0n, (backing * WAD) / m.cons - margin) + extra)
	const budget = min(bound, max(0n, totalCommitment(m) - m.demand - reserved(m)))
	const epoch = m.history.length
	// The group bound already discounts unbacked commitment. Exclude only the
	// supported portion of the shared auction, then one minimum per position.
	const virtualSupported = auctionLots * ((((m.repPerLot * BPS) / MULTIPLIER) * WAD) / m.cons)
	const credit = budget === bound && bound > 0n ? max(0n, k - bound - virtualSupported - BigInt(group.length) * MINC) : 0n
	const entry = { liq: m.liq, cons: m.cons, time: m.now, slack: budget, pending: group.length, credit }
	m.history.push(entry)
	for (const p of group) {
		observePosition(m, p, epoch)
		p.unassigned = epoch
		const lots = p.id === m.auctionPositionId ? m.auctionPositionLots : 1n
		const supported = ((((p.rep / lots) * BPS) / MULTIPLIER) * WAD) / m.cons
		if (credit > 0n && p.id !== m.auctionPositionId) p.credit = max(0n, supported - MINC)
		p.share = lots * (((p.k / lots - supported) * budget) / bound)
		entry.slack -= p.share
	}
	if (entry.slack < 0n) throw new Error('Overallocated spare')
}
const settleFreeCut = (m: Model, id: bigint) => {
	const candidate = findPosition(m, id)
	if (candidate === undefined || !inTree(candidate) || candidate.trigger === undefined) return
	const epoch = candidate.trigger
	const terms = m.history[epoch]
	if (terms === undefined) throw new Error('Missing auction terms')
	assign(m, candidate)
	const allowance = candidate.share ?? 0n
	const lots = candidate.id === m.auctionPositionId ? m.auctionPositionLots : 1n
	const supported = ((((candidate.rep / lots) * BPS) / MULTIPLIER) * WAD) / terms.cons
	const remaining = candidate.k - min(allowance, candidate.k - lots * supported)
	if (lots === 1n) trimAllowance(candidate, candidate.k, supported)
	if (allowance === 0n || remaining / lots < MINC) return
	const price = maxHealthyPrice(candidate.rep / lots, remaining / lots)
	if (price < terms.cons) return
	if (candidate.id === m.auctionPositionId) m.commitmentPerLot = remaining / lots
	indexReplace(m, candidate.id, candidate.rep, remaining, price)
	clear(m, candidate)
	for (let i = epoch + 1; i < m.history.length; ++i) observePosition(m, candidate, i)
}
/** An unclaimed winning bid of `o`; its lots stay in the auction position, outside the owner's account. */
export const virtualBid = (m: Model, o: number) => Object.values(m.bids).find(bid => m.auctionPositionId !== 0n && !bid.claimed && bid.owner === o && bid.lots !== 0n)
export const collateral = (m: Model, o: number) => {
	const owner = ownerOf(m, o)
	const p = findPosition(m, owner.positionId)
	// Unclaimed lots stay in the auction position and are not part of the owner's collateral.
	const released = p?.released && !p.repClaimed ? p.rep : 0n
	let withdrawable = owner.free + released
	const pledged = p !== undefined && inTree(p) ? p.rep : 0n
	const principal = withdrawable + pledged
	const commitment = p !== undefined && inTree(p) ? p.k : 0n
	if (commitment === 0n) return { principal, commitment, withdrawable: principal }
	if (p?.distress !== undefined || m.importing || m.frozen || owner.forkChoiceExported || m.forkTime !== 0n || !priceValid(m) || eligible(m, m.cons) < m.demand) return { principal, commitment, withdrawable }
	const withdrawalCommitment = p !== undefined && inTree(p) && p.batch !== 0n && previewReduction(m, p.id).status === 'Ready' ? commitment - p.k + p.remaining : commitment
	const required = requiredRep(withdrawalCommitment, m.cons, targetOf(owner))
	if (pledged > required) withdrawable += pledged - required
	return { principal, commitment, withdrawable }
}

// ---------------------------------------------------------------- operations

export type Bounds = { maximumOwnerPrincipal: bigint; maximumOwnerCommitment: bigint; expectedTargetHealthFactorBps: bigint; expectedAcceptedPriceEpoch: bigint; expectedSourceBatch: bigint }
export type Operation =
	| { c: 'time'; dt: bigint }
	| { c: 'priceError'; value: bigint }
	| { c: 'price'; price: bigint; until: bigint }
	| { c: 'price2'; first: bigint; second: bigint; until: bigint }
	| { c: 'demand'; value: bigint }
	| { c: 'syncDemand'; value: bigint }
	| { c: 'deposit'; o: number; amount: bigint; sponsored?: boolean }
	| { c: 'depositTarget'; o: number; amount: bigint; target: bigint }
	| { c: 'withdraw'; o: number; amount: bigint; to: number; sponsored?: boolean }
	| { c: 'target'; o: number; target: bigint; sponsored?: boolean }
	| { c: 'commit'; o: number; value: bigint; sponsored?: boolean }
	| { c: 'tryExecuteReduction'; o: number; id: bigint; sponsored?: boolean }
	| { c: 'claim'; o: number; sponsored?: boolean }
	| { c: 'takeover'; o: number; id: bigint; k: bigint; minimumTakeoverReward: bigint; maxOwn: bigint; bounds: Bounds | undefined; sponsored?: boolean }
	| { c: 'takeoverBid'; o: number; bid: bigint; k: bigint; minimumTakeoverReward: bigint; maxOwn: bigint; bounds: Bounds }
	| { c: 'fundEth'; amount: bigint }
	| { c: 'creditTimed'; amount: bigint }
	| { c: 'checkpoint'; o: number }
	| { c: 'settleFreeCut'; o: number; id: bigint }
	| { c: 'materialize'; o: number; bid: bigint }
	| { c: 'beginImport' }
	| { c: 'installRepairAuction'; lots: bigint; repPerLot: bigint; commitmentPerLot: bigint }
	| { c: 'setBid'; bid: bigint; o: number; lots: bigint }
	| { c: 'importChoice'; o: number; rep: bigint; k: bigint; batch: bigint; remaining: bigint; target: bigint }
	| { c: 'finishImport'; demand: bigint }
	| { c: 'fork'; back: bigint; freeze: boolean }
	| { c: 'export'; o: number }
	| { c: 'releaseBacking' }

export type TakeoverResult = { removalOnly: boolean; full: boolean; merged: boolean; takeoverReward: bigint; debit: bigint; sourceOwner: number; sourceBatch: bigint; receiverPrincipal: bigint; receiverCommitment: bigint }
const takeover = (m: Model, o: number, id: bigint, k: bigint, minimumTakeoverReward: bigint, maxOwn: bigint, bounds: Bounds | undefined, sponsored = false): TakeoverResult => {
	if (started(m, id) === 0n) fail('Adverse observation missing')
	const source = positionOf(m, id)
	const terms = m.history[source.trigger ?? -1]
	if (terms === undefined) throw new Error('Missing auction terms')
	requireModel(k > 0n && k <= source.k, 'Invalid takeover commitment')
	const start = source.auctionStart ?? started(m, id)
	const takeoverRewardPaidAttoRep = source.takeoverRewardStarted === start ? (source.takeoverRewardPaidAttoRep ?? 0n) : 0n
	// A removal limited by nominal spare continues into a receiver-funded repair.
	if (removeUnbackedCommitment(m, id, 0n, false, terms.cons) !== 0n && (!inTree(source) || source.price >= terms.cons)) {
		if (minimumTakeoverReward !== 0n && started(m, id) !== 0n) return takeover(m, o, id, min(k, source.k), minimumTakeoverReward, maxOwn, bounds, sponsored)
		requireModel(minimumTakeoverReward === 0n, 'Takeover reward below minimum')
		return { removalOnly: true, full: false, merged: false, takeoverReward: 0n, debit: 0n, sourceOwner: source.owner, sourceBatch: source.batch, receiverPrincipal: 0n, receiverCommitment: 0n }
	}
	requireModel(source.owner !== o, 'Cannot take over own position')
	requireModel(start !== 0n, 'Adverse observation missing')
	requireModel(k > 0n, 'Invalid takeover commitment')
	const elapsed = max(0n, m.now - start)
	const pledge = source.rep + takeoverRewardPaidAttoRep
	const firstHour = source.firstHour ?? min(pledge, requiredRep(source.k, terms.cons, BPS) - source.rep)
	const vestedTakeoverReward = (firstHour * min(elapsed, HOUR)) / HOUR + ((pledge - firstHour) * min(max(0n, elapsed - HOUR), HOUR)) / HOUR
	const unpaidTakeoverReward = max(0n, vestedTakeoverReward - takeoverRewardPaidAttoRep)
	const supported = ((((source.rep - unpaidTakeoverReward) * BPS) / MULTIPLIER) * WAD) / terms.cons
	let fullK = source.k - min(source.k, supported)
	if (source.k - fullK < MINC) fullK = source.k
	requireModel(fullK !== 0n, 'Position does not need takeover')
	k = min(k, fullK)
	if (source.k - k !== 0n && source.k - k < MINC) k = source.k - min(source.k, MINC)
	requireModel(k !== 0n, 'Takeover commitment below minimum')
	const takeoverReward = (unpaidTakeoverReward * k) / fullK
	const debit = k === source.k ? source.rep : takeoverReward
	requireModel(takeoverReward >= minimumTakeoverReward, 'Takeover reward below minimum')
	settle(m, o)
	const receiver = ownerOf(m, o)
	const sourceBatch = source.batch
	if (bounds !== undefined) {
		// A report-sponsored takeover may leave the epoch open: it runs inside the report it funds.
		requireModel(m.epoch === bounds.expectedAcceptedPriceEpoch || (bounds.expectedAcceptedPriceEpoch === 0n && sponsored), 'Takeover price epoch changed')
		requireModel(targetOf(receiver) === bounds.expectedTargetHealthFactorBps, 'Takeover owner target changed')
		requireModel(sourceBatch === bounds.expectedSourceBatch, 'Takeover source batch changed')
	}
	const existing = findPosition(m, receiver.positionId)
	requireModel(existing?.distress === undefined, 'Liquidation active')
	const existingRep = existing === undefined ? 0n : existing.rep
	const existingK = existing === undefined ? 0n : existing.k
	if (existing !== undefined) requireModel(existing.batch === 0n || existing.batch === sourceBatch, 'Receiver reduction differs')
	const free = receiver.free
	requireModel(free <= maxOwn, 'Receiver consent exceeded')
	requireModel(existingRep + takeoverReward + free >= requiredRep(existingK + k, m.cons, targetOf(receiver)), 'Receiver collateral insufficient')
	requireModel(existingK + k >= MINC, 'Receiver commitment below minimum')
	const remainingK = source.k - k
	const remainingRep = source.rep - debit
	const received = takeoverReward + free
	if (bounds !== undefined) {
		requireModel(existingRep + received <= bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit')
		requireModel(existingK + k <= bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit')
	}
	assign(m, source)
	delete source.share
	source.firstHour = firstHour
	source.takeoverRewardStarted = start
	source.takeoverRewardPaidAttoRep = takeoverRewardPaidAttoRep + takeoverReward
	source.rep = remainingRep
	source.k = remainingK
	source.price = maxHealthyPrice(remainingRep, remainingK)
	let transferred = 0n
	if (source.remaining > source.k) {
		transferred = source.remaining - source.k
		source.remaining = source.k
	}
	// A receiver never inherits a residual target below the economic minimum (#1563).
	const receiverRemaining = transferred < MINC ? 0n : transferred
	reinsert(source)
	let receiverId = receiver.positionId
	if (existing === undefined) {
		receiverId = create(m, o, sourceBatch, debit, k, maxHealthyPrice(received, k), receiverRemaining)
		receiver.positionId = receiverId
	} else {
		existing.rep += debit
		existing.k += k
		if (existing.batch !== 0n) {
			if (existing.remaining + transferred >= MINC) existing.remaining += transferred
			existing.order = m.positions.reduce((last, q) => max(last, q.order), 0n) + 1n
		}
		reinsert(existing)
	}
	ledgerReplace(m, receiverId, existingRep + received, existingK + k)
	if (remainingK === 0n || source.price >= terms.cons) {
		clear(m, source)
		if (remainingK > 0n && source.price < m.liq) {
			source.trigger = m.history.length - 1
			source.distress = m.now
			source.auctionStart = m.now
			source.takeoverRewardStarted = m.now
		}
	}
	receiver.free -= free
	m.totalFree -= free
	if (source.owner !== ADAPTER) ownerOf(m, source.owner).free += debit - takeoverReward
	m.totalFree += debit - takeoverReward
	return { removalOnly: false, full: remainingK === 0n, merged: existing !== undefined, takeoverReward, debit, sourceOwner: source.owner, sourceBatch, receiverPrincipal: existingRep + received, receiverCommitment: existingK + k }
}
/** Anyone claims one bid: its winning lots join the bidder's account; a bid that won nothing only stops counting. */
const materialize = (m: Model, bidId: bigint) => {
	requireModel(!m.importing, 'Auction capital unavailable')
	const bid = m.bids[bidId.toString()]
	// The adapter reports no bidder for an unknown bid, including bid zero.
	if (bid === undefined) return fail('Auction bid missing')
	const owner = ownerOf(m, bid.owner)
	if (bid.claimed) {
		if (!bid.isolated) return owner.positionId
		settle(m, bid.owner)
		const rest = positionOf(m, bid.positionId)
		if (m.forkTime === 0n && started(m, rest.id) !== 0n) return rest.id
		owner.settledEth += rest.feesRawCollateral
		owner.dust += rest.dust
		rest.feesRawCollateral = 0n
		rest.dust = 0n
		owner.unclaimed -= 1n
		bid.isolated = false
		if (!inTree(rest)) return owner.positionId
		const existing = findPosition(m, owner.positionId)
		if (existing === undefined) owner.positionId = rest.id
		else {
			requireModel(m.forkTime !== 0n || existing.distress === undefined, 'Liquidation active')
			existing.rep += rest.rep
			existing.k += rest.k
			if (existing.batch !== 0n) existing.remaining += rest.k
			existing.price = maxHealthyPrice(existing.rep, existing.k)
			clear(m, existing)
			rest.rep = 0n
			rest.k = 0n
		}
		if (owner.free !== 0n && m.forkTime === 0n) {
			const position = positionOf(m, owner.positionId)
			ledgerReplace(m, position.id, position.rep + owner.free, position.k)
			m.totalFree -= owner.free
			owner.free = 0n
		}
		return owner.positionId
	}
	bid.claimed = true
	owner.unclaimed -= 1n
	if (bid.lots === 0n) return owner.positionId
	// Filled bids exist only after the auction position is installed.
	if (m.auctionPositionId === 0n) throw new Error('MODEL: filled auction bid without an installed auction position')
	settle(m, bid.owner)
	requireModel(!owner.forkChoiceExported, 'Auction bidder already exported')
	const source = positionOf(m, m.auctionPositionId)
	// A new accrual spreads over the remaining lots in the scaled per-lot accumulator.
	if (source.feesRawCollateral !== 0n) {
		const scaled = source.feesRawCollateral * FEES_PER_LOT_SCALE + m.auctionPositionFeesPerLotRemainder
		m.auctionPositionFeesPerLot += scaled / m.auctionPositionLots
		m.auctionPositionFeesPerLotRemainder = scaled % m.auctionPositionLots
		m.auctionPositionUnallocatedEth += source.feesRawCollateral
	}
	m.auctionPositionUnallocatedDust += source.dust
	source.feesRawCollateral = 0n
	source.dust = 0n
	// Every lot has been in the auction position since installation, so it owns the whole accumulator.
	const ownedEth = (bid.lots * m.auctionPositionFeesPerLot) / FEES_PER_LOT_SCALE
	m.auctionPositionUnallocatedEth -= ownedEth
	const principal = bid.lots * m.repPerLot
	const k = bid.lots * m.commitmentPerLot
	requireModel(inTree(source) && source.batch === 0n, 'Auction position is not active')
	requireModel(k <= source.k && (source.rep * k) / source.k === principal && (source.rep * k) % source.k === 0n, 'Auction split must be proportional')
	assign(m, source)
	const share = ((source.share ?? 0n) * k) / source.k
	if (source.share !== undefined) source.share -= share
	source.rep -= principal
	source.k -= k
	reinsert(source)
	m.auctionPositionLots -= bid.lots
	const existing = findPosition(m, owner.positionId)
	let id: bigint
	const separate = existing !== undefined && source.distress !== undefined && m.forkTime === 0n
	if (existing === undefined || separate) {
		id = create(m, bid.owner, 0n, principal, k, source.price, 0n)
		positionOf(m, id).share = share
		positionOf(m, id).distress = source.distress
		positionOf(m, id).auctionStart = source.auctionStart
		if (source.trigger !== undefined) positionOf(m, id).trigger = source.trigger
		if (separate) {
			bid.isolated = true
			owner.unclaimed += 1n
		} else owner.positionId = id
	} else {
		requireModel(m.forkTime !== 0n || existing.distress === undefined, 'Liquidation active')
		id = existing.id
		existing.rep += principal
		existing.k += k
		existing.price = maxHealthyPrice(existing.rep, existing.k)
		if (existing.batch !== 0n) existing.remaining += k
		clear(m, existing)
	}
	bid.positionId = id
	owner.settledEth += ownedEth
	// Before a fork, free REP backs the claimed lots only outside liquidation.
	if (owner.free !== 0n && m.forkTime === 0n) {
		const { rep, k } = positionOf(m, id)
		const backing = rep + owner.free
		if (started(m, id) === 0n) {
			m.totalFree -= owner.free
			owner.free = 0n
			ledgerReplace(m, id, backing, k)
		}
	}
	// The adapter mock floors each bidder's share of the auction position's own tree-rounded fees.
	owner.dust += m.auctionPositionUnallocatedDust + 2n
	return id
}

/** Apply one operation at `m.now`, the timestamp of the block that mines it. */
export const applyModel = (m: Model, op: Operation): TakeoverResult | undefined => {
	switch (op.c) {
		case 'time':
			return undefined
		case 'priceError':
			m.priceError = op.value
			return undefined
		case 'price':
		case 'price2': {
			if (op.c === 'price2') checkpoint(m)
			for (const price of op.c === 'price' ? [op.price] : [op.first, op.second]) {
				m.harnessEpoch++
				requireModel(m.forkTime === 0n, 'Fork price already frozen')
				requireModel(price > 0n && op.until > m.now, 'Invalid capital price')
				checkpoint(m)
				requireModel(m.priceError < PPM, 'Invalid oracle uncertainty')
				m.epoch = m.harnessEpoch
				m.accepted = price
				m.cons = ceilDiv(price * PPM, PPM - m.priceError)
				m.liq = (price * PPM) / (PPM + m.priceError)
				requireModel(m.liq !== 0n, 'Liquidation price rounds to zero')
				m.validUntil = op.until
				if (!m.importing) observe(m)
			}
			return undefined
		}
		case 'demand':
			requireOpen(m)
			checkpoint(m)
			if (op.value > m.demand) {
				tryExecuteReduction(m, 0n)
				requireModel(m.accepted !== 0n && op.value <= eligibleActive(m, m.cons), 'Healthy commitment insufficient')
			}
			m.demand = op.value
			return undefined
		case 'syncDemand':
			requireModel(op.value <= m.demand, 'Cannot increase demand during release')
			m.demand = op.value
			return undefined
		case 'deposit':
		case 'depositTarget': {
			requireOpen(m)
			requireModel(op.amount > 0n, 'Invalid capital deposit')
			checkpoint(m)
			settle(m, op.o)
			const owner = ownerOf(m, op.o)
			if (owner.positionId === 0n) {
				owner.free += op.amount
				m.totalFree += op.amount
			} else {
				const p = positionOf(m, owner.positionId)
				if (p.distress !== undefined) {
					const floor = max(m.cons, m.history[p.trigger ?? -1]?.cons ?? 0n)
					requireModel(priceValid(m) && p.rep + op.amount >= requiredRep(p.k, floor, BPS), 'Liquidation active')
					assign(m, p)
					clear(m, p)
				}
				ledgerReplace(m, p.id, p.rep + op.amount, p.k)
			}
			requireModel(owner.walletRep >= op.amount, 'TOKEN')
			owner.walletRep -= op.amount
			tryExecuteReduction(m, 0n)
			if (op.c === 'deposit') return undefined
			return applyModel(m, { c: 'target', o: op.o, target: op.target })
		}
		case 'target': {
			requireOpen(m)
			requireModel(op.target >= BPS, 'Health below protocol floor')
			checkpoint(m)
			settle(m, op.o)
			const owner = ownerOf(m, op.o)
			if (owner.positionId !== 0n && op.target > targetOf(owner)) {
				requireFresh(m)
				const p = positionOf(m, owner.positionId)
				requireModel(p.rep >= requiredRep(p.k, m.cons, op.target), 'Chosen health target unmet')
			}
			owner.target = op.target
			return undefined
		}
		case 'withdraw': {
			checkpoint(m)
			tryExecuteReduction(m, ownerOf(m, op.o).positionId)
			requireModel(op.amount > 0n, 'Invalid capital withdrawal')
			settle(m, op.o)
			const owner = ownerOf(m, op.o)
			const free = min(op.amount, owner.free)
			owner.free -= free
			m.totalFree -= free
			const pledged = op.amount - free
			if (pledged !== 0n) {
				requireModel(owner.positionId !== 0n, 'Insufficient owner principal')
				requireOpen(m)
				requireFresh(m)
				requireModel(eligible(m, m.cons) >= m.demand, 'Security pool backing insufficient')
				const p = positionOf(m, owner.positionId)
				requireModel(pledged <= p.rep && p.rep - pledged >= requiredRep(p.k, m.cons, targetOf(owner)), 'Owner collateral too low')
				requireModel(p.distress === undefined, 'Liquidation active')
				const price = maxHealthyPrice(p.rep - pledged, p.k)
				indexReplace(m, p.id, p.rep - pledged, p.k, price)
				if (price >= m.liq) clear(m, p)
			}
			ownerOf(m, op.to).walletRep += op.amount
			return undefined
		}
		case 'commit': {
			requireOpen(m)
			checkpoint(m)
			tryExecuteReduction(m, 0n)
			settle(m, op.o)
			const owner = ownerOf(m, op.o)
			const p = findPosition(m, owner.positionId)
			const pending = p !== undefined && p.batch !== 0n
			requireModel(!pending || op.value === p.remaining, 'Reduction pending')
			const current = p === undefined ? 0n : p.k
			if (op.value >= current) {
				requireModel(p?.distress === undefined, 'Liquidation active')
				requireFresh(m)
				requireModel(op.value >= MINC, 'Commitment below minimum')
				const rep = owner.free + (p === undefined ? 0n : p.rep)
				requireModel(rep >= requiredRep(op.value, m.cons, targetOf(owner)), 'Chosen health target unmet')
				m.totalFree -= owner.free
				owner.free = 0n
				const price = maxHealthyPrice(rep, op.value)
				if (p === undefined) owner.positionId = create(m, op.o, 0n, rep, op.value, price, 0n)
				else {
					indexReplace(m, p.id, rep, op.value, price)
					if (price >= m.liq) clear(m, p)
				}
				return undefined
			}
			if (p === undefined) throw new Error('Model reduction without a position')
			requireModel(op.value === 0n || op.value >= MINC, 'Commitment below minimum')
			let left = current
			if (priceValid(m)) left -= removeUnbackedCommitment(m, p.id, op.value, op.value === 0n)
			if (left > op.value && !pending) {
				requireModel(p.batch === 0n && p.k !== 0n, 'Position is not active')
				requireModel(op.value === 0n || (op.value >= MINC && p.k - op.value >= MINC), 'Reduction below economic minimum')
				p.batch = m.nextBatch
				p.order = m.positions.reduce((last, q) => max(last, q.order), 0n) + 1n
				p.remaining = op.value
			}
			tryExecuteReduction(m, p.id)
			return undefined
		}
		case 'tryExecuteReduction':
			requireOpen(m)
			checkpoint(m)
			requireModel(op.id === 0n || op.id !== m.auctionPositionId, 'Claim an individual repair auction bid')
			tryExecuteReduction(m, op.id)
			return undefined
		case 'settleFreeCut':
			requireOpen(m)
			checkpoint(m)
			settleFreeCut(m, op.id)
			return undefined
		case 'claim':
			checkpoint(m)
			settle(m, op.o)
			return undefined
		case 'takeover':
			requireOpen(m)
			checkpoint(m)
			tryExecuteReduction(m, 0n)
			return takeover(m, op.o, op.id, op.k, op.minimumTakeoverReward, op.maxOwn, op.bounds, op.sponsored === true)
		case 'takeoverBid': {
			requireOpen(m)
			checkpoint(m)
			const id = materialize(m, op.bid)
			tryExecuteReduction(m, 0n)
			return takeover(m, op.o, id, op.k, op.minimumTakeoverReward, op.maxOwn, op.bounds)
		}
		case 'fundEth': {
			requireModel(!m.importing, 'Capital imports are not complete')
			checkpoint(m)
			requireModel(op.amount !== 0n, 'Empty fee stream')
			m.streams.push({ start: m.now, end: m.now + DAY, eth: op.amount })
			m.fundedEth += op.amount
			return undefined
		}
		case 'creditTimed':
			m.fundedEth += op.amount
			creditEarnings(m, op.amount)
			return undefined
		case 'checkpoint':
			checkpoint(m)
			return undefined
		case 'materialize':
			checkpoint(m)
			materialize(m, op.bid)
			return undefined
		case 'beginImport':
			requireModel(!m.everImported && m.positions.length === 0, 'Commitment imports already initialized')
			m.importing = true
			m.everImported = true
			m.currentBatch = 1n
			m.nextBatch = 2n
			m.lastBatch = 2n
			return undefined
		case 'installRepairAuction': {
			requireModel(m.importing && m.auctionPositionId === 0n, 'Auction position installation unavailable')
			requireModel(op.lots !== 0n && op.repPerLot !== 0n && op.commitmentPerLot >= MINC, 'Invalid auction position')
			requireModel((op.repPerLot * BPS) % MULTIPLIER === 0n, 'Auction collateral ratio rounds per vault')
			m.mintedToLedger += op.lots * op.repPerLot
			m.auctionPositionId = create(m, ADAPTER, 0n, op.lots * op.repPerLot, op.lots * op.commitmentPerLot, maxHealthyPrice(op.repPerLot, op.commitmentPerLot), 0n)
			m.auctionPositionLots = op.lots
			m.repPerLot = op.repPerLot
			m.commitmentPerLot = op.commitmentPerLot
			return undefined
		}
		case 'setBid':
			requireModel(m.bids[op.bid.toString()] === undefined, 'Duplicate test bid')
			m.bids[op.bid.toString()] = { owner: op.o, lots: op.lots, positionId: 0n, claimed: false }
			ownerOf(m, op.o).unclaimed += 1n
			return undefined
		case 'importChoice': {
			requireModel(m.importing && op.target >= BPS, 'Fork import unavailable')
			const owner = ownerOf(m, op.o)
			requireModel(owner.positionId === 0n && owner.free === 0n, 'Owner already imported')
			owner.target = op.target
			requireModel(op.k !== 0n && op.rep !== 0n, 'Empty fork choice')
			requireModel(op.batch === 0n || op.batch === m.currentBatch || op.batch === m.nextBatch, 'Unknown imported batch')
			requireModel(op.remaining < op.k && (op.batch !== 0n || op.remaining === 0n), 'Invalid imported reduction target')
			owner.positionId = create(m, op.o, op.batch, op.rep, op.k, maxHealthyPrice(op.rep, op.k), op.remaining)
			m.mintedToLedger += op.rep
			return undefined
		}
		case 'finishImport':
			requireModel(m.importing, 'Commitment imports are sealed')
			m.importing = false
			m.demand = op.demand
			if (!priceValid(m)) return undefined
			if (m.forkTime === 0n) checkpoint(m)
			observe(m)
			return undefined
		case 'fork':
			// The mock sets the native fork time; the ledger freezes in the same or a later transaction.
			if (m.forkTime === 0n) m.forkTime = m.now - op.back
			if (!op.freeze || m.frozen) return undefined
			checkpoint(m)
			m.frozenBacking = totalRep(m)
			m.frozen = true
			return undefined
		case 'export': {
			const owner = ownerOf(m, op.o)
			requireModel(m.frozen && !owner.forkChoiceExported, 'Fork choice unavailable')
			requireModel(owner.unclaimed === 0n, 'Claim repair auction bids before choosing')
			settle(m, op.o)
			owner.forkChoiceExported = true
			return undefined
		}
		case 'releaseBacking':
			requireModel(m.frozen, 'Fork backing release unavailable')
			// The ledger releases on every call; the fork coordinator's `migrationPrepared` calls it once.
			if (m.backingReleased) throw new Error('MODEL: frozen backing released twice')
			m.backingReleased = true
			return undefined
		default:
			throw new Error('Unknown operation')
	}
}
