import { expect, test } from 'bun:test'
import { collateralUnit } from '../../src/collateral.ts'
import { poolSummaryMetrics } from '../../browser/pool-metrics.ts'
import { tradingActivitySummary, tradingPnlSummary } from '../../browser/trading-panels.ts'

test('USDC collateral amounts keep six decimal places across explorer pool and trading views', () => {
	const collateral = { address: '0x1111111111111111111111111111111111111111', symbol: 'USDC', decimals: 6 }
	expect(poolSummaryMetrics({ collateral, questionSettlementRawCollateral: String(1_000_000n) })).toContainEqual(['Question settlement value', '1 USDC'])
	expect(tradingActivitySummary({ collateral, paid_raw_collateral: '1250000', shares: '1000000000000000000' }, 'ETH')).toContain('1.25 USDC paid')
	expect(tradingPnlSummary({ collateral, cost_basis_raw_collateral: '1000000', proceeds_raw_collateral: '1500000', realized_pnl_raw_collateral: '500000', unrealized_pnl_raw_collateral: '0', net_pnl_raw_collateral: '500000', valuation: { status: 'available' } }, 'ETH')).toContain('+0.5 USDC')
})

test('missing collateral metadata uses labelled raw units instead of assuming ETH', () => {
	expect(collateralUnit({})).toEqual({ symbol: 'collateral units', decimals: 0 })
	expect(poolSummaryMetrics({ questionSettlementRawCollateral: String(1_000_000n) })).toContainEqual(['Question settlement value', '1,000,000 collateral units'])
})
