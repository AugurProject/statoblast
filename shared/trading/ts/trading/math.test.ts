import { describe, expect, test } from 'bun:test'
import { conditionalYesBps, quoteExactInput, quoteExactOutput } from './math.js'

describe('two-way constant-product math', () => {
	test('exact-output quotes charge the fee on top of the net input', () => {
		for (let index = 1n; index <= 1_000n; index++) {
			const reserveIn = index * 1_000_003n
			const reserveOut = index * 2_000_033n + 10n
			const requested = (reserveOut * ((index % 97n) + 1n)) / 200n
			const feeBps = index % 1_000n
			const quote = quoteExactOutput(reserveIn, reserveOut, requested, feeBps)
			expect(quote.amountOut).toBe(requested)
			const target = reserveIn * requested * 10_000n
			const factor = (reserveOut - requested) * (10_000n - feeBps)
			expect(quote.amountIn * factor).toBeGreaterThanOrEqual(target)
			expect((quote.amountIn - 1n) * factor).toBeLessThan(target)
			expect(quote.feeNumerator).toBe(quote.amountIn * feeBps)
			expect(quote.feeDenominator).toBe(10_000n)
		}
	})

	test('rejects requests that would drain the output reserve', () => {
		expect(() => quoteExactOutput(1_000n, 1_000n, 1_000n, 30n)).toThrow('amountOut is out of range')
		expect(() => quoteExactOutput(1_000n, 1_000n, 10n, 10_000n)).toThrow('feeBps is out of range')
	})
})

test('quotes reject amounts that overflow uint256 on chain (#1724)', () => {
	const maximum = (1n << 256n) - 1n
	const largestReserve = maximum / 10_000n
	expect(quoteExactOutput(largestReserve, 2n, 1n, 0n).amountIn).toBe(largestReserve)
	expect(() => quoteExactOutput(largestReserve + 1n, 2n, 1n, 0n)).toThrow('uint256')
	expect(() => quoteExactOutput(1n, largestReserve + 2n, 1n, 0n)).toThrow('uint256')
	expect(() => quoteExactOutput(largestReserve, 20_000n, 19_999n, 0n)).toThrow('uint256')
	expect(quoteExactInput(1n, 3n, largestReserve - 1n, 0n).amountOut).toBe(2n)
	expect(() => quoteExactInput(1n, 3n, largestReserve, 0n)).toThrow('uint256')
	expect(conditionalYesBps(1n, maximum - 1n)).toBe(9_999n)
	expect(() => conditionalYesBps(1n, maximum)).toThrow('uint256')
})

// #1838: preserve the fractional fee-adjusted input until the final output division.
test('a single raw input can buy multiple raw outputs without rounding its net input to zero', () => {
	expect(quoteExactInput(1001n, 3003n, 1n, 30n).amountOut).toBe(2n)
	expect(quoteExactOutput(1001n, 3003n, 2n, 30n).amountIn).toBe(1n)
	expect(() => quoteExactInput(1001n, 1001n, 1n, 30n)).toThrow('amountOut is out of range')
})
