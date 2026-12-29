import type { Address } from '@zoltar/bot-shared/ethereum'
import type { CanonicalUintString } from '../core/units.ts'

export interface CollateralMetadata {
	collateralToken: Address
	collateralDecimals?: number
	collateralSymbol?: string
}

/** One owner's capital in one security pool universe, shared by all its questions. */
export interface SecurityPoolCapitalSnapshot extends Partial<CollateralMetadata> {
	admissibleQuestionIds: string[]
	securityPool: Address
	universeId: CanonicalUintString
	underwriterLedger: Address
	commitmentIndex: Address
	repToken: Address
	priceFeed: Address
	forkController: Address
	owner: Address
	positionId: CanonicalUintString
	principalAttoRep: CanonicalUintString
	/** Includes the owner's uncollected share of the branch's leftover REP. */
	pledgedAttoRep: CanonicalUintString
	uncollectedAttoRep: CanonicalUintString
	commitmentRawCollateral: CanonicalUintString
	withdrawableAttoRep: CanonicalUintString
	feesRawCollateral: CanonicalUintString
	targetHealthFactorBps: CanonicalUintString
	minimumCommitmentRawCollateral: CanonicalUintString
	securityMultiplierBps: CanonicalUintString
	conservativePrice: CanonicalUintString
	ownerLiquidating: boolean
	priceValid: boolean
	priceValidUntil: CanonicalUintString
	forkTime: CanonicalUintString
	frozen: boolean
	importing: boolean
	forkChoiceExported: boolean
	reductionPending: boolean
	reductionReady: boolean
}
