import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { sameAddress } from '@zoltar/ui-core-shared/lib/address.js'
import { buildSecurityPoolCapitalTakeOverWithBoundsRequest, securityPoolReportedRewardFloor, securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolReportTakeover } from '../../../protocol/securityPoolReportTakeover.js'
import * as copy from '../../../copy/securityPoolReportTakeover.js'
import * as takeoverCopy from '../../../copy/securityPoolTakeover.js'
import { requiredSecurityPoolCollateral } from './capital.js'

/**
 * Price a takeover at the moment the report settles. Blank amounts mean the full repair, and a reward floor slightly
 * below the estimate. A reason with a preview still shows the amounts, so the user can see what is missing.
 */
export function quoteReportTakeover(state: SecurityPoolReportTakeover, requested: bigint | undefined, rewardFloor: bigint | undefined) {
	const { pool, position, funder } = state
	const blocked = (reason: string) => ({ reason, preview: undefined })
	if (state.aggregateAuction) return blocked(takeoverCopy.aggregateAuction)
	if (position.commitment === 0n || sameAddress(state.sourceOwner, funder.address)) return blocked(copy.notTransferable)
	if (state.alreadyOpen) return blocked(copy.alreadyLiquidating)
	if (position.liquidationStarted === 0n) return blocked(copy.noLiquidation)
	const source = securityPoolTakeoverSource(pool, position, funder.address)
	if (source.healthy || source.minimumBlocked) return blocked(copy.poolCovered)
	const minimum = pool.economics.minimumCommitmentRawCollateral
	const fill = securityPoolTakeoverFill(source, requested ?? source.maximumTakeoverCommitment, minimum)
	if (fill.commitment === 0n) return blocked(takeoverCopy.wholeCommitmentRequired)
	const principal = funder.rep + funder.freeAttoRep + fill.takeoverReward
	const commitment = funder.commitment + fill.commitment
	const required = requiredSecurityPoolCollateral({ conservativePrice: pool.conservativePrice, securityMultiplierBps: pool.securityMultiplierBps, ownerAccount: funder }, commitment)
	const minimumReward = rewardFloor ?? securityPoolReportedRewardFloor(fill.takeoverReward)
	let reason: string | undefined
	if (minimumReward === 0n || minimumReward > fill.takeoverReward) reason = copy.minimumRewardError
	else if (funder.liquidating) reason = takeoverCopy.receiverLiquidating
	else if (funder.queued && !fill.queued) reason = takeoverCopy.receiverBatch
	else if (commitment < minimum) reason = takeoverCopy.receiverMinimum
	else if (principal < required) reason = copy.depositFirst(formatUnits(required - principal, 18))
	return {
		reason,
		preview: {
			positionId: state.positionId,
			uncertainty: state.uncertainty,
			commitment: fill.commitment,
			sourceCommitment: position.commitment,
			reward: fill.takeoverReward,
			minimumReward,
			queued: fill.queued,
			liquidationEpoch: state.liquidationEpoch,
			resultingCommitment: commitment,
			resultingPledge: principal,
			requiredPledge: required,
			maximumOwnAttoRep: funder.freeAttoRep,
			// A larger reward than quoted only helps the receiver, so allow up to the whole source pledge.
			maximumOwnerPrincipal: funder.rep + funder.freeAttoRep + position.rep,
			targetHealthFactorBps: funder.targetHealthFactorBps,
		},
	}
}
export type ReportTakeoverPreview = NonNullable<ReturnType<typeof quoteReportTakeover>['preview']>

export function reportTakeoverData(owner: Address, underwriterLedger: Address, preview: ReportTakeoverPreview) {
	return buildSecurityPoolCapitalTakeOverWithBoundsRequest({
		owner,
		underwriterLedger,
		positionId: preview.positionId,
		commitment: preview.commitment,
		minimumTakeoverReward: preview.minimumReward,
		maximumOwnAttoRep: preview.maximumOwnAttoRep,
		// Zero accepts the epoch that this report creates. The report's price range bounds the price instead.
		bounds: { maximumOwnerPrincipal: preview.maximumOwnerPrincipal, maximumOwnerCommitment: preview.resultingCommitment, expectedTargetHealthFactorBps: preview.targetHealthFactorBps, expectedAcceptedPriceEpoch: 0n, expectedSourceQueued: preview.queued, liquidationEpoch: preview.liquidationEpoch },
	}).data
}

/** The signed limits still hold for a newer quote. */
export function reportTakeoverStillFits(signed: ReportTakeoverPreview, latest: ReportTakeoverPreview) {
	return (
		latest.sourceCommitment >= signed.commitment &&
		latest.reward >= signed.minimumReward &&
		latest.queued === signed.queued &&
		latest.liquidationEpoch === signed.liquidationEpoch &&
		latest.uncertainty === signed.uncertainty &&
		latest.targetHealthFactorBps === signed.targetHealthFactorBps &&
		latest.maximumOwnAttoRep <= signed.maximumOwnAttoRep &&
		latest.resultingPledge <= signed.maximumOwnerPrincipal &&
		latest.resultingCommitment <= signed.resultingCommitment
	)
}
