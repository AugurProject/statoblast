import { PRIVATE_INTENT_FINALITY_BLOCKS } from '#core/cycle-control'
import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { securityPoolFillRestoresSource, securityPoolRestorativeFill, securityPoolTakeoverFill, securityPoolTakeoverRewardFloor, type securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { securityPoolSourceAfter, securityPoolStableFill, securityPoolUnbackedRemovalOutcome, wholeCommitmentRepairDelay } from './security-pool-unbacked-removal.ts'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { DEFAULT_TRANSACTION_VALIDITY_BLOCKS } from '@zoltar/bot-shared/execution/transaction-submission'

const UNIT = 10n ** 18n
const BPS = 10_000n
// Earlier full fills can shift the final proportional cut by raw units.
// Limit the tolerance to a positive last-leg quote, before screening costs.
const BATCH_REPAIR_ROUNDING_ATTO_REP = 10n
/** @internal Post-merge Ethereum slot length; converts the signed transaction's block validity into seconds. */
const SIGNED_TRANSACTION_SLOT_SECONDS = 12n
// Allow a slot each for inclusion and rescanning around each finality wait.
const PREREQUISITE_BLOCKS = PRIVATE_INTENT_FINALITY_BLOCKS + 2n
// A takeover is planned shortly before signing, so allow two more slots than the signed transaction's validity.
const TAKEOVER_WINDOW_BLOCKS = DEFAULT_TRANSACTION_VALIDITY_BLOCKS + 2n
// Smaller repairs target the first amount that restores backing. Give planning
// and signing one minute before the final inclusion-window check.
const REPAIR_PLANNING_SECONDS = 60n

// Include both possible funding prerequisites and signing time before
// counting any future earnings, even when the quote is already funded.
export const projectedIncomeDelaySeconds = (TAKEOVER_WINDOW_BLOCKS + 2n * PREREQUISITE_BLOCKS) * SIGNED_TRANSACTION_SLOT_SECONDS + REPAIR_PLANNING_SECONDS

function takeoverWindowBlocks(funding: bigint, allowance: bigint | undefined) {
	let blocks = TAKEOVER_WINDOW_BLOCKS
	if (funding > 0n) blocks += PREREQUISITE_BLOCKS
	// Scans know the minimum window. The executor checks the wallet allowance again before signing.
	if (allowance !== undefined && funding > allowance) blocks += PREREQUISITE_BLOCKS
	return blocks
}

export function requiredPrincipal(snapshot: SecurityPoolObservation['snapshot'], commitment: bigint) {
	const backing = ceilDiv((snapshot.ownerCommitmentRawCollateral + commitment) * snapshot.ownerConservativePrice, UNIT)
	const secured = ceilDiv(backing * snapshot.securityMultiplierBps, BPS)
	return ceilDiv(secured * snapshot.ownerAccount.targetHealthFactorBps, BPS)
}

type FundingProjectionInput = {
	snapshot: SecurityPoolObservation['snapshot']
	position: SecurityPoolPosition
	fill: ReturnType<ReturnType<typeof securityPoolStableFill>>
	source: ReturnType<typeof securityPoolTakeoverSource>
	allowance: bigint | undefined
}

type FundingProjection = {
	ownFunding: bigint
	reservedCommitment: bigint
	reservedReward: bigint
}

/**
 * Partial fills stay fixed. For full repairs, retain the largest deficit the reward can leave as it vests. That is at either
 * end of the window, or at the second the repair becomes the whole commitment: from then on only the reward grows.
 * Each repeat must add a deposit or approval to the window. The removal is fixed and funding never
 * decreases, so neither step can disappear and at most three projections are needed.
 */
function projectTakeoverFunding({ snapshot, position, fill, source, allowance }: FundingProjectionInput): FundingProjection {
	const deficit = (amount: bigint, reward: bigint) => requiredPrincipal(snapshot, amount) - snapshot.ownerPrincipalAttoRep - reward
	const initial = deficit(fill.commitment, fill.takeoverReward)
	let ownFunding = initial > 0n ? initial : 0n
	if (fill.commitment !== source.maximumTakeoverCommitment) return { ownFunding, reservedCommitment: fill.commitment, reservedReward: fill.highestTakeoverReward }

	let blocks = takeoverWindowBlocks(0n, allowance)
	for (;;) {
		const horizon = blocks * SIGNED_TRANSACTION_SLOT_SECONDS
		const future = securityPoolSourceAfter(snapshot, position, horizon)
		const crossing = wholeCommitmentRepairDelay(snapshot, position, horizon)
		const { maximumTakeoverCommitment: reservedCommitment, maximumTakeoverReward: reservedReward } = future
		for (const repair of crossing === undefined ? [future] : [future, securityPoolSourceAfter(snapshot, position, crossing)]) {
			const projectedDeficit = deficit(repair.maximumTakeoverCommitment, repair.maximumTakeoverReward)
			if (projectedDeficit > ownFunding) ownFunding = projectedDeficit
		}
		const requiredBlocks = takeoverWindowBlocks(ownFunding, allowance)
		if (requiredBlocks <= blocks) return { ownFunding, reservedCommitment, reservedReward }
		blocks = requiredBlocks
	}
}

export type SecurityPoolTakeover = {
	positionId: bigint
	commitment: bigint
	requestedCommitment?: bigint
	minimumTakeoverReward: bigint
	ownFunding: bigint
	approvalRep: bigint
	maximumOwnAttoRep: bigint
	maximumOwnerPrincipal: bigint
	maximumOwnerCommitment: bigint
	expectedTotalCommitment: bigint
	expectedDemand: bigint
	expectedSourceBatch: bigint
	netRewardAttoEth: bigint
}

/** Evaluate the actual transfer against the price, demand and remaining backing in this observation. */
export function securityPoolTakeoverPlan(
	observation: SecurityPoolObservation,
	position: SecurityPoolPosition,
	settings: OperatorSettings,
	totalPrincipal: bigint | undefined,
	marketAllowed: boolean,
	request?: bigint | { restore: bigint },
	allowance?: bigint,
): { reason: string; plan?: SecurityPoolTakeover; repair?: { restore: bigint } } {
	const repair = typeof request === 'object' ? request : undefined
	const requestedCommitment = typeof request === 'bigint' ? request : repair?.restore
	const result = evaluateTakeover(observation, position, settings, totalPrincipal, marketAllowed, { mode: 'single', requestedCommitment, allowance, size: repair ? 'restore' : 'full' })
	// Keep a viable prefunded full quote. Before asking for more REP or taking
	// the largest affordable partial, try restoring the source with less capital.
	if (requestedCommitment === undefined && observation.snapshot.ownerPrincipalAttoRep > 0n && (result.plan === undefined || result.plan.ownFunding > 0n || result.partial)) {
		const alternative = evaluateTakeover(observation, position, settings, totalPrincipal, marketAllowed, { mode: 'single', allowance, size: 'restore' })
		if (alternative.plan !== undefined) return { reason: alternative.reason, plan: alternative.plan, repair: { restore: alternative.plan.commitment } }
	}
	return result.plan === undefined ? { reason: result.reason } : { reason: result.reason, plan: result.plan }
}

/** The full repair, funded with whatever principal it still needs, even if existing principal could pay for a smaller one. */
export function fullyFundedTakeoverPlan(observation: SecurityPoolObservation, position: SecurityPoolPosition, settings: OperatorSettings, totalPrincipal: bigint | undefined, allowance: bigint) {
	return evaluateTakeover(observation, position, settings, totalPrincipal, true, { mode: 'single', allowance, size: 'full', acceptPartial: false })
}

/** A batch leg must be fully prefunded, earn a positive reward and need no auction claim.
 * Profitability and cumulative exposure are checked on the whole batch. */
export function prefundedBatchLegs(observation: SecurityPoolObservation, position: SecurityPoolPosition, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, pinnedRepair?: SecurityPoolTakeover) {
	if (position.auctionTarget !== undefined || position.id === 0n) return []
	const legs = []
	for (const size of ['full', 'restore'] as const) {
		if (pinnedRepair !== undefined && size === 'full') continue
		const result = evaluateTakeover(observation, position, settings, totalPrincipal, marketAllowed, { mode: 'batch', size, requestedCommitment: pinnedRepair?.commitment, pinnedReward: pinnedRepair?.minimumTakeoverReward })
		if (result.plan !== undefined && result.plan.minimumTakeoverReward > 0n) legs.push({ plan: result.plan, reservedReward: result.reservedReward, size })
	}
	return legs
}

// Approximate the pool's post-fill backing by replacing the source contribution
// and adding the fully funded transfer. Pooled floor rounding can differ by dust.
// Uncovered demand burns fees, so one backed unit earns at most the annual rate.
function projectedFeeIncome({ snapshot, holdingFees }: SecurityPoolObservation, position: SecurityPoolPosition, source: ReturnType<typeof securityPoolTakeoverSource>, fill: ReturnType<typeof securityPoolTakeoverFill>, seconds: number) {
	const demand = snapshot.demandRawCollateral - holdingFees.accruedRawCollateral
	const schedule = holdingFees.projection
	if (schedule?.horizonSeconds !== seconds || schedule.scheduledRawCollateral <= 0n || seconds === 0 || demand === 0n || snapshot.economics.annualFeeBps === 0n) return 0n
	const backed = (rep: bigint, commitment: bigint) => {
		const support = (((rep * BPS) / snapshot.securityMultiplierBps) * UNIT) / source.conservativePrice
		return support < commitment ? support : commitment
	}
	const previous = backed(position.rep, position.commitment)
	const retained = backed(position.rep - fill.payout, fill.remainingCommitment)
	const after = snapshot.healthyCommitmentRawCollateral - previous + retained + fill.commitment
	const ceiling = (demand * snapshot.economics.annualFeeBps * BigInt(seconds)) / (BPS * 31_536_000n)
	const fees = schedule.scheduledRawCollateral < ceiling ? schedule.scheduledRawCollateral : ceiling
	const income = (weight: bigint, coverage: bigint) => (fees * weight) / (coverage > demand ? coverage : demand)
	// A minimum-sized takeover can push backing past demand and dilute the
	// receiver's existing income. Count only the increase from this trade.
	const current = snapshot.ownerCommitmentRawCollateral
	return income(current + fill.commitment, after) - income(current, snapshot.healthyCommitmentRawCollateral)
}

function evaluateTakeover(
	observation: SecurityPoolObservation,
	position: SecurityPoolPosition,
	settings: OperatorSettings,
	totalPrincipal: bigint | undefined,
	marketAllowed: boolean,
	{ mode, requestedCommitment, allowance, size, pinnedReward, acceptPartial = true }: { mode: 'single' | 'batch'; requestedCommitment?: bigint | undefined; allowance?: bigint | undefined; size?: 'full' | 'restore'; pinnedReward?: bigint | undefined; acceptPartial?: boolean },
): { reason: string; plan?: undefined } | { reason: string; plan: SecurityPoolTakeover; reservedReward: bigint; partial: boolean } {
	const { snapshot } = observation
	const policy = settings.securityPoolPolicy
	const reject = (reason: string) => ({ reason })
	if (!observation.selected || !observation.approvedUniverse) return reject('Security pool and universe must both be selected')
	if (!marketAllowed) return reject('Independent REP price evidence is unavailable or disagrees')
	if (snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return reject('Security pool capital is inactive')
	if (snapshot.acceptedPrice === 0n || snapshot.ownerConservativePrice === 0n) return reject('An accepted REP price is required for takeover')
	if (position.owner === snapshot.owner || position.commitment === 0n || position.liquidationStarted === 0n) return reject('Position is not an external takeover target')
	if (snapshot.ownerAccount.targetHealthFactorBps !== policy.targetHealthFactorBps) return reject('Receiver health target does not match the configured target')
	const receiver = snapshot.positions.find(position => position.commitment > 0n)
	const source = securityPoolUnbackedRemovalOutcome(observation, position)
	if (source.minimumBlocked) return reject('Backing covers demand and the remainder is below the minimum')
	if (source.healthy) return reject('Removing unbacked commitment restores target health without a takeover')
	// The cut applied by this fill can clear a queued reduction before transfer.
	const batchReason = (batch: bigint) => {
		if (receiver === undefined && batch !== 0n) return reject('A target queued for reduction requires an existing receiver position')
		if (receiver !== undefined && receiver.batch !== 0n && receiver.batch !== batch) return reject('Receiver and target reduction batches differ')
		return undefined
	}
	// Recheck the original amount without adding the planning margin again.
	const planningBlocks = requestedCommitment === undefined || mode === 'batch' ? TAKEOVER_WINDOW_BLOCKS : 0n
	const repairWindow = DEFAULT_TRANSACTION_VALIDITY_BLOCKS * SIGNED_TRANSACTION_SLOT_SECONDS + (requestedCommitment === undefined ? REPAIR_PLANNING_SECONDS : 0n)
	const horizon = size === 'restore' ? repairWindow : planningBlocks * SIGNED_TRANSACTION_SLOT_SECONDS
	if (size === 'restore' && requestedCommitment === undefined) {
		const minimum = snapshot.economics.minimumCommitmentRawCollateral
		const now = securityPoolRestorativeFill(source, minimum)
		if (now === undefined) return reject('No smaller restorative transfer')
		// Use the larger quote to allow for vesting before inclusion. If a
		// checkpoint would clamp this amount, do not call it restorative.
		const later = securityPoolRestorativeFill(securityPoolSourceAfter(snapshot, position, horizon), minimum)
		if (later === undefined) return reject('No stable restorative transfer')
		requestedCommitment = now.commitment > later.commitment ? now.commitment : later.commitment
	}
	const quote = securityPoolStableFill(observation, position, horizon)
	// Price each candidate at its quoted reward and today's fee rate. Projected income cannot pay for gas.
	const gasBudget = settings.strategy.maximumGasCostAttoEth * (mode === 'batch' ? 1n : 3n)
	const netReward = (fill: ReturnType<typeof quote>) => {
		const projectedIncome = mode === 'batch' ? 0n : projectedFeeIncome(observation, position, source, fill, policy.takeoverIncomeHorizonSeconds)
		return (fill.takeoverReward * UNIT) / snapshot.ownerConservativePrice + projectedIncome - gasBudget
	}
	let fill = quote(requestedCommitment ?? source.maximumTakeoverCommitment)
	if (size === 'restore') {
		if (fill.commitment !== requestedCommitment || fill.takeoverReward === 0n) return reject('No stable restorative transfer')
		// A larger vested payout leaves less REP behind. A reward floor alone
		// does not guarantee that the remaining commitment is backed.
		const minimum = snapshot.economics.minimumCommitmentRawCollateral
		for (const at of [source, securityPoolSourceAfter(snapshot, position, horizon)]) {
			const actual = securityPoolTakeoverFill(at, fill.commitment, minimum)
			if (actual.commitment !== fill.commitment || !securityPoolFillRestoresSource(at, actual, minimum)) return reject('Transfer no longer restores the source')
		}
		if (mode === 'batch') {
			if (pinnedReward !== undefined && fill.takeoverReward < securityPoolTakeoverRewardFloor(pinnedReward)) return reject('Restorative reward fell below the signed floor')
			const rounded = fill.takeoverReward > BATCH_REPAIR_ROUNDING_ATTO_REP ? fill.takeoverReward - BATCH_REPAIR_ROUNDING_ATTO_REP : 1n
			// Recheck funding and profit at the reward this leg would now earn, up to the one it was planned with.
			fill = { ...fill, takeoverReward: pinnedReward !== undefined && pinnedReward < fill.takeoverReward ? pinnedReward : rounded }
		}
	}
	let funding = projectTakeoverFunding({ snapshot, position, fill, source, allowance })
	if ((mode === 'batch' || size === 'restore') && funding.ownFunding !== 0n) return reject('Transfer requires prefunded principal')
	// After funding, accept the part this capital supports instead of chasing
	// an ever-growing full-repair quote through repeated approval/deposit cycles.
	if (acceptPartial && requestedCommitment === undefined && snapshot.ownerPrincipalAttoRep > 0n && funding.ownFunding > 0n) {
		let low = 0n
		let high = fill.commitment > 0n ? fill.commitment - 1n : 0n
		while (low < high) {
			const middle = (low + high + 1n) / 2n
			const candidate = quote(middle)
			if (snapshot.ownerPrincipalAttoRep + candidate.takeoverReward >= requiredPrincipal(snapshot, candidate.commitment)) low = middle
			else high = middle - 1n
		}
		const funded = quote(low)
		if (funded.commitment > 0n && batchReason(funded.batch) === undefined && snapshot.ownerCommitmentRawCollateral + funded.commitment >= snapshot.economics.minimumCommitmentRawCollateral && netReward(funded) >= policy.minimumNetRewardAttoEth) {
			fill = funded
			funding = projectTakeoverFunding({ snapshot, position, fill, source, allowance })
		}
	}
	const blocked = batchReason(fill.batch)
	if (blocked !== undefined) return blocked
	const { commitment, takeoverReward } = fill
	if (commitment === 0n) return reject('Minimum position needs additional backing or healthy capacity')
	if (snapshot.ownerCommitmentRawCollateral + commitment < snapshot.economics.minimumCommitmentRawCollateral) return reject('Receiver commitment would be below the economic minimum')
	const maximumOwnerCommitment = policy.maximumCommitmentRawCollateral - (observation.managedCommitmentRawCollateral ?? snapshot.ownerCommitmentRawCollateral) + snapshot.ownerCommitmentRawCollateral
	if (policy.takeoverIncomeHorizonSeconds === 0 && takeoverReward === 0n) return reject('Repair earns future income; configure an income horizon before automation')
	const { ownFunding, reservedCommitment, reservedReward } = funding
	if (snapshot.ownerCommitmentRawCollateral + reservedCommitment > maximumOwnerCommitment) return reject('Owner commitment limit would be exceeded')
	if (receiver !== undefined && receiver.liquidationStarted !== 0n) return reject('Receiver position is liquidating and cannot accept a takeover')
	const poolPrincipalHeadroom = policy.maximumPrincipalAttoRep - (observation.managedPrincipalAttoRep ?? snapshot.ownerPrincipalAttoRep) + snapshot.ownerPrincipalAttoRep
	if (totalPrincipal === undefined) return reject('Managed principal exposure is unknown')
	const globalPrincipalHeadroom = policy.maximumTotalPrincipalAttoRep - totalPrincipal + snapshot.ownerPrincipalAttoRep
	const maximumOwnerPrincipal = poolPrincipalHeadroom < globalPrincipalHeadroom ? poolPrincipalHeadroom : globalPrincipalHeadroom
	// Both receiver-funded principal and the pledged takeover reward count toward exposure limits.
	if (maximumOwnerPrincipal < snapshot.ownerPrincipalAttoRep + ownFunding + reservedReward) return reject('Managed principal exposure limit would be exceeded')
	if (ownFunding > policy.maximumOwnFundingAttoRep) return reject('Own REP funding limit would be exceeded')
	if (observation.walletRep < ownFunding + settings.strategy.walletAttoRepReserve) return reject('Wallet REP reserve would be consumed')
	const possibleCommitment = source.commitment < maximumOwnerCommitment - snapshot.ownerCommitmentRawCollateral ? source.commitment : maximumOwnerCommitment - snapshot.ownerCommitmentRawCollateral
	const fullPrincipal = requiredPrincipal(snapshot, possibleCommitment)
	const fullFunding = fullPrincipal > snapshot.ownerPrincipalAttoRep ? fullPrincipal - snapshot.ownerPrincipalAttoRep : 0n
	const approvalRep = [fullFunding, policy.maximumOwnFundingAttoRep, maximumOwnerPrincipal - snapshot.ownerPrincipalAttoRep, observation.walletRep - settings.strategy.walletAttoRepReserve].reduce((a, b) => (a < b ? a : b))
	if (observation.walletAttoEth < gasBudget + policy.walletReserveAttoEth) return reject('Wallet ETH gas reserve would be consumed')
	const netRewardAttoEth = netReward(fill)
	if (mode === 'single' && netRewardAttoEth < policy.minimumNetRewardAttoEth) return reject('Projected future income is below the profitability floor')
	return {
		reservedReward,
		partial: commitment < source.maximumTakeoverCommitment,
		reason: policy.allowFundedTakeovers ? 'Funded takeover ready' : 'Funded takeover ready; automation is disabled',
		plan: {
			positionId: position.id,
			commitment,
			...(ownFunding === 0n && reservedCommitment > commitment ? { requestedCommitment: reservedCommitment } : {}),
			minimumTakeoverReward: takeoverReward,
			ownFunding,
			approvalRep,
			maximumOwnAttoRep: snapshot.ownerAccount.freeAttoRep + ownFunding + (receiver === undefined ? snapshot.positions.reduce((sum, position) => sum + position.releasedRep, 0n) : 0n),
			maximumOwnerPrincipal,
			maximumOwnerCommitment,
			expectedSourceBatch: fill.batch,
			expectedTotalCommitment: snapshot.totalCommitmentRawCollateral,
			expectedDemand: snapshot.demandRawCollateral,
			netRewardAttoEth,
		},
	}
}
