import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { abiForKind } from './abi-catalog.ts'
import { readCollateralMetadata } from './collateral-metadata.ts'
import { type AbiValue, type Address, getAddress, zeroAddress } from './ethereum.ts'
import type { StateRead } from './snapshots.ts'
import type { SystemContractKind } from './system-interfaces.ts'

const BPS = 10_000n

// viem returns a uint48 as a number and wider integers as bigint.
const quantity = (value: unknown, name: string): bigint => {
	if (typeof value === 'bigint' && value >= 0n) return value
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
	throw new Error(`${name} returned an invalid value`)
}
/** The health target the ledger enforces: a stored zero is the default 100% target (`_target` in SecurityPoolCapitalState). */
const effectiveTargetHealthFactorBps = (stored: bigint): bigint => (stored === 0n ? BPS : stored)
const flag = (value: unknown, name: string): boolean => {
	if (typeof value !== 'boolean') throw new Error(`${name} returned an invalid value`)
	return value
}
const address = (value: unknown, name: string): Address => {
	if (typeof value !== 'string') throw new Error(`${name} returned an invalid address`)
	return getAddress(value)
}
const tuple = (value: unknown, length: number, name: string): readonly unknown[] => {
	if (!Array.isArray(value) || value.length !== length) throw new Error(`${name} returned an invalid tuple`)
	return value
}
const struct = (value: unknown, name: string): Readonly<Record<string, unknown>> => {
	if (!isObjectRecord(value)) throw new Error(`${name} returned an invalid struct`)
	return value
}

const caller =
	(read: StateRead) =>
	(target: Address, kind: SystemContractKind, name: string, args: readonly AbiValue[] = []) => {
		const abi = abiForKind(kind)
		if (abi === undefined) throw new Error(`Missing capital snapshot ABI ${kind}`)
		return read(target, abi, name, args)
	}

// ERC20 metadata is optional. A failed read must not erase an otherwise valid capital snapshot.
const collateralOf = async (securityPool: Address, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	try {
		const token = address(await caller(read)(securityPool, 'securityPool', 'collateralToken'), 'collateralToken')
		return { collateral: await readCollateralMetadata(token, read) }
	} catch (error) {
		return { collateralMetadataError: errorMessage(error) }
	}
}

/**
 * How far a position's pledged REP is above the REP its commitment requires at the ledger's liquidation
 * price, in basis points. Below 10,000 the position is under the price at which a take-over is allowed.
 * A position without commitment, or a ledger that never accepted a price, has no health factor.
 */
const capitalHealthFactorBps = (pledgedAttoRep: bigint, requiredAttoRep: bigint | undefined): string | undefined => (requiredAttoRep === undefined || requiredAttoRep === 0n ? undefined : ((pledgedAttoRep * BPS) / requiredAttoRep).toString())

type LedgerState = {
	readonly lens: Address
	readonly pool: Readonly<Record<string, unknown>>
	readonly securityPool: Address
	readonly universeId: bigint
	readonly index: Address
	readonly multiplier: bigint
	readonly acceptedPrice: bigint
	readonly conservativePrice: bigint
	readonly liquidationPrice: bigint
	readonly priceValidUntil: bigint
	readonly priceValid: boolean
	readonly frozen: boolean
	readonly importing: boolean
	// Zoltar forked the universe: the ledger rejects every owner operation even before its `freeze()` call.
	readonly universeForked: boolean
}

const ledgerState = async (ledger: Address, read: StateRead): Promise<LedgerState> => {
	const call = caller(read)
	const lens = address(await call(ledger, 'securityPoolUnderwriterLedger', 'lens'), 'lens')
	const pool = struct(await call(lens, 'securityPoolCapitalLens', 'poolState', [ledger]), 'poolState')
	const index = address(pool['commitmentIndex'], 'commitmentIndex')
	if (index === zeroAddress) throw new Error('Underwriter ledger has no commitment index')
	return {
		lens,
		pool,
		securityPool: address(pool['securityPool'], 'securityPool'),
		universeId: quantity(pool['universeId'], 'universeId'),
		index,
		multiplier: quantity(pool['securityMultiplierBps'], 'securityMultiplierBps'),
		acceptedPrice: quantity(pool['acceptedPrice'], 'acceptedPrice'),
		conservativePrice: quantity(pool['conservativePrice'], 'conservativePrice'),
		liquidationPrice: quantity(pool['liquidationPrice'], 'liquidationPrice'),
		priceValidUntil: quantity(pool['priceValidUntil'], 'priceValidUntil'),
		priceValid: flag(pool['priceValid'], 'priceValid'),
		frozen: flag(pool['frozen'], 'frozen'),
		importing: flag(pool['importing'], 'importing'),
		universeForked: quantity(pool['forkTime'], 'forkTime') !== 0n,
	}
}

const ledgerFields = (state: LedgerState): Record<string, unknown> => ({
	securityPool: state.securityPool.toLowerCase(),
	universeId: state.universeId.toString(),
	securityMultiplierBps: state.multiplier.toString(),
	acceptedPrice: state.acceptedPrice.toString(),
	conservativePrice: state.conservativePrice.toString(),
	liquidationPrice: state.liquidationPrice.toString(),
	priceValidUntil: state.priceValidUntil.toString(),
	priceValid: state.priceValid,
	frozen: state.frozen,
	importing: state.importing,
	universeForked: state.universeForked,
})

/**
 * The fee state of one universe: the security pool's fee configuration, the ledger's fee streams with their two vesting
 * schedules (purchase fees and resolution fees), and the universe's collateral state in the security pool claim ledger. Fee reads are optional: a
 * failure is recorded beside an otherwise valid ledger snapshot instead of failing it.
 */
const universeFees = async (ledger: Address, state: LedgerState, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const call = caller(read)
	const streamKind = 'securityPoolCapitalFeeStreams'
	// One schedule's funded fees awaiting release at a checkpoint, the time both schedules are released through, and the schedule's vesting duration.
	const purchaseSchedule = 0n
	const resolutionSchedule = 1n
	const vesting = async (streams: Address, schedule: bigint) => {
		const [outstandingRawCollateral, releasedThrough, rewardDuration] = await Promise.all([call(streams, streamKind, 'outstandingRawCollateral', [schedule]), call(streams, streamKind, 'releasedThrough'), call(streams, streamKind, 'rewardDuration', [schedule])])
		return {
			outstandingRawCollateral: quantity(outstandingRawCollateral, 'outstandingRawCollateral').toString(),
			releasedThrough: quantity(releasedThrough, 'releasedThrough').toString(),
			durationSeconds: quantity(rewardDuration, 'rewardDuration').toString(),
		}
	}
	try {
		const [annualFeeBps, purchaseFeePeriod, resolutionFeePeriod, rawStreams, rawSettlement] = await Promise.all([
			call(state.securityPool, 'securityPool', 'annualFeeBps'),
			call(state.securityPool, 'securityPool', 'purchaseFeePeriod'),
			call(state.securityPool, 'securityPool', 'resolutionFeePeriod'),
			call(ledger, 'securityPoolUnderwriterLedger', 'feeStreams'),
			call(state.securityPool, 'securityPool', 'collateralCustody'),
		])
		const streams = address(rawStreams, 'feeStreams')
		const settlement = address(rawSettlement, 'settlement')
		const [purchaseVesting, resolutionVesting, rawClaimLedger, rawCollateralStateId] = await Promise.all([
			vesting(streams, purchaseSchedule),
			vesting(streams, resolutionSchedule),
			call(settlement, 'securityPoolCollateralCustody', 'claimLedger'),
			call(settlement, 'securityPoolCollateralCustody', 'collateralStateIds', [state.universeId]),
		])
		const claimLedger = address(rawClaimLedger, 'settlement.claimLedger')
		const collateralStateId = quantity(rawCollateralStateId, 'collateralStateIds')
		// ID zero means this universe has no collateral state to read.
		const collateralState = collateralStateId === 0n ? undefined : tuple(await call(claimLedger, 'securityPoolClaimLedger', 'collateralStates', [collateralStateId]), 14, 'collateralStates')
		return {
			fees: {
				annualFeeBps: quantity(annualFeeBps, 'annualFeeBps').toString(),
				purchaseFeePeriod: quantity(purchaseFeePeriod, 'purchaseFeePeriod').toString(),
				resolutionFeePeriod: quantity(resolutionFeePeriod, 'resolutionFeePeriod').toString(),
				feeStreams: streams.toLowerCase(),
				settlement: settlement.toLowerCase(),
				vestingOutstandingRawCollateral: purchaseVesting.outstandingRawCollateral,
				vestingReleasedThrough: purchaseVesting.releasedThrough,
				vestingDurationSeconds: purchaseVesting.durationSeconds,
				resolutionVestingOutstandingRawCollateral: resolutionVesting.outstandingRawCollateral,
				resolutionVestingReleasedThrough: resolutionVesting.releasedThrough,
				resolutionVestingDurationSeconds: resolutionVesting.durationSeconds,
				claimLedger: claimLedger.toLowerCase(),
				collateralStateId: collateralStateId.toString(),
				...(collateralState === undefined
					? {}
					: {
							cashRawCollateral: quantity(collateralState[0], 'collateralStates.rawCash').toString(),
							escrowedFeesRawCollateral: quantity(collateralState[2], 'collateralStates.escrowedFees').toString(),
							feesEnabled: flag(collateralState[10], 'collateralStates.feesEnabled'),
						}),
			},
		}
	} catch (error) {
		return { feeReadError: errorMessage(error) }
	}
}

/** One universe's underwriter ledger: the price it accepted, its aggregate principal and commitment, and the last position id it issued. */
export const underwriterLedgerSnapshot = async (ledger: Address, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const call = caller(read)
	const state = await ledgerState(ledger, read)
	const pool = state.pool
	const [controller, feed] = await Promise.all([call(state.securityPool, 'securityPool', 'forkController'), call(state.securityPool, 'securityPool', 'priceFeed', [state.universeId])])
	const totals = [pool['totalPledgedAttoRep'], pool['totalCommitmentRawCollateral'], pool['healthyCommitmentRawCollateral']]
	const commitment = quantity(totals[1], 'totals.commitment')
	const demand = quantity(pool['demandRawCollateral'], 'demandRawCollateral')
	const maturedDemand = quantity(pool['maturedDemandRawCollateral'], 'maturedDemandRawCollateral')
	const free = pool['totalFreeAttoRep']
	const pendingCredit = pool['pendingCreditAttoRep']
	const lastPositionId = pool['lastPositionId']
	// The fork coordinator keeps the pledged backing and commitment the ledger froze at the universe's fork.
	const fork = tuple(await call(address(controller, 'forkController'), 'securityPoolForkCoordinator', 'forks', [state.universeId]), 7, 'forks')
	return {
		...ledgerFields(state),
		commitmentIndex: state.index.toLowerCase(),
		priceFeed: address(feed, 'priceFeed').toLowerCase(),
		pledgedAttoRep: quantity(totals[0], 'totals.rep').toString(),
		commitmentRawCollateral: commitment.toString(),
		healthyCommitmentRawCollateral: quantity(totals[2], 'totals.healthy').toString(),
		demandRawCollateral: demand.toString(),
		maturedDemandRawCollateral: maturedDemand.toString(),
		// Commitment above demand, less the matured claims that every take-over reserves first. While it covers a position's deficit, the ledger restores that position by removing its unbacked commitment instead of allowing a take-over.
		spareCommitmentRawCollateral: (commitment + maturedDemand > demand ? commitment + maturedDemand - demand : 0n).toString(),
		totalFreeAttoRep: quantity(free, 'totalFreeAttoRep').toString(),
		pendingCreditAttoRep: quantity(pendingCredit, 'pendingCreditAttoRep').toString(),
		frozenBackingAttoRep: quantity(fork[0], 'forks.pledgedAttoRep').toString(),
		frozenCommitmentRawCollateral: quantity(fork[1], 'forks.commitment').toString(),
		lastPositionId: quantity(lastPositionId, 'lastPositionId').toString(),
		...(await universeFees(ledger, state, read)),
		...(await collateralOf(state.securityPool, read)),
	}
}

/**
 * The owner of one position id. The index never deletes a position, so its owner is a permanent fact: one
 * successful read identifies every event that names the id, including a position a fork imported silently.
 */
export const capitalPositionSnapshot = async (ledger: Address, positionId: bigint, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const call = caller(read)
	const index = address(await call(ledger, 'securityPoolUnderwriterLedger', 'commitmentIndex'), 'commitmentIndex')
	const owner = address(struct(await call(index, 'securityPoolCommitmentIndex', 'accountOf', [positionId]), 'accountOf')['owner'], 'accountOf.owner')
	if (owner === zeroAddress) throw new Error('Capital position does not exist')
	return { ledger: ledger.toLowerCase(), positionId: positionId.toString(), owner: owner.toLowerCase() }
}

type UnclaimedRepairAuctionLots = {
	readonly bidIds: readonly string[]
	readonly principal: bigint
	readonly commitment: bigint
	readonly earnedRawCollateral: bigint
	readonly liquidationStarted: bigint
}

/**
 * The owner's winning repair-auction lots that no claim has moved into its account yet, or undefined when there are none.
 * Lots exist only once the auction installed its unclaimed position, so the bidder's bids are listed through the auction position's auction
 * and read in one batched `repairAuctionPositions` call. Claimed bids and bids that won nothing
 * carry no lots.
 */
const unclaimedRepairAuctionLots = async (ledger: Address, adapter: Address, owner: Address, read: StateRead): Promise<UnclaimedRepairAuctionLots | undefined> => {
	const call = caller(read)
	const count = quantity(await call(adapter, 'securityPoolRepairAuction', 'bidderBidCount', [owner]), 'bidderBidCount')
	if (count === 0n) return undefined
	const indexes = Array.from({ length: Number(count) }, (_, index) => BigInt(index))
	const bidIds = await Promise.all(indexes.map(async index => quantity(await call(adapter, 'securityPoolRepairAuction', 'bidderBidId', [owner, index]), 'bidderBidId')))
	const positions = await call(address(await call(ledger, 'securityPoolUnderwriterLedger', 'lens'), 'lens'), 'securityPoolCapitalLens', 'repairAuctionPositions', [ledger, bidIds])
	if (!Array.isArray(positions) || positions.length !== bidIds.length) throw new Error('repairAuctionPositions returned an invalid list')
	let principal = 0n
	let commitment = 0n
	let earnedRawCollateral = 0n
	let liquidationStarted = 0n
	const unclaimedIds: string[] = []
	for (const [slot, bidId] of bidIds.entries()) {
		const bid = struct(positions[slot], 'repairAuctionPositions')
		if (address(bid['bidder'], 'repairAuctionPositions.bidder') !== owner) throw new Error('Auction bid bidder does not match capital owner')
		if (flag(bid['claimed'], 'repairAuctionPositions.claimed')) continue
		const bidPrincipal = quantity(bid['principal'], 'repairAuctionPositions.principal')
		const bidCommitment = quantity(bid['commitment'], 'repairAuctionPositions.commitment')
		const bidFees = quantity(bid['earnedRawCollateral'], 'repairAuctionPositions.earnedRawCollateral')
		// A full take-over can leave only fees in an isolated position.
		if (bidPrincipal === 0n && bidCommitment === 0n && bidFees === 0n) continue
		unclaimedIds.push(bidId.toString())
		principal += bidPrincipal
		commitment += bidCommitment
		earnedRawCollateral += bidFees
		// Isolated bids can have different clocks. Report the earliest active one.
		const started = quantity(bid['liquidationStarted'], 'repairAuctionPositions.liquidationStarted')
		if (started !== 0n && (liquidationStarted === 0n || started < liquidationStarted)) liquidationStarted = started
	}
	if (unclaimedIds.length === 0) return undefined
	return { bidIds: unclaimedIds, principal, commitment, earnedRawCollateral, liquidationStarted }
}

/** One owner's capital in one universe's ledger: principal, commitment, health and unclaimed earnings. */
export const capitalOwnerSnapshot = async (ledger: Address, owner: Address, read: StateRead): Promise<Readonly<Record<string, unknown>>> => {
	const call = caller(read)
	const state = await ledgerState(ledger, read)
	const kind = 'securityPoolUnderwriterLedger'
	const [rawOwner, rawAuctionPosition] = await Promise.all([call(state.lens, 'securityPoolCapitalLens', 'ownerState', [ledger, owner]), call(ledger, kind, 'unclaimedAuctionPosition')])
	const owned = struct(rawOwner, 'ownerState')
	const account = struct(owned['account'], 'ownerState.account')
	const collateral = [owned['principal'], owned['commitment'], owned['withdrawable']]
	const ownerPrice = owned['ownerConservativePrice']
	const auctionPosition = tuple(rawAuctionPosition, 8, 'unclaimedAuctionPosition')
	// The auction adapter owns the auction position's aggregate position in the index, but the ledger keeps its id in
	// `unclaimedAuctionPosition` and reports zero principal and commitment for the adapter itself.
	const adapter = address(auctionPosition[0], 'unclaimedAuctionPosition.adapter')
	const auctionPositionId = adapter === owner ? quantity(auctionPosition[1], 'unclaimedAuctionPosition.positionId') : 0n
	const positionId = auctionPositionId === 0n ? quantity(account['positionId'], 'ownerAccount.positionId') : auctionPositionId
	const freeAttoRep = quantity(account['freeAttoRep'], 'ownerAccount.freeAttoRep')
	let principal = quantity(collateral[0], 'ownerCollateral.principal')
	let commitment = quantity(collateral[1], 'ownerCollateral.commitment')
	let pledged = principal - freeAttoRep
	let unclaimedFeesRawCollateral = quantity(owned['accruedFeesRawCollateral'], 'ownerState.accruedFeesRawCollateral')
	let position: Record<string, unknown> = {}
	// Pending lots can sit in the aggregate auction position or a separate liquidating position. `ownerCollateral` covers only the
	// account's own position, so the unclaimed lots' REP, commitment and earnings are read per bid and added here once.
	const unclaimedBids = adapter === owner ? 0n : quantity(owned['unclaimedRepairAuctionBids'], 'unclaimedRepairAuctionBids')
	const pending = unclaimedBids === 0n || adapter === zeroAddress ? undefined : await unclaimedRepairAuctionLots(ledger, adapter, owner, read)
	principal += pending?.principal ?? 0n
	commitment += pending?.commitment ?? 0n
	if (positionId !== 0n) {
		const [rawPosition, started] = auctionPositionId === 0n ? [owned['position'], owned['liquidationStarted']] : await Promise.all([call(state.index, 'securityPoolCommitmentIndex', 'accountOf', [positionId]), call(ledger, kind, 'liquidationStarted', [positionId])])
		const indexed = struct(rawPosition, 'accountOf')
		const maxHealthyPrice = quantity(indexed['maxHealthyPrice'], 'accountOf.maxHealthyPrice')
		const liquidationStartedAt = quantity(started, 'liquidationStarted')
		pledged = quantity(indexed['rep'], 'accountOf.rep') + (pending?.principal ?? 0n)
		if (auctionPositionId !== 0n) {
			// Unclaimed winning bids: the auction position's REP and commitment are not yet split among the winning bidders.
			principal = pledged
			commitment = quantity(indexed['commitment'], 'accountOf.commitment')
		}
		// The index holds earnings the ledger has not yet moved to the owner's account.
		unclaimedFeesRawCollateral += (auctionPositionId === 0n ? 0n : quantity(indexed['feesRawCollateral'], 'accountOf.feesRawCollateral')) + (pending?.earnedRawCollateral ?? 0n)
		// The take-over condition belongs to this index position alone, not to the bidder's unclaimed auction lots.
		const belowLiquidationPrice = quantity(indexed['commitment'], 'accountOf.commitment') !== 0n && state.liquidationPrice !== 0n && maxHealthyPrice < state.liquidationPrice
		position = {
			maxHealthyPrice: maxHealthyPrice.toString(),
			releasedAttoRep: quantity(indexed['releasedRep'], 'accountOf.releasedRep').toString(),
			reductionBatch: quantity(indexed['batch'], 'accountOf.batch').toString(),
			targetCommitmentRawCollateral: quantity(indexed['targetCommitment'], 'accountOf.targetCommitment').toString(),
			liquidationStartedAt: liquidationStartedAt.toString(),
			belowLiquidationPrice,
			// What a take-over needs before the ledger removes unbacked commitment: an open universe and a started clock, even after price expiry.
			// The ledger first removes unbacked commitment without payment; if that restores health, the call succeeds with zero transfer.
			// The removal also depends on the public minimum commitment. An unclaimed auction position is taken over per bid, never as a whole.
			takeoverPreconditionsMet: auctionPositionId === 0n && liquidationStartedAt !== 0n && !state.frozen && !state.importing && !state.universeForked,
		}
	} else if (pending !== undefined) {
		// Before a claim the auction position holds the bids' commitment and shares out indexed fees per bid;
		// the bidder's own account may already hold fees from earlier positions.
		pledged += pending.principal
		unclaimedFeesRawCollateral += pending.earnedRawCollateral
		position['liquidationStartedAt'] = pending.liquidationStarted.toString()
	}
	// Every unclaimed bid, including one that won nothing, blocks the owner's fork-choice export until it is claimed.
	if (unclaimedBids !== 0n) position['repairAuctionUnclaimedBids'] = unclaimedBids.toString()
	if (pending !== undefined)
		position = {
			...position,
			repairAuctionPendingBidIds: pending.bidIds,
			repairAuctionPendingLiquidationStartedAt: pending.liquidationStarted.toString(),
			repairAuctionPendingPrincipalAttoRep: pending.principal.toString(),
			repairAuctionPendingCommitmentRawCollateral: pending.commitment.toString(),
			repairAuctionPendingEarnedRawCollateral: pending.earnedRawCollateral.toString(),
		}
	// The pure index formula at the protocol health floor; it rejects a zero price, so it is read only once a price exists.
	const required = commitment === 0n || state.liquidationPrice === 0n ? undefined : quantity(await call(state.index, 'securityPoolCommitmentIndex', 'requiredRep', [commitment, state.liquidationPrice, state.multiplier, BPS]), 'requiredRep')
	return {
		...ledgerFields(state),
		ledger: ledger.toLowerCase(),
		owner: owner.toLowerCase(),
		positionId: positionId.toString(),
		...(auctionPositionId === 0n ? {} : { unclaimedAuctionPosition: true, unclaimedAuctionPositionRemainingLots: quantity(auctionPosition[2], 'unclaimedAuctionPosition.remainingLots').toString() }),
		principalAttoRep: principal.toString(),
		commitmentRawCollateral: commitment.toString(),
		withdrawableAttoRep: quantity(collateral[2], 'ownerCollateral.withdrawable').toString(),
		freeAttoRep: freeAttoRep.toString(),
		pledgedAttoRep: pledged.toString(),
		targetHealthFactorBps: effectiveTargetHealthFactorBps(quantity(account['targetHealthFactorBps'], 'ownerAccount.targetHealthFactorBps')).toString(),
		unclaimedFeesRawCollateral: unclaimedFeesRawCollateral.toString(),
		ownerConservativePrice: quantity(ownerPrice, 'ownerConservativePrice').toString(),
		requiredAttoRep: required?.toString(),
		healthFactorBps: capitalHealthFactorBps(pledged, required),
		...position,
		...(await collateralOf(state.securityPool, read)),
	}
}
