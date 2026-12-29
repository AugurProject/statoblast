import { describe, expect, test } from 'bun:test'
import {
	computeEscalationAttritionCostAttoRep,
	minimumFirstReportAttoRep,
	computeEscalationCurveAttoRep,
	computeEscalationFinalityElapsed,
	ESCALATION_ACTIVATION_DELAY,
	ESCALATION_DURATION,
	getWinningEscalationDepositClaimAmount,
	hasReachedNonDecision,
	projectEscalationDeposit,
	projectEscalationEndTime,
} from './escalationMath'

describe('escalation math', () => {
	test('only the first report of a new game requires 1.3 times the start bond', () => {
		const opening = { startBondAttoRep: 11n * 10n ** 17n, nonDecisionThresholdAttoRep: 275000n * 10n ** 18n, balancesAttoRep: [0n, 0n, 0n], outcome: 'yes' } as const
		const minimum = 1430000000000000000n
		expect(minimumFirstReportAttoRep(opening.startBondAttoRep, opening.nonDecisionThresholdAttoRep)).toBe(minimum)
		expect(projectEscalationDeposit({ ...opening, amountAttoRep: minimum - 1n })).toBeUndefined()
		expect(projectEscalationDeposit({ ...opening, amountAttoRep: minimum })?.acceptedAmountAttoRep).toBe(minimum)
		expect(projectEscalationDeposit({ ...opening, forkContinuation: true, amountAttoRep: 1n })?.acceptedAmountAttoRep).toBe(1n)
		expect(minimumFirstReportAttoRep(11n, 100n)).toBe(15n)
		expect(minimumFirstReportAttoRep(5n, 5n)).toBe(5n)
		expect(minimumFirstReportAttoRep(5n, 1n)).toBeUndefined()
	})
	test('zero-log support interpolates down to whole attoREP and preserves the first nonzero log', () => {
		const bond = 999_999n * 10n ** 12n
		const gap = 2n * 10n ** 12n
		const quarter = ESCALATION_DURATION / 4n
		expect(computeEscalationAttritionCostAttoRep(bond, bond + gap - 1n, quarter)).toBe(bond + gap / 4n - 1n)
		expect(computeEscalationAttritionCostAttoRep(bond, bond + gap, quarter)).toBe(bond)
		expect(computeEscalationFinalityElapsed(bond, bond + 1n, bond)).toBe(ESCALATION_DURATION - 1n)
	})

	test('finality uses the strict forward crossing through quantized and linear curves', () => {
		const bond = 10n ** 18n
		for (const [start, threshold, binding] of [
			[1n, 8n, 1n],
			[1n, 8n, 2n],
			[bond, 1000n * bond, 7n * bond],
			[bond, bond + 10n ** 12n, bond],
			[bond, bond + 10n ** 12n, bond + 1n],
		] as const) {
			const elapsed = computeEscalationFinalityElapsed(start, threshold, binding)
			expect(computeEscalationAttritionCostAttoRep(start, threshold, elapsed)).toBeLessThanOrEqual(binding)
			expect(computeEscalationAttritionCostAttoRep(start, threshold, elapsed + 1n)).toBeGreaterThan(binding)
		}
		expect(computeEscalationFinalityElapsed(bond, 10n * bond, 0n)).toBe(0n)
		expect(computeEscalationFinalityElapsed(bond, 10n * bond, 10n * bond)).toBe(ESCALATION_DURATION)
	})
	test('claim intervals preserve total payout through reward rounding', () => {
		const base = { bindingCapitalAttoRep: 7n, winningOutcomeBalanceAttoRep: 11n }
		let total = 0n
		for (let end = 1n; end <= 11n; end++) total += getWinningEscalationDepositClaimAmount({ ...base, depositAmountAttoRep: 1n, cumulativeAmountAttoRep: end })
		expect(total).toBe(getWinningEscalationDepositClaimAmount({ ...base, depositAmountAttoRep: 11n, cumulativeAmountAttoRep: 11n }))
		expect(total).toBe(15n)
	})
	test('includes the final two seconds of power-of-two forward plateaus', () => {
		const bond = 10n ** 18n
		expect(computeEscalationFinalityElapsed(bond, 8n * bond, 2n * bond)).toBe(ESCALATION_DURATION / 3n + 2n)
		expect(computeEscalationFinalityElapsed(bond, 8n * bond, 4n * bond)).toBe((ESCALATION_DURATION * 2n) / 3n + 2n)
	})

	test('projects the last open second on a linear zero-log curve', () => {
		const bond = 10n ** 18n
		const threshold = bond + 10n ** 12n
		expect(computeEscalationAttritionCostAttoRep(bond, threshold, ESCALATION_DURATION / 2n)).toBe(bond + 5n * 10n ** 11n)
		expect(computeEscalationAttritionCostAttoRep(bond, threshold, ESCALATION_DURATION)).toBe(threshold)
		for (const [cost, expectedTime] of [
			[0n, 0n],
			[bond, 0n],
			[bond + 1n, 0n],
			[bond + 10n ** 11n, ESCALATION_DURATION / 10n],
			[threshold - 1n, ESCALATION_DURATION - 1n],
			[threshold, ESCALATION_DURATION],
			[threshold + 1n, ESCALATION_DURATION],
		] as const) {
			expect(computeEscalationFinalityElapsed(bond, threshold, cost)).toBe(expectedTime)
		}
	})

	test('shares the contract forward curve and deposit projection', () => {
		expect(computeEscalationCurveAttoRep(1n, 8n, 0n)).toBe(0n)
		expect(computeEscalationCurveAttoRep(1n, 8n, ESCALATION_DURATION / 3n)).toBe(2n)
		expect(computeEscalationAttritionCostAttoRep(1n, 8n, 0n)).toBe(1n)
		expect(computeEscalationAttritionCostAttoRep(1n, 8n, ESCALATION_DURATION / 3n)).toBe(2n)
		expect(computeEscalationAttritionCostAttoRep(1n, 8n, ESCALATION_DURATION)).toBe(8n)
		expect(projectEscalationDeposit({ amountAttoRep: 1n, balancesAttoRep: [0n, 1n, 1n], nonDecisionThresholdAttoRep: 3n, outcome: 'yes', startBondAttoRep: 1n })).toMatchObject({ acceptedAmountAttoRep: 1n, projectedBalancesAttoRep: [0n, 2n, 1n], tieAdjusted: false })
	})

	test('accepts any positive amount after the first report', () => {
		const base = { balancesAttoRep: [0n, 10n, 4n], nonDecisionThresholdAttoRep: 100n, outcome: 'no', startBondAttoRep: 10n } as const
		expect(projectEscalationDeposit({ ...base, amountAttoRep: 1n })).toMatchObject({ acceptedAmountAttoRep: 1n, projectedBalancesAttoRep: [0n, 10n, 5n], tieAdjusted: false })
		expect(projectEscalationDeposit({ ...base, outcome: 'invalid', amountAttoRep: 1n })).toMatchObject({ projectedBalancesAttoRep: [1n, 10n, 4n] })
		expect(projectEscalationDeposit({ ...base, amountAttoRep: 6n })).toMatchObject({ acceptedAmountAttoRep: 5n, projectedBalancesAttoRep: [0n, 10n, 9n], tieAdjusted: true })
		expect(projectEscalationDeposit({ ...base, amountAttoRep: 0n })).toBeUndefined()
		expect(projectEscalationDeposit({ ...base, amountAttoRep: -1n })).toBeUndefined()
	})

	test('projects the end time as the curve crossing of binding capital', () => {
		const base = { activationTime: 1000n, nonDecisionThresholdAttoRep: 8n, startBondAttoRep: 1n } as const
		const curveElapsed = computeEscalationFinalityElapsed(1n, 8n, 2n)
		expect(projectEscalationEndTime({ ...base, balancesAttoRep: [0n, 4n, 2n] })).toBe(1000n + curveElapsed)
		// A change of leader with the same binding capital keeps the same deadline.
		expect(projectEscalationEndTime({ ...base, balancesAttoRep: [0n, 2n, 4n] })).toBe(1000n + curveElapsed)
		// Raising binding capital moves it later; it never passes the escalation interval.
		expect(projectEscalationEndTime({ ...base, balancesAttoRep: [0n, 4n, 3n] })).toBeGreaterThan(1000n + curveElapsed)
		expect(projectEscalationEndTime({ ...base, balancesAttoRep: [0n, 8n, 7n] })).toBeLessThanOrEqual(1000n + ESCALATION_DURATION)
	})

	test('projects a resumed continuation with only its remaining curve time', () => {
		const base = { nonDecisionThresholdAttoRep: 8n, startBondAttoRep: 1n, balancesAttoRep: [0n, 4n, 2n] } as const
		const curveElapsed = computeEscalationFinalityElapsed(1n, 8n, 2n)
		// Resumed at 100 with curveElapsed - 600 seconds already on the curve: 600 seconds remain.
		expect(projectEscalationEndTime({ ...base, activationTime: 100n - (curveElapsed - 600n) })).toBe(700n)
		// Resumed at 100 with the source's activation delay still pending.
		expect(projectEscalationEndTime({ ...base, activationTime: 100n + ESCALATION_ACTIVATION_DELAY })).toBe(100n + curveElapsed + ESCALATION_ACTIVATION_DELAY)
	})

	test('requires two outcomes to reach the non-decision threshold', () => {
		expect(hasReachedNonDecision([3n, 2n, 1n], 3n)).toBe(false)
		expect(hasReachedNonDecision([3n, 3n, 1n], 3n)).toBe(true)
		expect(hasReachedNonDecision([3n, 3n, 3n], 3n)).toBe(true)
	})
})

test('an offer above the remaining threshold room is accepted for that room only', () => {
	const base = { balancesAttoRep: [0n, 99n, 4n], nonDecisionThresholdAttoRep: 100n, outcome: 'yes', startBondAttoRep: 10n } as const
	for (const amountAttoRep of [1n, 10n]) expect(projectEscalationDeposit({ ...base, amountAttoRep })).toMatchObject({ acceptedAmountAttoRep: 1n, projectedBalancesAttoRep: [0n, 100n, 4n] })
})

test('a tie adjustment that consumes the whole offered amount is rejected like the contract preview', () => {
	expect(projectEscalationDeposit({ amountAttoRep: 1n, balancesAttoRep: [0n, 0n, 1n], nonDecisionThresholdAttoRep: 100n, outcome: 'yes', startBondAttoRep: 1n })).toBeUndefined()
})
