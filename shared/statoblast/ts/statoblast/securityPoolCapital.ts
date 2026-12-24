import { capitalLensReadAbi } from './securityPoolCapitalLensAbi.js'
import { encodeFunctionData, formatUnits, parseAbi, zeroAddress, type AbiValue, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolEconomicsConfig } from './securityPool.js'
import type { SecurityPoolReadClient } from './securityPoolRead.js'
import type { SecurityPoolReporterBudget } from './securityPoolTakeover.js'
import { decodeAddress, decodeBool, decodeFields, decodeUint } from './securityPoolDecoding.js'

export const minimumSecurityPoolHealthFactorBps = 10_000n
/** Fall in REP's value that new sales, pledge withdrawals and queued exits must leave the pool able to absorb. */
export const securityPoolSafetyBufferBps = 2_000n

function minimumHealthMessage() {
	return `Health target must be at least ${formatUnits(minimumSecurityPoolHealthFactorBps, 2)}%.`
}

const abi = [
	...capitalLensReadAbi,
	...parseAbi([
		'function liquidationTerms(uint96 id) view returns (uint256 liquidation, uint256 conservative, uint256 spare, uint256 elapsed, uint256 paidAttoRep, address reporter, uint256 reporterBudgetAttoRep, uint256 repairDepositsAttoRep)',
		'function lens() view returns (address)',
		'function unclaimedRepairAuctionBids(address owner) view returns (uint256)',
		'function originUniverseId() view returns (uint256)',
		'function underwriterLedger(uint256 universeId) view returns (address)',
		'function collateralCustody() view returns (address)',
		'function annualFeeBps() view returns (uint256)',
		'function minimumPurchaseFeeRawCollateral() view returns (uint256)',
		'function minimumCommitmentRawCollateral() view returns (uint256)',
		'function purchaseFeePeriod() view returns (uint48)',
		'function resolutionFeePeriod() view returns (uint48)',
		'function priceFeed(uint256 universeId) view returns (address)',
		'function acceptedExposureLimitRawCollateral() view returns (uint256)',
		'function claimLedger() view returns (address)',
		'function minimumOutcomeExchangeRate() view returns (uint256)',
		'function checkpoint()',
		'function ownerAccount(address owner) view returns ((uint256 freeAttoRep,uint256 feesRawCollateral,uint256 targetHealthFactorBps,uint96 positionId) account)',
		'function accountOf(uint96 id) view returns ((address owner,uint96 batch,uint256 rep,uint256 commitment,uint256 maxHealthyPrice,uint256 releasedRep,uint256 feesRawCollateral,uint256 targetCommitment) account)',
		'function deposit(uint256 amount)',
		'function depositAndSetHealthTarget(uint256 amount,uint256 targetHealthFactorBps)',
		'function withdrawPrincipal(uint256 amount,address recipient)',
		'function setHealthTarget(uint256 targetHealthFactorBps)',
		'function setCommitment(uint256 commitment) returns (uint96)',
		'function setCommitmentWithReport(uint256 reportId,uint256 commitment) returns (uint96)',
		'function tryExecuteReduction(uint96 id)',
		'function settleFreeCut(uint96 id)',
		'function claimEarnings(address recipient)',
		'function takeOverBatch((uint96 positionId,(uint256 commitment,uint256 minimumReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,uint96 expectedSourceBatch) bounds) request)[] legs)',
		'function takeOverWithBounds(uint96 id,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,uint96 expectedSourceBatch) bounds) returns (uint96)',
		'function takeOverRepairAuctionBid(uint256 bidId,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,uint96 expectedSourceBatch) bounds) returns (uint96)',
	]),
]

type SecurityPoolCapitalOwner = {
	freeAttoRep: bigint
	feesRawCollateral: bigint
	targetHealthFactorBps: bigint
	positionId: bigint
}
type SecurityPoolReductionPreview = {
	status: 'no-request' | 'imports-open' | 'demand-exceeds-healthy' | 'earlier-requests' | 'insufficient-spare' | 'ready' | 'liquidating'
	effectiveCurrentBatch: bigint
	healthyCommitment: bigint
	spareCommitment: bigint
	queuedAheadCommitment: bigint
	commitmentReduction: bigint
	releasedRep: bigint
}
type SecurityPoolTakeoverBounds = {
	maximumOwnerPrincipal: bigint
	maximumOwnerCommitment: bigint
	expectedTargetHealthFactorBps: bigint
	expectedAcceptedPriceEpoch: bigint
	expectedSourceBatch: bigint
}
type SecurityPoolCapitalPosition = {
	id: bigint
	owner: Address
	batch: bigint
	rep: bigint
	commitment: bigint
	maxHealthyPrice: bigint
	releasedRep: bigint
	feesRawCollateral: bigint
	liquidationTerms?: readonly [bigint, bigint, bigint] | undefined
	liquidationStarted: bigint
	takeoverRewardPaidAttoRep?: bigint
	/** REP the owner added during this liquidation without ending it. */
	repairDepositsAttoRep?: bigint | undefined
	liquidationElapsed?: bigint
	/** Fee the sponsor of the report behind the reward clock can still earn from takeovers. */
	reporterBudget?: SecurityPoolReporterBudget | undefined
	targetCommitment: bigint
	/** Advisory at this snapshot block, before the next ledger checkpoint. */
	reductionPreview: SecurityPoolReductionPreview | undefined
}
export type SecurityPoolCapitalSnapshot = {
	/**
	 * The owner's repair auction bids not yet claimed. Their winning lots are not part of this account until claimed,
	 * and the owner cannot choose a branch in a later fork while any remain.
	 */
	unclaimedRepairAuctionBids: bigint
	chainId: number
	blockNumber: bigint
	blockHash: Hex
	timestamp: bigint
	securityPool: Address
	owner: Address
	universeId: bigint
	underwriterLedger: Address
	priceFeed: Address
	commitmentIndex: Address
	repToken: Address
	acceptedPrice: bigint
	conservativePrice: bigint
	liquidationPrice: bigint
	ownerConservativePrice: bigint
	oracleExposureLimitRawCollateral: bigint
	securityMultiplierBps: bigint
	priceValidUntil: bigint
	priceValid: boolean
	demandRawCollateral: bigint
	totalPledgedAttoRep: bigint
	totalCommitmentRawCollateral: bigint
	healthyCommitmentRawCollateral: bigint
	/** Purchasable capacity after reduction reservations and cash-backing checks. */
	availableMintCapacityRawCollateral: bigint
	totalFreeAttoRep: bigint
	currentBatch: bigint
	nextBatch: bigint
	forkTime: bigint
	/** The fork coordinator reports both deadlines as zero until this universe has forked and the pool's own branch is ready. */
	forkChoiceDeadline: bigint
	forkRecapitalizationDeadline: bigint
	frozen: boolean
	importing: boolean
	forkChoiceExported: boolean
	ownerAccount: SecurityPoolCapitalOwner
	positions: SecurityPoolCapitalPosition[]
	/** All deposited principal, including principal released by a lazy reduction. */
	ownerPrincipalAttoRep: bigint
	ownerCommitmentRawCollateral: bigint
	/** Canonical safe withdrawal allowance at the snapshot block. */
	withdrawableAttoRep: bigint
	/** Fees already credited by the index; the next checkpoint may add earnings. */
	accruedFeesRawCollateral: bigint
	economics: SecurityPoolEconomicsConfig
}

/**
 * Size a voluntary commitment increase to cover the pool's current backing gap.
 * Only suggest growth for an unencumbered, fully backed position or a new one.
 * This is a draft, not an authorization. Check REP funding, the saved health
 * target and any funded report against a fresh snapshot before submission.
 */
export function securityPoolBackingOpportunity(snapshot: SecurityPoolCapitalSnapshot) {
	if (!snapshot.priceValid || snapshot.conservativePrice === 0n || snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return undefined
	const shortageRawCollateral = snapshot.demandRawCollateral - snapshot.healthyCommitmentRawCollateral
	if (shortageRawCollateral <= 0n) return undefined
	const position = snapshot.positions.find(item => item.id === snapshot.ownerAccount.positionId && item.commitment > 0n)
	if (snapshot.ownerCommitmentRawCollateral > 0n && position === undefined) return undefined
	if (position !== undefined && (position.batch !== 0n || position.liquidationStarted !== 0n || position.maxHealthyPrice < snapshot.conservativePrice)) return undefined
	// The minimum applies to the resulting position, not to the increment.
	const current = snapshot.ownerCommitmentRawCollateral
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const suggestedCommitmentRawCollateral = current + shortageRawCollateral < minimum ? minimum : current + shortageRawCollateral
	const exposure = snapshot.totalCommitmentRawCollateral - current + suggestedCommitmentRawCollateral
	return { shortageRawCollateral, suggestedCommitmentRawCollateral, requiresFundedReport: exposure > snapshot.oracleExposureLimitRawCollateral }
}

function positive(value: unknown, label: string, bits = 256) {
	const decoded = decodeUint(value, label, bits)
	if (decoded === 0n) throw new Error(`${label} must be positive.`)
	return decoded
}
function healthTarget(value: unknown, label = 'Health target') {
	const target = decodeUint(value, label)
	if (target < minimumSecurityPoolHealthFactorBps) throw new Error(minimumHealthMessage())
	return target
}
function reductionStatus(value: unknown): SecurityPoolReductionPreview['status'] {
	switch (value) {
		case 0n:
			return 'no-request'
		case 1n:
			return 'imports-open'
		case 2n:
			return 'demand-exceeds-healthy'
		case 3n:
			return 'earlier-requests'
		case 4n:
			return 'insufficient-spare'
		case 5n:
			return 'ready'
		case 6n:
			return 'liquidating'
		default:
			throw new Error('Invalid commitment reduction preview status.')
	}
}
function reductionPreview(value: unknown): SecurityPoolReductionPreview {
	const [status, batch, healthy, spare, ahead, reduction, rep] = decodeFields(value, ['status', 'effectiveCurrentBatch', 'healthyCommitment', 'spareCommitment', 'queuedAheadCommitment', 'commitmentReduction', 'releasedRep'], 'Invalid capital accounting response.')
	return {
		status: reductionStatus(status),
		effectiveCurrentBatch: decodeUint(batch, 'Current reduction batch ID', 96),
		healthyCommitment: decodeUint(healthy, 'Projected backed commitment'),
		spareCommitment: decodeUint(spare, 'Preview spare commitment'),
		queuedAheadCommitment: decodeUint(ahead, 'Earlier reserved reductions'),
		commitmentReduction: decodeUint(reduction, 'Commitment reduction'),
		releasedRep: decodeUint(rep, 'REP to release'),
	}
}
function ownerAccount(value: unknown): SecurityPoolCapitalOwner {
	const [free, fees, health, id] = decodeFields(value, ['freeAttoRep', 'feesRawCollateral', 'targetHealthFactorBps', 'positionId'], 'Invalid capital accounting response.')
	return {
		freeAttoRep: decodeUint(free, 'Free REP'),
		feesRawCollateral: decodeUint(fees, 'Collateral earnings'),
		targetHealthFactorBps: decodeUint(health, 'Health target'),
		positionId: decodeUint(id, 'Position ID', 96),
	}
}

type CapitalRequest = { owner: Address; underwriterLedger: Address }
function request(parameters: CapitalRequest, functionName: string, args: readonly AbiValue[] = [], value = 0n) {
	return { account: decodeAddress(parameters.owner, 'Owner'), to: decodeAddress(parameters.underwriterLedger, 'Capital contract'), value: decodeUint(value, 'Transaction value'), data: encodeFunctionData({ abi, functionName, args }) }
}

export function buildSecurityPoolCapitalDepositRequest(parameters: CapitalRequest & { amountAttoRep: bigint }) {
	return request(parameters, 'deposit', [positive(parameters.amountAttoRep, 'REP deposit')])
}
export function buildSecurityPoolCapitalWithdrawPrincipalRequest(parameters: CapitalRequest & { amountAttoRep: bigint; recipient?: Address }) {
	return request(parameters, 'withdrawPrincipal', [positive(parameters.amountAttoRep, 'REP withdrawal'), decodeAddress(parameters.recipient ?? parameters.owner, 'Recipient')])
}
export function buildSecurityPoolCapitalSetHealthRequest(parameters: CapitalRequest & { targetHealthFactorBps: bigint }) {
	return request(parameters, 'setHealthTarget', [healthTarget(parameters.targetHealthFactorBps)])
}
export function buildSecurityPoolCapitalDepositAndSetHealthRequest(parameters: CapitalRequest & { amountAttoRep: bigint; targetHealthFactorBps: bigint }) {
	const amountAttoRep = positive(parameters.amountAttoRep, 'REP deposit')
	return request(parameters, 'depositAndSetHealthTarget', [amountAttoRep, healthTarget(parameters.targetHealthFactorBps)])
}
/**
 * Sets the owner's whole commitment. Raising or keeping it applies at once. Lowering can remove unbacked commitment
 * immediately at a fresh price when it meets the economic minimum and capacity permits; a smaller deficit queues the
 * whole reduction, for partial and full exits alike. A report id prices growth only.
 */
export function buildSecurityPoolCapitalSetCommitmentRequest(parameters: CapitalRequest & { commitment: bigint; reportId?: bigint }) {
	const commitment = decodeUint(parameters.commitment, 'Commitment')
	return parameters.reportId === undefined ? request(parameters, 'setCommitment', [commitment]) : request(parameters, 'setCommitmentWithReport', [decodeUint(parameters.reportId, 'Report ID'), positive(commitment, 'Commitment')])
}
export function buildSecurityPoolCapitalTryExecuteReductionRequest(parameters: CapitalRequest & { positionId: bigint }) {
	return request(parameters, 'tryExecuteReduction', [positive(decodeUint(parameters.positionId, 'Position ID', 96), 'Position ID')])
}
/** Pays collateral earnings to `recipient`, defaulting to the owner, so a token that refuses the owner cannot strand them. */
export function buildSecurityPoolCapitalClaimEarningsRequest(parameters: CapitalRequest & { recipient?: Address }) {
	return request(parameters, 'claimEarnings', [decodeAddress(parameters.recipient ?? parameters.owner, 'Recipient')])
}
type TakeoverTerms = { commitment: bigint; minimumTakeoverReward: bigint; maximumOwnAttoRep: bigint; bounds: SecurityPoolTakeoverBounds }

type TakeoverLeg = TakeoverTerms & { positionId: bigint }

function takeoverTerms(parameters: TakeoverTerms) {
	const bounds = parameters.bounds
	const expectedTargetHealthFactorBps = healthTarget(bounds.expectedTargetHealthFactorBps, 'Expected health target')
	return [
		positive(parameters.commitment, 'Takeover commitment'),
		decodeUint(parameters.minimumTakeoverReward, 'Minimum takeover reward'),
		decodeUint(parameters.maximumOwnAttoRep, 'Maximum own REP'),
		[
			decodeUint(bounds.maximumOwnerPrincipal, 'Maximum pledged REP'),
			decodeUint(bounds.maximumOwnerCommitment, 'Maximum owner commitment'),
			expectedTargetHealthFactorBps,
			decodeUint(bounds.expectedAcceptedPriceEpoch, 'Expected price update ID'),
			decodeUint(bounds.expectedSourceBatch, 'Expected reduction batch ID', 96),
		],
	] as const
}

/** Bind an automated acquisition to its quoted price epoch, owner policy and final exposure. */
export function buildSecurityPoolCapitalTakeOverWithBoundsRequest(parameters: CapitalRequest & TakeoverLeg) {
	return request(parameters, 'takeOverWithBounds', [positive(parameters.positionId, 'Position ID', 96), ...takeoverTerms(parameters)])
}

/** A winning bid uses its full-width auction ID until the ledger claims it. */
export function buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest(parameters: CapitalRequest & TakeoverTerms & { bidId: bigint }) {
	return request(parameters, 'takeOverRepairAuctionBid', [positive(parameters.bidId, 'Bid ID'), ...takeoverTerms(parameters)])
}

/** Simulate the full transaction before signing. Each leg runs against the prior leg's updated state. */
export function buildSecurityPoolCapitalTakeOverBatchRequest(parameters: CapitalRequest & { legs: readonly TakeoverLeg[] }) {
	if (parameters.legs.length === 0 || parameters.legs.length > 8) throw new Error('A takeover batch requires one to eight positions.')
	const legs = parameters.legs.map(leg => [positive(leg.positionId, 'Position ID', 96), takeoverTerms(leg)])
	return request(parameters, 'takeOverBatch', [legs])
}

/** Apply a fully restorative cut without acquiring any commitment. */
export function buildSecurityPoolCapitalSettleFreeCutRequest(parameters: CapitalRequest & { positionId: bigint }) {
	return request(parameters, 'settleFreeCut', [positive(parameters.positionId, 'Position ID', 96)])
}

/**
 * What `claimEarnings` pays at the snapshot block. It checkpoints first, so a passive owner's earnings stay uncredited
 * until then. One `eth_call` runs that checkpoint and the reads that depend on it without keeping any state change.
 */
export async function loadSecurityPoolClaimableEarnings(
	snapshot: Pick<SecurityPoolCapitalSnapshot, 'blockNumber' | 'underwriterLedger' | 'commitmentIndex' | 'owner' | 'ownerAccount'>,
	multicall: (contracts: readonly { address: Address; abi: typeof abi; functionName: string; args: readonly AbiValue[] }[], blockNumber: bigint) => Promise<readonly unknown[]>,
) {
	const positionId = snapshot.ownerAccount.positionId
	// Unclaimed repair auction lots keep their earnings per bid until claimed, so they are not paid here.
	const values = await multicall(
		[{ address: snapshot.underwriterLedger, abi, functionName: 'checkpoint', args: [] }, { address: snapshot.underwriterLedger, abi, functionName: 'ownerAccount', args: [snapshot.owner] }, ...(positionId === 0n ? [] : [{ address: snapshot.commitmentIndex, abi, functionName: 'accountOf', args: [positionId] }])],
		snapshot.blockNumber,
	)
	const [ownerValue, positionValue] = values.slice(1)
	const account = ownerAccount(ownerValue)
	if (positionValue === undefined) return { feesRawCollateral: account.feesRawCollateral }
	const [fees] = decodeFields(positionValue, ['feesRawCollateral'], 'Invalid capital accounting response.')
	return { feesRawCollateral: account.feesRawCollateral + decodeUint(fees, 'Collateral earnings') }
}

/** All reads share one block. A position is only read when an owner is supplied. */
export async function loadSecurityPoolCapitalSnapshot(parameters: { client: SecurityPoolReadClient; securityPool: Address; owner?: Address | undefined; universeId?: bigint; blockNumber?: bigint }): Promise<SecurityPoolCapitalSnapshot> {
	const { client } = parameters
	const securityPool = decodeAddress(parameters.securityPool, 'Security pool')
	const owner = parameters.owner === undefined ? undefined : decodeAddress(parameters.owner, 'Owner')
	const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock(parameters.blockNumber === undefined ? undefined : { blockNumber: parameters.blockNumber })])
	if (!Number.isSafeInteger(chainId) || chainId <= 0 || block.number === undefined || block.hash === undefined) throw new Error('A confirmed block is required for capital accounting.')
	const blockNumber = block.number
	const read = (target: Address, functionName: string, args: readonly AbiValue[] = []) => client.readContract({ address: target, abi, functionName, args, blockNumber })
	const universe = parameters.universeId === undefined ? read(securityPool, 'originUniverseId').then(value => decodeUint(value, 'Universe ID', 256)) : Promise.resolve(decodeUint(parameters.universeId, 'Universe ID', 256))
	const readStates = async () => {
		const universeId = await universe
		const underwriterLedger = decodeAddress(await read(securityPool, 'underwriterLedger', [universeId]), 'Capital contract')
		const lens = decodeAddress(await read(underwriterLedger, 'lens'), 'Capital lens')
		const states = await Promise.all([read(lens, 'poolState', [underwriterLedger]), owner === undefined ? undefined : read(lens, 'ownerState', [underwriterLedger, owner])])
		return { universeId, underwriterLedger, states }
	}
	const readOutcomeRate = async () => {
		const settlement = decodeAddress(await read(securityPool, 'collateralCustody'), 'Settlement contract')
		const claimLedger = decodeAddress(await read(settlement, 'claimLedger'), 'Payout records')
		return read(claimLedger, 'minimumOutcomeExchangeRate')
	}
	const readOracle = async () => {
		const feedValue = await read(securityPool, 'priceFeed', [await universe])
		const exposureLimit = feedValue === zeroAddress ? 0n : await read(decodeAddress(feedValue, 'Shared price feed'), 'acceptedExposureLimitRawCollateral')
		return { feedValue, exposureLimit }
	}
	// Attach every branch to one aggregate immediately. Only canonical address dependencies serialize reads.
	const [{ universeId, underwriterLedger, states }, minimumOutcomeRate, { feedValue, exposureLimit }, annualFeeBps, minimumFee, minimumCommitment, purchaseFeePeriod, resolutionFeePeriod] = await Promise.all([
		readStates(),
		readOutcomeRate(),
		readOracle(),
		read(securityPool, 'annualFeeBps'),
		read(securityPool, 'minimumPurchaseFeeRawCollateral'),
		read(securityPool, 'minimumCommitmentRawCollateral'),
		read(securityPool, 'purchaseFeePeriod'),
		read(securityPool, 'resolutionFeePeriod'),
	])
	const [poolValue, ownerStateValue] = states
	const [pool, poolUniverse, indexValue, tokenValue, multiplier, price, conservative, liquidation, _epoch, validUntil, valid, demand, free, _pendingCredit, totalRep, totalK, healthyK, current, next, _lastPosition, availableCapacity, forkTimeValue, choiceDeadlineValue, recapitalizationDeadlineValue, frozen, importing] =
		decodeFields(
			poolValue,
			[
				'securityPool',
				'universeId',
				'commitmentIndex',
				'repToken',
				'securityMultiplierBps',
				'acceptedPrice',
				'conservativePrice',
				'liquidationPrice',
				'acceptedPriceEpoch',
				'priceValidUntil',
				'priceValid',
				'demandRawCollateral',
				'totalFreeAttoRep',
				'pendingCreditAttoRep',
				'totalPledgedAttoRep',
				'totalCommitmentRawCollateral',
				'healthyCommitmentRawCollateral',
				'currentBatch',
				'nextBatch',
				'lastPositionId',
				'availableMintCapacityRawCollateral',
				'forkTime',
				'forkChoiceDeadline',
				'forkRecapitalizationDeadline',
				'frozen',
				'importing',
			],
			'Invalid capital pool snapshot.',
		)
	if (decodeAddress(pool, 'Security pool') !== securityPool || decodeUint(poolUniverse, 'Universe ID', 256) !== universeId) throw new Error('Capital pool snapshot identity mismatch.')
	const commitmentIndex = decodeAddress(indexValue, 'Pool capacity contract')

	let account: SecurityPoolCapitalOwner = { freeAttoRep: 0n, feesRawCollateral: 0n, targetHealthFactorBps: 0n, positionId: 0n }
	let principal: unknown = 0n
	let commitment: unknown = 0n
	let withdrawable: unknown = 0n
	let ownerPrice: unknown = 0n
	let exported: unknown = false
	let unclaimedBids: unknown = 0n
	const positions: SecurityPoolCapitalPosition[] = []
	let accruedFeesRawCollateral = 0n
	if (owner !== undefined) {
		const [ownerValue, position, deposited, pledged, allowance, ownerFloor, creditedFees, isExported, unclaimed, started, elapsed, paid, reduction] = decodeFields(
			ownerStateValue,
			['account', 'position', 'principal', 'commitment', 'withdrawable', 'ownerConservativePrice', 'accruedFeesRawCollateral', 'forkChoiceExported', 'unclaimedRepairAuctionBids', 'liquidationStarted', 'liquidationElapsed', 'takeoverRewardPaidAttoRep', 'reduction'],
			'Invalid capital owner snapshot.',
		)
		account = ownerAccount(ownerValue)
		principal = deposited
		commitment = pledged
		withdrawable = allowance
		ownerPrice = ownerFloor
		exported = isExported
		unclaimedBids = unclaimed
		accruedFeesRawCollateral = decodeUint(creditedFees, 'Credited collateral fees')
		if (account.positionId !== 0n) {
			const [holder, batch, rep, positionCommitment, maximum, released, fees, remaining] = decodeFields(position, ['owner', 'batch', 'rep', 'commitment', 'maxHealthyPrice', 'releasedRep', 'feesRawCollateral', 'targetCommitment'], 'Invalid capital accounting response.')
			if (decodeAddress(holder, 'Position owner') !== owner) throw new Error('Capital position belongs to another owner.')
			const batchId = decodeUint(batch, 'Reduction batch ID', 96)
			const liveCommitment = decodeUint(positionCommitment, 'Commitment')
			const liquidationStarted = decodeUint(started, 'Liquidation start', 48)
			let liquidationTerms: SecurityPoolCapitalPosition['liquidationTerms']
			let reporterBudget: SecurityPoolCapitalPosition['reporterBudget']
			let repairDepositsAttoRep: bigint | undefined
			if (liquidationStarted !== 0n) {
				const [trigger, repair, spare, , , reporter, budget, repairDeposits] = decodeFields(
					await read(commitmentIndex, 'liquidationTerms', [account.positionId]),
					['liquidation', 'conservative', 'spare', 'elapsed', 'paidAttoRep', 'reporter', 'reporterBudgetAttoRep', 'repairDepositsAttoRep'],
					'Invalid liquidation terms',
				)
				liquidationTerms = [decodeUint(trigger, 'Liquidation price'), decodeUint(repair, 'Price for required backing'), decodeUint(spare, 'Spare commitment')]
				reporterBudget = { reporter: decodeAddress(reporter, 'Price reporter', true), attoRep: decodeUint(budget, 'Reporter fee budget', 96) }
				repairDepositsAttoRep = decodeUint(repairDeposits, 'Partial owner deposits')
			}
			positions.push({
				id: account.positionId,
				owner,
				batch: batchId,
				rep: decodeUint(rep, 'Pledged REP'),
				commitment: liveCommitment,
				maxHealthyPrice: decodeUint(maximum, 'Maximum healthy price'),
				releasedRep: decodeUint(released, 'Released REP'),
				feesRawCollateral: decodeUint(fees, 'Collateral earnings'),
				targetCommitment: decodeUint(remaining, 'Remaining commitment'),
				liquidationStarted,
				liquidationTerms,
				reporterBudget,
				repairDepositsAttoRep,
				liquidationElapsed: decodeUint(elapsed, 'Liquidation elapsed'),
				takeoverRewardPaidAttoRep: decodeUint(paid, 'Takeover reward paid'),
				reductionPreview: batchId !== 0n && liveCommitment !== 0n ? reductionPreview(reduction) : undefined,
			})
		}
	}
	const ownerPrincipalAttoRep = decodeUint(principal, 'Position pledged REP')
	const withdrawableAttoRep = decodeUint(withdrawable, 'Withdrawable REP')
	if (withdrawableAttoRep > ownerPrincipalAttoRep) throw new Error('Withdrawal allowance exceeds pledged REP.')
	const forkTime = decodeUint(forkTimeValue, 'Fork time')
	const forkChoiceDeadline = decodeUint(choiceDeadlineValue, 'Fork choice deadline')
	const forkRecapitalizationDeadline = decodeUint(recapitalizationDeadlineValue, 'Fork recapitalization deadline')
	const isExported = decodeBool(exported, 'Invalid position migration status.')
	const isImporting = decodeBool(importing, 'Invalid incoming migration status.')
	const [finalChain, finalBlock] = await Promise.all([client.getChainId(), client.getBlock({ blockNumber })])
	if (finalChain !== chainId || finalBlock.hash !== block.hash) throw new Error('Chain changed while reading capital. Refresh and try again.')
	return {
		unclaimedRepairAuctionBids: decodeUint(unclaimedBids, 'Unclaimed repair auction bids'),
		chainId,
		blockNumber,
		blockHash: block.hash,
		timestamp: block.timestamp,
		securityPool,
		owner: owner ?? zeroAddress,
		universeId,
		underwriterLedger,
		priceFeed: feedValue === zeroAddress ? zeroAddress : decodeAddress(feedValue, 'Shared price feed'),
		commitmentIndex,
		repToken: decodeAddress(tokenValue, 'REP token'),
		acceptedPrice: decodeUint(price, 'Accepted price'),
		conservativePrice: decodeUint(conservative, 'Health price'),
		liquidationPrice: decodeUint(liquidation, 'Liquidation price'),
		ownerConservativePrice: decodeUint(ownerPrice, 'Owner collateral price'),
		oracleExposureLimitRawCollateral: decodeUint(exposureLimit, 'Oracle exposure limit'),
		securityMultiplierBps: decodeUint(multiplier, 'Security multiplier'),
		priceValidUntil: decodeUint(validUntil, 'Price expiry', 48),
		priceValid: decodeBool(valid, 'Price validity must be a boolean.'),
		demandRawCollateral: decodeUint(demand, 'Demand'),
		totalPledgedAttoRep: decodeUint(totalRep, 'Total pledged REP'),
		totalCommitmentRawCollateral: decodeUint(totalK, 'Total commitment'),
		healthyCommitmentRawCollateral: decodeUint(healthyK, 'Backed commitment'),
		availableMintCapacityRawCollateral: decodeUint(availableCapacity, 'Available mint capacity'),
		totalFreeAttoRep: decodeUint(free, 'Total free REP'),
		currentBatch: decodeUint(current, 'Current reduction batch ID', 96),
		nextBatch: decodeUint(next, 'Next reduction batch ID', 96),
		forkTime,
		forkChoiceDeadline,
		forkRecapitalizationDeadline,
		frozen: decodeBool(frozen, 'Invalid capital freeze status.'),
		importing: isImporting,
		forkChoiceExported: isExported,
		ownerAccount: account,
		positions,
		ownerPrincipalAttoRep,
		ownerCommitmentRawCollateral: decodeUint(commitment, 'Owner commitment'),
		withdrawableAttoRep,
		accruedFeesRawCollateral,
		economics: {
			annualFeeBps: decodeUint(annualFeeBps, 'Annual fee'),
			minimumPurchaseFeeRawCollateral: decodeUint(minimumFee, 'Minimum purchase fee'),
			minimumCommitmentRawCollateral: decodeUint(minimumCommitment, 'Minimum commitment'),
			minimumOutcomeRate: decodeUint(minimumOutcomeRate, 'Minimum outcome rate'),
			purchaseFeePeriod: decodeUint(purchaseFeePeriod, 'Purchase fee period', 48),
			resolutionFeePeriod: decodeUint(resolutionFeePeriod, 'Resolution fee period', 48),
		},
	}
}

/** The owner's unclaimed repair auction bids in one universe; while any remain, the owner cannot choose a branch of its fork. */
export async function loadSecurityPoolUnclaimedRepairAuctionBids(parameters: { client: SecurityPoolReadClient; securityPool: Address; owner: Address; universeId: bigint; blockNumber: bigint }) {
	const { client, blockNumber } = parameters
	const owner = decodeAddress(parameters.owner, 'Owner')
	const ledger = decodeAddress(await client.readContract({ address: decodeAddress(parameters.securityPool, 'Security pool'), abi, functionName: 'underwriterLedger', args: [decodeUint(parameters.universeId, 'Universe id', 256)], blockNumber }), 'Capital contract', true)
	if (ledger === zeroAddress) return 0n
	return decodeUint(await client.readContract({ address: ledger, abi, functionName: 'unclaimedRepairAuctionBids', args: [owner], blockNumber }), 'Unclaimed repair auction bids')
}
