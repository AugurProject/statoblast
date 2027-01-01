export const choice = 'Commit branch choice'
export const choosing = 'Committing choice…'
export const prepareBranch = 'Prepare branch capital'
export const preparingBranch = 'Preparing branch capital…'
export const start = 'Start branch migration'
export const starting = 'Starting branch migration…'
export const finalize = 'Activate branch'
export const finalizing = 'Activating branch…'
export const state = 'Branch state'
export const open = 'Open your position'
export const openAfterActivation = 'Activate the branch before opening its position.'
export const choiceReview = (outcome: string) =>
	`Commit your pledged REP to ${outcome}. Free REP and earned fees stay in this universe. You lose your pledged REP in other branches: the repair auction there sells it to replace any missing collateral, and the rest goes to the owners who chose that branch. This choice is irreversible.`
export const loading = 'Loading fork state'
export const noFork = 'This universe has not forked.'
export const unchosen = 'No branch chosen'
export const yourBranch = 'Your branch'
export const questionPreparation = 'Question'
export const questionPrepared = 'Prepared'
export const question = 'Question ID'
export const prepare = 'Prepare question'
export const preparing = 'Preparing question…'

/** Separates the fork question's title from the branch outcome label; each side is rendered as isolated on-chain text. */
export const questionOutcomeSeparator = ' — '
export const busy = 'Another security pool action is pending.'
export const branchStates = { choose: 'Choose an outcome', unprepared: 'Not prepared', chosen: 'Capital prepared', waiting: 'Awaiting activation', active: 'Active' }
export const readTimeout = 'Fork read timed out. Try again.'
export const forkReadFailed = 'Couldn’t load this fork.'
export const claimBidsFirst = 'Claim your repair auction bids before choosing a branch.'
export const unclaimedBids = (count: bigint) => `${count === 1n ? 'You have 1 unclaimed repair auction bid' : `You have ${count} unclaimed repair auction bids`} in this universe. Claim every bid, including bids that won nothing, before choosing a branch.`
export const claimBids = 'Claim all bids'
export const claimingBids = 'Claiming bids…'
export const noBidsToClaim = 'No repair auction bids to claim.'
export const claimAfterClose = 'Bids can be claimed after the auction closes.'
export const claimBidsReview = (batch: number, total: number) => {
	if (batch < total) return `Claim ${batch} of your ${total} unclaimed repair auction bids in this universe now; claim again for the rest. Winning lots join your position here.`
	return `Claim ${batch === 1 ? 'your unclaimed repair auction bid' : `all ${batch} of your unclaimed repair auction bids`} in this universe. Winning lots join your position here.`
}
export const claimLoadError = 'Unable to load your repair auction bids in this universe.'
