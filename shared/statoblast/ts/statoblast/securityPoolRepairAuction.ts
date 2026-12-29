import { encodeFunctionData, formatEther, getAddress, isAddress, parseAbi, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolAuctionSnapshot } from './securityPoolAuctionRead.js'
export { loadSecurityPoolAuctionSnapshot, loadSecurityPoolAuctionClaimableBidIds, type SecurityPoolAuctionSnapshot, type SecurityPoolAuctionBid } from './securityPoolAuctionRead.js'

const abi = parseAbi([
	'function submitBid(uint256 lots,uint256 minimumAttoRepPerLot,uint256 maximumCash,uint256 deadline) returns (uint256 bidId)',
	'function refundBid(uint256 bidId,address recipient) returns (uint256 amountRawCollateral)',
	'function claimRepairAuctionBids(uint256[] bidIds) returns (uint96[] positionIds)',
])
function address(value: Address, label: string) {
	if (!isAddress(value) || getAddress(value) === zeroAddress) throw new Error(`${label} must be a nonzero address.`)
	return getAddress(value)
}
function uint(value: bigint, label: string, bits = 256) {
	if (typeof value !== 'bigint' || value < 0n || value >= 1n << BigInt(bits)) throw new Error(`${label} is out of range.`)
	return value
}
function requireAuction(snapshot: SecurityPoolAuctionSnapshot) {
	if (snapshot.auction === undefined) throw new Error('This branch has no repair auction.')
	return snapshot.auction
}

type SecurityPoolAuctionBidTerms = { lots: bigint; minimumAttoRepPerLot: bigint }

/**
 * Every bid funds only the exact collateral lots. Winning lots join the bidder's own
 * capital account; the owner chooses a health target there after the auction. No price
 * is checked: the REP a lot receives may be worth less than the lot costs.
 */
export function quoteSecurityPoolAuctionBid(snapshot: SecurityPoolAuctionSnapshot, terms: SecurityPoolAuctionBidTerms) {
	const auction = requireAuction(snapshot)
	if (auction.finalized || snapshot.timestamp >= auction.closesAt) throw new Error('This auction is not accepting bids.')
	const lots = uint(terms.lots, 'Bid lots')
	const minimumAttoRepPerLot = uint(terms.minimumAttoRepPerLot, 'Minimum REP per lot')
	if (lots === 0n || minimumAttoRepPerLot === 0n || minimumAttoRepPerLot % auction.repGrid !== 0n) throw new Error('Use positive whole lots and an exact REP price-grid multiple.')
	if (minimumAttoRepPerLot < auction.minimumBidAttoRepPerLot) throw new Error(`Ask for at least ${formatEther(auction.minimumBidAttoRepPerLot)} REP per lot.`)
	if (minimumAttoRepPerLot > auction.maximumBidAttoRepPerLot) throw new Error(`Ask for at most ${formatEther(auction.maximumBidAttoRepPerLot)} REP per lot. That is one lot’s share of the REP for sale.`)
	const bidRawCollateral = uint(lots * auction.lotRawCollateral, 'Bid collateral', 128)
	uint(auction.depositedRawCollateral + bidRawCollateral, 'Total bid collateral', 128)
	if (auction.maximumAdmissibleBidAttoRepPerLot < auction.minimumBidAttoRepPerLot) throw new Error('Better funded bids leave no admissible new limit.')
	if (minimumAttoRepPerLot > auction.maximumAdmissibleBidAttoRepPerLot) throw new Error(`Better funded bids exclude this limit. Use at most ${formatEther(auction.maximumAdmissibleBidAttoRepPerLot)} REP per lot.`)
	return {
		...terms,
		bidRawCollateral,
		minimumPrincipalAttoRep: uint(lots * minimumAttoRepPerLot, 'Minimum winning REP'),
		maximumPrice: { rawCollateral: auction.lotRawCollateral, attoRep: minimumAttoRepPerLot },
	}
}
export function buildSecurityPoolAuctionBidRequest(snapshot: SecurityPoolAuctionSnapshot, terms: SecurityPoolAuctionBidTerms) {
	const auction = requireAuction(snapshot)
	const quote = quoteSecurityPoolAuctionBid(snapshot, terms)
	if (snapshot.collateralAllowance < quote.bidRawCollateral) throw new Error('Collateral approval required.')
	if (snapshot.walletCollateral < quote.bidRawCollateral) throw new Error('Insufficient collateral for the bid.')
	return { account: snapshot.bidder, to: auction.address, value: 0n, data: encodeFunctionData({ abi, functionName: 'submitBid', args: [quote.lots, quote.minimumAttoRepPerLot, quote.bidRawCollateral, auction.closesAt] }) }
}
/** Why a bid cannot be claimed now, or undefined when it can. Anyone may claim any bid; the UI claims the bidder's own. */
export function securityPoolAuctionClaimReason(snapshot: SecurityPoolAuctionSnapshot, bidId: bigint): string | undefined {
	const auction = requireAuction(snapshot)
	const bid = auction.bids.find(candidate => candidate.id === uint(bidId, 'Bid ID'))
	if (bid === undefined) return 'Choose a bid from this auction page.'
	if (bid.claimed) return 'This bid is claimed.'
	if (bid.claimBlocked !== undefined) return bid.claimBlocked
	if (!bid.claimable) return 'This bid can be claimed after the auction closes.'
	if (auction.capitalImporting) return 'Bids can be claimed after the branch finishes importing capital.'
	return undefined
}
/**
 * Most bids one claim transaction carries. Sixteen winning claims measured about 8.8M gas,
 * about half the 2^24 per-transaction gas limit, leaving room for larger bid trees.
 */
export const MAX_REPAIR_AUCTION_CLAIM_BATCH = 16
/** The next claim batch of `bidIds`; `completes` says no bid is left for a later transaction. */
export const securityPoolAuctionClaimBatch = (bidIds: readonly bigint[]) => ({ bidIds: bidIds.slice(0, MAX_REPAIR_AUCTION_CLAIM_BATCH), completes: bidIds.length <= MAX_REPAIR_AUCTION_CLAIM_BATCH })
/**
 * Claims the given bids, at most `MAX_REPAIR_AUCTION_CLAIM_BATCH`, in one transaction. A winning bid's lots join the
 * bidder's capital account; a bid that won nothing is only marked claimed. Every bid must be claimed before its bidder
 * can choose a branch in a later fork.
 */
export function buildSecurityPoolAuctionMaterializeRequest(snapshot: SecurityPoolAuctionSnapshot, bidIds: readonly bigint[]) {
	requireAuction(snapshot)
	if (bidIds.length === 0) throw new Error('Choose at least one bid to claim.')
	if (bidIds.length > MAX_REPAIR_AUCTION_CLAIM_BATCH) throw new Error(`Claim at most ${MAX_REPAIR_AUCTION_CLAIM_BATCH} bids per transaction.`)
	if (new Set(bidIds).size !== bidIds.length) throw new Error('Choose each bid once.')
	const ordered = [...bidIds].sort((a, b) => {
		const distressed = (id: bigint) => Number((snapshot.auction?.bids.find(bid => bid.id === id)?.position?.liquidationStarted ?? 0n) !== 0n)
		return distressed(a) - distressed(b)
	})
	for (const bidId of ordered) {
		const reason = securityPoolAuctionClaimReason(snapshot, bidId)
		if (reason !== undefined) throw new Error(reason)
	}
	return { account: snapshot.bidder, to: snapshot.underwriterLedger, value: 0n, data: encodeFunctionData({ abi, functionName: 'claimRepairAuctionBids', args: [ordered] }) }
}
/**
 * Claims the bidder's bids that can be claimed now, across all pages: the first
 * `MAX_REPAIR_AUCTION_CLAIM_BATCH` of them, so the transaction always fits in a block.
 * Repeat for the rest.
 */
export function buildSecurityPoolAuctionClaimAllRequest(snapshot: SecurityPoolAuctionSnapshot, claimableBidIds: readonly bigint[]) {
	if (requireAuction(snapshot).capitalImporting) throw new Error('Bids can be claimed after the branch finishes importing capital.')
	if (claimableBidIds.length === 0) throw new Error(snapshot.auction?.mergeReason ?? 'No bids are waiting to be claimed.')
	if (new Set(claimableBidIds).size !== claimableBidIds.length) throw new Error('Choose each bid once.')
	const batch = securityPoolAuctionClaimBatch(claimableBidIds).bidIds
	return { account: snapshot.bidder, to: snapshot.underwriterLedger, value: 0n, data: encodeFunctionData({ abi, functionName: 'claimRepairAuctionBids', args: [batch.map(id => uint(id, 'Bid ID'))] }) }
}
/**
 * The unused collateral one bid returns to its bidder now: the whole bid once better bids exclude it before closing,
 * or its unfilled lots after closing. Each bid pays its refund once.
 */
export function quoteSecurityPoolAuctionRefund(snapshot: SecurityPoolAuctionSnapshot, bidId: bigint) {
	const auction = requireAuction(snapshot)
	const bid = auction.bids.find(candidate => candidate.id === uint(bidId, 'Bid ID'))
	if (bid === undefined) throw new Error('Choose a bid from this auction page.')
	if (bid.refundSettled) throw new Error('This bid’s unused collateral was already refunded.')
	if (!auction.finalized) {
		if (bid.earlyRefundRawCollateral === 0n) throw new Error('This bid may still win. Its collateral remains committed until closing.')
		return bid.earlyRefundRawCollateral
	}
	const refund = bid.fill?.refundRawCollateral ?? 0n
	if (refund === 0n) throw new Error('This bid has no unused collateral to refund.')
	return refund
}
/** The bidder takes back one bid's unused collateral, paid to `recipient`. */
export function buildSecurityPoolAuctionRefundRequest(snapshot: SecurityPoolAuctionSnapshot, bidId: bigint, recipient: Address) {
	const auction = requireAuction(snapshot)
	quoteSecurityPoolAuctionRefund(snapshot, bidId)
	return { account: snapshot.bidder, to: auction.address, value: 0n, data: encodeFunctionData({ abi, functionName: 'refundBid', args: [bidId, address(recipient, 'Refund recipient')] }) }
}
