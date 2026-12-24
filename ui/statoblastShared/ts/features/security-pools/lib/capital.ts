import { capital, newPriceRequired } from '../../../copy/securityPoolTransactions.js'
import * as copy from '../../../copy/securityPoolCapital.js'
import { minimumSecurityPoolHealthFactorBps, securityPoolSafetyBufferBps, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'

const ceilDivide = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor

export function requiredSecurityPoolCollateral(snapshot: Pick<SecurityPoolCapitalSnapshot, 'ownerConservativePrice' | 'securityMultiplierBps'> & { ownerAccount: Pick<SecurityPoolCapitalSnapshot['ownerAccount'], 'targetHealthFactorBps'> }, commitment: bigint, proofPrice?: bigint, targetHealthFactorBps?: bigint) {
	const price = proofPrice !== undefined && proofPrice > snapshot.ownerConservativePrice ? proofPrice : snapshot.ownerConservativePrice
	const health = targetHealthFactorBps ?? (snapshot.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps)
	const value = ceilDivide(commitment * price, 10n ** 18n)
	const backing = ceilDivide(value * snapshot.securityMultiplierBps, 10_000n)
	return ceilDivide(backing * health, 10_000n)
}

/** Reverse the contract's nested upward rounding, preserving the exact maximum. */
export function maximumSecurityPoolCommitment(snapshot: Pick<SecurityPoolCapitalSnapshot, 'ownerConservativePrice' | 'securityMultiplierBps' | 'ownerPrincipalAttoRep'>, health: bigint | undefined, proofPrice?: bigint) {
	const price = proofPrice !== undefined && proofPrice > snapshot.ownerConservativePrice ? proofPrice : snapshot.ownerConservativePrice
	if (health === undefined || health < minimumSecurityPoolHealthFactorBps || health >= 1n << 256n || price <= 0n || snapshot.securityMultiplierBps <= 0n) return undefined
	const backing = (snapshot.ownerPrincipalAttoRep * 10_000n) / health
	const value = (backing * 10_000n) / snapshot.securityMultiplierBps
	const capacity = (value * 10n ** 18n) / price
	return capacity < 1n << 256n ? capacity : (1n << 256n) - 1n
}

export function capitalHealthReason(snapshot: SecurityPoolCapitalSnapshot, health: bigint | undefined, additionalRep = 0n) {
	if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return copy.healthChangesClosed
	if (health === undefined || health < minimumSecurityPoolHealthFactorBps) return copy.healthTargetMinimum
	if (health >= 1n << 256n) return copy.healthTargetTooLarge
	const saved = snapshot.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps
	if (health <= saved || snapshot.ownerCommitmentRawCollateral === 0n) return undefined
	if (!snapshot.priceValid) return copy.healthNeedsCurrentPrice
	const pledged = snapshot.positions.find(position => position.commitment > 0n)?.rep ?? 0n
	if (pledged + additionalRep < requiredSecurityPoolCollateral(snapshot, snapshot.ownerCommitmentRawCollateral, undefined, health)) return copy.healthNeedsMoreRep
	return undefined
}

/** Collateral a position's REP backs when the fresh liquidation price shows it underwater. */
export function coveredUnderwaterCommitment(snapshot: Pick<SecurityPoolCapitalSnapshot, 'priceValid' | 'liquidationPrice' | 'securityMultiplierBps'>, position: Pick<SecurityPoolCapitalSnapshot['positions'][number], 'rep' | 'commitment' | 'maxHealthyPrice'>) {
	if (!snapshot.priceValid || snapshot.liquidationPrice === 0n || position.maxHealthyPrice >= snapshot.liquidationPrice) return undefined
	// Matches the commitment index's rounding: the REP-backed amount rounds down.
	const covered = (((position.rep * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / snapshot.liquidationPrice
	return covered < position.commitment ? covered : undefined
}

export function capitalReductionReason(snapshot: SecurityPoolCapitalSnapshot, id: bigint, remaining: bigint | undefined) {
	if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return capital.reductionsClosed
	const position = snapshot.positions.find(item => item.id === id && item.commitment > 0n)
	if (position === undefined) return copy.positionInactive
	if (remaining === undefined || remaining < 0n) return copy.remainingCommitmentRequired
	if (position.batch !== 0n) return remaining === position.targetCommitment ? undefined : copy.reductionRequested
	if (remaining >= position.commitment) return copy.smallerRemainingCommitmentRequired
	if (remaining !== 0n && (remaining < snapshot.economics.minimumCommitmentRawCollateral || position.commitment - remaining < snapshot.economics.minimumCommitmentRawCollateral)) return copy.reductionBelowMinimum
	return undefined
}

export function capitalAuthorizationReason(snapshot: SecurityPoolCapitalSnapshot, commitment: bigint | undefined, proofPrice?: bigint) {
	if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return capital.newCommitmentsClosed
	if (!snapshot.priceValid) return newPriceRequired
	if (commitment === undefined || commitment === 0n) return copy.positiveCommitmentRequired
	if (commitment < snapshot.economics.minimumCommitmentRawCollateral) return copy.commitmentBelowMinimum
	const active = snapshot.positions.find(position => position.commitment > 0n)
	if (active !== undefined && active.liquidationStarted !== 0n) return copy.liquidationActive
	if (active !== undefined && active.batch !== 0n) return copy.queuedCommitmentLock
	if (active !== undefined && commitment < active.commitment) return copy.useReduceCommitment
	const totalCommitment = snapshot.totalCommitmentRawCollateral - snapshot.ownerCommitmentRawCollateral + commitment
	if (proofPrice === undefined && (totalCommitment > snapshot.oracleExposureLimitRawCollateral || snapshot.demandRawCollateral > snapshot.oracleExposureLimitRawCollateral)) return capital.priceForLargerCommitment
	if (snapshot.ownerPrincipalAttoRep < requiredSecurityPoolCollateral(snapshot, commitment, proofPrice)) return copy.commitmentBelowHealthTarget
	return undefined
}

/** REP that could leave after a change to an active position's commitment, target or pledge. `required` is what the target
 * needs. Counts only the capacity still for sale as spare buffer, so it can understate but not overstate the contract's limit.
 */
export function withdrawableAfterChange(snapshot: SecurityPoolCapitalSnapshot, commitment: bigint, principal: bigint, required: bigint) {
	if (snapshot.healthyCommitmentRawCollateral + commitment - snapshot.ownerCommitmentRawCollateral < snapshot.demandRawCollateral) return 0n
	const price = ceilDivide(snapshot.conservativePrice * 10_000n, 10_000n - securityPoolSafetyBufferBps)
	const pledged = snapshot.positions.find(position => position.commitment > 0n)?.rep ?? 0n
	const backedNow = price === 0n ? 0n : (((pledged * 10_000n) / snapshot.securityMultiplierBps) * 10n ** 18n) / price
	const contribution = backedNow < snapshot.ownerCommitmentRawCollateral ? backedNow : snapshot.ownerCommitmentRawCollateral
	const spare = snapshot.availableMintCapacityRawCollateral > 2n ? snapshot.availableMintCapacityRawCollateral - 2n : 0n
	let retained = commitment
	if (snapshot.demandRawCollateral === 0n) retained = 0n
	else if (spare > 0n) retained = contribution > spare ? contribution - spare : 0n
	const buffered = requiredSecurityPoolCollateral({ ...snapshot, ownerConservativePrice: price }, retained, undefined, minimumSecurityPoolHealthFactorBps)
	const kept = buffered > required ? buffered : required
	return principal > kept ? principal - kept : 0n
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

type RecoverySnapshot = Pick<SecurityPoolCapitalSnapshot, 'positions' | 'securityMultiplierBps' | 'ownerAccount'>

/** REP that would end the owner's liquidation at the last accepted price, or undefined outside liquidation. */
function recoveryRep(snapshot: RecoverySnapshot) {
	const position = snapshot.positions.find(item => item.liquidationStarted !== 0n)
	if (position?.liquidationTerms === undefined) return undefined
	const required = requiredSecurityPoolCollateral({ ...snapshot, ownerConservativePrice: position.liquidationTerms[1] }, position.commitment, undefined, minimumSecurityPoolHealthFactorBps)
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
