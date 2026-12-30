import { describe, expect, test } from 'bun:test'
import { formatSlippagePercent, parseSlippagePercent, parseValidityMinutes } from '../../lib/tradeSettings.js'
import { MAXIMUM_SLIPPAGE_BPS, MINIMUM_SLIPPAGE_BPS, maximumAfterSlippage, minimumAfterSlippage, requireTransactionSlippageBps, requireTransactionValidityMinutes, retainApprovedMaximum, retainApprovedMinimum } from '../../protocol/tradeQuote.js'

describe('transaction slippage bounds', () => {
	test('rejects zero tolerance, which reverts on any price movement, at the protocol layer', () => {
		expect(MINIMUM_SLIPPAGE_BPS).toBe(1n)
		expect(() => requireTransactionSlippageBps(0n)).toThrow('between 0.01% and 5%')
		expect(() => minimumAfterSlippage(1_000n, 0n)).toThrow('between 0.01% and 5%')
		expect(() => maximumAfterSlippage(1_000n, 0n)).toThrow('between 0.01% and 5%')
		expect(() => requireTransactionSlippageBps(-1n)).toThrow('between 0.01% and 5%')
	})

	test('accepts the smallest and largest settings and rejects anything wider', () => {
		expect(requireTransactionSlippageBps(MINIMUM_SLIPPAGE_BPS)).toBeUndefined()
		expect(minimumAfterSlippage(10_000n, MINIMUM_SLIPPAGE_BPS)).toBe(9_999n)
		expect(maximumAfterSlippage(10_000n, MINIMUM_SLIPPAGE_BPS)).toBe(10_001n)
		expect(requireTransactionSlippageBps(MAXIMUM_SLIPPAGE_BPS)).toBeUndefined()
		expect(minimumAfterSlippage(1_000n, MAXIMUM_SLIPPAGE_BPS)).toBe(950n)
		expect(() => requireTransactionSlippageBps(MAXIMUM_SLIPPAGE_BPS + 1n)).toThrow('between 0.01% and 5%')
		expect(() => minimumAfterSlippage(1_000n, MAXIMUM_SLIPPAGE_BPS + 1n)).toThrow('between 0.01% and 5%')
	})

	test('the trade settings accept exactly the tolerances the protocol accepts', () => {
		for (const slippageBps of [0n, MINIMUM_SLIPPAGE_BPS, MINIMUM_SLIPPAGE_BPS + 1n, 50n, MAXIMUM_SLIPPAGE_BPS - 1n, MAXIMUM_SLIPPAGE_BPS, MAXIMUM_SLIPPAGE_BPS + 1n]) {
			const acceptedBySettings = parseSlippagePercent(formatSlippagePercent(slippageBps)) !== undefined
			if (acceptedBySettings) expect(requireTransactionSlippageBps(slippageBps)).toBeUndefined()
			else expect(() => requireTransactionSlippageBps(slippageBps)).toThrow('between 0.01% and 5%')
			expect(acceptedBySettings).toBe(slippageBps >= MINIMUM_SLIPPAGE_BPS && slippageBps <= MAXIMUM_SLIPPAGE_BPS)
		}
	})

	test('rounds displayed bounds in favor of the liquidity provider, with 0.5% as the default tolerance', () => {
		expect(minimumAfterSlippage(10_001n)).toBe(9_950n)
		expect(maximumAfterSlippage(10_001n)).toBe(10_052n)
		expect(minimumAfterSlippage(1_001n, 250n)).toBe(975n)
		expect(maximumAfterSlippage(1_001n, 250n)).toBe(1_027n)
	})

	test('never replaces user-approved bounds with refreshed quote bounds', () => {
		expect(retainApprovedMinimum(100n, 120n, 'long shares')).toBe(100n)
		expect(() => retainApprovedMinimum(100n, 99n, 'long shares')).toThrow('no longer satisfies')
		expect(retainApprovedMaximum(100n, 90n, 'long shares')).toBe(100n)
		expect(() => retainApprovedMaximum(100n, 101n, 'long shares')).toThrow('no longer satisfies')
	})
})

describe('transaction protection settings', () => {
	test('accepts validity windows from 1 to 1440 minutes', () => {
		expect(requireTransactionValidityMinutes(1n)).toBeUndefined()
		expect(requireTransactionValidityMinutes(1_440n)).toBeUndefined()
		expect(() => requireTransactionValidityMinutes(0n)).toThrow('between 1 and 1440 minutes')
		expect(() => requireTransactionValidityMinutes(1_441n)).toThrow('between 1 and 1440 minutes')
	})

	test('validates user-configurable transaction protection settings', () => {
		expect(parseSlippagePercent('0.75')).toBe(75n)
		expect(parseSlippagePercent('5')).toBe(500n)
		expect(parseSlippagePercent('5.01')).toBeUndefined()
		expect(parseSlippagePercent('-1')).toBeUndefined()
		// Zero tolerance reverts on any price movement, so the smallest accepted setting is 0.01%.
		expect(parseSlippagePercent('0')).toBeUndefined()
		expect(parseSlippagePercent('0.00')).toBeUndefined()
		expect(parseSlippagePercent('0.01')).toBe(1n)
		expect(parseValidityMinutes('1')).toBe(1n)
		expect(parseValidityMinutes('1440')).toBe(1_440n)
		expect(parseValidityMinutes('0')).toBeUndefined()
		expect(parseValidityMinutes('1441')).toBeUndefined()
		expect(parseValidityMinutes('1.5')).toBeUndefined()
	})
})
