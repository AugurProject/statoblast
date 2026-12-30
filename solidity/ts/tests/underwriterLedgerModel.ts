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
	queued: boolean
	rep: bigint
	k: bigint
	/** Exact health price. */
	price: bigint
	/** Price that the tree compares. It is a little below `price` from the sharing of leftover REP until the next change. */
	key: bigint
	remaining: bigint
	order: bigint
	/** Number of the last report before which nothing counts against this position. */
	resolved: number
	/** The report that a paid fill fixed as the start of this liquidation, or zero. */
	pinned: number
	/** Health price before partial repairs raised it, or zero. Starts are checked against it. */
	startThreshold: bigint
	/** Reports recorded when a change last left the position short. */
	changed: number
	/** Rewards already paid, by the report that started the reward clock. */
	paid: Record<number, bigint>
	feesRawCollateral: bigint
	dust: bigint
}
type ModelBid = { owner: number; lots: bigint; positionId: bigint; claimed: boolean; isolated?: boolean }
export type Model = {
	now: bigint
	accepted: bigint
	cons: bigint
	/** Every report the index recorded. Report `n` is at index `n - 1`. */
	observations: { time: bigint; liq: bigint; repair: bigint }[]
	/** The report that last moved the pool from covered to short. */
	shortageStart: number
	/** Conservative price of the last recorded report. */
	repair: bigint
	liq: bigint
	epoch: bigint
	harnessEpoch: bigint
	priceError: bigint
	validUntil: bigint
	demand: bigint
	totalFree: bigint
	frozen: boolean
	importing: boolean
	everImported: boolean
	forkTime: bigint
	frozenBacking: bigint
	backingReleased: boolean
	owners: ModelOwner[]
	positions: ModelPosition[]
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
	/** Fork REP that joined the imported positions by commitment. Less than one REP grid step stays unowned in the ledger. */
	leftover: bigint
	mintedToLedger: bigint
	genesisSupply: bigint
}

export const newModel = (now: bigint, releasedThrough: bigint, wallet: bigint, genesisSupply: bigint): Model => ({
	now,
	accepted: 0n,
	cons: 0n,
	observations: [],
	shortageStart: 0,
	repair: 0n,
	liq: 0n,
	epoch: 0n,
	harnessEpoch: 0n,
	priceError: 0n,
	validUntil: 0n,
	demand: 0n,
	totalFree: 0n,
	frozen: false,
	importing: false,
	everImported: false,
	forkTime: 0n,
	frozenBacking: 0n,
	backingReleased: false,
	owners: Array.from({ length: OWNER_COUNT }, () => ({ free: 0n, target: 0n, positionId: 0n, forkChoiceExported: false, unclaimed: 0n, settledEth: 0n, dust: 0n, claimedEth: 0n, walletRep: wallet })),
	positions: [],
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
	leftover: 0n,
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
export const inTree = (p: ModelPosition) => p.k !== 0n
export const live = (m: Model) => m.positions.filter(inTree)
// Scan all positions independently of the shape, splits, and updates of the price index.
const units = (p: ModelPosition) => (p.rep * BPS) / MULTIPLIER
const lotsOf = (m: Model, p: ModelPosition) => (p.id === m.auctionPositionId && !m.importing ? m.auctionPositionLots : 1n)
const support = (m: Model, p: ModelPosition, price = m.cons) => {
	const lots = lotsOf(m, p)
	return lots * (((units(p) / lots) * WAD) / price)
}
const capacity = (m: Model, members: ModelPosition[], price: bigint) => {
	let covered = 0n
	let partial = 0n
	let partialCommitment = 0n
	let count = 0n
	for (const p of members) {
		if (p.key >= price) covered += p.k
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
/** Backing left for new demand once every queued exit has left. */
export const eligibleActive = (m: Model, price: bigint) => {
	const requested = live(m).reduce((sum, p) => sum + (p.queued ? p.k - p.remaining : 0n), 0n)
	return max(0n, eligible(m, price) - requested)
}
export const totalCommitment = (m: Model) => live(m).reduce((sum, p) => sum + p.k, 0n)
export const totalRep = (m: Model) => live(m).reduce((sum, p) => sum + p.rep, 0n)
export const priceValid = (m: Model) => m.accepted > 0n && m.now < m.validUntil
export const targetOf = (owner: ModelOwner) => (owner.target === 0n ? BPS : owner.target)
/** Whether REP backs less than the commitment at the last recorded report. */
export const isShort = (m: Model, p: ModelPosition) => inTree(p) && p.price < m.repair
/** Accepted reports that the index keeps. */
const PRICE_HISTORY = 32
/** Number of reports that the index no longer keeps. */
export const droppedReports = (m: Model) => Math.max(0, m.observations.length - PRICE_HISTORY)
/** The last report since the position's last change that fully backed it, or zero. It ends the liquidation as a change would. */
const recoveryOf = (m: Model, p: ModelPosition) => m.observations.findLastIndex(({ repair }, index) => index >= Math.max(p.resolved, p.changed, droppedReports(m)) && repair <= p.price) + 1 || unseenThrough(m, p)
/** A dropped report may have backed the position since its last change, so nothing up to it can start a liquidation. */
const unseenThrough = (m: Model, p: ModelPosition) => (Math.max(p.resolved, p.changed) < droppedReports(m) ? droppedReports(m) : 0)
/** Every report that a takeover may name: the position was short at it, but not at the report just before it. */
export const validStarts = (m: Model, p: ModelPosition) => {
	if (!isShort(m, p)) return []
	const recovered = recoveryOf(m, p)
	if (recovered === 0 && p.pinned !== 0) return [p.pinned]
	const threshold = recovered !== 0 || p.startThreshold === 0n ? p.price : p.startThreshold
	const resolved = Math.max(recovered || p.resolved, droppedReports(m))
	const shortAt = m.observations.map(({ liq }) => liq > threshold)
	return m.observations.map((_, index) => index + 1).filter(epoch => epoch > resolved && shortAt[epoch - 1] === true && (epoch - 1 === resolved || shortAt[epoch - 2] !== true))
}
/** The start that vests the most, as the read-only views report it. */
export const startOf = (m: Model, p: ModelPosition) => {
	const start = validStarts(m, p)[0] ?? 0
	// Safety holds against the full history: a report that fully backed the position ended every earlier start.
	const backed = m.observations.findLastIndex(({ repair }, index) => index >= Math.max(p.resolved, p.changed) && repair <= p.price) + 1
	if (start !== 0 && start <= backed) throw new Error('A liquidation started before the position was last fully backed')
	return start
}
export const paidOn = (m: Model, p: ModelPosition, start: number) => p.paid[Math.max(start, m.shortageStart)] ?? 0n
const clockStart = (m: Model, start: number) => {
	const observation = m.observations[Math.max(start, m.shortageStart, droppedReports(m) + 1) - 1]
	if (observation === undefined) throw new Error('Model observation missing')
	return observation.time
}
export const started = (m: Model, id: bigint) => {
	const p = findPosition(m, id)
	const start = p === undefined ? 0 : startOf(m, p)
	return start === 0 ? 0n : clockStart(m, start)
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
	const covered = live(m).filter(p => p.key >= m.repair)
	const earning = covered.length === 0 ? live(m) : covered
	const weight = earning.reduce((sum, p) => sum + p.k, 0n)
	for (const p of earning) p.feesRawCollateral += (eth * p.k * SCALE) / weight
	for (const p of live(m)) p.dust += DUST_PER_CREDIT
}
export const checkpoint = (m: Model) => {
	if (m.importing) return
	if (m.now > m.releasedThrough) {
		creditEarnings(m, release(m, m.now))
	}
}
/** Smallest REP amount that converts to backing without rounding. */
export const REP_GRID = 21n
export const leftoverDust = (m: Model) => m.leftover % REP_GRID
/**
 * Adopt the shares that the tree gave each position. They depend on its shape only through rounding, so each may differ from
 * the exact share by less than one grid step per level. `rise` is the common rise of the tree's keys, which may not overstate any position.
 */
export const adoptLeftover = (m: Model, accounts: readonly { rep: bigint; maxHealthyPrice: bigint }[], rise: bigint) => {
	const issues: string[] = []
	const shared = m.leftover - leftoverDust(m)
	const commitment = totalCommitment(m)
	const levels = 2n * BigInt(m.positions.length.toString(2).length) + 1n
	let sum = 0n
	for (const [offset, p] of m.positions.entries()) {
		const account = accounts[offset]
		if (account === undefined) throw new Error('Position read missing')
		const share = account.rep - p.rep
		sum += share
		if (share % REP_GRID !== 0n) issues.push(`LEFTOVER.grid[${p.id}]: ${share} is not a whole number of steps`)
		if (abs(share * commitment - shared * p.k) >= levels * REP_GRID * commitment) issues.push(`LEFTOVER.share[${p.id}]: ${share} of ${shared} for ${p.k} of ${commitment}`)
		p.rep = account.rep
		p.price = maxHealthyPrice(p.rep, p.k)
		p.key += rise
		if (p.key > p.price || p.price - p.key > (2n * levels * REP_GRID * WAD) / MINC) issues.push(`LEFTOVER.key[${p.id}]: ${p.key} against ${p.price}`)
	}
	if (sum !== shared) issues.push(`LEFTOVER.sum: positions received ${sum} of ${shared}`)
	return issues
}
/**
 * How much a price between a position's key and its exact health price can overstate the pool's backing. The tree then adds all
 * of the position's REP to the backing of the short ones, which is a little more than its own commitment needs.
 */
export const healthySlack = (m: Model, price: bigint) => live(m).reduce((sum, p) => sum + (p.key < price && price <= p.price ? support(m, p, price) - p.k : 0n), 0n)
const settle = (m: Model, o: number) => {
	const owner = ownerOf(m, o)
	if (owner.positionId !== 0n) {
		requireModel(!m.importing, 'Commitment imports are open')
		const p = positionOf(m, owner.positionId)
		owner.settledEth += p.feesRawCollateral
		owner.dust += p.dust
		p.feesRawCollateral = 0n
		p.dust = 0n
		if (!inTree(p)) owner.positionId = 0n
	}
}
const resolve = (m: Model, p: ModelPosition, resolved = m.observations.length) => {
	p.pinned = 0
	p.startThreshold = 0n
	p.resolved = resolved
}
/** Every change to a live position starts here. */
const applyRecovery = (m: Model, p: ModelPosition) => {
	const recovered = recoveryOf(m, p)
	if (recovered !== 0) resolve(m, p, recovered)
}
/** Every change to a live position ends here. `previous` is its health price before the change. */
const reinsert = (m: Model, p: ModelPosition, previous: bigint) => {
	p.key = p.price
	if (p.queued && p.k <= p.remaining) {
		p.remaining = 0n
		p.queued = false
	}
	if (p.price >= m.repair) resolve(m, p)
	else {
		p.changed = m.observations.length
		if (p.pinned === 0 && p.startThreshold === 0n && p.price > previous && m.observations.some(({ liq }, index) => index >= Math.max(p.resolved, droppedReports(m)) && liq > previous)) p.startThreshold = previous === 0n ? 1n : previous
	}
}
const indexReplace = (m: Model, id: bigint, rep: bigint, k: bigint, price = maxHealthyPrice(rep, k)) => {
	const p = findPosition(m, id)
	if (p === undefined) return fail('Unknown commitment position')
	requireModel(inTree(p), 'Position is not live')
	if (p.queued) requireModel(k <= p.k, 'Queued commitment cannot increase')
	if (k === 0n) requireModel(rep === 0n, 'Uncommitted REP must leave index')
	applyRecovery(m, p)
	const previous = p.price
	p.rep = rep
	p.k = k
	p.price = price
	reinsert(m, p, previous)
}
const nextOrder = (m: Model) => m.positions.reduce((last, p) => max(last, p.order), 0n) + 1n
const create = (m: Model, owner: number, queued: boolean, rep: bigint, k: bigint, price: bigint, remaining: bigint, order?: bigint) => {
	requireModel(k !== 0n, 'Invalid commitment position')
	const id = BigInt(m.positions.length + 1)
	m.positions.push({ id, owner, queued, rep, k, price, key: price, remaining, order: queued ? (order ?? nextOrder(m)) : 0n, resolved: m.observations.length, pinned: 0, startThreshold: 0n, changed: 0, paid: {}, feesRawCollateral: 0n, dust: 0n })
	return id
}
type Preview = { status: 'NoRequest' | 'DemandExceedsHealthy' | 'EarlierRequests' | 'InsufficientSpare' | 'Ready'; reduction: bigint }
const previewReduction = (m: Model, id: bigint): Preview => {
	const p = findPosition(m, id)
	if (p === undefined || !inTree(p) || !p.queued) return { status: 'NoRequest', reduction: 0n }
	const reduction = p.k - p.remaining
	const buffered = bufferedPrice(m.cons)
	const healthy = eligible(m, buffered)
	const spare = max(0n, healthy - m.demand)
	const ahead = live(m)
		.filter(q => q.queued && q.order < p.order)
		.reduce((sum, q) => sum + q.k - q.remaining, 0n)
	if (healthy < m.demand) return { status: 'DemandExceedsHealthy', reduction }
	if (spare < ahead) return { status: 'EarlierRequests', reduction }
	const loss = max(0n, (p.price >= buffered ? p.k : support(m, p, buffered)) - p.remaining)
	if (spare - ahead < loss || totalCommitment(m) - m.demand - ahead < reduction) return { status: 'InsufficientSpare', reduction }
	return { status: 'Ready', reduction }
}
// Owner operations execute reductions only on that owner’s position; the public entry point alone rejects the auction position.
export const tryExecuteReduction = (m: Model, id: bigint) => {
	const p = findPosition(m, id)
	if (p === undefined || !priceValid(m) || m.frozen || m.forkTime !== 0n) return false
	if (previewReduction(m, id).status !== 'Ready') return false
	applyRecovery(m, p)
	const previous = p.price
	const freed = p.remaining === 0n ? p.rep : 0n
	p.price = maxHealthyPrice(p.rep, p.remaining)
	p.rep -= freed
	p.k = p.remaining
	reinsert(m, p, previous)
	// The owner gets the freed REP and the fees at once.
	ownerOf(m, p.owner).free += freed
	m.totalFree += freed
	settle(m, p.owner)
	return true
}
// Live nominal spare is shared in proportion to the current shortfalls.
// Auction lots divide independently so a claim cannot spend another lot's share.
export const allowance = (m: Model, p: ModelPosition) => {
	if (!isShort(m, p)) return 0n
	const total = totalCommitment(m)
	const healthy = eligible(m, m.cons)
	const lots = lotsOf(m, p)
	const perLot = max(0n, p.k - support(m, p)) / lots
	if (healthy >= m.demand) return lots * perLot
	return lots * ((perLot * max(0n, total - m.demand)) / (total - healthy))
}

/** The free cut inside a complete takeover. It leaves the source its minimum and may be smaller than one. */
export const quoteRemoval = (m: Model, p: ModelPosition) => {
	if (!isShort(m, p)) return 0n
	return min(p.k - support(m, p), min(allowance(m, p), max(0n, p.k - MINC)))
}
/** Only the owner cuts outside a takeover, and only while the pool covers demand. */
const ownerCut = (m: Model, p: ModelPosition, target: bigint) => {
	if (!isShort(m, p) || eligible(m, m.repair) < m.demand) return
	const remaining = max((units(p) * WAD) / m.repair, max(target, MINC))
	if (remaining < p.k) indexReplace(m, p.id, p.rep, remaining)
}
const observe = (m: Model) => {
	m.observations.push({ time: m.now, liq: m.liq, repair: m.cons })
	const previous = m.repair
	m.repair = m.cons
	// A covered interval cannot vest rewards for a subsequent pool shortfall.
	if (eligible(m, m.repair) < m.demand && eligible(m, previous) >= m.demand) m.shortageStart = m.observations.length
}
const settleFreeCut = (m: Model, o: number, id: bigint) => {
	const p = findPosition(m, id)
	requireModel(p?.owner === o, 'Only the owner can cut commitment')
	if (p !== undefined) ownerCut(m, p, 0n)
}
/** An unclaimed winning bid of `o`; its lots stay in the auction position, outside the owner's account. */
export const virtualBid = (m: Model, o: number) => Object.values(m.bids).find(bid => m.auctionPositionId !== 0n && !bid.claimed && bid.owner === o && bid.lots !== 0n)
export const collateral = (m: Model, o: number) => {
	const owner = ownerOf(m, o)
	const p = findPosition(m, owner.positionId)
	// Unclaimed lots stay in the auction position and are not part of the owner's collateral.
	let withdrawable = owner.free
	const pledged = p !== undefined && inTree(p) ? p.rep : 0n
	const principal = withdrawable + pledged
	const commitment = p !== undefined && inTree(p) ? p.k : 0n
	if (p === undefined || commitment === 0n) return { principal, commitment, withdrawable: principal }
	if (m.importing || m.frozen || owner.forkChoiceExported || m.forkTime !== 0n || !priceValid(m) || eligible(m, m.cons) < m.demand) return { principal, commitment, withdrawable }
	const ready = previewReduction(m, p.id).status === 'Ready'
	const withdrawalCommitment = ready ? p.remaining : commitment
	if (!ready && startOf(m, p) !== 0) return { principal, commitment, withdrawable }
	const buffered = bufferedPrice(m.cons)
	const required = max(requiredRep(withdrawalCommitment, m.cons, targetOf(owner)), requiredRep(withdrawalCommitment, buffered, BPS))
	if (pledged > required) withdrawable += pledged - required
	return { principal, commitment, withdrawable }
}

// ---------------------------------------------------------------- operations

export type Bounds = { maximumOwnerPrincipal: bigint; maximumOwnerCommitment: bigint; expectedTargetHealthFactorBps: bigint; expectedAcceptedPriceEpoch: bigint; liquidationEpoch: bigint }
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
	| { c: 'importChoice'; o: number; rep: bigint; k: bigint; order: bigint; remaining: bigint; target: bigint }
	| { c: 'shareLeftover'; amount: bigint }
	| { c: 'finishImport'; demand: bigint }
	| { c: 'fork'; back: bigint; freeze: boolean }
	| { c: 'export'; o: number }
	| { c: 'releaseBacking' }

export type TakeoverResult = { cut: bigint; merged: boolean; takeoverReward: bigint; debit: bigint; sourceOwner: number; receiverPrincipal: bigint; receiverCommitment: bigint }
const takeover = (m: Model, o: number, id: bigint, k: bigint, minimumTakeoverReward: bigint, maxOwn: bigint, bounds: Bounds | undefined, sponsored = false): TakeoverResult => {
	const target = findPosition(m, id)
	const starts = target === undefined ? [] : validStarts(m, target)
	// Without explicit bounds the driver names the start that the read-only view reports. Zero names the latest report.
	const named = bounds === undefined ? starts[0] : Number(bounds.liquidationEpoch) || m.observations.length
	// A pinned start applies whatever the caller names. The first valid start replaces a named report that is no longer kept.
	const replaced = target !== undefined && ((target.pinned !== 0 && recoveryOf(m, target) === 0) || (named !== undefined && named <= droppedReports(m)))
	const start = replaced ? starts[0] : starts.find(epoch => epoch === named)
	if (target === undefined || start === undefined) return fail('Adverse observation missing')
	const source = target
	requireModel(k > 0n && k <= source.k, 'Invalid takeover commitment')
	requireModel(id !== m.auctionPositionId, 'Claim an individual repair auction bid')
	// A covered pool cuts through settleFreeCut and never pays a new underwriter.
	if (allowance(m, source) >= source.k - support(m, source)) fail('Backing already covers demand')
	const takeoverRewardPaidAttoRep = paidOn(m, source, start)
	// A removal limited by nominal spare continues into a receiver-funded repair.
	const removed = quoteRemoval(m, source)
	const quoted = source.k - removed
	requireModel(source.owner !== o, 'Cannot take over own position')
	requireModel(k > 0n, 'Invalid takeover commitment')
	const elapsed = max(0n, m.now - clockStart(m, start))
	const pledge = source.rep + takeoverRewardPaidAttoRep
	// A minimum-sized residual can enlarge the transfer but cannot enlarge the reward.
	const shortfall = min(source.rep, requiredRep(source.k - allowance(m, source), m.cons, BPS) - source.rep)
	const [weight, scale] = [min(elapsed, 2n * HOUR), 2n * HOUR]
	const vestedPledge = (pledge * weight) / scale
	// The outstanding gap is already net of the work done by previous fills.
	const unpaidTakeoverReward = min((2n * shortfall * weight) / scale, max(0n, vestedPledge - takeoverRewardPaidAttoRep))
	const supported = ((((source.rep - unpaidTakeoverReward) * BPS) / MULTIPLIER) * WAD) / m.cons
	// The ledger relies on this: every accepted takeover has a gap that its principal does not back.
	if (quoted <= supported) throw new Error('Accepted takeover has no gap')
	let fullK = quoted - supported
	if (quoted - fullK < MINC) fullK = quoted
	k = min(k, fullK)
	if (quoted - k !== 0n && quoted - k < MINC) k = quoted - min(quoted, MINC)
	requireModel(k !== 0n, 'Takeover commitment below minimum')
	const takeoverReward = (unpaidTakeoverReward * k) / fullK
	// Spare is consumed at the same fraction as the reward, rounded down.
	const cut = (removed * k) / fullK
	const debit = k === source.k - cut ? source.rep : takeoverReward
	requireModel(takeoverReward >= minimumTakeoverReward, 'Takeover reward below minimum')
	settle(m, o)
	const receiver = ownerOf(m, o)
	if (bounds !== undefined) {
		// A report-sponsored takeover may leave the epoch open: it runs inside the report it funds.
		requireModel(m.epoch === bounds.expectedAcceptedPriceEpoch || (bounds.expectedAcceptedPriceEpoch === 0n && sponsored), 'Takeover price epoch changed')
		requireModel(targetOf(receiver) === bounds.expectedTargetHealthFactorBps, 'Takeover owner target changed')
	}
	const existing = findPosition(m, receiver.positionId)
	const existingRep = existing === undefined ? 0n : existing.rep
	const existingK = existing === undefined ? 0n : existing.k
	// The receiver always holds an active commitment, so a pending exit rules it out.
	requireModel(existing?.queued !== true, 'Receiver reduction pending')
	const free = receiver.free < maxOwn ? receiver.free : maxOwn
	requireModel(existingRep + takeoverReward + free >= requiredRep(existingK + k, m.cons, targetOf(receiver)), 'Receiver collateral insufficient')
	requireModel(existingK + k >= MINC, 'Receiver commitment below minimum')
	const remainingK = source.k - cut - k
	const remainingRep = source.rep - debit
	const received = takeoverReward + free
	if (bounds !== undefined) {
		requireModel(existingRep + received <= bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit')
		requireModel(existingK + k <= bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit')
	}
	applyRecovery(m, source)
	// Pinned first, so a completed repair clears it.
	source.pinned = start
	const previous = source.price
	source.rep = remainingRep
	source.k = remainingK
	source.price = maxHealthyPrice(remainingRep, remainingK)
	reinsert(m, source, previous)
	if (isShort(m, source)) source.paid[Math.max(start, m.shortageStart)] = takeoverRewardPaidAttoRep + takeoverReward
	if (existing === undefined) receiver.positionId = create(m, o, false, received, k, maxHealthyPrice(received, k), 0n)
	else indexReplace(m, existing.id, existingRep + received, existingK + k)
	receiver.free -= free
	m.totalFree -= free
	if (source.owner !== ADAPTER) ownerOf(m, source.owner).free += debit - takeoverReward
	m.totalFree += debit - takeoverReward
	return { cut, merged: existing !== undefined, takeoverReward, debit, sourceOwner: source.owner, receiverPrincipal: existingRep + received, receiverCommitment: existingK + k }
}
/** Anyone claims one bid: its winning lots join the bidder's account; a bid that won nothing only stops counting. */
const materialize = (m: Model, bidId: bigint, caller: number) => {
	requireModel(!m.importing, 'Auction capital unavailable')
	const bid = m.bids[bidId.toString()]
	// The auction rejects an unknown bid, including bid zero.
	if (bid === undefined) return fail('Auction bid does not exist')
	const owner = ownerOf(m, bid.owner)
	// Lots wait in their own position while the owner's position or the lots are short (#2087). After a fork only the bidder may merge them (#2256).
	const guarded = m.forkTime === 0n || caller !== bid.owner
	const shortPosition = (id: bigint) => {
		const position = findPosition(m, id)
		return position !== undefined && isShort(m, position)
	}
	const ownerLiquidating = () => guarded && shortPosition(owner.positionId)
	if (bid.claimed) {
		if (!bid.isolated) return owner.positionId
		settle(m, bid.owner)
		const rest = positionOf(m, bid.positionId)
		if (ownerLiquidating()) return rest.id
		const existing = findPosition(m, owner.positionId)
		if (guarded && isShort(m, rest)) {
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
			requireModel(m.forkTime !== 0n || !isShort(m, existing), 'Liquidation active')
			existing.rep += rest.rep
			existing.k += rest.k
			if (existing.queued) existing.remaining += rest.k
			existing.price = maxHealthyPrice(existing.rep, existing.k)
			existing.key = existing.price
			resolve(m, existing)
			rest.rep = 0n
			rest.k = 0n
		}
		if (owner.free !== 0n && m.forkTime === 0n && !shortPosition(owner.positionId)) {
			const position = positionOf(m, owner.positionId)
			indexReplace(m, position.id, position.rep + owner.free, position.k)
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
	requireModel(inTree(source) && !source.queued, 'Auction position is not active')
	requireModel(k <= source.k && (source.rep * k) / source.k === principal && (source.rep * k) % source.k === 0n, 'Auction split must be proportional')
	const lotsShort = isShort(m, source)
	applyRecovery(m, source)
	source.rep -= principal
	source.k -= k
	reinsert(m, source, source.price)
	m.auctionPositionLots -= bid.lots
	const existing = findPosition(m, owner.positionId)
	let id: bigint
	const separate = existing !== undefined && guarded && (lotsShort || ownerLiquidating())
	if (existing === undefined || separate) {
		id = create(m, bid.owner, false, principal, k, source.price, 0n)
		// Short lots keep the liquidation that the unclaimed position is in.
		if (lotsShort) positionOf(m, id).resolved = source.resolved
		if (separate) {
			bid.isolated = true
			owner.unclaimed += 1n
		} else owner.positionId = id
	} else {
		requireModel(m.forkTime !== 0n || !isShort(m, existing), 'Liquidation active')
		id = existing.id
		existing.rep += principal
		existing.k += k
		existing.price = maxHealthyPrice(existing.rep, existing.k)
		existing.key = existing.price
		if (existing.queued) existing.remaining += k
		resolve(m, existing)
	}
	bid.positionId = id
	owner.settledEth += ownedEth
	// Only lots joining the primary can use free REP, and only before a fork and outside liquidation.
	if (!separate && owner.free !== 0n && m.forkTime === 0n) {
		const { rep, k } = positionOf(m, id)
		const backing = rep + owner.free
		if (!shortPosition(id)) {
			m.totalFree -= owner.free
			owner.free = 0n
			indexReplace(m, id, backing, k)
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
				indexReplace(m, p.id, p.rep + op.amount, p.k)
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
				const price = maxHealthyPrice(p.rep - pledged, p.k)
				requireModel(price >= bufferedPrice(m.cons), 'Withdrawal uses safety buffer')
				indexReplace(m, p.id, p.rep - pledged, p.k)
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
			const pending = p?.queued === true
			requireModel(!pending || op.value === p.remaining, 'Reduction pending')
			const current = p === undefined ? 0n : p.k
			if (op.value >= current) {
				requireFresh(m)
				requireModel(op.value >= MINC, 'Commitment below minimum')
				const rep = owner.free + (p === undefined ? 0n : p.rep)
				requireModel(rep >= requiredRep(op.value, m.cons, targetOf(owner)), 'Chosen health target unmet')
				m.totalFree -= owner.free
				owner.free = 0n
				if (p === undefined) owner.positionId = create(m, op.o, false, rep, op.value, maxHealthyPrice(rep, op.value), 0n)
				else indexReplace(m, p.id, rep, op.value)
				return undefined
			}
			if (p === undefined) throw new Error('Model reduction without a position')
			requireModel(op.value === 0n || op.value >= MINC, 'Commitment below minimum')
			ownerCut(m, p, op.value)
			if (p.k > op.value && !pending) {
				p.queued = true
				p.order = nextOrder(m)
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
			requireModel(!m.everImported && m.positions.length === 0, 'Commitment imports already started')
			m.importing = true
			m.everImported = true
			return undefined
		case 'installRepairAuction': {
			requireModel(m.importing && m.auctionPositionId === 0n, 'Auction position installation unavailable')
			requireModel(op.lots !== 0n && op.repPerLot !== 0n && op.commitmentPerLot >= MINC, 'Invalid auction position')
			requireModel((op.repPerLot * BPS) % MULTIPLIER === 0n, 'Auction collateral ratio rounds per vault')
			m.mintedToLedger += op.lots * op.repPerLot
			m.auctionPositionId = create(m, ADAPTER, false, op.lots * op.repPerLot, op.lots * op.commitmentPerLot, maxHealthyPrice(op.repPerLot, op.commitmentPerLot), 0n)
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
			requireModel(op.remaining < op.k && (op.order !== 0n || op.remaining === 0n), 'Invalid imported reduction target')
			owner.positionId = create(m, op.o, op.order !== 0n, op.rep, op.k, maxHealthyPrice(op.rep, op.k), op.remaining, op.order)
			m.mintedToLedger += op.rep
			return undefined
		}
		case 'shareLeftover':
			if (!m.importing || m.leftover !== 0n || m.auctionPositionId !== 0n || live(m).length === 0) throw new Error('MODEL: leftover REP is shared once, after the choices and before the auction position')
			m.leftover = op.amount
			m.mintedToLedger += op.amount
			return undefined
		case 'finishImport':
			requireModel(m.importing, 'Commitment imports are sealed')
			m.importing = false
			m.demand = op.demand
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
	{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
	{ c: 'importChoice', o: 1, rep: 10n * MINC, k: MINC, order: 0n, remaining: 0n, target: BPS },
	{ c: 'finishImport', demand: 10n * MINC },
	{ c: 'price', price: 2n * WAD, until },
	{ c: 'materialize', o: 1, bid: 1n },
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
				{ c: 'takeoverBid', o: 1, bid: 1n, k: 3n * MINC, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: { maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch: 3n, liquidationEpoch: 2n } },
			]
		},
	},
	{
		name: '#2256 a stranger’s claim after a fork leaves short and healthy lots apart, and the bidder then merges and exports them',
		requireSuccess: true,
		trace: genesis => [...parkedBid(genesis + DAY), { c: 'fork', back: 0n, freeze: true }, { c: 'materialize', o: 1, bid: 1n }, { c: 'materialize', o: 0, bid: 1n }, { c: 'export', o: 0 }],
	},
	{
		name: '#2097 a post-fork claim merges healthy parked lots into a liquidating position',
		requireSuccess: true,
		trace: genesis => [...parkedBid(genesis + DAY), { c: 'fork', back: 0n, freeze: true }, { c: 'materialize', o: 0, bid: 1n }],
	},
	{
		name: 'a takeover prices the source with its share of the leftover REP',
		requireSuccess: true,
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 1, rep: requiredRep(10n * MINC, WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: BPS },
			// Owner 0 gets ten elevenths of it, which leaves it short at the doubled price.
			{ c: 'shareLeftover', amount: requiredRep(2n * MINC, WAD, BPS) },
			{ c: 'finishImport', demand: 11n * MINC },
			{ c: 'price', price: 2n * WAD, until: genesis + DAY },
			{ c: 'deposit', o: 2, amount: 100n * MINC },
			{ c: 'time', dt: 2n * HOUR },
			{ c: 'takeover', o: 2, id: 1n, k: 4n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
			{ c: 'takeover', o: 2, id: 1n, k: 6n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: undefined },
		],
	},
	{
		name: 'a price between the tree key and the exact health price of a position offers no takeover',
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 2, rep: 24_680_659_501_015_666_591n, k: 6_885_000_000_000_000_446n, order: 16n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 0, rep: 38_268_049_051_574_820_252n, k: 8_979_000_000_000_000_805n, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: 35_943_712_583_529_168_923n },
			{ c: 'finishImport', demand: 9_590_000_000_000_000_000n },
			// Owner 2's REP backs all of its commitment here, but the tree compares a slightly lower price.
			{ c: 'price', price: 5_571_848_413_050_756_833n, until: genesis + 30n * DAY },
			{ c: 'deposit', o: 1, amount: 100n * WAD },
			{ c: 'time', dt: 2n * HOUR },
			{ c: 'takeover', o: 1, id: 1n, k: 274_281_740_135_281_414n, minimumTakeoverReward: 0n, maxOwn: MAX_UINT, bounds: undefined },
			{ c: 'settleFreeCut', o: 2, id: 1n },
			// Its next change stores the exact price.
			{ c: 'deposit', o: 2, amount: 1n },
		],
	},
	{
		name: 'leftover REP that covers a short owner lets a claimed bid join its position',
		requireSuccess: true,
		trace: genesis => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: requiredRep(10n * MINC, WAD, BPS), k: 10n * MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: requiredRep(20n * MINC, WAD, BPS) },
			{ c: 'installRepairAuction', lots: 3n, repPerLot: requiredRep(MINC, 2n * WAD, BPS), commitmentPerLot: MINC },
			{ c: 'setBid', bid: 1n, o: 0, lots: 3n },
			{ c: 'finishImport', demand: 10n * MINC },
			{ c: 'price', price: 2n * WAD, until: genesis + DAY },
			{ c: 'materialize', o: 1, bid: 1n },
		],
	},
	{
		name: 'a fork releases the shared leftover REP, and each owner exports its own share',
		requireSuccess: true,
		trace: () => [
			{ c: 'beginImport' },
			{ c: 'importChoice', o: 0, rep: 5n * MINC + 1n, k: MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'importChoice', o: 1, rep: 7n * MINC, k: 2n * MINC, order: 1n, remaining: MINC, target: BPS },
			{ c: 'importChoice', o: 2, rep: 11n * MINC, k: MINC, order: 0n, remaining: 0n, target: BPS },
			{ c: 'shareLeftover', amount: MINC + 1n },
			{ c: 'finishImport', demand: 0n },
			{ c: 'fork', back: 0n, freeze: true },
			{ c: 'releaseBacking' },
			{ c: 'export', o: 0 },
			{ c: 'export', o: 1 },
			{ c: 'export', o: 2 },
		],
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
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 3n * WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: 11_000n },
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
				{ c: 'importChoice', o: 0, rep: requiredRep(MINC, 2n * WAD, BPS), k: MINC, order: 0n, remaining: 0n, target: BPS },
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
		name: 'an exit requested after recovery ends the pinned clock and payouts of an earlier partial fill',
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
		name: 'a partial transfer keeps the source queued when its share of the cut is less than the queued reduction',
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
		name: 'a stranger can never cut a position, queued or not, at any price',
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
		name: 'a recovery through price alone ends the first start, and no other report may be named',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const bounds = (liquidationEpoch: bigint) => ({ maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch: 6n, liquidationEpoch })
			const takeover = (liquidationEpoch: bigint): Operation => ({ c: 'takeover', o: 1, id: 1n, k: 2n * MINC, minimumTakeoverReward: 1n, maxOwn: MAX_UINT, bounds: bounds(liquidationEpoch) })
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, 2n * WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 2, amount: requiredRep(10n * MINC, WAD, BPS) },
				{ c: 'commit', o: 2, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 100n * MINC },
				{ c: 'seedDemand', value: 20n * MINC },
				// Both owners fall short at report two. Report four restores only owner 0, so the pool stays short.
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 2n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'price', price: 3n * WAD, until },
				{ c: 'time', dt: HOUR },
				// Later reports of the same shortage and reports that do not exist are refused.
				takeover(6n),
				takeover(3n),
				takeover(7n),
				takeover(5n),
				// The paid fill pinned its start, so a later one may name any report.
				takeover(1n),
			]
		},
	},
	{
		name: 'a start older than every kept report stays open for a first and for a later paid fill',
		trace: genesis => {
			const until = genesis + 30n * DAY
			const takeover = (expectedAcceptedPriceEpoch: bigint, liquidationEpoch: bigint): Operation => ({
				c: 'takeover',
				o: 1,
				id: 1n,
				k: MINC,
				minimumTakeoverReward: 0n,
				maxOwn: MAX_UINT,
				bounds: { maximumOwnerPrincipal: MAX_UINT, maximumOwnerCommitment: MAX_UINT, expectedTargetHealthFactorBps: BPS, expectedAcceptedPriceEpoch, liquidationEpoch },
			})
			const reports = Array.from({ length: PRICE_HISTORY }, (): Operation[] => [
				{ c: 'time', dt: 480n },
				{ c: 'price', price: 3n * WAD, until },
			]).flat()
			return [
				{ c: 'price', price: WAD, until },
				{ c: 'deposit', o: 0, amount: requiredRep(10n * MINC, 2n * WAD, BPS) },
				{ c: 'commit', o: 0, value: 10n * MINC },
				{ c: 'deposit', o: 1, amount: 100n * MINC },
				{ c: 'seedDemand', value: 10n * MINC },
				{ c: 'price', price: 3n * WAD, until },
				...reports,
				// Report two started the liquidation and has just left the history. Later reports of the shortage are still refused.
				takeover(BigInt(PRICE_HISTORY) + 2n, 5n),
				takeover(BigInt(PRICE_HISTORY) + 2n, 2n),
				...reports,
				// Every report since the paid fill is kept, so its start still applies.
				takeover(2n * BigInt(PRICE_HISTORY) + 2n, 2n),
				// A price recovery ends that start for good, also after its own report is gone.
				{ c: 'price', price: WAD, until },
				...reports,
				{ c: 'price', price: 3n * WAD, until },
				takeover(3n * BigInt(PRICE_HISTORY) + 4n, 2n),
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
