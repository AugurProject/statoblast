import { describe, expect, test } from 'bun:test'
import { decodeFunctionResult, encodeFunctionData, toHex } from './ethereum.js'
import { uniswapV3FactoryAbi, uniswapV3QuoterAbi, uniswapV4QuoterAbi } from './uniswapAbis.js'

const TOKEN_IN = '0x00000000000000000000000000000000000000A1'
const TOKEN_OUT = '0x00000000000000000000000000000000000000B2'
const NO_HOOKS = '0x0000000000000000000000000000000000000000'

const word = (value: bigint) => toHex(value, { size: 32 }).slice(2)
const v3Quote = { tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, fee: 3000, sqrtPriceLimitX96: 7n } as const
const v4Quote = { poolKey: { currency0: TOKEN_IN, currency1: TOKEN_OUT, fee: 3000, tickSpacing: 60, hooks: NO_HOOKS }, zeroForOne: true, exactAmount: 5n, hookData: '0x' } as const
// Offsets are in bytes from the start of the enclosing tuple.
const v4QuoteWords = [word(0x20n), word(0xa1n), word(0xb2n), word(3000n), word(60n), word(0n), word(1n), word(5n), word(0x100n), word(0n)].join('')

// The selectors are those of the deployed Uniswap contracts, so a changed name or parameter type cannot pass unnoticed.
describe('Uniswap ABIs', () => {
	test('look up a V3 pool by its token pair and fee', () => {
		expect(encodeFunctionData({ abi: uniswapV3FactoryAbi, functionName: 'getPool', args: [TOKEN_IN, TOKEN_OUT, 3000] })).toBe(`0x1698ee82${word(0xa1n)}${word(0xb2n)}${word(3000n)}`)
	})

	test('encode V3 QuoterV2 quotes with the amount before the fee', () => {
		const quoteWords = [word(0xa1n), word(0xb2n), word(5n), word(3000n), word(7n)].join('')
		expect(encodeFunctionData({ abi: uniswapV3QuoterAbi, functionName: 'quoteExactInputSingle', args: [{ ...v3Quote, amountIn: 5n }] })).toBe(`0xc6a5026a${quoteWords}`)
		expect(encodeFunctionData({ abi: uniswapV3QuoterAbi, functionName: 'quoteExactOutputSingle', args: [{ ...v3Quote, amount: 5n }] })).toBe(`0xbd21704a${quoteWords}`)
	})

	test('encode V4 quoter quotes for a pool key', () => {
		expect(encodeFunctionData({ abi: uniswapV4QuoterAbi, functionName: 'quoteExactInputSingle', args: [v4Quote] })).toBe(`0xaa9d21cb${v4QuoteWords}`)
		expect(encodeFunctionData({ abi: uniswapV4QuoterAbi, functionName: 'quoteExactOutputSingle', args: [v4Quote] })).toBe(`0x58733073${v4QuoteWords}`)
	})

	test('decode the quoted amount first and the gas estimate last', () => {
		const v3Result = `0x${[11n, 12n, 13n, 14n].map(word).join('')}` as const
		const v4Result = `0x${[11n, 14n].map(word).join('')}` as const
		expect(decodeFunctionResult({ abi: uniswapV3QuoterAbi, functionName: 'quoteExactInputSingle', data: v3Result })).toMatchObject({ amountOut: 11n, gasEstimate: 14n })
		expect(decodeFunctionResult({ abi: uniswapV3QuoterAbi, functionName: 'quoteExactOutputSingle', data: v3Result })).toMatchObject({ amountIn: 11n, gasEstimate: 14n })
		expect(decodeFunctionResult({ abi: uniswapV4QuoterAbi, functionName: 'quoteExactInputSingle', data: v4Result })).toMatchObject({ amountOut: 11n, gasEstimate: 14n })
		expect(decodeFunctionResult({ abi: uniswapV4QuoterAbi, functionName: 'quoteExactOutputSingle', data: v4Result })).toMatchObject({ amountIn: 11n, gasEstimate: 14n })
	})
})
