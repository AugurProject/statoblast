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
/** Price after REP loses the 20% safety buffer. */
export const bufferedPrice = (price: bigint) => ceilDiv(price * BPS, 8_000n)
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
	triggerPrice?: bigint
	takeoverRewardPaidAttoRep?: bigint
	repairDepositsAttoRep?: bigint
	feesRawCollateral: bigint
	dust: bigint
}
type ModelBid = { owner: number; lots: bigint; positionId: bigint; claimed: boolean; isolated?: boolean }
export type Model = {
	now: bigint
	accepted: bigint
	cons: bigint
	observations: { time: bigint; price: bigint }[]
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
	observations: [],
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
// Scan all positions independently of the shape, splits, and updates of the price index.
const units = (p: ModelPosition) => (p.rep * BPS) / MULTIPLIER
const lotsOf = (m: Model, p: ModelPosition) => (p.id === m.auctionPositionId && !m.importing ? m.auctionPositionLots : 1n)
const support = (m: Model, p: ModelPosition, price = m.cons) => {
	const lots = lotsOf(m, p)
	return lots * (((units(p) / lots) * WAD) / price)
}
const batches = (m: Model) => (m.currentBatch === 0n ? [0n, m.nextBatch] : [0n, m.currentBatch, m.nextBatch])
const capacity = (m: Model, members: ModelPosition[], price: bigint) => {
	let covered = 0n
	let partial = 0n
	let partialCommitment = 0n
	let count = 0n
	for (const p of members) {
		if (p.price >= price) covered += p.k
		else {
			partial += units(p)
			partialCommitment += p.k
			count += lotsOf(m, p)
		}
	}
	// Converting the pooled REP units once can add less than one raw unit per rounding.
	return covered + (count === 0n ? 0n : min(partialCommitment, max(0n, (partial * WAD) / price - (count - 1n))))
}
export const eligible = (m: Model, price: bigint) => capacity(m, live(m), price)
export const eligibleActive = (m: Model, price: bigint) => {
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
			activeUnits += units(p)
			activeMembers += lotsOf(m, p)
		}
	}
	// Keep any negative rounding balance until after adding retained targets.
	if (activeMembers !== 0n) retained += (activeUnits * WAD) / price - (activeMembers - 1n)
	return max(0n, max(retained, eligible(m, price) - requested))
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
	let share = batches(m).reduce((sum, batch) => sum + capacity(m, batchMembers(m, batch), m.cons), 0n)
	const backing = eligible(m, m.cons)
	let earned = backing === 0n ? 0n : (eth * backing) / max(backing, m.demand)
	m.unassignedRawCollateral += eth - earned
	for (const batch of batches(m)) {
		const weight = capacity(m, batchMembers(m, batch), m.cons)
		if (weight === 0n) continue
		const fees = (earned * weight) / share
		earned -= fees
		share -= weight
		const members = batchMembers(m, batch)
		const covered = members.filter(p => p.price >= m.cons).reduce((sum, p) => sum + p.k, 0n)
		const partial = members.filter(p => p.price < m.cons).reduce((sum, p) => sum + units(p), 0n)
		const partialFees = (fees * (weight - covered)) / weight
		for (const p of members) {
			if (p.price >= m.cons) p.feesRawCollateral += ((fees - partialFees) * p.k * SCALE) / covered
			else if (partial > 0n) p.feesRawCollateral += (partialFees * units(p) * SCALE) / partial
			p.dust += DUST_PER_CREDIT
		}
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
const clear = (p: ModelPosition) => {
	p.distress = undefined
	delete p.triggerPrice
	delete p.takeoverRewardPaidAttoRep
	delete p.repairDepositsAttoRep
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
	if (k === 0n || price >= m.liq) clear(positionOf(m, id))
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
	const buffered = bufferedPrice(m.cons)
	const healthy = eligible(m, buffered)
	const spare = max(0n, healthy - m.demand)
	const ahead = live(m)
		.filter(q => q.batch !== 0n && q.order < p.order)
		.reduce((sum, q) => sum + q.k - q.remaining, 0n)
	const backed = p.price >= m.cons ? p.k : support(m, p)
	const smallExit = p.remaining === 0n && backed < MINC && healthy >= m.demand
	if (p.distress !== undefined && !smallExit) return { status: 'Liquidating', reduction }
	if (healthy < m.demand) return { status: 'DemandExceedsHealthy', reduction }
	if (spare < ahead) return { status: 'EarlierRequests', reduction }
	const loss = max(0n, (p.price >= buffered ? p.k : support(m, p, buffered)) - p.remaining)
	if (spare - ahead < loss || totalCommitment(m) - m.demand - ahead < reduction) return { status: 'InsufficientSpare', reduction }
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
// Live nominal spare is shared in proportion to the current shortfalls.
// Auction lots divide independently so a claim cannot spend another lot's share.
export const allowance = (m: Model, p: ModelPosition) => {
	if (!inTree(p) || p.distress === undefined) return 0n
	const total = totalCommitment(m)
	const deficit = total - eligible(m, m.cons)
	if (deficit === 0n) return 0n
	const available = min(deficit, max(0n, total - m.demand))
	const lots = lotsOf(m, p)
	const perLot = max(0n, p.k - support(m, p)) / lots
	return lots * ((perLot * available) / deficit)
}

// Only a takeover may consume shared spare while total backing is short.
export const quoteRemoval = (m: Model, p: ModelPosition, target: bigint, ownerExit: boolean) => {
	requireModel(p.id !== m.auctionPositionId, 'Claim an individual repair auction bid')
	requireModel(inTree(p) && p.k > target, 'Position is not live')
	const supported = (units(p) * WAD) / (p.distress === undefined ? m.liq : m.cons)
	if (supported >= p.k) return 0n
	if ((ownerExit || target !== 0n) && eligible(m, m.cons) < m.demand) return 0n
	let spare = max(0n, totalCommitment(m) - m.demand)
	if (p.distress !== undefined) {
		spare = min(spare, allowance(m, p))
		if (ownerExit) spare = min(spare, p.k - min(p.k, MINC))
	}
	const reduction = p.k - supported
	// An owner-initiated reduction with a sub-minimum deficit queues instead of cutting a whole minimum (#1364, #1449).
	if ((ownerExit || target !== 0n) && reduction < MINC) return 0n
	let removed = min(p.k - target, min(reduction, spare))
	// A complete takeover may consume even a subminimum share of spare.
	if (!ownerExit && target === 0n) return min(removed, max(0n, p.k - MINC))
	if (removed < MINC && removed !== reduction) removed = 0n
	const rest = p.k - target - removed
	if (!ownerExit && rest !== 0n && rest < MINC) {
		const shortfall = MINC - rest
		removed = removed >= MINC + shortfall ? removed - shortfall : 0n
	}
	// The removal may not release principal while any commitment remains supported.
	if (p.rep !== 0n && removed === p.k) removed = 0n
	return removed
}
const applyRemoval = (m: Model, p: ModelPosition, removed: bigint) => {
	if (removed === 0n) return
	const remaining = p.k - removed
	if (remaining === 0n) {
		const freed = p.rep
		indexReplace(m, p.id, 0n, 0n, 0n)
		if (p.owner !== ADAPTER) ownerOf(m, p.owner).free += freed
		m.totalFree += freed
	} else indexReplace(m, p.id, p.rep, remaining, maxHealthyPrice(p.rep, remaining))
	if (remaining === 0n || p.price >= m.cons) clear(p)
}
const observe = (m: Model, wasCovered = false) => {
	m.observations.push({ time: m.now, price: m.cons })
	const backed = eligible(m, m.cons)
	const newShortage = wasCovered && backed < m.demand
	for (const p of live(m)) {
		if (p.price >= m.cons) clear(p)
		else if (p.price < m.liq && p.distress === undefined) {
			p.distress = m.now
			p.triggerPrice = m.liq
		} else if (p.distress !== undefined && newShortage) {
			// A covered interval cannot vest rewards for a subsequent pool shortfall, and the
			// restarted clock owes nothing for payments made on the old one.
			p.distress = m.now
			delete p.takeoverRewardPaidAttoRep
			delete p.repairDepositsAttoRep
		}
	}
}
/** Owners decide on their own cut. Anyone may cut a queued position at a fresh price, because it holds back later exits. */
export const mayCut = (m: Model, o: number, p: ModelPosition | undefined) => p !== undefined && (p.owner === o || (p.batch !== 0n && priceValid(m)))
const settleFreeCut = (m: Model, o: number, id: bigint) => {
	const candidate = findPosition(m, id)
	requireModel(mayCut(m, o, candidate), 'Only the owner can cut commitment')
	if (candidate === undefined || !inTree(candidate) || candidate.distress === undefined) return
	const supported = support(m, candidate)
	if (allowance(m, candidate) < candidate.k - supported) return
	// Below the minimum only a queued target can apply, and the rest stays in liquidation.
	const remaining = supported < MINC ? candidate.remaining : supported
	if (remaining < supported || remaining === 0n) return
	indexReplace(m, candidate.id, candidate.rep, remaining, maxHealthyPrice(candidate.rep, remaining))
	if (remaining === supported) clear(candidate)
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
	if (p === undefined || commitment === 0n) return { principal, commitment, withdrawable: principal }
	if (m.importing || m.frozen || owner.forkChoiceExported || m.forkTime !== 0n || !priceValid(m) || eligible(m, m.cons) < m.demand) return { principal, commitment, withdrawable }
	const withdrawalCommitment = p.batch !== 0n && previewReduction(m, p.id).status === 'Ready' ? commitment - p.k + p.remaining : commitment
	if (p.distress !== undefined && withdrawalCommitment !== 0n) return { principal, commitment, withdrawable }
	const buffered = bufferedPrice(m.cons)
	const capacity = eligibleActive(m, buffered)
	let retained = withdrawalCommitment
	if ((p.batch === 0n || withdrawalCommitment !== commitment) && (capacity > m.demand || m.demand === 0n)) {
		const backed = min(withdrawalCommitment, (units(p) * WAD) / buffered)
		// The view keeps two raw units for the pool's rounding.
		retained = max(0n, backed - max(0n, capacity - m.demand - 2n))
	}
	const required = max(requiredRep(withdrawalCommitment, m.cons, targetOf(owner)), requiredRep(retained, buffered, BPS))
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
	/** Demand sold before a price fall used up part of the safety buffer. */
	| { c: 'seedDemand'; value: bigint }
	| { c: 'holdingFees'; value: bigint; earned: bigint }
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

export type TakeoverResult = { cut: bigint; merged: boolean; takeoverReward: bigint; debit: bigint; sourceOwner: number; sourceBatch: bigint; receiverPrincipal: bigint; receiverCommitment: bigint }
const takeover = (m: Model, o: number, id: bigint, k: bigint, minimumTakeoverReward: bigint, maxOwn: bigint, bounds: Bounds | undefined, sponsored = false): TakeoverResult => {
	if (started(m, id) === 0n) fail('Adverse observation missing')
	const source = positionOf(m, id)
	requireModel(k > 0n && k <= source.k, 'Invalid takeover commitment')
	requireModel(id !== m.auctionPositionId, 'Claim an individual repair auction bid')
	// A covered pool cuts through settleFreeCut and never pays a new underwriter.
	if (allowance(m, source) >= source.k - support(m, source)) fail('Backing already covers demand')
	const start = started(m, id)
	const takeoverRewardPaidAttoRep = source.takeoverRewardPaidAttoRep ?? 0n
	// A removal limited by nominal spare continues into a receiver-funded repair.
	const removed = quoteRemoval(m, source, 0n, false)
	const quoted = source.k - removed
	requireModel(source.owner !== o, 'Cannot take over own position')
	requireModel(start !== 0n, 'Adverse observation missing')
	requireModel(k > 0n, 'Invalid takeover commitment')
	const elapsed = max(0n, m.now - start)
	// REP added during liquidation lowers the gap but never raises the pledge at risk.
	const pledge = source.rep + takeoverRewardPaidAttoRep - (source.repairDepositsAttoRep ?? 0n)
	// A minimum-sized residual can enlarge the transfer but cannot enlarge the reward.
	const shortfall = min(source.rep, requiredRep(source.k - allowance(m, source), m.cons, BPS) - source.rep)
	const [weight, scale] = [min(elapsed, 2n * HOUR), 2n * HOUR]
	const vestedPledge = (pledge * weight) / scale
	// The outstanding gap is already net of the work done by previous fills.
	const unpaidTakeoverReward = min((2n * shortfall * weight) / scale, max(0n, vestedPledge - takeoverRewardPaidAttoRep))
	const supported = ((((source.rep - unpaidTakeoverReward) * BPS) / MULTIPLIER) * WAD) / m.cons
	let fullK = quoted - min(quoted, supported)
	if (quoted - fullK < MINC) fullK = quoted
	requireModel(fullK !== 0n, 'Position does not need takeover')
	k = min(k, fullK)
	if (quoted - k !== 0n && quoted - k < MINC) k = quoted - min(quoted, MINC)
	requireModel(k !== 0n, 'Takeover commitment below minimum')
	const takeoverReward = (unpaidTakeoverReward * k) / fullK
	// Spare is consumed at the same fraction as the reward, rounded down.
	const cut = (removed * k) / fullK
	applyRemoval(m, source, cut)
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
	const free = receiver.free < maxOwn ? receiver.free : maxOwn
	requireModel(existingRep + takeoverReward + free >= requiredRep(existingK + k, m.cons, targetOf(receiver)), 'Receiver collateral insufficient')
	requireModel(existingK + k >= MINC, 'Receiver commitment below minimum')
	const remainingK = source.k - k
	const remainingRep = source.rep - debit
	const received = takeoverReward + free
	if (bounds !== undefined) {
		requireModel(existingRep + received <= bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit')
		requireModel(existingK + k <= bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit')
	}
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
	if (remainingK === 0n || source.price >= m.cons) clear(source)
	receiver.free -= free
	m.totalFree -= free
	if (source.owner !== ADAPTER) ownerOf(m, source.owner).free += debit - takeoverReward
	m.totalFree += debit - takeoverReward
	return { cut, merged: existing !== undefined, takeoverReward, debit, sourceOwner: source.owner, sourceBatch, receiverPrincipal: existingRep + received, receiverCommitment: existingK + k }
}
/** A random claim, mostly by the bid's own bidder: a stranger's claim of lots outside liquidation is refused, which some draws still cover. */
export const claimOperation = (m: Model, drawn: number, bid: bigint): Operation => ({ c: 'materialize', o: drawn % 4 === 0 ? drawn : (m.bids[bid.toString()]?.owner ?? drawn), bid })
/** The bidder claims one bid: its winning lots join the bidder's account; a bid that won nothing only stops counting. Others may claim only a losing bid or lots in liquidation. */
const materialize = (m: Model, bidId: bigint, caller: number) => {
	requireModel(!m.importing, 'Auction capital unavailable')
	const bid = m.bids[bidId.toString()]
	// The adapter reports no bidder for an unknown bid, including bid zero.
	if (bid === undefined) return fail('Auction bid missing')
	const owner = ownerOf(m, bid.owner)
	// Before a fork, lots wait in their own position while the owner's position is liquidating (#2087).
	const ownerLiquidating = () => m.forkTime === 0n && started(m, owner.positionId) !== 0n
	if (bid.claimed) {
		if (!bid.isolated) return owner.positionId
		// Joining the owner's position can pledge all its free REP, so only the bidder claims healthy lots (#2162).
		requireModel(caller === bid.owner || started(m, bid.positionId) !== 0n, 'Only the bidder can claim lots outside liquidation')
		settle(m, bid.owner)
		const rest = positionOf(m, bid.positionId)
		if (ownerLiquidating()) return rest.id
		const existing = findPosition(m, owner.positionId)
		if (m.forkTime === 0n && started(m, rest.id) !== 0n) {
			// A repeat claim can use the bidder's existing surplus only with direct consent.
			if (caller !== bid.owner) return rest.id
			if (existing !== undefined) {
				if (!priceValid(m)) return rest.id
				if (existing.rep + rest.rep < requiredRep(existing.k + rest.k, m.cons, targetOf(owner))) return rest.id
			}
		}
		owner.settledEth += rest.feesRawCollateral
		owner.dust += rest.dust
		rest.feesRawCollateral = 0n
		rest.dust = 0n
		owner.unclaimed -= 1n
		bid.isolated = false
		if (!inTree(rest)) return owner.positionId
		if (existing === undefined) owner.positionId = rest.id
		else {
			requireModel(m.forkTime !== 0n || existing.distress === undefined, 'Liquidation active')
			existing.rep += rest.rep
			existing.k += rest.k
			if (existing.batch !== 0n) existing.remaining += rest.k
			existing.price = maxHealthyPrice(existing.rep, existing.k)
			clear(existing)
			rest.rep = 0n
			rest.k = 0n
		}
		if (owner.free !== 0n && m.forkTime === 0n && started(m, owner.positionId) === 0n) {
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
	requireModel(caller === bid.owner || started(m, m.auctionPositionId) !== 0n, 'Only the bidder can claim lots outside liquidation')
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
	source.rep -= principal
	source.k -= k
	reinsert(source)
	m.auctionPositionLots -= bid.lots
	const existing = findPosition(m, owner.positionId)
	let id: bigint
	const separate = existing !== undefined && m.forkTime === 0n && (source.distress !== undefined || ownerLiquidating())
	if (existing === undefined || separate) {
		id = create(m, bid.owner, 0n, principal, k, source.price, 0n)
		positionOf(m, id).distress = source.distress
		if (source.triggerPrice !== undefined) positionOf(m, id).triggerPrice = source.triggerPrice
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
		clear(existing)
	}
	bid.positionId = id
	owner.settledEth += ownedEth
	// Only lots joining the primary can use free REP, and only before a fork and outside liquidation.
	if (!separate && owner.free !== 0n && m.forkTime === 0n) {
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
				const wasCovered = eligible(m, m.cons) >= m.demand
				m.epoch = m.harnessEpoch
				m.accepted = price
				m.cons = ceilDiv(price * PPM, PPM - m.priceError)
				m.liq = (price * PPM) / (PPM + m.priceError)
				requireModel(m.liq !== 0n, 'Liquidation price rounds to zero')
				m.validUntil = op.until
				if (!m.importing) observe(m, wasCovered)
			}
			return undefined
		}
		case 'holdingFees':
			requireModel(op.value <= m.demand, 'Cannot increase demand during release')
			requireModel(!m.importing, 'Checkpoint not consumed')
			creditEarnings(m, op.earned)
			m.fundedEth += op.earned
			m.demand = op.value
			checkpoint(m)
			return undefined
		case 'demand':
			requireOpen(m)
			checkpoint(m)
			if (op.value > m.demand) {
				tryExecuteReduction(m, 0n)
				requireModel(m.accepted > 0n && op.value <= eligibleActive(m, bufferedPrice(m.cons)), 'Healthy commitment insufficient')
			}
			m.demand = op.value
			return undefined
		case 'seedDemand':
			requireOpen(m)
			checkpoint(m)
			requireModel(op.value <= m.demand || op.value <= eligibleActive(m, m.cons), 'Seeded demand exceeds backing')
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
				if (p.distress !== undefined && p.rep + op.amount < requiredRep(p.k, m.cons, BPS)) {
					p.repairDepositsAttoRep = (p.repairDepositsAttoRep ?? 0n) + op.amount
					indexReplace(m, p.id, p.rep + op.amount, p.k, maxHealthyPrice(p.rep + op.amount, p.k))
				} else {
					clear(p)
					ledgerReplace(m, p.id, p.rep + op.amount, p.k)
				}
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
				if (price >= m.liq) clear(p)
				const buffered = bufferedPrice(m.cons)
				requireModel(price >= buffered || (p.batch === 0n && eligibleActive(m, buffered) >= m.demand), 'Withdrawal uses safety buffer')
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
					if (price >= m.liq) clear(p)
				}
				return undefined
			}
			if (p === undefined) throw new Error('Model reduction without a position')
			requireModel(op.value === 0n || op.value >= MINC, 'Commitment below minimum')
			let left = current
			if (priceValid(m)) {
				const removed = quoteRemoval(m, p, op.value, op.value === 0n)
				applyRemoval(m, p, removed)
				left -= removed
			}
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
			settleFreeCut(m, op.o, op.id)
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
			const id = materialize(m, op.bid, op.o)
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
			materialize(m, op.bid, op.o)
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

// Fixed model inputs cover price and queue transitions the random generator rarely combines.
// Owner 0 is liquidating at 2 WAD, so its three healthy lots stay in a separate position.
const parkedBid = (until: bigint): Operation[] => [
	{ c: 'beginImport' },
	{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, 2n * WAD, BPS), commitmentPerLot: MINC },
	{ c: 'setBid', bid: 1n, o: 0, lots: 3n },
	{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, batch: 0n, remaining: 0n, target: BPS },
	{ c: 'importChoice', o: 1, rep: 10n * MINC, k: MINC, batch: 0n, remaining: 0n, target: BPS },
	{ c: 'finishImport', demand: 10n * MINC },
	{ c: 'price', price: 2n * WAD, until },
	{ c: 'materialize', o: 0, bid: 1n },
]

export const ledgerRegressionScenarios: { name: string; requireSuccess?: boolean; trace: (genesis: bigint) => Operation[] }[] = [
	{
		name: '#2097 takeover of a claimed bid uses the latest price after partial recovery',
		requireSuccess: true,
		trace: genesis => {
			const until = genesis + DAY
			return [
				...parkedBid(until),
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: (5n * WAD) / 2n, until },
				{ c: 'takeoverBid', o: 1, bid: 1n, k: 3n * MINC, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: { maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch: 3n, expectedSourceBatch: 0n } },
			]
		},
	},
	{
		name: '#2097 a post-fork claim merges healthy parked lots into a liquidating position',
		requireSuccess: true,
		trace: genesis => [...parkedBid(genesis + DAY), { c: 'fork', back: 0n, freeze: true }, { c: 'materialize', o: 0, bid: 1n }],
	},
	{
		name: '#2162 only the bidder can claim or join lots outside liquidation, so nobody else pledges its free REP',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 0, lots: 2n },
				{ c: 'finishImport', demand: 3n * MINC },
				{ c: 'deposit', o: 0, amount: MINC },
				{ c: 'materialize', o: 1, bid: 1n },
				// In liquidation a stranger's claims leave the free REP alone, and the second bid's lots stay separate.
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'price', price: WAD, until },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'withdraw', o: 0, to: 0, amount: MINC / 2n },
				{ c: 'materialize', o: 0, bid: 2n },
			]
		},
	},
	{
		name: 'a transient adverse report restricts sales and withdrawals until two accepted bucket transitions',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * WAD, WAD, 12_000n) },
				{ c: 'commit', o: 0, value: 10n * WAD },
				{ c: 'demand', value: 7n * WAD },
				{ c: 'price2', first: 3n * WAD, second: WAD, until },
				// The next report itself advances one second.
				{ c: 'time', dt: 2n * HOUR - 1n },
				{ c: 'price', price: WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				// Wall time alone cannot release the old peak.
				{ c: 'demand', value: 7n * WAD + 1n },
				{ c: 'withdraw', o: 0, to: 0, amount: WAD / 10n },
				{ c: 'price', price: WAD, until },
				{ c: 'demand', value: 7n * WAD + 1n },
				{ c: 'withdraw', o: 0, to: 0, amount: WAD / 10n },
				{ c: 'commit', o: 0, value: 7n * WAD },
				{ c: 'syncDemand', value: 7n * WAD },
				{ c: 'tryExecuteReduction', o: 0, id: 1n },
			]
		},
	},
	{
		name: 'a complete repair uses subminimum spare and caps a fully vested reward at twice the remaining shortfall',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const cap = (945n * MINC) / 1000n
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: (19n * MINC) / 2n },
				{ c: 'price', price: (11n * WAD) / 10n, until },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'creditTimed', amount: WAD },
				// The 0.0005 cut leaves a 0.0004725 REP shortfall. Probe one unit above the cap, then exactly at it.
				{ c: 'takeover', o: 1, id: 1n, k: 10n * MINC, minimumTakeoverReward: cap + 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'takeover', o: 1, id: 1n, k: 10n * MINC, minimumTakeoverReward: cap, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a minimum-sized transfer cannot raise the reward above the repair needed after the raw allowance',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const commitment = (3n * MINC) / 2n
			const cap = (21n * MINC) / 100n
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(commitment, WAD, BPS) },
				{ c: 'commit', o: 0, value: commitment },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: (4n * MINC) / 5n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				// The allowance is 0.7 minimums, but only 0.5 can be cut before the transfer.
				{ c: 'takeover', o: 1, id: 1n, k: commitment, minimumTakeoverReward: cap + 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'takeover', o: 1, id: 1n, k: commitment, minimumTakeoverReward: cap, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'only the bidder can join a distressed isolated bid at a fresh price and its chosen target',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 1n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 3n * WAD, BPS), k: MINC, batch: 0n, remaining: 0n, target: 11_000n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until: genesis + 100n },
				{ c: 'materialize', o: 1, bid: 1n },
				// The combined pledge exactly covers the floor, but falls short of the chosen buffer.
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'target', o: 0, target: BPS },
				{ c: 'time', dt: 101n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'an empty account adopts its isolated bid unchanged and keeps previously released REP free',
		trace: genesis => {
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 1n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 2n * WAD, BPS), k: MINC, batch: 0n, remaining: 0n, target: BPS },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until: genesis + 30n * DAY },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'materialize', o: 1, bid: 1n },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'deposit', o: 0, amount: requiredRep(MINC, WAD, BPS) },
			]
		},
	},
	{
		name: 'a new pool shortage restarts vesting without counting the reward paid on the old clock',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'deposit', o: 2, amount: 50n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: HOUR / 2n },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'syncDemand', value: 6n * MINC },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'time', dt: HOUR / 4n },
				{ c: 'takeover', o: 2, id: 1n, k: MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'a covered subminimum position can honor its queued withdrawal without paying a takeover reward',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const principal = requiredRep(MINC, WAD, BPS)
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: principal },
				{ c: 'commit', o: 0, value: MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: MINC },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'syncDemand', value: 0n },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 1, id: 1n, k: MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'withdraw', o: 0, to: 0, amount: principal },
			]
		},
	},
	{
		name: 'a queued exit after recovery cannot revive the reward clock or payouts from an earlier partial fill',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'price', price: WAD, until },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a partial transfer keeps the source batch when its share of the cut is less than the queued reduction',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: 10n * MINC },
				{ c: 'deposit', o: 2, amount: 50n * MINC },
				{ c: 'seedDemand', value: 15n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				// A full 5-unit cut would clear the 4-unit request. The partial cut leaves it queued.
				{ c: 'commit', o: 0, value: 16n * MINC },
				{ c: 'time', dt: HOUR / 2n },
				{ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'syncDemand', value: 14n * MINC },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'takeover', o: 2, id: 1n, k: 16n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			]
		},
	},
	{
		name: 'a stranger can cut a queued position at a fresh price but never an unqueued or stale one',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 20n * MINC },
				{ c: 'seedDemand', value: 38n * MINC },
				{ c: 'commit', o: 0, value: 5n * MINC },
				{ c: 'price', price: 2n * WAD, until: genesis + HOUR },
				{ c: 'syncDemand', value: 10n * MINC },
				{ c: 'settleFreeCut', o: 2, id: 2n },
				{ c: 'takeover', o: 2, id: 2n, k: 20n * MINC, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: undefined },
				{ c: 'time', dt: 2n * HOUR },
				{ c: 'settleFreeCut', o: 2, id: 1n },
				// Purchases still use the last accepted price after it expires.
				{ c: 'demand', value: 12n * MINC },
				{ c: 'demand', value: 20n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'settleFreeCut', o: 2, id: 2n },
				{ c: 'settleFreeCut', o: 2, id: 1n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'owner reductions queue without consuming peer allowances during a shortage',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 20n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(20n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 20n * MINC },
				{ c: 'seedDemand', value: 30n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'commit', o: 0, value: 0n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'syncDemand', value: 19n * MINC },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'syncDemand', value: 10n * MINC },
				{ c: 'tryExecuteReduction', o: 0, id: 1n },
			]
		},
	},
	{
		name: 'active pledges back new demand at the current conservative price',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: requiredRep(12n * MINC, WAD, BPS) },
				{ c: 'commit', o: 1, value: 12n * MINC },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'demand', value: 6n * MINC },
				{ c: 'checkpoint', o: 0 },
				{ c: 'settleFreeCut', o: 0, id: 2n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'price2', first: 2n * WAD, second: 3n * WAD, until },
				// An improving report counts more of the remaining commitment without a settlement.
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'settleFreeCut', o: 1, id: 2n },
			]
		},
	},
	{
		name: 'auction lots earn on current backing before a claim and after each bidder cuts its own lots',
		trace: genesis => {
			const until = genesis + 30n * DAY
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 4n, repPerLot: requiredRep(4n * MINC, WAD, BPS), commitmentPerLot: 4n * MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 1, lots: 2n },
				{ c: 'setBid', bid: 3n, o: 0, lots: 1n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'checkpoint', o: 0 },
				{ c: 'tryExecuteReduction', o: 0, id: 0n },
				{ c: 'demand', value: 0n },
				{ c: 'settleFreeCut', o: 0, id: 1n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'materialize', o: 0, bid: 3n },
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'settleFreeCut', o: 0, id: 2n },
				{ c: 'settleFreeCut', o: 0, id: 3n },
				{ c: 'settleFreeCut', o: 0, id: 4n },
				{ c: 'settleFreeCut', o: 1, id: 4n },
				{ c: 'creditTimed', amount: WAD },
			]
		},
	},
	{
		name: 'a two-lot bid can be cut although a single lot supports less than the minimum',
		trace: genesis => {
			return [
				{ c: 'beginImport' },
				{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, WAD, BPS), commitmentPerLot: MINC },
				{ c: 'setBid', bid: 1n, o: 0, lots: 1n },
				{ c: 'setBid', bid: 2n, o: 1, lots: 2n },
				{ c: 'finishImport', demand: 0n },
				{ c: 'price', price: (3n * WAD) / 2n, until: genesis + 30n * DAY },
				// Each lot supports less than the minimum. Grouping two lots also recovers one rounding unit.
				{ c: 'materialize', o: 1, bid: 2n },
				{ c: 'settleFreeCut', o: 1, id: 2n },
				{ c: 'creditTimed', amount: WAD },
				{ c: 'materialize', o: 0, bid: 1n },
				{ c: 'settleFreeCut', o: 0, id: 3n },
			]
		},
	},
	{
		name: '#1463 an owner exit with a sub-minimum deficit keeps its supported commitment and queues it',
		trace: genesis => {
			const commitment = 10n * MINC
			const until = genesis + 30n * DAY
			// A 5% price rise leaves owner 0 about half the economic minimum short. Demand leaves one minimum of
			// spare that a cut could use, and keeps the queued exit from executing immediately.
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(commitment, WAD, 10_000n) },
				{ c: 'commit', o: 0, value: commitment },
				{ c: 'deposit', o: 1, amount: 2n * requiredRep(100n * MINC, WAD, 10_000n) },
				{ c: 'commit', o: 1, value: 100n * MINC },
				{ c: 'seedDemand', value: 109n * MINC },
				{ c: 'price', price: WAD, until },
				{ c: 'price', price: (WAD * 105n) / 100n, until },
				{ c: 'commit', o: 0, value: 0n },
			]
		},
	},
]
