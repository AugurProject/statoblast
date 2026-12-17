import { PRIVATE_INTENT_FINALITY_BLOCKS } from '#core/cycle-control'
import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { securityPoolUnbackedRemovalOutcome, securityPoolLegalFill } from './security-pool-unbacked-removal.ts'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { DEFAULT_TRANSACTION_VALIDITY_BLOCKS } from '@zoltar/bot-shared/execution/transaction-submission'
import { securityPoolTarget, type SecurityPoolTarget } from '#monitoring/security-pool-auction'

const UNIT = 10n ** 18n
const BPS = 10_000n
/** @internal Post-merge Ethereum slot length; converts the signed transaction's block validity into seconds. */
const SIGNED_TRANSACTION_SLOT_SECONDS = 12n
// Allow a slot each for inclusion and rescanning around each finality wait.
const PREREQUISITE_BLOCKS = PRIVATE_INTENT_FINALITY_BLOCKS + 2n
// A partial is planned shortly before signing, so allow two more slots than the signed transaction's validity.
const PARTIAL_WINDOW_SECONDS = (DEFAULT_TRANSACTION_VALIDITY_BLOCKS + 2n) * SIGNED_TRANSACTION_SLOT_SECONDS

function takeoverWindowBlocks(afterRemoval: boolean, funding: bigint, allowance: bigint | undefined) {
	let blocks = DEFAULT_TRANSACTION_VALIDITY_BLOCKS
	if (afterRemoval) blocks += PREREQUISITE_BLOCKS
	if (funding > 0n) blocks += PREREQUISITE_BLOCKS
	// Scans know the minimum window. The executor checks the wallet allowance again before signing.
	if (allowance !== undefined && funding > allowance) blocks += PREREQUISITE_BLOCKS
	return blocks
}

function requiredPrincipal(snapshot: SecurityPoolObservation['snapshot'], commitment: bigint) {
	const backing = ceilDiv((snapshot.ownerCommitmentRawCollateral + commitment) * snapshot.ownerConservativePrice, UNIT)
	const secured = ceilDiv(backing * snapshot.securityMultiplierBps, BPS)
	return ceilDiv(secured * snapshot.ownerAccount.targetHealthFactorBps, BPS)
}

type FundingProjectionInput = {
	snapshot: SecurityPoolObservation['snapshot']
	position: SecurityPoolPosition
	fill: ReturnType<typeof securityPoolTakeoverFill>
	maximumTakeoverCommitment: bigint
	afterRemoval: boolean
	allowance: bigint | undefined
}

type FundingProjection = {
	ownFunding: bigint
	reservedCommitment: bigint
	reservedReward: bigint
}

/**
 * Partial fills stay fixed. For full repairs, retain the largest deficit seen as the reward vests.
 * Each repeat must add a deposit or approval to the window. The removal is fixed and funding never
 * decreases, so neither step can disappear and at most three projections are needed.
 */
function projectTakeoverFunding({ snapshot, position, fill, maximumTakeoverCommitment, afterRemoval, allowance }: FundingProjectionInput): FundingProjection {
	const deficit = (amount: bigint, reward: bigint) => requiredPrincipal(snapshot, amount) - snapshot.ownerPrincipalAttoRep - reward
	const initial = deficit(fill.commitment, fill.takeoverReward)
	let ownFunding = initial > 0n ? initial : 0n
	if (fill.commitment !== maximumTakeoverCommitment) return { ownFunding, reservedCommitment: fill.commitment, reservedReward: fill.takeoverReward }

	const elapsed = position.liquidationElapsed ?? (snapshot.timestamp > position.liquidationStarted ? snapshot.timestamp - position.liquidationStarted : 0n)
	let blocks = takeoverWindowBlocks(afterRemoval, 0n, allowance)
	for (;;) {
		const horizon = blocks * SIGNED_TRANSACTION_SLOT_SECONDS
		const future = securityPoolTakeoverSource({ ...snapshot, timestamp: snapshot.timestamp + horizon }, { ...position, liquidationElapsed: elapsed + horizon })
		const { maximumTakeoverCommitment: reservedCommitment, maximumTakeoverReward: reservedReward } = future
		const projectedDeficit = deficit(reservedCommitment, reservedReward)
		if (projectedDeficit > ownFunding) ownFunding = projectedDeficit
		const requiredBlocks = takeoverWindowBlocks(afterRemoval, ownFunding, allowance)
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
	/** Removing unbacked commitment alone restores the target: the call pays no takeover reward and must ask for none. */
	unpaidRemoval: boolean
	unlockedTarget?: SecurityPoolTarget
}

/**
 * Removing unbacked commitment until the target is healthy consumes shared spare and pays nothing. It is worth its gas
 * only when another position, which the same spare could have restored until then, is left without spare and becomes a profitable takeover.
 */
function unlockingRemovalPlan(observation: SecurityPoolObservation, position: SecurityPoolPosition, removed: bigint, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, allowance: bigint | undefined): { reason: string; plan?: SecurityPoolTakeover } {
	const { snapshot } = observation
	const reducedSnapshot = { ...snapshot, totalCommitmentRawCollateral: snapshot.totalCommitmentRawCollateral - removed }
	const reduced = { ...observation, snapshot: reducedSnapshot, positions: observation.positions.filter(candidate => candidate !== position) }
	const removalGas = settings.strategy.maximumGasCostAttoEth
	for (const candidate of reduced.positions) {
		if (candidate.commitment === 0n || candidate.liquidationStarted === 0n || !securityPoolUnbackedRemovalOutcome(observation, candidate).healthy) continue
		const terms = candidate.liquidationTerms
		const afterCut = terms === undefined ? candidate : { ...candidate, liquidationTerms: [terms[0], terms[1], terms[2] > removed ? terms[2] - removed : 0n] as const }
		const unlocked = paidTakeoverPlan(reduced, afterCut, settings, totalPrincipal, marketAllowed, { afterRemoval: true, allowance }).plan
		if (unlocked === undefined || unlocked.netRewardAttoEth - removalGas < settings.securityPoolPolicy.minimumNetRewardAttoEth) continue
		if (observation.walletAttoEth < settings.strategy.maximumGasCostAttoEth * 4n + settings.securityPoolPolicy.walletReserveAttoEth) continue
		return {
			reason: settings.securityPoolPolicy.allowFundedTakeovers ? 'Unpaid commitment removal ready; it opens another position to takeover' : 'Unpaid commitment removal ready; automation is disabled',
			plan: {
				positionId: position.id,
				// The ledger ignores every bound below when the removal restores the target. If it does not, zero consent makes the call revert.
				commitment: position.commitment,
				minimumTakeoverReward: 0n,
				ownFunding: 0n,
				approvalRep: 0n,
				maximumOwnAttoRep: 0n,
				maximumOwnerPrincipal: 0n,
				maximumOwnerCommitment: 0n,
				expectedSourceBatch: 0n,
				expectedTotalCommitment: snapshot.totalCommitmentRawCollateral,
				expectedDemand: snapshot.demandRawCollateral,
				netRewardAttoEth: unlocked.netRewardAttoEth - removalGas,
				unpaidRemoval: true,
				unlockedTarget: securityPoolTarget(candidate),
			},
		}
	}
	return { reason: 'Removing unbacked commitment restores target health without a takeover' }
}

/** Quote the complete residual after the transaction removes unbacked commitment, or the unpaid removal when it alone restores the target. */
export function securityPoolTakeoverPlan(observation: SecurityPoolObservation, position: SecurityPoolPosition, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, requestedCommitment?: bigint, allowance?: bigint): { reason: string; plan?: SecurityPoolTakeover } {
	const result = paidTakeoverPlan(observation, position, settings, totalPrincipal, marketAllowed, { afterRemoval: false, requestedCommitment, allowance })
	if (result.restoringRemoval === undefined) return result
	return unlockingRemovalPlan(observation, position, result.restoringRemoval, settings, totalPrincipal, marketAllowed, allowance)
}

/** A takeover that asks for a takeover reward. A target its own model predicts the removal will restore never gets one. */
function paidTakeoverPlan(
	observation: SecurityPoolObservation,
	position: SecurityPoolPosition,
	settings: OperatorSettings,
	totalPrincipal: bigint | undefined,
	marketAllowed: boolean,
	{ afterRemoval, requestedCommitment, allowance }: { afterRemoval: boolean; requestedCommitment?: bigint | undefined; allowance: bigint | undefined },
): { reason: string; plan?: SecurityPoolTakeover; restoringRemoval?: bigint } {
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
	if (source.healthy) return source.removed === 0n ? reject('Removing unbacked commitment restores target health without a takeover') : { reason: 'Removing unbacked commitment restores target health without a takeover', restoringRemoval: source.removed }
	// A new position inherits the source batch. An active receiver can merge a queued source.
	if (receiver === undefined && source.batch !== 0n) return reject('A target queued for reduction requires an existing receiver position')
	if (receiver !== undefined && receiver.batch !== 0n && receiver.batch !== source.batch) return reject('Receiver and target reduction batches differ')
	// A new partial must stay legal through its whole inclusion window. A signed one already reserved that window,
	// so revalidation only requires it to be legal after the fees accrued so far.
	const legalFill = securityPoolLegalFill(observation, position, requestedCommitment === undefined ? PARTIAL_WINDOW_SECONDS : 0n)
	const quote = (commitment: bigint) => securityPoolTakeoverFill(source, legalFill(commitment), snapshot.economics.minimumCommitmentRawCollateral)
	// Price each candidate at today's reward and fee rate. Projected income cannot pay for gas.
	const gasBudget = settings.strategy.maximumGasCostAttoEth * 3n
	const annualFees = (snapshot.demandRawCollateral * snapshot.economics.annualFeeBps) / BPS
	const netReward = ({ commitment, takeoverReward }: ReturnType<typeof quote>) => {
		const projectedIncome = (annualFees * commitment * BigInt(policy.takeoverIncomeHorizonSeconds)) / (snapshot.totalCommitmentRawCollateral - source.removed) / 31_536_000n
		return (takeoverReward * UNIT) / snapshot.ownerConservativePrice + projectedIncome - gasBudget
	}
	let fill = quote(requestedCommitment ?? source.maximumTakeoverCommitment)
	// After funding, accept the part this capital supports instead of chasing
	// an ever-growing full-repair quote through repeated approval/deposit cycles.
	if (requestedCommitment === undefined && snapshot.ownerPrincipalAttoRep > 0n && snapshot.ownerPrincipalAttoRep + fill.takeoverReward < requiredPrincipal(snapshot, fill.commitment)) {
		let low = 0n
		let high = fill.commitment
		while (low < high) {
			const middle = (low + high + 1n) / 2n
			const candidate = quote(middle)
			if (snapshot.ownerPrincipalAttoRep + candidate.takeoverReward >= requiredPrincipal(snapshot, candidate.commitment)) low = middle
			else high = middle - 1n
		}
		const funded = quote(low)
		if (funded.commitment > 0n && snapshot.ownerCommitmentRawCollateral + funded.commitment >= snapshot.economics.minimumCommitmentRawCollateral && netReward(funded) >= policy.minimumNetRewardAttoEth) fill = funded
	}
	const { commitment, takeoverReward } = fill
	if (commitment === 0n) return reject('Minimum position needs additional backing or healthy capacity')
	if (snapshot.ownerCommitmentRawCollateral + commitment < snapshot.economics.minimumCommitmentRawCollateral) return reject('Receiver commitment would be below the economic minimum')
	const maximumOwnerCommitment = policy.maximumCommitmentRawCollateral - (observation.managedCommitmentRawCollateral ?? snapshot.ownerCommitmentRawCollateral) + snapshot.ownerCommitmentRawCollateral
	if (policy.takeoverIncomeHorizonSeconds === 0 && takeoverReward === 0n) return reject('Repair earns future income; configure an income horizon before automation')
	const { ownFunding, reservedCommitment, reservedReward } = projectTakeoverFunding({ snapshot, position, fill, maximumTakeoverCommitment: source.maximumTakeoverCommitment, afterRemoval, allowance })
	if (snapshot.ownerCommitmentRawCollateral + reservedCommitment > maximumOwnerCommitment) return reject('Owner commitment limit would be exceeded')
	if (receiver !== undefined && receiver.liquidationStarted !== 0n) return reject('Receiver position is liquidating; principal top-ups are unavailable')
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
	if (netRewardAttoEth < policy.minimumNetRewardAttoEth) return reject('Projected future income is below the profitability floor')
	return {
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
			expectedSourceBatch: source.batch,
			expectedTotalCommitment: snapshot.totalCommitmentRawCollateral,
			expectedDemand: snapshot.demandRawCollateral,
			netRewardAttoEth,
			unpaidRemoval: false,
		},
	}
}
