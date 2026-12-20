import { getAddress, zeroHash } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolAccountSnapshot } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
export const owner = getAddress('0x0000000000000000000000000000000000000011')
export const securityPool = getAddress('0x0000000000000000000000000000000000000022')
export const capital = getAddress('0x0000000000000000000000000000000000000033')
export const token = getAddress('0x0000000000000000000000000000000000000044')
export const collateralToken = getAddress('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2')
export const index = getAddress('0x0000000000000000000000000000000000000055')
export const auctionAddress = getAddress('0x0000000000000000000000000000000000000091')
export const unit = 10n ** 18n
export function capitalSnapshot(overrides: Partial<SecurityPoolAccountSnapshot> = {}): SecurityPoolAccountSnapshot {
	return {
		collateralToken,
		collateral: { address: collateralToken, symbol: 'WETH', decimals: 18 },
		walletCollateral: 100n * unit,
		collateralAllowance: 100n * unit,
		collateralCustody: getAddress('0x0000000000000000000000000000000000000068'),
		chainId: 1,
		blockNumber: 10n,
		blockHash: zeroHash,
		timestamp: 1_000n,
		securityPool,
		owner,
		universeId: 0n,
		originUniverseId: 0n,
		underwriterLedger: capital,
		priceFeed: securityPool,
		commitmentIndex: index,
		repToken: token,
		acceptedPrice: 2n * unit,
		conservativePrice: 2n * unit,
		reservePrice: (10n * unit + 2n) / 3n,
		reserveBackingRawCollateral: 18n * unit,
		reserveActiveRawCollateral: 18n * unit,
		liquidationPrice: 2n * unit,
		ownerConservativePrice: 2n * unit,
		oracleExposureLimitRawCollateral: 100n * unit,
		securityMultiplierBps: 10_500n,
		priceValidUntil: 2_000n,
		priceValid: true,
		demandRawCollateral: 10n * unit,
		totalPledgedAttoRep: 100n * unit,
		totalCommitmentRawCollateral: 20n * unit,
		healthyCommitmentRawCollateral: 20n * unit,
		availableMintCapacityRawCollateral: 10n * unit,
		totalFreeAttoRep: 100n * unit,
		currentBatch: 1n,
		nextBatch: 2n,
		forkTime: 0n,
		forkChoiceDeadline: 0n,
		forkRecapitalizationDeadline: 0n,
		frozen: false,
		importing: false,
		forkChoiceExported: false,
		unclaimedRepairAuctionBids: 0n,
		ownerAccount: { freeAttoRep: 0n, feesRawCollateral: unit, targetHealthFactorBps: 12_000n, positionId: 1n },
		positions: [{ id: 1n, owner, batch: 0n, rep: 30n * unit, commitment: 10n * unit, maxHealthyPrice: (28n * unit) / 10n, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }],
		ownerPrincipalAttoRep: 30n * unit,
		ownerCommitmentRawCollateral: 10n * unit,
		withdrawableAttoRep: (48n * unit) / 10n,
		accruedFeesRawCollateral: unit,
		economics: {
			annualFeeBps: 1000n,
			minimumPurchaseFeeRawCollateral: 10n ** 15n,
			minimumCommitmentRawCollateral: unit,
			minimumOutcomeRate: 10n ** 16n,
			purchaseFeePeriod: 7n * 86_400n,
			resolutionFeePeriod: 7n * 86_400n,
		},
		questionAdmissionPolicy: token,
		admission: { address: token, mode: 'horizon' },
		questions: [1n, 2n],
		questionCount: 2n,
		questionStart: 0n,
		walletAttoRep: 100n * unit,
		allowanceAttoRep: 0n,
		walletAttoEth: 100n * unit,
		forkController: index,
		...overrides,
	}
}
export type CentralSecurityPoolMode = 'active' | 'stale' | 'runoff' | 'sealed' | 'disabled' | 'frozen'
// Central security pool, question and collateral state reads for an underwriter ledger bound to `securityPool` at universe 42, question 7.
export function centralSecurityPoolRead(name: string, mode: CentralSecurityPoolMode) {
	switch (name) {
		case 'refreshSecurityPoolFees':
			return undefined
		case 'priceValidUntil':
			return mode === 'stale' ? 4999n : 6000n
		case 'getCurrentBlockTimestamp':
			return 5_000n
		case 'securityPool':
			return securityPool
		case 'underwriterLedger':
			return capital
		case 'universeId':
			return 42n
		case 'totals':
			return [300n, 200n, 120n]
		case 'questionId':
			return 7n
		case 'isPriceValid':
			return mode !== 'stale'
		case 'claimLedger':
			return token
		case 'collateralStateIds':
			return 1n
		case 'feeTimestamp':
			return 1000n
		case 'question':
			return [{ wholeUnits: 60n, outcomeSupplyAttoShares: 100n, finalAfter: 0n, resolutionFeeCharged: false, scaledFeeCashPerSecond: 2_000_000_000n, feeStart: 1000n, feeEnd: 2000n, feePrincipalCash: 100n }, mode === 'frozen' ? 1n : 0n]
		case 'isCashFunded':
			return mode !== 'runoff'
		case 'collateralStates':
			return [mode === 'runoff' ? 50n : 100n, 100_000_000_000n, 0n, 1n, 0n, 0n, 123n, mode === 'sealed', 1n, 1n, mode !== 'disabled', 0n, 877n, 40n]
		case 'collateralCustody':
			return token
		case 'additionalMintCapacityRawCollateral':
		case 'availableMintCapacity':
			return mode === 'stale' ? 0n : 20n
		case 'snapshotQuestion':
			return { outcomeSupplyAttoShares: 100n, questionCash: 60n, poolTime: 123n }
		default:
			throw new Error(`Unexpected ${name}`)
	}
}
