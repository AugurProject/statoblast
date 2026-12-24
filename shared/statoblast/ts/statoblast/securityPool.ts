export { loadSecurityPoolStress, securityPoolPreventiveOpportunity, type SecurityPoolStress } from './securityPoolStress.js'
import { MAX_ORACLE_INITIAL_REPORT_PRIORITY_FEE_ATTO_ETH_PER_GAS, ORACLE_ESCALATION_HALT_MULTIPLIER_BPS } from '../initialReport/oracleInitialReport.js'
export {
	securityPoolReporterFeeBps,
	securityPoolSettlementBountyRampSeconds,
	securityPoolSettlementPaymentAttoEth,
	securityPoolReporterBudgetAttoRep,
	type SecurityPoolReporterBudget,
	securityPoolTakeoverSource,
	securityPoolTakeoverFill,
	securityPoolFillRestoresSource,
	securityPoolRestorativeFill,
} from './securityPoolTakeover.js'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { type Address, type Hex, encodeAbiParameters, encodeFunctionData, formatUnits, isAddress, isHex, getAddress, parseAbi, parseAbiItem, parseAbiParameters, toEventSelector, zeroAddress } from '@zoltar/core-shared/evm/ethereum'

export type SecurityPoolOriginConfig = {
	collateralToken: Address
	minimumReportCollateral: bigint
	universeId: bigint
	securityMultiplierBps: bigint
	reportPriorityFeeAttoEthPerGas: bigint
}
export type SecurityPoolEconomicsConfig = {
	annualFeeBps: bigint
	minimumPurchaseFeeRawCollateral: bigint
	minimumCommitmentRawCollateral: bigint
	minimumOutcomeRate: bigint
	purchaseFeePeriod: bigint
	resolutionFeePeriod: bigint
}

function uint(value: bigint, bits: number, label: string) {
	if (value < 0n || value >= 1n << BigInt(bits)) throw new Error(`${label} is out of range.`)
}
function address(value: Address, label: string) {
	if (!isAddress(value) || value.toLowerCase() === zeroAddress) throw new Error(`${label} must be a nonzero address.`)
}

export const minimumSecurityMultiplierBps = 10_500n
const maximumFeeBps = 10_000n
const minimumOutcomeRate = 10n ** 15n
const outcomeRateScale = 10n ** 18n
const secondsPerDay = 86_400n
const minimumPurchaseFeePeriodDays = 1n
const minimumResolutionFeePeriodDays = 3n
const maximumFeePeriodDays = 30n
/** Fee streams end on whole days, so rounding can remove up to one day of a question's fee budget. */
const feeEndGranularityDays = 1n

export function validateSecurityPoolEconomics(config: SecurityPoolEconomicsConfig) {
	uint(config.annualFeeBps, 256, 'Annual fee')
	uint(config.minimumPurchaseFeeRawCollateral, 256, 'Minimum purchase fee')
	uint(config.minimumCommitmentRawCollateral, 256, 'Minimum commitment')
	uint(config.minimumOutcomeRate, 256, 'Minimum outcome exchange rate')
	uint(config.purchaseFeePeriod, 48, 'Purchase fee period')
	uint(config.resolutionFeePeriod, 48, 'Resolution fee period')
	if (config.minimumPurchaseFeeRawCollateral >= 1n << 128n) throw new Error('Minimum purchase fee exceeds fee stream capacity.')
	if (config.annualFeeBps > maximumFeeBps) throw new Error(`Annual fee cannot exceed ${formatUnits(maximumFeeBps, 2)}%.`)
	if (config.minimumCommitmentRawCollateral === 0n) throw new Error('Minimum commitment must be positive.')
	if (config.purchaseFeePeriod < minimumPurchaseFeePeriodDays * secondsPerDay || config.purchaseFeePeriod > maximumFeePeriodDays * secondsPerDay) throw new Error(`Purchase fee period must be between ${minimumPurchaseFeePeriodDays} and ${maximumFeePeriodDays} days.`)
	if (config.resolutionFeePeriod < minimumResolutionFeePeriodDays * secondsPerDay || config.resolutionFeePeriod > maximumFeePeriodDays * secondsPerDay) throw new Error(`Resolution fee period must be between ${minimumResolutionFeePeriodDays} and ${maximumFeePeriodDays} days.`)
	if (config.minimumOutcomeRate < minimumOutcomeRate || config.minimumOutcomeRate > outcomeRateScale) throw new Error(`Minimum outcome exchange rate must be between ${formatUnits(minimumOutcomeRate, 18)} and 1.`)
	const feeSeconds = config.resolutionFeePeriod + feeEndGranularityDays * secondsPerDay
	const requiredFeeBudget = ceilDiv(outcomeRateScale * config.annualFeeBps * feeSeconds, maximumFeeBps * 365n * secondsPerDay)
	if (config.annualFeeBps > 0n && requiredFeeBudget >= outcomeRateScale - config.minimumOutcomeRate) throw new Error('New questions need room for the resolution fee and some holding fees. Lower the minimum collateral reserved per share, the annual fee or the resolution fee period.')
}

const securityPoolFactoryAbi = parseAbi(['function deploySecurityPool(bytes configuration) returns (address securityPool)'])
// These static named groups retain the original twelve-word configuration encoding.
const securityPoolConfigurationParameters = parseAbiParameters(
	'(address collateralToken,uint256 minimumReportCollateral,uint256 universeId,uint256 securityMultiplierBps,uint256 reportPriorityFeeAttoEthPerGas) origin,address questionAdmissionPolicy,(uint256 annualFeeBps,uint256 minimumPurchaseFeeRawCollateral,uint256 minimumCommitmentRawCollateral,uint256 minimumOutcomeRate,uint48 purchaseFeePeriod,uint48 resolutionFeePeriod) economics',
)

/** Every security pool is a clone that binds one word per configuration member. */
export const SECURITY_POOL_BINDING_WORDS = securityPoolConfigurationParameters.reduce((words, parameter) => words + (parameter.components?.length ?? 1), 0)

/** The configuration a security pool clone binds, read from its runtime code. Rejects code with another layout. */
export function securityPoolCloneConfiguration(code: Hex | undefined): Hex {
	if (code === undefined || code.length !== 92 + SECURITY_POOL_BINDING_WORDS * 64) throw new Error('Could not verify the code or linked addresses for the security pool.')
	return `0x${code.slice(92)}`
}

/**
 * The canonical factory deploys and sets up every security pool in one transaction as a clone of its pinned
 * implementation, so the creator supplies only the configuration the clone binds.
 */
export function buildSecurityPoolDeploymentRequest(parameters: { owner: Address; factory: Address; origin: SecurityPoolOriginConfig; questionAdmissionPolicy: Address; economics: SecurityPoolEconomicsConfig }) {
	address(parameters.origin.collateralToken, 'Collateral token')
	uint(parameters.origin.minimumReportCollateral, 128, 'Report collateral floor')
	if ((parameters.origin.minimumReportCollateral * ORACLE_ESCALATION_HALT_MULTIPLIER_BPS) / 10_000n >= 1n << 128n) throw new Error('Report collateral floor exceeds oracle halt limit.')
	if (parameters.economics.minimumCommitmentRawCollateral > 100n * ((1n << 128n) - 1n - parameters.origin.minimumReportCollateral)) throw new Error('Minimum commitment exceeds report exposure capacity.')
	let divisor = parameters.origin.securityMultiplierBps
	let remainder = 10_000n
	while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder]
	const maximumRep = 11_000_000n * 10n ** 18n
	if (parameters.origin.securityMultiplierBps > maximumRep * 10_000n || parameters.origin.securityMultiplierBps / divisor > maximumRep) throw new Error('Security multiplier exceeds the supported REP supply limits.')
	if (parameters.origin.minimumReportCollateral === 0n) throw new Error('Report collateral floor must be positive.')
	address(parameters.owner, 'Owner')
	address(parameters.factory, 'Security pool deployment contract')
	uint(parameters.origin.universeId, 256, 'Origin universe')
	uint(parameters.origin.securityMultiplierBps, 256, 'Security multiplier')
	uint(parameters.origin.reportPriorityFeeAttoEthPerGas, 256, 'Report priority fee')
	if (parameters.origin.securityMultiplierBps < minimumSecurityMultiplierBps) throw new Error(`Security multiplier must be at least ${formatUnits(minimumSecurityMultiplierBps, 2)}%.`)
	if (parameters.origin.reportPriorityFeeAttoEthPerGas > MAX_ORACLE_INITIAL_REPORT_PRIORITY_FEE_ATTO_ETH_PER_GAS) throw new Error('Initial report priority fee exceeds OpenOracle limits.')
	if (parameters.origin.reportPriorityFeeAttoEthPerGas === 0n) throw new Error('Report priority fee must be positive.')
	address(parameters.questionAdmissionPolicy, 'Question rules')
	validateSecurityPoolEconomics(parameters.economics)
	const { origin, economics } = parameters
	const configuration = encodeAbiParameters(securityPoolConfigurationParameters, [origin, parameters.questionAdmissionPolicy, economics])
	return { account: parameters.owner, to: parameters.factory, value: 0n, data: encodeFunctionData({ abi: securityPoolFactoryAbi, functionName: 'deploySecurityPool', args: [configuration] }) }
}

const securityPoolDeployedTopic = toEventSelector(parseAbiItem('event SecurityPoolDeployed(address indexed securityPool, address indexed creator)'))

export class MissingSecurityPoolDeploymentEventError extends Error {
	constructor() {
		super('Security pool deployment event is missing.')
	}
}

/** The security pool a factory deployment transaction created, read from that factory's own event. */
export function securityPoolAddressFromDeploymentLogs(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], factory: Address): Address {
	for (const log of logs) {
		const securityPoolTopic = log.topics[1]
		if (log.address.toLowerCase() !== factory.toLowerCase() || log.topics[0] !== securityPoolDeployedTopic || securityPoolTopic === undefined) continue
		return getAddress(`0x${securityPoolTopic.slice(26)}`)
	}
	throw new MissingSecurityPoolDeploymentEventError()
}

/** @public Unsigned transaction export for external smart-account execution flows. */
export function exportSecurityPoolTransaction(parameters: { chainId: number; request: { account: Address; to: Address; data: Hex; value: bigint } }) {
	if (!Number.isSafeInteger(parameters.chainId) || parameters.chainId <= 0) throw new Error('Choose a valid chain ID.')
	address(parameters.request.account, 'Owner')
	address(parameters.request.to, 'Transaction target')
	uint(parameters.request.value, 256, 'Transaction value')
	if (!isHex(parameters.request.data, { strict: true }) || parameters.request.data.length % 2 !== 0) throw new Error('Call data must contain whole hexadecimal bytes.')
	return { chainId: parameters.chainId, from: parameters.request.account, to: parameters.request.to, data: parameters.request.data, value: parameters.request.value.toString() }
}

export type { SecurityPoolReadClient } from './securityPoolRead.js'
export {
	buildSecurityPoolCapitalDepositRequest,
	buildSecurityPoolCapitalWithdrawPrincipalRequest,
	buildSecurityPoolCapitalSetHealthRequest,
	buildSecurityPoolCapitalDepositAndSetHealthRequest,
	buildSecurityPoolCapitalSetCommitmentRequest,
	buildSecurityPoolCapitalTryExecuteReductionRequest,
	buildSecurityPoolCapitalClaimEarningsRequest,
	loadSecurityPoolCapitalSnapshot,
	loadSecurityPoolUnclaimedRepairAuctionBids,
	securityPoolBackingOpportunity,
	minimumSecurityPoolHealthFactorBps,
	securityPoolSafetyBufferBps,
	loadSecurityPoolClaimableEarnings,
	type SecurityPoolCapitalSnapshot,
} from './securityPoolCapital.js'
/** @public Explicitly bounded commitment takeovers for external keeper implementations. */
export { buildSecurityPoolCapitalTakeOverBatchRequest, buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest, buildSecurityPoolCapitalTakeOverWithBoundsRequest } from './securityPoolCapital.js'
export { buildSecurityPoolCapitalSettleFreeCutRequest } from './securityPoolCapital.js'
export { buildSecurityPoolMintRequest, loadSecurityPoolMintQuote } from './securityPoolMint.js'
/** @public External clients can register an admitted question independently of purchasing shares. */
export { buildSecurityPoolAddQuestionRequest } from './securityPoolMint.js'
export {
	buildSecurityPoolForkChoiceRequest,
	buildSecurityPoolForkPreparationRequest,
	buildSecurityPoolForkStartRequest,
	buildSecurityPoolForkFinalizeRequest,
	decodeForkPhase,
	loadSecurityPoolForkSnapshot,
	type SecurityPoolForkSnapshot,
} from './securityPoolFork.js'
/** @public Schemas for external clients that attach owner operations to price reports. */
export type { SecurityPoolReportOperation, SecurityPoolReportOperations } from './securityPoolPrice.js'
export {
	SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS,
	SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS,
	buildSecurityPoolPriceTakeoverRequest,
	securityPoolReportCanSettleFirst,
	securityPoolReportedPosition,
	securityPoolReportedPrices,
	securityPoolTakeoverRewardFloor,
	securityPoolReportedRewardFloor,
} from './securityPoolReportedTakeover.js'
export {
	SECURITY_POOL_REPORT_INCLUSION_SECONDS,
	loadSecurityPoolPriceSnapshot,
	quoteSecurityPoolPriceFunding,
	buildSecurityPoolPricePreparationRequest,
	/** @internal Production callers attach takeovers. Tests also send other operation batches. */
	buildSecurityPoolPriceOperationsRequest,
	buildSecurityPoolPriceRequest,
	buildSecurityPoolPriceApprovalRequest,
	buildSecurityPoolPriceWrapRequest,
	type SecurityPoolPriceSnapshot,
} from './securityPoolPrice.js'
export {
	loadSecurityPoolAuctionSnapshot,
	securityPoolAuctionOpeningReason,
	quoteSecurityPoolAuctionBid,
	securityPoolAuctionCurrentBackingPerLot,
	buildSecurityPoolAuctionOpenRequest,
	buildSecurityPoolAuctionBidRequest,
	buildSecurityPoolAuctionMaterializeRequest,
	buildSecurityPoolAuctionClaimAllRequest,
	MAX_REPAIR_AUCTION_CLAIM_BATCH,
	securityPoolAuctionClaimBatch,
	securityPoolAuctionClaimReason,
	loadSecurityPoolAuctionClaimableBidIds,
	quoteSecurityPoolAuctionRefund,
	buildSecurityPoolAuctionRefundRequest,
	type SecurityPoolAuctionBid,
} from './securityPoolRepairAuction.js'
export { addressCloneBindings, boundCloneImplementation, boundCloneInitCode, boundCloneRuntimeCode, capitalCloneBindings, feeStreamsCloneBindings, repairAuctionCloneBindings, verifyBoundCloneCode, verifyBoundCloneOf } from './securityPoolBoundClone.js'
