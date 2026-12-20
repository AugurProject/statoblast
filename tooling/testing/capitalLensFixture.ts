import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { decodeFields, decodeUint } from '../../shared/statoblast/ts/statoblast/securityPoolDecoding.js'

/** Lens responses assembled from the canonical getter values already owned by a protocol fixture. */
export function capitalPoolStateFixture(values: Readonly<Record<string, unknown>>) {
	const totals = decodeFields(values['totals'], ['rep', 'commitment', 'healthy'], 'Fixture totals missing')
	return {
		securityPool: values['securityPool'],
		universeId: values['universeId'] ?? values['originUniverseId'],
		commitmentIndex: values['commitmentIndex'],
		repToken: values['repToken'],
		securityMultiplierBps: values['securityMultiplierBps'],
		acceptedPrice: values['acceptedPrice'],
		conservativePrice: values['conservativePrice'],
		reservePrice: values['reservePrice'] ?? 0n,
		reserveBackingRawCollateral: values['reserveBackingRawCollateral'] ?? 0n,
		reserveActiveRawCollateral: values['reserveActiveRawCollateral'] ?? 0n,
		liquidationPrice: values['liquidationPrice'],
		acceptedPriceEpoch: values['acceptedPriceEpoch'] ?? 0n,
		priceValidUntil: values['priceValidUntil'],
		priceValid: values['isPriceValid'],
		demandRawCollateral: values['demandRawCollateral'],
		totalFreeAttoRep: values['totalFreeAttoRep'],
		pendingCreditAttoRep: values['pendingCreditAttoRep'] ?? 0n,
		totalPledgedAttoRep: totals[0],
		totalCommitmentRawCollateral: totals[1],
		healthyCommitmentRawCollateral: totals[2],
		currentBatch: values['currentBatch'] ?? 0n,
		nextBatch: values['nextBatch'] ?? 0n,
		lastPositionId: values['lastPositionId'] ?? 0n,
		availableMintCapacityRawCollateral: values['availableMintCapacity'] ?? 0n,
		forkTime: values['getForkTime'],
		forkChoiceDeadline: values['getForkChoiceDeadline'] ?? 0n,
		forkRecapitalizationDeadline: values['getForkRecapitalizationDeadline'] ?? 0n,
		frozen: values['frozen'],
		importing: values['importing'],
	}
}
export function capitalOwnerStateFixture(values: Readonly<Record<string, unknown>>) {
	const [free, fees, health, id] = decodeFields(values['ownerAccount'], ['freeAttoRep', 'feesRawCollateral', 'targetHealthFactorBps', 'positionId'], 'Fixture owner missing')
	const active = decodeUint(id, 'Fixture position ID') !== 0n
	const position = active ? decodeFields(values['accountOf'], ['owner', 'batch', 'rep', 'commitment', 'maxHealthyPrice', 'releasedRep', 'feesRawCollateral', 'targetCommitment'], 'Fixture position missing') : [zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
	const collateral = decodeFields(values['ownerCollateral'], ['principal', 'commitment', 'withdrawable'], 'Fixture collateral missing')
	return {
		account: { freeAttoRep: free, feesRawCollateral: fees, targetHealthFactorBps: health, positionId: id },
		position: Object.fromEntries(['owner', 'batch', 'rep', 'commitment', 'maxHealthyPrice', 'releasedRep', 'feesRawCollateral', 'targetCommitment'].map((name, index) => [name, position[index]])),
		principal: collateral[0],
		commitment: collateral[1],
		withdrawable: collateral[2],
		ownerConservativePrice: values['ownerConservativePrice'],
		accruedFeesRawCollateral: decodeUint(fees, 'Fixture account fees') + decodeUint(position[6], 'Fixture position fees'),
		forkChoiceExported: values['forkChoiceExported'],
		unclaimedRepairAuctionBids: values['unclaimedRepairAuctionBids'] ?? 0n,
		liquidationStarted: active ? (values['liquidationStarted'] ?? 0n) : 0n,
		liquidationElapsed: active ? (values['liquidationElapsed'] ?? 0n) : 0n,
		takeoverRewardPaidAttoRep: active ? (values['takeoverRewardPaidAttoRep'] ?? 0n) : 0n,
		reduction: active && position[1] !== 0n && position[3] !== 0n ? values['previewReduction'] : [0n, 0n, 0n, 0n, 0n, 0n, 0n],
	}
}
