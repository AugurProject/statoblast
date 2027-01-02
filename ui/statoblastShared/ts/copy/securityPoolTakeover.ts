import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { minimumSecurityPoolHealthFactorBps } from '@zoltar/statoblast-shared/statoblast/securityPool'

export const title = 'Liquidation takeover'
export const description = 'Take over an under-backed commitment to earn its fees and a takeover reward.'
export const position = 'Position ID'
export const openPosition = 'Open position'
export const openPositionFirst = 'Open the entered position before continuing.'
export const commitment = 'Commitment to take over'
export const maximumOwnAttoRep = 'Most of your own REP to add'
export const minimumReward = 'Minimum reward (optional)'
export const rewardFloorError = 'The minimum must be positive and cannot be above the quoted reward.'
export const maximumPrincipal = 'Most pledged REP you’ll end with'
export const maximumCommitment = 'Most commitment you’ll end with'
/** The least health the security pool itself accepts. */
export const defaultMinimumHealthPercent = formatUnits(minimumSecurityPoolHealthFactorBps, 2)
export const minimumHealth = 'Your minimum health after (%)'
export const minimumHealthHint = `At least ${defaultMinimumHealthPercent}%.`
export const minimumHealthError = `Enter a minimum health of at least ${defaultMinimumHealthPercent}%.`
export const targetCommitment = 'Target commitment'
export const started = 'Reward clock start'
export const takeOver = 'Take over position'
export const takingOver = 'Taking over position'
export const aggregateAuction = 'Choose an individual repair auction bid.'
export const removeUnbacked = 'Remove unbacked commitment'
export const removingUnbacked = 'Removing unbacked commitment'
export const removeUnbackedInstead = 'Free capacity can restore this position. Removing its unbacked commitment pays no takeover reward.'
export const ownerCutOnly = 'The security pool covers demand, so no takeover is needed. Only the owner can remove this unbacked commitment.'
export const takeOverInstead = 'There is too little free capacity to restore this position without a takeover.'
export const removeUnbackedReview = 'Remove the unbacked part of this position’s commitment. This is permanent, even if the REP price recovers. It pays no takeover reward and adds no obligation.'
export const cutToMinimumReview = 'Cut this position to the minimum commitment. This is permanent, even if the REP price recovers. The position stays in liquidation until you deposit enough REP or exit.'
export const enterTarget = 'Enter a positive position ID.'
export const loading = 'Loading takeover target.'
export const unavailable = 'The takeover target could not be loaded.'
export const readTimeout = 'The position read timed out.'
export const currentTargetRequired = 'Refresh the position before sending a transaction.'
export const enterBounds = 'Enter the takeover amount and all consent limits.'
export const commitmentTooHigh = 'The takeover amount exceeds the position’s current commitment.'
export const inactive = 'Takeovers require an active universe.'
export const notEligible = 'Choose another owner’s position in liquidation.'
export const review = 'Take on the commitment and pledge the required backing. You earn future fees and the takeover reward stays pledged. The owner keeps their existing earnings.'
export const notStarted = 'Not started'
export const wholeCommitmentRequired = 'Take over the whole commitment. A smaller amount would leave less than the security pool minimum.'
export const minimumBlocked = 'The security pool covers demand, so no takeover is needed. This position backs less than the minimum commitment. Its owner can cut it only to that minimum, and it stays in liquidation.'
export const additionalBacking = 'This position needs more backing or free capacity before its commitment can be reduced.'
export const receiverMinimum = 'Your resulting commitment would be below the security pool minimum.'

export const receiverMissing = 'Your position state is unavailable. Refresh the security pool.'
export const receiverBatch = 'Your position has a waiting reduction. It must complete, or you must cancel it, before you can take over another position.'
export const receiverOwnRepLimit = 'Your own REP limit is too low. Raise it, or take over less.'
export const receiverCollateral = 'Deposit more REP before taking over this commitment.'
export const receiverHealth = 'Your position would end below your minimum health. Lower the minimum or deposit more REP.'
export const receiverPrincipalBound = 'The resulting pledged REP exceeds your limit.'
export const receiverCommitmentBound = 'Your resulting commitment exceeds the maximum total commitment.'

export const takeoverReward = 'Takeover reward'
export const additionalCommitment = 'Additional commitment'
export const ownRepPledged = 'Your own REP pledged'
export const addedUpTo = (amount: string, symbol: string) => `0 ${symbol} → up to ${amount} ${symbol}`
export const rewardAtLeast = (amount: string, symbol: string) => `0 ${symbol} → at least ${amount} ${symbol} if taken over`
export const knownPositions = 'Positions known on this device'
export const devicePositions = 'Positions this device knows: yours, ones you opened by ID, and ones from shared links.'
export const positionColumn = 'Position'
export const ownerColumn = 'Owner'
export const pledgedColumn = 'Pledged REP'
export const commitmentColumn = 'Commitment'
export const healthColumn = 'Health'
export const actionColumn = 'Action'
export const healthUnavailable = 'Unavailable'
export const formatLiquidationThreshold = (threshold: string) => `Liquidation below ${threshold}`
export const openRow = 'Open'
export const formatPosition = (id: string) => `Position #${id}`
export const formatOpenPosition = (id: string) => `Open position #${id}`
export const formatHealth = (percent: string) => `${percent}%`
export const rewardNow = 'Reward now'
export const rewardMax = 'Maximum reward'
export const takeoverNow = 'Max takeover now'
export const takeoverLater = 'Max takeover at full reward'
export const suggestLimit = 'Use suggested REP limit'
export const startedPoint = 'Clock start'
export const nowPoint = 'Now'
export const fullRewardPoint = 'Full reward at'
export const formatRewardGrowth = (duration: string, reporterShare: string) =>
	`The reward starts at zero and grows linearly over ${duration}. The maximum is twice the current REP shortfall, limited by the pledged REP. Up to ${reporterShare}% of it can go to whoever funded the price report that started the liquidation. A severe shortage can still cost the owner the entire pledge.`
export const formatDataAge = (age: string) => `as of ${age} ago`
export const formatUtcTime = (time: string) => `${time} UTC`
export const takeoverOnly = 'Takeover only'
export const limits = 'Your limits'
export const limitsHint = (tolerancePercent: string) => `The takeover is cancelled if it falls outside these limits. Leave the minimum reward blank to accept ${tolerancePercent}% less than quoted. Fees or an owner deposit can lower the reward before confirmation.`
export const fillHint = 'Taking on half the quoted amount halves both the reward and the reduction in unbacked commitment.'
export const afterTakeover = 'Your position after takeover'
export const formatTargetPosition = (id: string) => `Take over position #${id}`
export const formatRepNeeded = (health: string) => `REP needed for ${health} health`
export const noDepositNeeded = 'No deposit needed.'

export const batchTitle = 'Takeover batch'
export const batchHint = 'Add up to eight positions. Each limit applies to your total position after that step. If any step fails, the whole transaction reverts.'
export const batchReview = 'Rewards stay pledged. Verify the ETH fee in your wallet before signing. Changing wallet fees can exceed your budget.'
export const batchGas = 'Maximum gas cost'
export const batchGasTooHigh = 'This batch exceeds the transaction gas limit. Remove a position or take over positions individually.'
export const batchFeeTooHigh = 'The estimated gas limit at the current gas price exceeds your ETH budget.'
export const batchGasRequired = 'Enter a positive ETH budget for gas.'
export const batchAdd = 'Add to batch'
export const batchSubmit = 'Review batch'
export const batchPending = 'Submitting batch'
export const batchClear = 'Clear batch'
export const batchAlreadyAdded = 'Position already added. Open another position to include it.'
export const batchFull = 'The batch already contains eight positions.'
export const batchChanged = 'The price update changed. Clear the batch and check the new amounts.'
export const batchReward = 'Minimum total reward'
export const batchPositive = 'A batch requires a positive minimum reward for each position.'
export const batchAnother = 'Open another position and add its takeover to the batch.'
export const batchRemove = (id: bigint) => `Remove #${id}`
export const batchStep = (id: bigint) => `Position #${id}`
export const batchTerms = (amount: string, reward: string) => `Up to ${amount} for at least ${reward} pledged REP`
export const batchCaps = (own: string, principal: string, total: string, health: string) => `Limits after this step · ${own} own REP added · ${principal} REP pledged · ${total} committed · at least ${health} health`
export const batchFeeChanged = 'The network fee increased. Review the batch again for a current estimate.'
export const batchGasLimit = (gas: bigint, price: string, cost: string) => `${cost} ETH · ${gas} gas at ${price} ETH per unit`
export const batchSelect = 'Open an eligible position and enter its takeover limits above.'
export const batchEmpty = 'Add two or more positions to review a batch.'

export const compareAmounts = 'Compare takeover amounts'
export const repairChanged = 'This amount no longer restores backing. Review the current quote or enter a new amount.'
export const smallerRepairHint = 'At this quote, the smaller transfer would leave the owner’s remaining commitment fully backed. Prices, timing and earlier batch steps can change the outcome.'
export const smallerAmount = 'Smaller takeover'
export const fullAmount = 'Full takeover'
export const useSmaller = 'Use smaller amount'
export const useFull = 'Use full amount'
export const estimatedReward = 'Estimated reward'

export const timingUnavailable = 'Full reward time is unavailable. Refresh the pool before deciding when to take over.'
