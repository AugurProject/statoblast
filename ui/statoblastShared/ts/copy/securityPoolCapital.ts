import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { minimumSecurityPoolHealthFactorBps, securityPoolSafetyBufferBps } from '@zoltar/statoblast-shared/statoblast/securityPool'

const safetyBuffer = `${formatUnits(securityPoolSafetyBufferBps, 2)}%`
export const withdrawableRep = 'Withdrawable REP'
export const principalRep = 'Your REP deposited'
export const commitment = 'Your commitment'
export const positionCommitment = 'Position commitment'
export const newCommitment = 'New commitment'
export const savedHealth = 'Health target'
export const availableCapacity = 'Free capacity'
export const priceValid = 'Price current'
export const priceStale = 'No current REP price'
export const earnings = 'Your earnings'
export const earningsHint = 'Claiming checkpoints newly earned fees. Purchase and resolution fees vest over the security pool’s fee periods.'
export const ethEarnings = 'Accrued collateral earnings'
export const claim = 'Claim earnings'
export const claiming = 'Claiming earnings…'
export const deposit = 'Deposit REP'
export const idleDepositHint = 'Deposited REP backs nothing and earns nothing until you set a commitment.'
export const depositing = 'Depositing REP…'
export const approving = 'Approving REP…'
export const repAmount = 'REP amount'
export const withdraw = 'Withdraw REP'
export const withdrawing = 'Withdrawing REP…'
export const withdrawHint = `With a fresh REP price and enough backing for demand, you can withdraw pledged REP above your health target. If REP then falls ${safetyBuffer}, your own position must stay fully backed.`
export const authorize = 'Authorize commitment'
export const authorizing = 'Authorizing commitment…'
export const health = 'Your health target (%)'
export const healthHint = `${formatUnits(minimumSecurityPoolHealthFactorBps, 2)}% includes the required backing. A higher target keeps more REP per collateral token. Raising it needs enough REP now; it does not change the liquidation threshold.`
export const saveHealth = 'Save health target'
export const savingHealth = 'Saving target…'
export const depositHealth = 'Deposit REP and save target'
export const depositingHealth = 'Depositing and saving target…'
export const optionalHealthDeposit = 'Also add REP (optional)'
export const setCommitment = 'Set commitment'
export const increaseCommitment = 'Increase commitment'
export const commitmentShortfall = (amount: string) => `Add ${amount} to back this commitment.`
export const reductionLiquidationRisk = 'Any commitment awaiting release stays active and can be liquidated.'
const reductionFeeShare = 'Reducing lowers your share of future fees.'
const reductionTradeoff = `${reductionLiquidationRisk} ${reductionFeeShare}`
export const commitmentChanged = 'Your commitment changed. Refresh the position and review the new amount.'
export const smallCommitmentRisk = 'Below twice the minimum commitment, removing unbacked commitment may not be enough to end liquidation. A severe shortage can still put your entire REP pledge at risk.'
const reductionTiming = 'A reduction can complete right away if there’s enough free capacity.'
export const changeReductionHint = `${reductionTiming} ${reductionFeeShare}`
export const reductionHint = `${reductionTiming} Otherwise it waits. You can change or cancel it while it waits. ${reductionTradeoff}`
export const newCommitmentHint = (unit: string, suggestReduction: boolean) => (suggestReduction ? `Enter a lower amount in ${unit} to reduce it.` : `Enter the total you want to back in ${unit}.`)
export const waitingCommitmentHint = (commitment: string) => `Enter another amount below ${commitment} to change the waiting reduction. Enter ${commitment} to cancel it.`
export const afterReduction = 'After reduction'
export const backingShortage = (amount: string) => `The pool needs ${amount} more backing`
export const backingSummary = (backed: string, demand: string) => `REP backs ${backed} of ${demand} in use. You risk your REP for a share of any future fees. Exits may have to wait.`
export const suggestedTotal = (amount: string, minimum: boolean) => (minimum ? `The minimum brings your total to ${amount}.` : `Suggested total commitment is ${amount}.`)
export const useSuggestedTotal = 'Use suggested total'
export const largerReportRequired = 'The current price report cannot cover this increase. Fund a larger price report first.'
export const backingChanged = 'The pool’s backing needs changed. Edit the commitment or choose the latest suggestion.'
export const currentCommitmentPreset = 'Current'
export const howTargetWorks = 'How the target works'
export const repToReachTarget = (amount: string) => `Add ${amount} to meet this target at your current commitment.`
export const depositBeforeCommitment = 'Deposit the extra REP before setting your commitment.'
export const healthDepositReview = 'Your commitment stays the same. Raising the target for an active position requires enough REP, or both changes revert.'
export const actionPending = 'Another security pool action is pending.'
export const targetUnavailable = 'A valid target and current REP price are required.'
export const reductionRequested = 'This reduction is already waiting.'
export const minimumCommitment = 'Minimum commitment (collateral)'
export const minimumCommitmentHint = 'The minimum collateral commitment; fork auction lots may be larger.'
const unclaimedAuctionBids = (count: bigint) => (count === 1n ? '1 repair auction bid to claim' : `${count} repair auction bids to claim`)
const unclaimedAuctionBidsHint =
	'Claim them all in the branch’s repair auction before you exit. Claiming a win adds commitment and can pledge all your free REP here, so first withdraw any you don’t want at risk. If lots stay separate, use Claim bid to check whether you can claim them again. Unclaimed bids block your next fork choice.'
export const unclaimedAuctionBidsDetail = (count: bigint) => `${unclaimedAuctionBids(count)}. ${unclaimedAuctionBidsHint}`
const liquidationDefence = 'Each takeover quote is capped at twice the current REP shortfall. A severe shortage can still cost your entire pledge. A position that is not fully backed earns no fees while others are. Liquidation ends if a new price or a REP deposit restores full backing.'
export const liquidationHint = (reporterShare: string, duration?: string) =>
	`Whoever takes over earns a reward from your pledge. It starts at zero and grows${duration === undefined ? '' : ` for ${duration}`}. Up to ${reporterShare}% of the maximum penalty can go to whoever funded the price report. ${liquidationDefence}`
export const formatFeeVesting = (purchasePeriod: string, resolutionPeriod: string) => `More earnings vest over time: purchase fees over ${purchasePeriod}, resolution fees over ${resolutionPeriod}.`
export const reduceCommitment = 'Reduce commitment'
export const reducingCommitment = 'Reducing commitment…'
export const serving = 'Releasing commitment…'
export const reductionPreviewUnavailable = 'Preview unavailable'
export const reductionPreviewStale = 'A new accepted REP price is required to assess readiness'
export const reductionPreviewClosed = 'Universe closed to commitment reductions'
export const reductionPreviewStatus = {
	'no-request': 'No pending reduction',
	'demand-exceeds-healthy': `Exits wait until the pool’s backing could absorb a ${safetyBuffer} fall in REP.`,
	'insufficient-spare': `The pool needs enough backing for demand and a ${safetyBuffer} fall in REP before it can release this reduction.`,
	ready: 'Enough free capacity now',
}
export const reductionWaits = 'The reduction completes right away if there is enough free capacity for all of it. Otherwise all of it waits.'
export const reductionWithImmediateRemoval = (remaining: string, reachesTarget: boolean) => {
	const cut = `At the last accepted price, unbacked commitment above ${remaining} can be cut at once.`
	if (reachesTarget) return `${cut} The reduction can happen at once if there is enough free capacity. Otherwise the rest waits.`
	return `${cut} The rest waits unless there is enough free capacity.`
}
export const requestReductionReview = (positionId: bigint, releasesPledgedRep: boolean, timing: string) => {
	const consequence = releasesPledgedRep ? 'Your remaining pledged REP is released when your full exit completes.' : 'REP stays pledged to the remaining commitment.'
	return `Position ${positionId}. ${consequence} ${timing} You can change or cancel the reduction while it waits. Your saved health target stays unchanged. ${reductionTradeoff}`
}
export const cancelReductionReview = (commitment: string) => `Your commitment stays at ${commitment} and nothing is released. If a takeover cuts your commitment before this confirms, this raises it back instead. That needs a current REP price and enough REP, and can fail.`
export const raiseEndsReduction = 'This also ends your waiting reduction.'
export const releaseReductionReview = (owner: string) => `Release the commitment reduction for ${owner}. Free capacity can change before confirmation. An attempt may spend gas without reducing commitment.`
export const purchaseFeePeriod = 'Purchase fee period (days)'
export const purchaseFeePeriodHint = 'Each purchase pays the holding fee for this many days up front, or the minimum purchase fee if that is higher. It vests over the same period.'
export const resolutionFeePeriod = 'Resolution fee period (days)'
export const resolutionFeePeriodHint = 'When reporting starts, each question pays the holding fee for this many days once, from collateral above its minimum backing. It vests over the same period.'
export const outcomeRate = 'Minimum collateral reserved per share'
export const outcomeRateHint = 'Holding fees stop before reducing backing below this rate. With an annual fee, leave enough room below 1 for the resolution fee and some holding fees. Fixed at creation; shares can pay less after a fork.'

export const annualFee = 'Annual holding fee (%)'
export const annualFeeHint = 'Fixed for this security pool. While settlement is fully funded, holding fees continue even if the REP price expires.'

export { readUnavailable } from './securityPool.js'

export const liquidationActive = 'This position is liquidating. This action is locked.'
export const liquidationChanged = 'The position’s liquidating status changed. Review the deposit again.'
export const partialRecoveryDeposit = (needed: bigint) => `Deposit at least ${formatUnits(needed, 18)} REP to end liquidation. A smaller deposit reduces the shortfall, but liquidation continues and you can lose the added REP too.`
export const partialRecoveryReview = (needed: bigint) => `This deposit does not end liquidation, and you can lose the added REP too. Ending it takes at least ${formatUnits(needed, 18)} REP.`
export const fullRecoveryDeposit = 'This deposit restores full backing and ends liquidation.'
export const recoveryNeedChanged = 'The REP needed to end liquidation changed. Review the deposit again.'
export const recoveryPriceExpired = 'The REP price has expired. A new report could require more REP.'

export const preview = 'Preview'
export const adjustApproval = 'Adjust approval amount'
export const previewBacking = 'REP needed for target'
export const previewMaximum = 'Max commitment'
export const previewBefore = 'Current'
export const previewWaiting = 'Waiting now'
export const previewAfter = 'After changes'
export const waitingCommitment = 'Commitment now and after reduction'
export const waitingReduction = 'Waiting reduction'
export const changeReduction = 'Change reduction'
export const cancelReduction = 'Cancel reduction'
export const cancellingReduction = 'Cancelling reduction…'
export const readyToRelease = 'Ready to release'
export const freeForReduction = (amount: string, coversAll: boolean) => (coversAll ? `${amount} free now, enough for all of it` : `${amount} free now`)
export const releaseKeeping = (amount: string) => `Release reduction (keep ${amount})`
export const walletBalanceHint = (amount: string) => `${amount} in your wallet`
export const maximumWithdrawalHint = (amount: string) => `${amount} available to withdraw`
export const takeoverThresholdNotice = (threshold: string, reporterShare: string, duration: string) =>
	`Below ${threshold}% health, liquidation starts. If the security pool covers demand, you may be able to remove unbacked commitment. Otherwise, someone else can take over. The reward for that comes from your pledge, starts at zero and can grow for ${duration}. Up to ${reporterShare}% of the maximum penalty can go to whoever funded the price report. ${liquidationDefence}`

export const releaseReduction = 'Release reduction'
export const completedReductionCommitment = 'Commitment when reduction completes'
export const noReduction = 'No reduction'
export const retryRelease = 'Retry release'

export const healthChangesClosed = 'This universe is closed to health changes.'
export const healthTargetMinimum = `Choose a health target of at least ${formatUnits(minimumSecurityPoolHealthFactorBps, 2)}%.`
export const healthTargetTooLarge = 'This health target is too large.'
export const healthNeedsCurrentPrice = 'A new accepted REP price is required before raising your target.'
export const healthNeedsMoreRep = 'Add REP or complete a commitment reduction before raising your target.'
export const positionInactive = 'Position is no longer live.'
export const remainingCommitmentRequired = 'Enter the commitment to keep, or zero to release it all.'
export const smallerRemainingCommitmentRequired = 'Choose a smaller remaining commitment.'
export const reductionBelowMinimum = 'Keep at least the security pool minimum, or enter zero to release it all.'
export const positiveCommitmentRequired = 'Enter a positive commitment amount.'
export const commitmentBelowMinimum = 'Commitment is below this security pool’s minimum.'
export const useReduceCommitment = 'To lower an existing commitment, use Reduce commitment.'
export const commitmentBelowHealthTarget = 'Collateral is below your saved health target.'
export const forkPreventsWithdrawal = 'Pledged REP cannot be withdrawn during fork preparation.'
export const withdrawalNeedsCurrentPrice = 'A new accepted REP price is required before withdrawing pledged REP.'
export const amountAboveWithdrawable = `Amount exceeds withdrawable REP. Pledged REP stays while your health target or the ${safetyBuffer} safety buffer needs it.`
export const liquidatingReduction = 'The latest price and available capacity limit how much unbacked commitment you can remove.'
export const liquidatingExit = 'You can exit during liquidation. You need a fresh price and enough backing for demand and the pool’s safety buffer.'
export const auctionInProgress =
	'Liquidation is in progress. The reward clock keeps running while the pool remains short of backing. A price report that raises the shortage can reduce the time already counted. If the pool covers demand and a later price report creates a shortage, the clock restarts. Liquidation ends when your position is fully backed.'

export const smallWithdrawal = '< 0.0001 REP'
export const currentBacking = 'Current backing'
export const availableForSales = 'Available for new sales'
export const salesNeedPrice = 'New sales open after the first accepted REP price.'
export const capacityUsesLastPrice = 'Capacity uses the last accepted REP price until a new report settles.'
export const salesKeepBuffer = `New sales must leave enough backing for a ${safetyBuffer} fall in REP.`
export const stressTitle = 'What if REP falls?'
export const stressPriceRequired = 'Refresh the pool with a current REP price to compare scenarios.'
export const stressLoading = 'Checking pool backing…'
export const stressUnavailable = 'Could not load the price scenarios. Your commitment form is still available.'
export const stressDrop = 'REP price drop'
export const stressPercent = (amount: number) => `${amount}%`
export const stressAssumption = (symbol: string, block: bigint) => `Choose a drop in the value of REP against ${symbol}. Demand and positions stay fixed at block ${block}.`
export const stressUpdating = 'Updating scenarios for the latest block…'
export const stressDemand = 'Demand'
export const stressBacking = 'Backing after drop'
export const stressGap = 'Uncovered demand'
export const stressHeadroom = 'Spare after waiting exits'
export const stressLimits = `Spare backing excludes waiting reductions. New purchases must also keep the ${safetyBuffer} safety buffer and pass the price report and cash checks.`
export const stressCovered = 'Backing would cover current demand at this price. Individual positions could still enter liquidation.'
export const stressPlan = (drop: number) => `One way to cover the gap after a ${drop}% drop`
export const stressExtraRep = 'Additional REP to deposit'
export const stressTotal = 'Your total commitment'
export const stressDeposit = 'Add REP to your existing position without changing your commitment. Extra REP alone earns no extra fees while fully backed.'
export const stressIncrease = (deposit: boolean) => (deposit ? 'Deposit the extra REP, then enter the total commitment below. More fully backed commitment can earn a larger share of fees.' : 'Your deposited REP is enough for the total commitment below. More fully backed commitment can earn a larger share of fees.')
export const stressRisk = 'These estimates do not change your position. Pledged REP is at risk. Withdrawing surplus REP or increasing demand can undo this protection.'

export const accruedOnly = 'Accrued fees (preview unavailable)'
export const durationUnavailable = 'Liquidation duration unavailable.'
export const creditedOnly = 'Only credited fees are shown. The claim preview is unavailable. You can still claim all fees due.'
