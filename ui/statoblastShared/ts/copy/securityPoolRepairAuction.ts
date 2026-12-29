import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
export const title = 'Repair auction'
export const description = 'The highest payments per lot win. Each winning lot gives your position its commitment and the REP that backs it at the closing price.'
export const ownership = 'Winning lots normally join this wallet’s position and share its health target, losses and pending reductions. Lots in liquidation can stay separate. Bid from a fresh address to keep them separate.'
export const fairness = 'Winners pay what they bid. Equal payments fill in submission order. Payments beyond the branch shortfall are burned. Unfilled lots are refunded. Bids cannot be cancelled or changed.'
export const closingPrice = 'The closing price decides how much REP each lot gets, and a bid cannot set a REP minimum. Compare the latest accepted price with the market before you bid.'
export const connect = 'Connect a wallet to view and fund your auction bids.'
export const selectBranch = 'Select a fork branch first.'
export const noAuction = 'Start branch migration with a collateral shortfall and saleable REP first.'
export const loading = 'Checking auction funding…'
export const loadError = 'Unable to load this branch auction.'
export const contextChanged = 'Auction, wallet or network changed. Refresh and review again.'
export const fundingChanged = 'Auction funding changed. Refresh and review the new amounts.'
export const quoteError = 'Invalid auction bid funding.'
export const open = 'Open repair auction'
export const opening = 'Opening repair auction…'
export const closed = 'The auction bidding window is closed.'
export const openFirst = 'Open the auction after accepting a funded branch price report.'
export const status = 'Auction state'
export const states = { unopened: 'Awaiting opening', bidding: 'Accepting bids', waiting: 'Awaiting branch activation', finalized: 'Finalized' }
export const inventory = 'REP available for sale'
export const shortfall = 'Branch collateral shortfall'
export const lotCount = 'Number of lots'
export const lotHint = 'Positive whole lots only. Each winning lot becomes a commitment of the lot size shown above.'
export const lotsInvalid = 'Enter a positive whole number of lots.'
export const payment = (symbol: string) => `${symbol} you pay per lot`
export const paymentHint = (amount: string) => `Pay at least ${amount} per lot.`
export const paymentHintLoading = 'Checking the lowest payment.'
export const paymentHintUnopened = 'The minimum payment is set when the auction opens.'
export const paymentInvalid = (decimals: number) => `Enter a positive payment with up to ${decimals} decimal places.`
export const paymentTooLow = 'Raise your payment per lot first.'
export const clearingRep = 'REP per winning lot'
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
export const claimHint = 'Claim every bid, including bids that won nothing, before choosing a branch in a later fork. Anyone can start a claim. Use Claim bid to review a separate win still in liquidation.'
export const allBidsClaimed = 'All your bids are claimed.'
export const claimAfterClose = 'Bids can be claimed after the auction closes.'
export const claimIndividually = 'Use Claim bid to review each remaining bid separately.'
export const claimedStatus = 'Claimed'
const claimTiming = 'If someone separates winning lots before this transaction runs, it can use surplus pledged REP to meet your health target at a fresh price.'
export const claimBidReview = (id: bigint, winning: boolean, repeatClaim?: 'primary' | 'merge') => {
	if (repeatClaim === 'primary') return `Claim bid ${id} again as this wallet’s main position. Its liquidation continues.`
	if (repeatClaim === 'merge') return `Claim bid ${id} again. This uses surplus pledged REP from your healthy position to cover the remaining lots. The combined position must meet your health target at a fresh price.`
	return winning ? `Claim bid ${id}. Its winning lots join this wallet’s position unless they need to stay separate during liquidation. ${claimTiming}` : `Claim bid ${id}. It won nothing, so this only marks it claimed.`
}
export const claimAllReview = (batch: number, total: number, partial = false) => {
	if (partial) return `Claim ${batch} available ${batch === 1 ? 'bid' : 'bids'}. Check the remaining bids again after this transaction. ${claimTiming}`
	let scope = batch === 1 ? 'your unclaimed bid' : `all ${batch} of your unclaimed bids`
	if (batch < total) scope = `${batch} of your ${total} unclaimed bids now; claim again for the rest`
	return `Claim ${scope}. Winning lots can stay separate during liquidation. ${claimTiming}`
}
export const refresh = 'Refresh auction'
export const refreshing = 'Refreshing auction…'
export const busy = 'Wait for the current transaction.'
export const pages = (start: bigint, count: number, total: bigint) => `${start + (count === 0 ? 0n : 1n)}–${start + BigInt(count)} of ${total} bids`
export const bidReview = ({ lots, bidRawCollateral, paymentRawCollateralPerLot, commitmentRawCollateral }: { lots: bigint; bidRawCollateral: bigint; paymentRawCollateralPerLot: bigint; commitmentRawCollateral: bigint }, decimals = 18, symbol = 'collateral') => {
	const amount = (value: bigint) => `${formatUnits(value, decimals)} ${symbol}`
	return `Bid ${amount(bidRawCollateral)} for ${lots} ${lots === 1n ? 'lot' : 'lots'} at ${amount(paymentRawCollateralPerLot)} per lot. If every lot wins, you take on a ${amount(commitmentRawCollateral)} commitment and get the REP that backs it at the closing price, whatever that price is. Claim the bid to add both to your position. If you are outbid, you can get your collateral back early. Otherwise, unused collateral is refundable after closing.`
}

export const noAdmissiblePayment = 'This auction cannot accept another bid.'

export const inContention = 'In contention'
export const outbid = 'Outbid'
export const winning = 'Winning'
export const readTimeout = 'Auction read timed out. Try again.'
export const savedBids = 'Saved auction details'
export const recapitalizationDeadline = 'Recapitalization deadline'
export const paymentColumn = 'Payment'
export const lotsWonAndBid = 'Lots won / bid'
export const details = 'Bid details'
export const yourPayment = 'Your payment'
export const lowestWinningPayment = 'Lowest now'
export const minimumPayment = 'Auction minimum'
export const paymentScale = (symbol: string) => `Payment per lot, ${symbol}`
// Plain spaces let a long exact amount wrap before the unit on narrow screens.
export const paymentPerLot = (amount: string, symbol: string) => `${amount} ${symbol} per lot`
export const lotsForShortfall = (lots: bigint, value: string) => `${lots} ${lots === 1n ? 'lot' : 'lots'} of ${value} cover the shortfall`
export const bidLots = (lots: bigint) => `Your bid · ${lots} ${lots === 1n ? 'lot' : 'lots'}`
export const lotsAriaLabel = (summary: string, bid: string | undefined) => (bid === undefined ? summary : `${summary}. ${bid}`)
export const higherPaymentsFill = 'Higher payments already fill the auction.'
export const earlierBidsFill = 'Higher payments or earlier bids at the same payment take the available lots.'
export const lockedCollateral = (amount: string) => `${amount} locked until closing.`
export const collateralLocked = 'You lock until the auction closes'
export const commitmentIfFilled = 'Commitment you take on if fully filled'
export const repIfFilled = 'REP you get if fully filled, at the latest price'
export const approveCollateral = 'Adjust approval amount'
export const collateralUsed = (symbol: string) => `${symbol} used`
export const collateralRefundable = (symbol: string) => `${symbol} refundable`

export const approvalTitle = 'Approve auction collateral'
export const approvalNeedsAuction = 'Auction is unavailable. Refresh before approving collateral.'
