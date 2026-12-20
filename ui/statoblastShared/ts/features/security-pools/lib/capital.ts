import { capital, newPriceRequired } from '../../../copy/securityPoolTransactions.js'
import * as copy from '../../../copy/securityPoolCapital.js'
import { securityPoolBackingOpportunity, minimumSecurityPoolHealthFactorBps, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'

const ceilDivide = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor

export function requiredSecurityPoolCollateral(snapshot: Pick<SecurityPoolCapitalSnapshot, 'ownerConservativePrice' | 'securityMultiplierBps' | 'ownerAccount'>, commitment: bigint, proofPrice?: bigint, targetHealthFactorBps?: bigint) {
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

// A current shortage takes priority. Otherwise use only REP already pledged to this position.
export function capitalOpportunity(snapshot: SecurityPoolCapitalSnapshot) {
	const shortage = securityPoolBackingOpportunity(snapshot)
	if (shortage !== undefined) return { kind: 'shortage' as const, ...shortage }
	const { ownerAccount, ownerCommitmentRawCollateral: current, reservePrice, healthyCommitmentRawCollateral: healthy } = snapshot
	if (!snapshot.priceValid || snapshot.conservativePrice <= 0n || snapshot.ownerConservativePrice <= 0n || reservePrice <= 0n || snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return undefined
	if (healthy < snapshot.demandRawCollateral || current <= 0n || healthy < current) return undefined
	const position = snapshot.positions.find(item => item.id === ownerAccount.positionId)
	if (!position || position.owner !== snapshot.owner || position.commitment !== current || position.batch !== 0n || position.liquidationStarted !== 0n || position.maxHealthyPrice < snapshot.conservativePrice) return undefined
	const pledged = { ...snapshot, ownerPrincipalAttoRep: position.rep }
	const stressLimit = maximumSecurityPoolCommitment(pledged, minimumSecurityPoolHealthFactorBps, reservePrice)
	const targetLimit = maximumSecurityPoolCommitment(pledged, ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps)
	if (stressLimit === undefined || targetLimit === undefined) return undefined
	const suggestedCommitmentRawCollateral = stressLimit < targetLimit ? stressLimit : targetLimit
	if (suggestedCommitmentRawCollateral <= current || suggestedCommitmentRawCollateral < snapshot.economics.minimumCommitmentRawCollateral) return undefined
	const increase = suggestedCommitmentRawCollateral - current
	const requiresFundedReport = snapshot.totalCommitmentRawCollateral + increase > snapshot.oracleExposureLimitRawCollateral
	return {
		kind: 'reserve' as const,
		suggestedCommitmentRawCollateral,
		requiresFundedReport,
		increase,
		feeShareBeforeBps: (current * 10_000n) / healthy,
		feeShareAfterBps: (suggestedCommitmentRawCollateral * 10_000n) / (healthy + increase),
	}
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

export function capitalWithdrawalReason(snapshot: SecurityPoolCapitalSnapshot, amount: bigint | undefined) {
	if (amount === undefined || amount === 0n) return capital.positiveAmountRequired
	if (amount <= snapshot.withdrawableAttoRep) return undefined
	if (snapshot.ownerCommitmentRawCollateral > 0n) {
		if (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return copy.forkPreventsWithdrawal
		if (!snapshot.priceValid) return copy.withdrawalNeedsCurrentPrice
	}
	return copy.amountAboveWithdrawable
}

export function capitalDepositReason(snapshot: SecurityPoolCapitalSnapshot, amount?: bigint) {
	const position = snapshot.positions.find(item => item.liquidationStarted !== 0n)
	if (position === undefined) return undefined
	if (position.liquidationTerms === undefined) return copy.liquidationActive
	if (!snapshot.priceValid) return copy.recoveryNeedsPrice
	const needed = requiredSecurityPoolCollateral(snapshot, position.commitment, position.liquidationTerms[1], minimumSecurityPoolHealthFactorBps) - position.rep
	return (amount ?? 0n) < needed ? copy.recoveryDeposit(needed) : undefined
}
