import { formatEther, formatUnits } from '@zoltar/core-shared/evm/ethereum'
export const title = 'Repair auction'
export const description = 'Lowest REP asks win. Every winning lot gets the highest winning ask. Unsold lots leave the branch short of collateral.'
export const unsoldRep = 'REP not sold here goes to the owners who chose this branch, in proportion to their commitment. A bidder gets no share for its lots. If nobody chose this branch, that REP is burned.'
export const ownership = 'Winning lots normally join this wallet’s position and share its health target, losses and pending reductions. Lots in liquidation can stay separate. Bid from a fresh address to keep them separate.'
export const priceNotChecked = 'No REP price is checked. Compare your ask with the market. The less REP your lots win, the more REP you may have to add after the auction. The first price report after activation can start liquidation if the REP is worth too little. You can claim your lots and add REP before then.'
export const fairness = 'Equal asks fill in submission order. Unfilled lots are refunded. Bids cannot be cancelled or changed.'
export const connect = 'Connect a wallet to view and fund your auction bids.'
export const selectBranch = 'Select a fork branch first.'
export const noAuction = 'This branch has no repair auction.'
export const loading = 'Checking auction funding…'
export const loadError = 'Unable to load this branch auction.'
export const contextChanged = 'Auction, wallet or network changed. Refresh and review again.'
export const fundingChanged = 'Auction funding changed. Refresh and review the new amounts.'
export const quoteError = 'Invalid auction bid funding.'
export const closed = 'The auction bidding window is closed.'
export const status = 'Auction state'
export const states = { bidding: 'Accepting bids', waiting: 'Awaiting branch activation', finalized: 'Finalized' }
export const inventory = 'REP available for sale'
export const shortfall = 'Branch collateral shortfall'
export const lotCount = 'Number of lots'
export const lotHint = 'Positive whole lots only. Each winning lot becomes a collateral commitment of one lot.'
export const maximumAsk = 'Maximum ask per lot'
export const lotsInvalid = 'Enter a positive whole number of lots.'
export const minimumRep = 'REP you want per lot, at least'
export const priceHint = (grid: bigint | undefined) => (grid === undefined ? 'Checking REP price step.' : `Use multiples of ${formatEther(grid)} REP.`)
export const repInvalid = 'Enter a positive REP amount with up to 18 decimal places.'
export const clearingRep = 'Clearing REP per winning lot'
export const purchasedPrincipal = 'REP pledged at closing'
export const bid = 'Submit funded bid'
export const bidding = 'Submitting funded bid…'
export const yourBids = 'Your auction bids'
export const noBids = 'No bids from this wallet'
export const bidLabel = (id: bigint) => `Bid ${id}`
export const principal = 'REP pledged by this bid'
export const commitment = 'Current collateral commitment'
export const earnedEth = 'Unclaimed collateral fees'
export const funded = 'Winning lots'
export const noFill = 'No winning lots'
export const closedWithShortfall = 'No lots sold. Bid collateral is refundable. The branch activates with its collateral shortfall.'
export const partlySold = (filled: bigint, target: bigint) => `${filled} of ${target} lots sold. The rest of the collateral shortfall remains.`
export const refunded = 'This bid’s unused collateral was refunded.'
export const refund = 'Withdraw this bid’s refund'
export const refunding = 'Withdrawing bid refund…'
export const refundChanged = 'This bid’s refund changed. Refresh and review the new amount.'
export const refundReview = (amountAttoEth: bigint, decimals = 18, symbol = 'collateral') => `Withdraw this bid’s ${formatUnits(amountAttoEth, decimals)} ${symbol} of unused collateral to your wallet.`
export const unclaimedBids = 'Bids to claim'
export const claimBid = 'Claim bid'
export const claimingBid = 'Claiming bid…'
export const claimAvailableBids = 'Claim available bids'
export const claimAllBids = 'Claim all bids'
export const claimingAllBids = 'Claiming bids…'
export const claimHint = 'Claim every bid, including bids that won nothing, before you exit or choose a branch in a later fork. Before a fork, claiming a win can pledge all your free REP in this pool. First withdraw any you don’t want at risk. Use Claim bid to review a separate win still in liquidation.'
export const allBidsClaimed = 'All your bids are claimed.'
export const claimAfterClose = 'Bids can be claimed after the auction closes.'
export const claimIndividually = 'Use Claim bid to review each remaining bid separately.'
export const claimedStatus = 'Claimed'
const claimPledge = 'Before a fork, lots that join your position also pledge all your free REP in this pool if the position is fully backed.'
const claimTiming = 'If someone separates winning lots before this transaction runs, it can use surplus pledged REP to meet your health target at a fresh price.'
export const claimBidReview = (id: bigint, winning: boolean, repeatClaim?: 'primary' | 'merge') => {
	if (repeatClaim === 'primary') return `Claim bid ${id} again as this wallet’s main position. Its liquidation continues.`
	if (repeatClaim === 'merge') return `Claim bid ${id} again. This uses surplus pledged REP from your healthy position to cover the remaining lots. The combined position must meet your health target at a fresh price.`
	return winning ? `Claim bid ${id}. Its winning lots join this wallet’s position unless they need to stay separate during liquidation. ${claimPledge} ${claimTiming}` : `Claim bid ${id}. It won nothing, so this only marks it claimed.`
}
export const claimAllReview = (batch: number, total: number, partial = false) => {
	if (partial) return `Claim ${batch} available ${batch === 1 ? 'bid' : 'bids'}. Check the remaining bids again after this transaction. ${claimPledge} ${claimTiming}`
	let scope = batch === 1 ? 'your unclaimed bid' : `all ${batch} of your unclaimed bids`
	if (batch < total) scope = `${batch} of your ${total} unclaimed bids now; claim again for the rest`
	return `Claim ${scope}. Winning lots can stay separate during liquidation. ${claimPledge} ${claimTiming}`
}
export const refresh = 'Refresh auction'
export const refreshing = 'Refreshing auction…'
export const busy = 'Wait for the current transaction.'
export const pages = (start: bigint, count: number, total: bigint) => `${start + (count === 0 ? 0n : 1n)}–${start + BigInt(count)} of ${total} bids`
export const bidReview = (lots: bigint, bidRawCollateral: bigint, minimumAttoRepPerLot: bigint, decimals = 18, symbol = 'collateral') =>
	`Bid ${formatUnits(bidRawCollateral, decimals)} ${symbol} for ${lots} lots with at least ${formatEther(minimumAttoRepPerLot)} REP per winning lot. That REP backs the commitment of your winning lots. No REP price is checked. Claim the bid after closing to add the lots to your position. If your bid is outbid, you can get your collateral back early. Otherwise, unused collateral is refundable after closing.`

export const noAdmissibleLimit = 'No new bid can enter. Earlier bids at the lowest possible ask already fill every lot.'

export const inContention = 'In contention'
export const outbid = 'Outbid'
export const winning = 'Winning'
export const readTimeout = 'Auction read timed out. Try again.'
export const savedBids = 'Saved auction details'
export const recapitalizationDeadline = 'Recapitalization deadline'
export const ask = 'Ask'
export const lotsWonAndBid = 'Lots won / bid'
export const details = 'Bid details'
export const yourAsk = 'Your ask'
export const highestAsk = 'Highest now'
export const askScale = 'Your ask, REP per lot'
export const askAmount = (amount: string) => `${amount} REP per lot`
export const lotsForShortfall = (lots: bigint, value: string) => `${lots} ${lots === 1n ? 'lot' : 'lots'} of ${value} cover the shortfall`
export const bidLots = (lots: bigint) => `Your bid · ${lots} ${lots === 1n ? 'lot' : 'lots'}`
export const lotsAriaLabel = (summary: string, bid: string | undefined) => (bid === undefined ? summary : `${summary}. ${bid}`)
export const lowerAsksFill = 'Lower asks already fill the auction.'
export const earlierBidsFill = 'Better asks or earlier bids at the same ask take the available lots.'
export const lockedCollateral = (amount: string) => `${amount} locked until closing.`
export const collateralLocked = 'You lock until the auction closes'
export const repIfFilled = 'REP you get if fully filled, at least'
export const askLimit = (maximum: string) => `Allowed now · up to ${maximum} REP`
export const approveCollateral = 'Adjust approval amount'
export const collateralUsed = (symbol: string) => `${symbol} used`
export const collateralRefundable = (symbol: string) => `${symbol} refundable`

export const approvalTitle = 'Approve auction collateral'
export const approvalNeedsAuction = 'Auction is unavailable. Refresh before approving collateral.'
