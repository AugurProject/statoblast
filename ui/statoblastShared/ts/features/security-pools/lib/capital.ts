import { capital, newPriceRequired } from '../../../copy/securityPoolTransactions.js'
import * as copy from '../../../copy/securityPoolCapital.js'
import { minimumSecurityPoolHealthFactorBps, securityPoolSafetyBufferBps, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'

const ceilDivide = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor

export function requiredSecurityPoolCollateral(snapshot: Pick<SecurityPoolCapitalSnapshot, 'conservativePrice' | 'securityMultiplierBps'>, commitment: bigint, healthBps = minimumSecurityPoolHealthFactorBps) {
	const value = ceilDivide(commitment * snapshot.conservativePrice, 10n ** 18n)
	const backing = ceilDivide(value * snapshot.securityMultiplierBps, 10_000n)
	return ceilDivide(backing * healthBps, 10_000n)
}

/** Reverse the contract's nested upward rounding, preserving the exact maximum. */
export function maximumSecurityPoolCommitment(snapshot: Pick<SecurityPoolCapitalSnapshot, 'conservativePrice' | 'securityMultiplierBps' | 'ownerPrincipalAttoRep'>) {
	const price = snapshot.conservativePrice
	if (price <= 0n || snapshot.securityMultiplierBps <= 0n) return undefined
	const value = (snapshot.ownerPrincipalAttoRep * 10_000n) / snapshot.securityMultiplierBps
	const capacity = (value * 10n ** 18n) / price
	return capacity < 1n << 256n ? capacity : (1n << 256n) - 1n
}

/** Commitment left after the free cut that a reduction request makes first, or undefined when it cuts nothing. */
export function commitmentAfterFreeCut(snapshot: Pick<SecurityPoolCapitalSnapshot, 'conservativePrice' | 'securityMultiplierBps' | 'healthyCommitmentRawCollateral' | 'demandRawCollateral' | 'economics'>, position: Pick<SecurityPoolCapitalSnapshot['positions'][number], 'rep' | 'commitment' | 'maxHealthyPrice'>) {
	if (position.maxHealthyPrice >= snapshot.conservativePrice || snapshot.healthyCommitmentRawCollateral < snapshot.demandRawCollateral) return undefined
	// Matches the commitment index's rounding: the REP-backed amount rounds down.
	const backed = (((position.rep * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / snapshot.conservativePrice
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const remaining = backed > minimum ? backed : minimum
	return remaining < position.commitment ? remaining : undefined
}
export function capitalReductionReason(snapshot: SecurityPoolCapitalSnapshot, id: bigint, remaining: bigint | undefined) {
	if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return capital.reductionsClosed
	const position = snapshot.positions.find(item => item.id === id && item.commitment > 0n)
	if (position === undefined) return copy.positionInactive
	if (remaining === undefined || remaining < 0n) return copy.remainingCommitmentRequired
	if (position.queued && remaining === position.targetCommitment) return copy.reductionRequested
	// Keeping the whole commitment cancels a waiting reduction. An active position has nothing to cancel.
	if (position.queued && remaining === position.commitment) return undefined
	if (remaining >= position.commitment) return copy.smallerRemainingCommitmentRequired
	if (remaining !== 0n && remaining < snapshot.economics.minimumCommitmentRawCollateral) return copy.reductionBelowMinimum
	return undefined
}

export function capitalAuthorizationReason(snapshot: SecurityPoolCapitalSnapshot, commitment: bigint | undefined) {
	if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return capital.newCommitmentsClosed
	if (!snapshot.priceValid) return newPriceRequired
	if (commitment === undefined || commitment === 0n) return copy.positiveCommitmentRequired
	if (commitment < snapshot.economics.minimumCommitmentRawCollateral) return copy.commitmentBelowMinimum
	const active = snapshot.positions.find(position => position.commitment > 0n)
	if (active !== undefined && commitment < active.commitment) return copy.useReduceCommitment
	const totalCommitment = snapshot.totalCommitmentRawCollateral - snapshot.ownerCommitmentRawCollateral + commitment
	if (totalCommitment > snapshot.oracleExposureLimitRawCollateral || snapshot.demandRawCollateral > snapshot.oracleExposureLimitRawCollateral) return capital.priceForLargerCommitment
	if (snapshot.ownerPrincipalAttoRep < requiredSecurityPoolCollateral(snapshot, commitment)) return copy.commitmentNeedsMoreRep
	return undefined
}

/** REP that could leave after raising an active position's commitment. The pledge must still back the whole commitment
 * after REP loses the safety buffer.
 */
export function withdrawableAfterIncrease(snapshot: SecurityPoolCapitalSnapshot, commitment: bigint) {
	if (snapshot.healthyCommitmentRawCollateral + commitment - snapshot.ownerCommitmentRawCollateral < snapshot.demandRawCollateral) return 0n
	const price = ceilDivide(snapshot.conservativePrice * 10_000n, 10_000n - securityPoolSafetyBufferBps)
	const kept = requiredSecurityPoolCollateral({ ...snapshot, conservativePrice: price }, commitment)
	return snapshot.ownerPrincipalAttoRep > kept ? snapshot.ownerPrincipalAttoRep - kept : 0n
}

export function capitalWithdrawalReason(snapshot: SecurityPoolCapitalSnapshot, amount: bigint | undefined) {
	if (amount === undefined || amount === 0n) return capital.positiveAmountRequired
	if (amount <= snapshot.withdrawableAttoRep) return undefined
	if (snapshot.ownerCommitmentRawCollateral > 0n) {
		if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return copy.forkPreventsWithdrawal
		if (!snapshot.priceValid) return copy.withdrawalNeedsCurrentPrice
	}
	return copy.amountAboveWithdrawable
}

export function capitalDepositReason(snapshot: Pick<SecurityPoolCapitalSnapshot, 'positions'>) {
	const position = snapshot.positions.find(item => item.liquidationStarted !== 0n)
	return position !== undefined && position.liquidationTerms === undefined ? copy.liquidationActive : undefined
}

type RecoverySnapshot = Pick<SecurityPoolCapitalSnapshot, 'positions' | 'securityMultiplierBps'>

/** REP that would end the owner's liquidation at the last accepted price, or undefined outside liquidation. */
function recoveryRep(snapshot: RecoverySnapshot) {
	const position = snapshot.positions.find(item => item.liquidationStarted !== 0n)
	if (position?.liquidationTerms === undefined) return undefined
	const required = requiredSecurityPoolCollateral({ ...snapshot, conservativePrice: position.liquidationTerms[1] }, position.commitment)
	return required > position.rep ? required - position.rep : 0n
}

/** Whether a deposit ends the owner's liquidation. Undefined outside liquidation. */
export function endsLiquidation(snapshot: RecoverySnapshot, amount: bigint) {
	const needed = recoveryRep(snapshot)
	return needed === undefined ? undefined : amount >= needed
}

/** What a deposit does during liquidation, as guidance beside the input or as the outcome of a reviewed amount. The last accepted price can be out of date once it expires. */
export function recoveryDepositNotice(snapshot: RecoverySnapshot & Pick<SecurityPoolCapitalSnapshot, 'priceValid'>, amount: bigint | undefined, partialNotice = copy.partialRecoveryDeposit) {
	const needed = recoveryRep(snapshot)
	if (needed === undefined) return undefined
	const effect = amount !== undefined && amount >= needed ? copy.fullRecoveryDeposit : partialNotice(needed)
	return snapshot.priceValid ? effect : `${effect} ${copy.recoveryPriceExpired}`
}
