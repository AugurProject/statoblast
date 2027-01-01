import { expect, test } from 'bun:test'
import { demoAmmPriceHistory, demoDenseUniswapRepPriceHistory, demoRepCollateralPriceHistory, demoUniswapRepPriceHistory } from '../browser/demo-fixtures.ts'

test('derives every conditional demo price from its exact AMM reserves', () => {
	for (const price of demoAmmPriceHistory(Date.parse('2026-08-12T00:00:00.000Z'))) {
		const yesReserve = BigInt(price.yes_reserve_atto_shares)
		const noReserve = BigInt(price.no_reserve_atto_shares)
		const conditionalYesBps = (noReserve * 10_000n) / (yesReserve + noReserve)
		expect(price.conditional_yes_bps).toBe(conditionalYesBps.toString())
		expect(price.conditional_no_bps).toBe((10_000n - conditionalYesBps).toString())
	}
})

test('provides distinct V2, V3, and V4 REP price observations', () => {
	const prices = demoUniswapRepPriceHistory(Date.parse('2026-08-12T00:00:00.000Z'))
	expect(new Set(prices.map(({ venue }) => venue))).toEqual(new Set(['v2', 'v3', 'v4']))
	expect(prices.filter(({ venue }) => venue === 'v4').every(({ quote_symbol }) => quote_symbol === 'ETH')).toBeTrue()
	expect(prices.filter(({ venue }) => venue !== 'v4').every(({ quote_symbol }) => quote_symbol === 'WETH' || quote_symbol === 'USDC')).toBeTrue()
	expect(prices.some(({ quote_symbol }) => quote_symbol === 'USDC')).toBeTrue()
	expect(prices.every(({ liquidity_value }) => liquidity_value !== undefined)).toBeTrue()
})

test('provides eight distinct Uniswap markets for dense visual QA', () => {
	const prices = demoDenseUniswapRepPriceHistory(Date.parse('2026-08-12T00:00:00.000Z'))
	expect(new Set(prices.map(({ market_id }) => market_id))).toHaveLength(8)
})

test('records every demo REP/collateral price as an accepted settlement', () => {
	const prices = demoRepCollateralPriceHistory(Date.parse('2026-08-12T00:00:00.000Z'))
	for (const price of prices) {
		expect(price.event_name).toBe('PriceReported')
		expect(price.report_id).not.toBeNull()
		expect(price.settlement_timestamp).toMatch(/^2026-/)
	}
})
