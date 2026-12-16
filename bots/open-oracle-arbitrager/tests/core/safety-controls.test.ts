import { describe, expect, test } from 'bun:test'
import { adjustedNetProfitWeth, independentSettlementMismatch, lifecycleProfitReserveAttoWeth, plannedGasPriceAttoEth, positionConsumesRisk, positionRiskLimitMismatch, projectedLifecycleGasReserveAttoWeth, requiresIndependentSettlement, SETTLEMENT_AND_WITHDRAWAL_GAS, type RiskLimits } from '#core/safety-controls'
import { MAX_PRIORITY_FEE_PER_GAS, maximumFeePerGas, paddedTransactionGas } from '@zoltar/bot-shared/execution/transaction-submission'

const DEFAULT_RISK_LIMITS: RiskLimits = {
	lifecycleGasReserveAttoWeth: 10n ** 16n,
	maxConcurrentPositions: 1,
	maxDailyGasSpendAttoWeth: 5n * 10n ** 16n,
	maxPositionNotionalAttoWeth: 5n * 10n ** 18n,
	maxTotalLockedAttoWeth: 10n * 10n ** 18n,
}

describe('execution risk controls', () => {
	test('does not reserve capital for a finalized non-included attempt', () => {
		expect(positionConsumesRisk('pending-entry')).toBe(true)
		expect(positionConsumesRisk('expired-not-included')).toBe(false)
		expect(positionConsumesRisk('closed')).toBe(false)
	})

	test('reserves lifecycle and slippage costs before calling an opportunity profitable', () => {
		expect(
			adjustedNetProfitWeth({
				entryGasCostAttoWeth: 1n,
				hedgeSlippageReserveAttoWeth: 2n,
				lifecycleGasReserveAttoWeth: 3n,
				profitBeforeGasAttoWeth: 10n,
			}),
		).toBe(4n)
		const profitBeforeGasAttoWeth = 20n
		const simulatedEntryGasCostWeth = 9n
		expect(profitBeforeGasAttoWeth - simulatedEntryGasCostWeth).toBeGreaterThanOrEqual(10n)
		expect(
			adjustedNetProfitWeth({
				entryGasCostAttoWeth: simulatedEntryGasCostWeth,
				hedgeSlippageReserveAttoWeth: 2n,
				lifecycleGasReserveAttoWeth: 3n,
				profitBeforeGasAttoWeth,
			}),
		).toBeLessThan(10n)
	})

	test('projects the atomic public and private lifecycle transaction', () => {
		const parameters = {
			callbackGasLimit: 4_000_000n,
			configuredReserveAttoWeth: 1n,
			gasPrice: 2n,
		}
		const publicReserve = projectedLifecycleGasReserveAttoWeth({ ...parameters, submissionMode: 'public' })
		const privateReserve = projectedLifecycleGasReserveAttoWeth({ ...parameters, submissionMode: 'private' })
		expect(publicReserve).toBe(9_800_000n)
		expect(privateReserve).toBe(9_800_000n)
		expect(projectedLifecycleGasReserveAttoWeth({ ...parameters, configuredReserveAttoWeth: 9_800_001n, submissionMode: 'private' })).toBe(9_800_001n)
		expect(adjustedNetProfitWeth({ entryGasCostAttoWeth: 0n, hedgeSlippageReserveAttoWeth: 0n, lifecycleGasReserveAttoWeth: privateReserve, profitBeforeGasAttoWeth: privateReserve })).toBe(0n)
		expect(adjustedNetProfitWeth({ entryGasCostAttoWeth: 0n, hedgeSlippageReserveAttoWeth: 0n, lifecycleGasReserveAttoWeth: privateReserve, profitBeforeGasAttoWeth: privateReserve - 1n })).toBe(-1n)

		const noPositions: never[] = []
		const dailyLimit = { ...DEFAULT_RISK_LIMITS, maxConcurrentPositions: 2, maxDailyGasSpendAttoWeth: privateReserve }
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 0n, positions: noPositions, projectedGasCostAttoWeth: privateReserve }, dailyLimit)).toBeUndefined()
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 0n, positions: noPositions, projectedGasCostAttoWeth: privateReserve + 1n }, dailyLimit)).toContain('UTC-day gas spend')
	})

	test('rechecks refreshed capital and relay-simulated gas against every security pool cap', () => {
		const positions = [
			{
				actualEntryGasCostEth: '0.01',
				capitalAtRiskWeth: '2',
				gasExpenditures: [
					{ costEth: '0.01', includedAt: '2026-07-24T00:00:00.000Z', transactionHash: `0x${'11'.repeat(32)}` },
					{ costEth: '0.005', includedAt: '2026-07-24T01:00:00.000Z', transactionHash: `0x${'22'.repeat(32)}` },
				],
				lifecycleGasCostEth: '0.005',
				lifecycleUpdatedAt: '2026-07-24T01:00:00.000Z',
				openedAt: '2026-07-24T00:00:00.000Z',
				status: 'open',
			},
		]
		const now = new Date('2026-07-24T12:00:00.000Z')
		const limits = {
			...DEFAULT_RISK_LIMITS,
			maxConcurrentPositions: 2,
			maxDailyGasSpendAttoWeth: 20n * 10n ** 15n,
			maxPositionNotionalAttoWeth: 3n * 10n ** 18n,
			maxTotalLockedAttoWeth: 5n * 10n ** 18n,
		}
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 3n * 10n ** 18n, positions, projectedGasCostAttoWeth: 5n * 10n ** 15n }, limits, now)).toBeUndefined()
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 3n * 10n ** 18n + 1n, positions, projectedGasCostAttoWeth: 5n * 10n ** 15n }, limits, now)).toContain('position notional')
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 3n * 10n ** 18n + 1n, positions: [], projectedGasCostAttoWeth: 0n }, { ...limits, maxPositionNotionalAttoWeth: 10n * 10n ** 18n, maxTotalLockedAttoWeth: 3n * 10n ** 18n }, now)).toContain('locked capital')
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 1n, positions, projectedGasCostAttoWeth: 5n * 10n ** 15n + 1n }, limits, now)).toContain('UTC-day gas spend')
		const open = positions[0]
		if (open === undefined) throw new Error('Expected an open position fixture')
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 1n, positions: [open, { ...open, gasExpenditures: [], status: 'closed' }], projectedGasCostAttoWeth: 0n }, limits, now)).toBeUndefined()
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 1n, positions, projectedGasCostAttoWeth: 0n }, { ...limits, maxConcurrentPositions: 1 }, now)).toContain('concurrent')
	})

	test('charges gas to canonical UTC days of receipt blocks instead of local staging or recovery time', () => {
		const positions = [
			{
				actualEntryGasCostEth: '0.01',
				capitalAtRiskWeth: '0',
				gasExpenditures: [
					{ costEth: '0.01', includedAt: '2026-07-25T00:00:01.000Z', transactionHash: `0x${'11'.repeat(32)}` },
					{ costEth: '0.005', includedAt: '2026-07-25T23:59:59.000Z', transactionHash: `0x${'22'.repeat(32)}` },
				],
				lifecycleGasCostEth: '0.005',
				lifecycleUpdatedAt: '2026-07-26T12:00:00.000Z',
				openedAt: '2026-07-24T23:59:59.000Z',
				status: 'closed',
			},
		]
		const limits = { ...DEFAULT_RISK_LIMITS, maxConcurrentPositions: 2, maxDailyGasSpendAttoWeth: 20n * 10n ** 15n }
		const receiptDay = new Date('2026-07-25T12:00:00.000Z')
		const recoveryDay = new Date('2026-07-26T12:00:00.000Z')
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 0n, positions, projectedGasCostAttoWeth: 5n * 10n ** 15n }, limits, receiptDay)).toBeUndefined()
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 0n, positions, projectedGasCostAttoWeth: 5n * 10n ** 15n + 1n }, limits, receiptDay)).toContain('UTC-day gas spend')
		expect(positionRiskLimitMismatch({ capitalAtRiskAttoWeth: 0n, positions, projectedGasCostAttoWeth: 20n * 10n ** 15n }, limits, recoveryDay)).toBeUndefined()
		expect(positionRiskLimitMismatch({ archivedDailyGasSpentAttoWeth: 1n, capitalAtRiskAttoWeth: 0n, positions: [], projectedGasCostAttoWeth: 20n * 10n ** 15n }, limits, recoveryDay)).toContain('UTC-day gas spend')
	})

	test('plans gas at twice the base fee plus the shared priority fee, covering the signed one-block dispute ceiling', () => {
		for (const baseFeePerGas of [1n, 7n, 10n ** 9n, 37n * 10n ** 9n]) {
			expect(plannedGasPriceAttoEth(baseFeePerGas)).toBe(baseFeePerGas * 2n + MAX_PRIORITY_FEE_PER_GAS)
			expect(plannedGasPriceAttoEth(baseFeePerGas)).toBeGreaterThanOrEqual(maximumFeePerGas(baseFeePerGas, 1n))
		}
	})
})

test('callback rewards cover at most the callback and never reduce the withdrawal or configured reserve', () => {
	expect(lifecycleProfitReserveAttoWeth(4_000_000n, 2n, 0n, 1n)).toBe(9_800_000n)
	expect(lifecycleProfitReserveAttoWeth(4_000_000n, 2n, 3_000_000n, 1n)).toBe(6_800_000n)
	expect(lifecycleProfitReserveAttoWeth(4_000_000n, 2n, 10_000_000n, 1n)).toBe(1_800_000n)
	expect(lifecycleProfitReserveAttoWeth(4_000_000n, 2n, 10_000_000n, 2_000_000n)).toBe(2_000_000n)
})

test('#2035: the bot settles every callback that fits one transaction and budgets all of it', () => {
	// 900,000 gas for the withdrawal plus the callback, padded, reaches the 16,777,216 transaction cap here.
	const largest = 13_072_680n
	expect(paddedTransactionGas(SETTLEMENT_AND_WITHDRAWAL_GAS + largest)).toBeLessThanOrEqual(2n ** 24n)
	expect(paddedTransactionGas(SETTLEMENT_AND_WITHDRAWAL_GAS + largest + 1n)).toBeGreaterThan(2n ** 24n)
	for (const callbackGasLimit of [0n, 4_000_000n, 4_000_001n, 4_600_000n, 10_000_000n, largest]) {
		expect(requiresIndependentSettlement(callbackGasLimit)).toBeFalse()
		expect(independentSettlementMismatch(callbackGasLimit, false)).toBeUndefined()
		expect(projectedLifecycleGasReserveAttoWeth({ callbackGasLimit, configuredReserveAttoWeth: 0n, gasPrice: 3n, submissionMode: 'public' })).toBe((900_000n + callbackGasLimit) * 3n)
	}
	expect(requiresIndependentSettlement(largest + 1n)).toBeTrue()
	for (const consent of [undefined, false]) expect(independentSettlementMismatch(largest + 1n, consent)).toContain('allowIndependentSettlement')
	expect(independentSettlementMismatch(largest + 1n, true)).toBeUndefined()
})

test('#1915: callbacks that need another settler reserve a padded withdrawal without relying on the settler reward or increasing the daily limit', () => {
	const gasPrice = plannedGasPriceAttoEth(2n * 10n ** 9n)
	const configuredReserveAttoWeth = DEFAULT_RISK_LIMITS.lifecycleGasReserveAttoWeth
	for (const callbackGasLimit of [13_072_681n, 20_000_000n]) {
		for (const submissionMode of ['public', 'private'] as const) {
			const parameters = { callbackGasLimit, configuredReserveAttoWeth, gasPrice, submissionMode }
			const reserve = projectedLifecycleGasReserveAttoWeth(parameters)
			expect(reserve).toBe(configuredReserveAttoWeth)
			expect(projectedLifecycleGasReserveAttoWeth({ ...parameters, configuredReserveAttoWeth: 0n })).toBe(1_090_000n * gasPrice)
			for (const reward of [0n, 10n ** 18n]) expect(lifecycleProfitReserveAttoWeth(callbackGasLimit, gasPrice, reward, 0n)).toBe(1_090_000n * gasPrice)
			const exposure = { capitalAtRiskAttoWeth: 10n ** 18n, positions: [], projectedGasCostAttoWeth: 1_200_000n * gasPrice + reserve }
			expect(positionRiskLimitMismatch(exposure, DEFAULT_RISK_LIMITS)).toBeUndefined()
			expect(positionRiskLimitMismatch({ ...exposure, archivedDailyGasSpentAttoWeth: DEFAULT_RISK_LIMITS.maxDailyGasSpendAttoWeth - exposure.projectedGasCostAttoWeth + 1n }, DEFAULT_RISK_LIMITS)).toContain('UTC-day gas spend')
		}
	}
})
