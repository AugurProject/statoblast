import { readUnavailable } from './securityPool.js'

export const readTimeout = 'Price report read timed out. Try again.'
export const requirementsReadFailed = 'Unable to load price requirements.'
export const reportReadFailed = 'Unable to load the selected price report.'
export const savedReport = 'Saved report details'
const reportBaseFeeUnit = 'nanoETH/gas'
export const waitForBaseFee = 'Wait for the block base fee to fall to the report’s ceiling.'
export const formatSettlementReview = (baseFee: string | undefined, ceiling: string) =>
	`Settle the selected oracle report. The report’s base-fee ceiling is ${ceiling} ${reportBaseFeeUnit}. ${baseFee === undefined ? 'The current block base fee is unavailable.' : `The current block base fee is ${baseFee} ${reportBaseFeeUnit}.`} The transaction fails if the fee is above the ceiling at inclusion.`

// The report renders only once an account has been shown, so a missing target means it is reloading.
export const missingTarget = readUnavailable
export const waitForActivation = 'Price reports open when this branch activates.'
export const loading = 'Checking price requirements…'
export const noFeed = 'This universe has no shared price feed.'
export const closed = 'Price reporting closed when this universe forked.'
export const walletRep = 'Wallet REP'
export const insufficientRep = 'Insufficient REP to fund the report.'
export const request = 'Report a price'
export const requesting = 'Reporting a price…'
export const reportLoading = 'Loading this report…'
export const formatApprovalReview = (feed: string, amount: string, token: 'collateral' | 'rep', collateral: string) => `Allow this universe’s price feed ${feed} to spend up to ${amount} ${token === 'collateral' ? collateral : 'REP'} from your wallet. This sets the total allowance for reporting.`
export const formatRequestReview = (stake: string, rep: string, bounty: string, collateral: string, settlementGrowth: string) =>
	`Fund this REP price report with ${stake} ${collateral}, ${rep} REP and ${bounty} ETH bounty. The settler’s share grows from zero to the whole bounty over ${settlementGrowth}, and any rest returns to you. Both arrive as withdrawable OpenOracle credit. Disputes may change the token amounts returned to your wallet. An accepted price renews the shared price for this universe.`
export const reportPending = (id: bigint) => `Report #${id} is still pending.`
export const reportPendingNotice = (id: bigint) => `${reportPending(id)} You can prepare another now, but can open it only after report #${id} is accepted or rejected.`
export const priceInvalid = 'Enter a positive REP price.'
export const collateralHint = 'Leave blank to use the suggested collateral amount shown below.'
export const collateralInvalid = 'Enter a nonnegative collateral amount in the token’s precision.'
export const wrapAmount = 'ETH to wrap'
export const wrap = 'Wrap ETH for report'
export const wrapping = 'Wrapping ETH…'
export const noWrap = 'Your WETH balance already covers this report.'
export const insufficientEth = 'Insufficient ETH for wrapping and the report bounty.'
export const insufficientCollateral = 'Insufficient collateral to fund the report.'
export const approvalRequired = 'Approve both tokens before reporting a price.'
export const approveCollateral = 'Approve collateral for report'
export const approveRep = 'Approve REP for report'
export const validUntil = 'Price valid until'
export const pricePage = 'REP price'
export const priceCurrent = 'Current'
export const priceDue = 'Price due'
export const reportNewPrice = 'Report a new REP price'
export const acceptedPrice = 'Accepted REP price'
export const priceUnits = (collateral: string) => `REP per ${collateral}`
export const priceDraftLabel = (collateral: string) => `REP price (${priceUnits(collateral)})`
export const referencePrice = (reference: string) => `Last accepted: ${reference}`
export const suggestedStake = (minimum: string, suggested: string, collateral: string) => `Minimum ${minimum} ${collateral} · suggested ${suggested} ${collateral}`
export const minimumStake = (minimum: string, collateral: string) => `Minimum ${minimum} ${collateral}`
export const wrapStep = 'Wrap ETH'
export const approveStep = (symbol: string) => `Approve ${symbol}`
export const adjustAmount = 'Adjust amount'
export const stepComplete = 'Completed'
export const recoverStep = 'Recover'
export const settleReportStep = (id: bigint) => `Settle report #${id}`
export const settleEarns = <Amount>(amount: Amount, duration: string) => ['Anyone can settle. The payment grows from zero to ', amount, ` over ${duration}, and whoever funded the report gets the rest back.`]
export const settleEarnsNow = <Amount>(amount: Amount) => [' It pays ', amount, ' now.']
export const settleEarnsAll = <Amount>(amount: Amount) => ['Anyone can settle and earn ', amount, '.']
export const now = 'Now'
export const howReportWorks = 'How a price report works'
export const disputeTip = 'Disputers can trade against your quote. You may get back a different mix of tokens.'
export const coverageTip = 'You fund a two-sided quote at your price. A report that covers less than the pool’s exposure is rejected.'
export const coverLabel = 'This report covers'
export const exposureNow = 'Exposure now'
export const extraCoverage = 'Extra coverage'
export const bountyPaidByYou = 'Settle bounty, unused part refunded'
export const deviationLabel = (percent: string) => `±${percent}%`
export const latestReportHint = 'Enter an older ID to see how it ended. Leave blank for the current report.'
export const asOf = (age: string) => `as of ${age} ago`
export const currentReport = 'Current report'
export const openOracleBalance = 'Your OpenOracle balance'
export const releasedToken = (symbol: string) => `Released ${symbol}`
export const reportHeading = (id: bigint) => `Report #${id}`
export const reportedStep = 'Reported'
export const disputeStep = 'Dispute window'
export const settleStep = 'Settle'
export const olderReports = 'Older reports'
export const openOracleReport = 'Open it in OpenOracle ↗'
export const liquidationsUse = 'Liquidations use'
export const acceptedStep = 'Accepted'
export const healthUses = 'Health uses'
export const reportId = 'Report ID'
export const reportInvalid = 'Enter a positive report ID.'
export const noReport = 'No report selected.'
export const states = { pending: 'Dispute window open', settle: 'Ready to settle', accepted: 'Accepted', rejected: 'Settled without an accepted price', recovery: 'Settled · recovery available' }
export const sponsor = 'Funder'
export const settle = 'Settle price report'
export const settling = 'Settling price report…'
export const waitForSettlement = 'Wait until the report dispute window ends.'
export const alreadySettled = 'This report is already settled.'
export const recover = 'Recover settled report'
export const recovering = 'Recovering settled report…'
export const notSettled = 'Settle the report first.'
export const callbackComplete = 'This report is already recovered.'
export const noTokenFunding = (symbol: string) => `No ${symbol} to return.`
export const withdrawToken = (symbol: string) => `Return released ${symbol}`
export const withdrawingToken = (symbol: string) => `Returning released ${symbol}…`
export const withdrawalRecipient = 'Single-token recipient'
export const withdrawalRecipientHint = 'Leave blank to return funds to your wallet.'
export const invalidWithdrawalRecipient = 'Enter a valid recipient address other than OpenOracle.'
export const tokenWithdrawalReview = (symbol: string, recipient: string) => `Send your OpenOracle ${symbol} to ${recipient}.`
export const formatInvertedPriceWarning = (reference: string, collateral: string) => `This looks inverted (${collateral} per REP). Enter REP per ${collateral}; the last accepted price is ${reference}\u00a0REP per ${collateral}.`
export const formatPriceAboveReferenceWarning = (reference: string, collateral: string) => `More than double the last accepted price of ${reference}\u00a0REP per ${collateral}. Check the price before sending.`
export const formatPriceBelowReferenceWarning = (reference: string, collateral: string) => `Less than half the last accepted price of ${reference}\u00a0REP per ${collateral}. Check the price before sending.`

export const invalidReportFunding = 'Invalid report funding.'
export const wrappingUnavailable = 'Wrapping does not apply to this collateral.'
export const priceEnvironmentChanged = 'Price feed or wallet environment changed. Review again.'
export const priceIdentityChanged = 'Price feed identities changed. Review again.'
export const fundingChanged = 'Report funding changed. Review the updated amounts before trying again.'
export const reportChanged = 'This report changed. Refresh and review it again.'
export const wrapFundingChanged = 'Wallet funding changed. Refresh before wrapping ETH.'
export const insufficientReportFunding = 'Wallet report funding is insufficient.'
export const reportNotReady = 'This report is not ready to settle.'
