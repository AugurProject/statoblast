import { PRIVATE_INTENT_FINALITY_BLOCKS } from '#core/cycle-control'
import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation, SecurityPoolPosition } from '#monitoring/security-pool-monitor'
import { securityPoolTakeoverFill, securityPoolTakeoverTransfer, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { securityPoolCureOutcome } from './security-pool-cure-state.ts'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { DEFAULT_TRANSACTION_VALIDITY_BLOCKS } from '@zoltar/bot-shared/execution/transaction-submission'
import { securityPoolTarget, type SecurityPoolTarget } from '#monitoring/security-pool-auction'

const UNIT = 10n ** 18n
const BPS = 10_000n
/** @internal Post-merge Ethereum slot length; converts the signed transaction's block validity into seconds. */
export const SIGNED_TRANSACTION_SLOT_SECONDS = 12n
// Allow a slot each for inclusion and rescanning around each finality wait.
const PREREQUISITE_BLOCKS = PRIVATE_INTENT_FINALITY_BLOCKS + 2n

function takeoverWindowBlocks(afterCure: boolean, funding: bigint, allowance: bigint | undefined) {
	let blocks = DEFAULT_TRANSACTION_VALIDITY_BLOCKS
	if (afterCure) blocks += PREREQUISITE_BLOCKS
	if (funding > 0n) blocks += PREREQUISITE_BLOCKS
	// Scans know the minimum window. The executor checks the wallet allowance again before signing.
	if (allowance !== undefined && funding > allowance) blocks += PREREQUISITE_BLOCKS
	return blocks
}

export type SecurityPoolTakeover = {
	positionId: bigint
	commitment: bigint
	requestedCommitment?: bigint
	minimumTakeoverReward: bigint
	ownFunding: bigint
	approvalRep: bigint
	maximumOwnRep: bigint
	maximumOwnerPrincipal: bigint
	maximumOwnerCommitment: bigint
	expectedTotalCommitment: bigint
	expectedDemand: bigint
	expectedSourceBatch: bigint
	netRewardAttoEth: bigint
	/** The ledger's preliminary cure alone restores the target: the call pays no takeover reward and must ask for none. */
	unpaidCure: boolean
	unlockedTarget?: SecurityPoolTarget
}

/**
 * A cure that heals its target consumes shared spare and pays nothing. It is worth its gas only when
 * another position, itself curable until then, is left without spare and becomes a profitable takeover.
 */
function unlockingCurePlan(observation: SecurityPoolObservation, position: SecurityPoolPosition, removed: bigint, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, allowance: bigint | undefined): { reason: string; plan?: SecurityPoolTakeover } {
	const { snapshot } = observation
	const curedSnapshot = { ...snapshot, totalCommitmentAttoEth: snapshot.totalCommitmentAttoEth - removed }
	const cured = { ...observation, snapshot: curedSnapshot, positions: observation.positions.filter(candidate => candidate !== position) }
	const cureGas = settings.strategy.maximumGasCostAttoEth
	for (const candidate of cured.positions) {
		if (candidate.commitment === 0n || candidate.liquidationStarted === 0n || candidate.maxHealthyPrice >= snapshot.liquidationPrice || !securityPoolCureOutcome(observation, candidate).healthy) continue
		const unlocked = paidTakeoverPlan(cured, candidate, settings, totalPrincipal, marketAllowed, { afterCure: true, allowance }).plan
		if (unlocked === undefined || unlocked.netRewardAttoEth - cureGas < settings.securityPoolPolicy.minimumNetRewardAttoEth) continue
		if (observation.walletAttoEth < settings.strategy.maximumGasCostAttoEth * 4n + settings.securityPoolPolicy.walletReserveAttoEth) continue
		return {
			reason: settings.securityPoolPolicy.allowFundedTakeovers ? 'Unpaid cure ready; it opens another position to takeover' : 'Unpaid cure ready; automation is disabled',
			plan: {
				positionId: position.id,
				// The ledger ignores every bound below when the cure heals. If it does not, zero consent makes the call revert.
				commitment: position.commitment,
				minimumTakeoverReward: 0n,
				ownFunding: 0n,
				approvalRep: 0n,
				maximumOwnRep: 0n,
				maximumOwnerPrincipal: 0n,
				maximumOwnerCommitment: 0n,
				expectedSourceBatch: 0n,
				expectedTotalCommitment: snapshot.totalCommitmentAttoEth,
				expectedDemand: snapshot.demandAttoEth,
				netRewardAttoEth: unlocked.netRewardAttoEth - cureGas,
				unpaidCure: true,
				unlockedTarget: securityPoolTarget(candidate),
			},
		}
	}
	return { reason: 'Cure restores target health without a takeover' }
}

/** Quote the complete residual after the transaction’s deterministic preliminary cure, or the unpaid cure when it alone heals the target. */
export function securityPoolTakeoverPlan(observation: SecurityPoolObservation, position: SecurityPoolPosition, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, requestedCommitment?: bigint, allowance?: bigint): { reason: string; plan?: SecurityPoolTakeover } {
	const result = paidTakeoverPlan(observation, position, settings, totalPrincipal, marketAllowed, { afterCure: false, requestedCommitment, allowance })
	if (result.healingCure === undefined) return result
	return unlockingCurePlan(observation, position, result.healingCure, settings, totalPrincipal, marketAllowed, allowance)
}

/** A takeover that asks for a takeover reward. A target its own model predicts the cure will heal never gets one. */
function paidTakeoverPlan(
	observation: SecurityPoolObservation,
	position: SecurityPoolPosition,
	settings: OperatorSettings,
	totalPrincipal: bigint | undefined,
	marketAllowed: boolean,
	{ afterCure, requestedCommitment, allowance }: { afterCure: boolean; requestedCommitment?: bigint | undefined; allowance: bigint | undefined },
): { reason: string; plan?: SecurityPoolTakeover; healingCure?: bigint } {
	const windowBlocks = (funding: bigint) => takeoverWindowBlocks(afterCure, funding, allowance)
	const priceCovers = (funding: bigint) => snapshot.timestamp + windowBlocks(funding) * SIGNED_TRANSACTION_SLOT_SECONDS < snapshot.priceValidUntil
	const { snapshot } = observation
	const policy = settings.securityPoolPolicy
	const reject = (reason: string) => ({ reason })
	if (!observation.selected || !observation.approvedUniverse) return reject('Security pool and universe must both be selected')
	if (!marketAllowed) return reject('Independent REP price evidence is unavailable or disagrees')
	if (snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.exported) return reject('Security pool capital is inactive')
	if (!snapshot.priceValid || !priceCovers(0n)) return reject('A current REP price is required through the signed takeover window')
	if (position.owner === snapshot.owner || position.commitment === 0n || position.maxHealthyPrice >= snapshot.liquidationPrice || position.liquidationStarted === 0n) return reject('Position is not an external takeover target')
	if (snapshot.ownerAccount.targetHealthFactorBps !== policy.targetHealthFactorBps) return reject('Receiver health target does not match the configured target')
	const receiver = snapshot.positions.find(position => position.commitment > 0n)
	const source = securityPoolCureOutcome(observation, position)
	if (source.healthy) return source.removed === 0n ? reject('Cure restores target health without a takeover') : { reason: 'Cure restores target health without a takeover', healingCure: source.removed }
	// A new position inherits the source cohort. An active receiver can merge a retiring source.
	if (receiver === undefined && source.batch !== 0n) return reject('A retiring target requires an existing receiver position')
	if (receiver !== undefined && receiver.batch !== 0n && receiver.batch !== source.batch) return reject('Receiver and target retirement cohorts differ')
	const requiredFor = (commitment: bigint) => ceilDiv(ceilDiv(ceilDiv((snapshot.ownerCommitmentAttoEth + commitment) * snapshot.ownerConservativePrice, UNIT) * snapshot.securityMultiplierBps, BPS) * policy.targetHealthFactorBps, BPS)
	const quote = (commitment: bigint) => {
		const allowed = securityPoolTakeoverTransfer(source, commitment)
		return securityPoolTakeoverFill(source, allowed ?? source.maximumPartialCommitment, snapshot.economics.minimumCommitmentAttoEth)
	}
	// Price each candidate at today's reward and fee rate. Projected income cannot pay for gas.
	const gasBudget = settings.strategy.maximumGasCostAttoEth * 3n
	const annualFees = (snapshot.demandAttoEth * snapshot.economics.annualFeeBps) / BPS
	const netReward = ({ commitment, takeoverReward }: ReturnType<typeof quote>) => {
		const projectedIncome = (annualFees * commitment * BigInt(policy.takeoverIncomeHorizonSeconds)) / (snapshot.totalCommitmentAttoEth - source.removed) / 31_536_000n
		return (takeoverReward * UNIT) / snapshot.ownerConservativePrice + projectedIncome - gasBudget
	}
	let fill = quote(requestedCommitment ?? source.maximumTakeoverCommitment)
	// After funding, accept the part this capital supports instead of chasing
	// an ever-growing full-repair quote through repeated approval/deposit cycles.
	if (requestedCommitment === undefined && snapshot.ownerPrincipalAttoRep > 0n && snapshot.ownerPrincipalAttoRep + fill.takeoverReward < requiredFor(fill.commitment)) {
		let low = 0n
		let high = fill.commitment
		while (low < high) {
			const middle = (low + high + 1n) / 2n
			const candidate = quote(middle)
			if (snapshot.ownerPrincipalAttoRep + candidate.takeoverReward >= requiredFor(candidate.commitment)) low = middle
			else high = middle - 1n
		}
		const funded = quote(low)
		if (funded.commitment > 0n && snapshot.ownerCommitmentAttoEth + funded.commitment >= snapshot.economics.minimumCommitmentAttoEth && netReward(funded) >= policy.minimumNetRewardAttoEth) fill = funded
	}
	const { commitment, takeoverReward } = fill
	if (commitment === 0n) return reject('Minimum position needs additional backing or healthy capacity')
	if (snapshot.ownerCommitmentAttoEth + commitment < snapshot.economics.minimumCommitmentAttoEth) return reject('Receiver commitment would be below the economic minimum')
	const maximumOwnerCommitment = policy.maximumCommitmentAttoEth - (observation.managedCommitmentAttoEth ?? snapshot.ownerCommitmentAttoEth) + snapshot.ownerCommitmentAttoEth
	if (policy.takeoverIncomeHorizonSeconds === 0 && takeoverReward === 0n) return reject('Repair earns future income; configure an income horizon before automation')
	const deficit = (amount: bigint, reward: bigint) => requiredFor(amount) - snapshot.ownerPrincipalAttoRep - reward
	let funding = deficit(commitment, takeoverReward)
	let reservedCommitment = commitment
	let reservedReward = takeoverReward
	if (commitment === source.maximumTakeoverCommitment) {
		const elapsed = position.liquidationElapsed ?? (snapshot.timestamp > position.liquidationStarted ? snapshot.timestamp - position.liquidationStarted : 0n)
		const project = (blocks: bigint) => {
			const horizon = blocks * SIGNED_TRANSACTION_SLOT_SECONDS
			return securityPoolTakeoverSource({ ...snapshot, timestamp: snapshot.timestamp + horizon }, { ...position, liquidationElapsed: elapsed + horizon })
		}
		// A growing repair may make a deposit necessary or exceed the current allowance.
		// Extend the projection only when that adds a prerequisite transaction.
		let blocks = windowBlocks(0n)
		let future = project(blocks)
		for (;;) {
			const projectedDeficit = deficit(future.maximumTakeoverCommitment, future.maximumTakeoverReward)
			if (projectedDeficit > funding) funding = projectedDeficit
			const requiredBlocks = windowBlocks(funding)
			if (requiredBlocks <= blocks) break
			blocks = requiredBlocks
			future = project(blocks)
		}
		reservedCommitment = future.maximumTakeoverCommitment
		reservedReward = future.maximumTakeoverReward
	}
	if (snapshot.ownerCommitmentAttoEth + reservedCommitment > maximumOwnerCommitment) return reject('Owner commitment limit would be exceeded')
	const ownFunding = funding > 0n ? funding : 0n
	if (ownFunding > 0n && !priceCovers(ownFunding)) return reject('A current REP price is required through funding and the signed takeover window')
	if (ownFunding > 0n && receiver !== undefined && receiver.maxHealthyPrice < snapshot.liquidationPrice) return reject('Receiver position is liquidating; principal top-ups are unavailable')
	const poolPrincipalHeadroom = policy.maximumPrincipalAttoRep - (observation.managedPrincipalAttoRep ?? snapshot.ownerPrincipalAttoRep) + snapshot.ownerPrincipalAttoRep
	if (totalPrincipal === undefined) return reject('Managed principal exposure is unknown')
	const globalPrincipalHeadroom = policy.maximumTotalPrincipalAttoRep - totalPrincipal + snapshot.ownerPrincipalAttoRep
	const maximumOwnerPrincipal = poolPrincipalHeadroom < globalPrincipalHeadroom ? poolPrincipalHeadroom : globalPrincipalHeadroom
	// Both receiver-funded principal and the pledged takeover reward count toward exposure limits.
	if (maximumOwnerPrincipal < snapshot.ownerPrincipalAttoRep + ownFunding + reservedReward) return reject('Managed principal exposure limit would be exceeded')
	if (ownFunding > policy.maximumOwnFundingAttoRep) return reject('Own REP funding limit would be exceeded')
	if (observation.walletRep < ownFunding + settings.strategy.walletAttoRepReserve) return reject('Wallet REP reserve would be consumed')
	const possibleCommitment = source.commitment < maximumOwnerCommitment - snapshot.ownerCommitmentAttoEth ? source.commitment : maximumOwnerCommitment - snapshot.ownerCommitmentAttoEth
	const fullFunding = requiredFor(possibleCommitment) > snapshot.ownerPrincipalAttoRep ? requiredFor(possibleCommitment) - snapshot.ownerPrincipalAttoRep : 0n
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
			maximumOwnRep: snapshot.ownerAccount.freeAttoRep + ownFunding + (receiver === undefined ? snapshot.positions.reduce((sum, position) => sum + position.releasedRep, 0n) : 0n),
			maximumOwnerPrincipal,
			maximumOwnerCommitment,
			expectedSourceBatch: source.batch,
			expectedTotalCommitment: snapshot.totalCommitmentAttoEth,
			expectedDemand: snapshot.demandAttoEth,
			netRewardAttoEth,
			unpaidCure: false,
		},
	}
}
