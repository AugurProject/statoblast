import { describe, expect, test } from 'bun:test'
import { classifyPositionReport, hasTrackedReportPosition, expectedWithdrawalToken2, hedgedProfitBeforeGasToken1, realizedNetProfitWeth, recoveredHedgedProfitBeforeGasWeth, replacementCredit } from '#core/position-accounting'
import { WETH_VALUATION } from '#core/collateral-valuation'

describe('position accounting', () => {
	test('blocks duplicate entries only for journaled exposure on the same account and report in the active journal', () => {
		const account = '0x0000000000000000000000000000000000000001'
		const otherAccount = '0x0000000000000000000000000000000000000002'
		const position = { account, reportId: '7', status: 'open' } as const
		expect(hasTrackedReportPosition([], account, 7n)).toBe(false)
		for (const status of ['open', 'pending-entry', 'replaced', 'recovery-required', 'closed-pending-finality'] as const) expect(hasTrackedReportPosition([{ ...position, status }], account, 7n)).toBe(true)
		for (const status of ['closed', 'expired-not-included'] as const) expect(hasTrackedReportPosition([{ ...position, status }], account, 7n)).toBe(false)
		expect(hasTrackedReportPosition([position], undefined, 7n)).toBe(false)
		expect(hasTrackedReportPosition([position], otherAccount, 7n)).toBe(false)
		expect(hasTrackedReportPosition([position], account, 8n)).toBe(false)
	})

	describe('report round', () => {
		const account = '0x0000000000000000000000000000000000000001'
		const other = '0x0000000000000000000000000000000000000002'
		const beforeHalt = { escalationHalt: 10_000n, multiplier: 140n }
		const atHalt = { escalationHalt: 1_400n, multiplier: 140n }
		const position = { account, reportDisputeBlockNumber: '90', reportAmount1: '1400', reportAmount2: '1300' } as const
		const game = { ...beforeHalt, currentReporter: account, currentAmount1: 1_400n, currentAmount2: 1_300n } as const

		test('recognizes its own report before and after the escalation halt', () => {
			expect(classifyPositionReport(position, game)).toBe('current')
			expect(classifyPositionReport(position, { ...game, ...atHalt })).toBe('current')
		})

		test('recognizes a replacement by its larger amount, also by the same signer and by one unit after the halt', () => {
			for (const currentReporter of [account, other] as const) {
				expect(classifyPositionReport(position, { ...game, currentAmount1: 1_960n, currentReporter })).toBe('replaced')
				expect(classifyPositionReport(position, { ...game, ...atHalt, currentAmount1: 1_401n, currentReporter })).toBe('replaced')
			}
		})

		test('proves nothing when the stored round contradicts the journal', () => {
			expect(classifyPositionReport(position, { ...game, currentReporter: other })).toBe('unknown')
			expect(classifyPositionReport(position, { ...game, currentAmount2: 1_301n })).toBe('unknown')
			expect(classifyPositionReport(position, { ...game, currentAmount1: 1_399n })).toBe('unknown')
		})

		test('proves nothing for a saved position without the accounting of its own dispute', () => {
			for (const missing of [{ reportDisputeBlockNumber: undefined }, { reportAmount1: undefined }, { reportAmount2: undefined }]) {
				expect(classifyPositionReport({ ...position, ...missing }, game)).toBe('unknown')
				expect(classifyPositionReport({ ...position, ...missing }, { ...game, currentAmount1: 1_960n, currentReporter: other })).toBe('unknown')
			}
		})

		test('proves no ownership when a dispute may leave amount1 unchanged', () => {
			const flat = { ...game, multiplier: 100n }
			expect(classifyPositionReport(position, flat)).toBe('unknown')
			expect(classifyPositionReport({ ...position, reportAmount1: '2' }, { ...game, currentAmount1: 2n })).toBe('unknown')
			expect(classifyPositionReport(position, { ...flat, escalationHalt: 1_400n })).toBe('current')
			expect(classifyPositionReport(position, { ...flat, currentAmount1: 1_401n })).toBe('replaced')
		})
	})

	test('uses actual swap execution rather than the pre-submission quote', () => {
		expect(hedgedProfitBeforeGasToken1('sell-rep', 1_200n, 1_000n, 10n, 20n)).toBe(170n)
		expect(hedgedProfitBeforeGasToken1('buy-rep', 900n, 1_000n, 10n, 20n)).toBe(100n)
	})

	test('includes the exact settler reward and all entry and lifecycle gas in realized P&L', () => {
		expect(realizedNetProfitWeth(170n, 20n, 40n, 30n)).toBe(120n)
	})

	test('recovers actual post-crash hedge economics instead of retaining the staged quote', () => {
		expect(recoveredHedgedProfitBeforeGasWeth('sell-rep', 300n, 4_000n, 4_200n, WETH_VALUATION)).toBe(500n)
		expect(recoveredHedgedProfitBeforeGasWeth('buy-rep', 300n, 4_000n, 4_200n, WETH_VALUATION)).toBe(100n)
	})

	test('requires hedge-neutral inventory before realizing a lifecycle', () => {
		expect(expectedWithdrawalToken2('sell-rep', 1_000n, 900n)).toBe(1_000n)
		expect(expectedWithdrawalToken2('sell-rep', 1_000n, 1_300n)).toBe(1_300n)
		expect(expectedWithdrawalToken2('buy-rep', 1_000n, 1_300n)).toBe(1_300n)
	})

	test('derives the displaced reporter credit from the authenticated report transition', () => {
		expect(replacementCredit({ feePercentage: 100_000n, newAmount1: 1_500n, newAmount2: 900n, oldAmount1: 1_200n, oldAmount2: 1_000n })).toEqual({
			amount: 2_412n,
			token: 'token1',
		})
		expect(replacementCredit({ feePercentage: 100_000n, newAmount1: 1_300n, newAmount2: 1_200n, oldAmount1: 1_200n, oldAmount2: 1_000n })).toEqual({
			amount: 2_010n,
			token: 'token2',
		})
	})
})
