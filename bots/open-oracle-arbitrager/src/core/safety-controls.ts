import { MAX_PRIORITY_FEE_PER_GAS, paddedTransactionGas } from '@zoltar/bot-shared/execution/transaction-submission'
import { parseDecimalAmount } from '@zoltar/bot-shared/infrastructure/json-validation'

const parseDecimalWeth = (value: string) => parseDecimalAmount(value, 'WETH amount')

export type RiskLimits = {
	lifecycleGasReserveAttoWeth: bigint
	maxConcurrentPositions: number
	maxDailyGasSpendAttoWeth: bigint
	maxPositionNotionalAttoWeth: bigint
	maxTotalLockedAttoWeth: bigint
}

export function positionConsumesRisk(status: string) {
	return status !== 'closed' && status !== 'expired-not-included'
}

export function adjustedNetProfitWeth(parameters: { entryGasCostAttoWeth: bigint; hedgeSlippageReserveAttoWeth: bigint; lifecycleGasReserveAttoWeth: bigint; profitBeforeGasAttoWeth: bigint }) {
	return parameters.profitBeforeGasAttoWeth - parameters.entryGasCostAttoWeth - parameters.hedgeSlippageReserveAttoWeth - parameters.lifecycleGasReserveAttoWeth
}

/**
 * Gas price used to plan entry and lifecycle costs. Doubling the base fee covers the one-block ceiling the dispute is signed
 * with (base fee plus one 12.5% increase plus the shared priority fee) and leaves headroom for lifecycle transactions signed
 * later at a then-current base fee. No operator cap applies: the settlement fee cap bounds only settlement submissions.
 */
export function plannedGasPriceAttoEth(baseFeePerGas: bigint) {
	return baseFeePerGas * 2n + MAX_PRIORITY_FEE_PER_GAS
}

export const SETTLEMENT_AND_WITHDRAWAL_GAS = 900_000n

/** EIP-7825 rejects any transaction whose gas limit is above this. */
const MAX_TRANSACTION_GAS = 16_777_216n

/** The bot settles every callback whose padded settle-and-withdraw transaction fits one transaction. The largest is
 * 13,072,680 gas, above the 10,000,000 a shared feed allows with an attached takeover. Leave anything larger to an
 * independent settler and reserve the full signed gas limit for a withdrawal without a reward. */
export function requiresIndependentSettlement(callbackGasLimit: bigint) {
	return paddedTransactionGas(SETTLEMENT_AND_WITHDRAWAL_GAS + callbackGasLimit) > MAX_TRANSACTION_GAS
}

export function independentSettlementMismatch(callbackGasLimit: bigint, consent: boolean | undefined) {
	if (requiresIndependentSettlement(callbackGasLimit) && consent !== true) return 'This report requires another settler. Arrange settlement before enabling runtime.allowIndependentSettlement.'
	return undefined
}

export function projectedLifecycleGasReserveAttoWeth(parameters: { callbackGasLimit: bigint; configuredReserveAttoWeth: bigint; gasPrice: bigint; submissionMode: 'private' | 'public' }) {
	return lifecycleProfitReserveAttoWeth(parameters.callbackGasLimit, parameters.gasPrice, 0n, parameters.configuredReserveAttoWeth)
}

/** Only our own atomic settlement consumes callback gas and collects the reward. A third-party
 * settlement or counter-dispute still leaves withdrawal costs. Always budget gross gas separately. */
export function lifecycleProfitReserveAttoWeth(callbackGasLimit: bigint, gasPrice: bigint, reward: bigint, configuredFloor: bigint) {
	const external = requiresIndependentSettlement(callbackGasLimit)
	const callbackCost = external ? 0n : callbackGasLimit * gasPrice
	const uncovered = callbackCost > reward ? callbackCost - reward : 0n
	const withdrawalGas = external ? paddedTransactionGas(SETTLEMENT_AND_WITHDRAWAL_GAS) : SETTLEMENT_AND_WITHDRAWAL_GAS
	const reserve = withdrawalGas * gasPrice + uncovered
	return reserve > configuredFloor ? reserve : configuredFloor
}

function riskLimitMismatch(
	exposure: {
		capitalAtRiskAttoWeth: bigint
		concurrentPositions: number
		dailyGasSpentAttoWeth: bigint
		projectedLockedAttoWeth: bigint
	},
	limits: RiskLimits,
) {
	if (exposure.concurrentPositions >= limits.maxConcurrentPositions) return 'Maximum concurrent position limit reached'
	if (exposure.capitalAtRiskAttoWeth > limits.maxPositionNotionalAttoWeth) return 'Maximum position notional exceeded'
	if (exposure.projectedLockedAttoWeth > limits.maxTotalLockedAttoWeth) return 'Maximum total locked capital exceeded'
	if (exposure.dailyGasSpentAttoWeth > limits.maxDailyGasSpendAttoWeth) return 'Maximum UTC-day gas spend budget exceeded'
	return undefined
}

type RecordedRiskPosition = {
	actualEntryGasCostEth: string
	capitalAtRiskWeth: string
	gasExpenditures: readonly {
		costEth: string
		includedAt: string
	}[]
	lifecycleGasCostEth: string
	lifecycleUpdatedAt: string | undefined
	openedAt: string
	status: string
}

export function utcDayGasSpentWeth(positions: readonly Pick<RecordedRiskPosition, 'gasExpenditures'>[], now = new Date()) {
	const day = now.toISOString().slice(0, 10)
	return positions.reduce((total, position) => total + position.gasExpenditures.reduce((positionTotal, expenditure) => positionTotal + (expenditure.includedAt.slice(0, 10) === day ? parseDecimalWeth(expenditure.costEth) : 0n), 0n), 0n)
}

export function positionRiskLimitMismatch(
	parameters: {
		archivedDailyGasSpentAttoWeth?: bigint
		capitalAtRiskAttoWeth: bigint
		positions: readonly RecordedRiskPosition[]
		projectedGasCostAttoWeth: bigint
	},
	limits: RiskLimits,
	now = new Date(),
) {
	const openPositions = parameters.positions.filter(position => positionConsumesRisk(position.status))
	const lockedAttoWeth = openPositions.reduce((total, position) => total + parseDecimalWeth(position.capitalAtRiskWeth), 0n)
	const dailyGasSpentAttoWeth = utcDayGasSpentWeth(parameters.positions, now) + (parameters.archivedDailyGasSpentAttoWeth ?? 0n)
	return riskLimitMismatch(
		{
			capitalAtRiskAttoWeth: parameters.capitalAtRiskAttoWeth,
			concurrentPositions: openPositions.length,
			dailyGasSpentAttoWeth: dailyGasSpentAttoWeth + parameters.projectedGasCostAttoWeth,
			projectedLockedAttoWeth: lockedAttoWeth + parameters.capitalAtRiskAttoWeth,
		},
		limits,
	)
}
