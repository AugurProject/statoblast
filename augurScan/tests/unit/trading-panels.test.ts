import { expect, test } from 'bun:test'
import { nominalFeeSummary, sharePositionSummary, tradingActivitySummary, tradingActivityTitle, tradingPnlHoldings, tradingPnlSummary } from '../../browser/trading-panels.ts'

test('labels trading activity by kind, side, and ETH direction', () => {
	const enter = { collateral: { symbol: 'ETH', decimals: 18 }, kind: 'enter', side: 'YES', shares: '16000000000000000000', paid_raw_collateral: '10000000000000000000', received_raw_collateral: '0', timestamp_seconds: '1767225600' }
	expect(tradingActivityTitle(enter)).toBe('Enter YES')
	expect(tradingActivitySummary(enter, 'ETH')).toBe('16 YES shares · 10 ETH paid · 2026-01-01 00:00:00 UTC')
	const exit = { collateral: { symbol: 'ETH', decimals: 18 }, kind: 'exit', side: 'NO', shares: '1', paid_raw_collateral: '0', received_raw_collateral: '500000000000000000' }
	expect(tradingActivitySummary(exit, 'ETH')).toBe('0.000000000000000001 NO shares · 0.5 ETH received')
	expect(tradingActivityTitle({ kind: 'swap', side: 'NO' })).toBe('Swap for NO')
	expect(tradingActivitySummary({ collateral: { symbol: 'ETH', decimals: 18 }, kind: 'swap', side: 'NO', shares: '2000000000000000000', paid_raw_collateral: null, received_raw_collateral: null }, 'ETH')).toBe('2 NO shares · No ETH moved')
	expect(tradingActivitySummary({ collateral: { symbol: 'SepoliaETH', decimals: 18 }, kind: 'remove-liquidity', side: null, shares: '3000000000000000000' }, 'SepoliaETH')).toBe('3 LP tokens · No SepoliaETH moved')
	expect(tradingActivityTitle({ kind: 'settlement', side: null })).toBe('Settlement redemption')
})

test('share positions use the collateral token precision, not 18 decimals', () => {
	const position = { invalid_atto_shares: '0', yes_atto_shares: '1000000', no_atto_shares: '2500000', complete_sets_atto_shares: '0', migration_locked: false }
	expect(sharePositionSummary({ ...position, collateral: { symbol: 'USDC', decimals: 6 } })).toBe('0 INVALID · 1 YES · 2.5 NO · 0 complete sets')
	// Without sampled collateral metadata the shares stay in raw units.
	expect(sharePositionSummary(position)).toBe('0 INVALID · 1,000,000 YES · 2,500,000 NO · 0 complete sets')
})

test('summarizes profit and loss with signed results and unavailable valuations', () => {
	expect(
		tradingPnlSummary(
			{
				collateral: { symbol: 'ETH', decimals: 18 },
				cost_basis_raw_collateral: '10000000000000000000',
				proceeds_raw_collateral: '4000000000000000000',
				holdings_value_raw_collateral: '2000000000000000000',
				realized_pnl_raw_collateral: '0',
				unrealized_pnl_raw_collateral: '-4000000000000000000',
				net_pnl_raw_collateral: '-4000000000000000000',
				valuation: { status: 'available' },
			},
			'ETH',
		),
	).toBe('10 ETH paid in · 4 ETH received · 2 ETH exit value · realized 0 ETH · unrealized -4 ETH · net -4 ETH')
	expect(tradingPnlSummary({ collateral: { symbol: 'ETH', decimals: 18 }, cost_basis_raw_collateral: '1', proceeds_raw_collateral: '3', realized_pnl_raw_collateral: '2', valuation: { status: 'unavailable', reason: 'No indexed complete-set exchange rate for this pool' } }, 'ETH')).toContain(
		'holdings value unavailable (no indexed complete-set exchange rate for this pool) · realized +0.000000000000000002 ETH · unrealized unavailable',
	)
	expect(
		tradingPnlSummary(
			{ collateral: { symbol: 'SepoliaETH', decimals: 18 }, cost_basis_raw_collateral: '0', proceeds_raw_collateral: '0', holdings_value_raw_collateral: '0', realized_pnl_raw_collateral: '0', unrealized_pnl_raw_collateral: '0', net_pnl_raw_collateral: '0', valuation: { status: 'available', partial: true } },
			'SepoliaETH',
		),
	).toContain('0 SepoliaETH exit value (partial, some shares unvalued)')
	expect(tradingPnlSummary({ collateral: { symbol: 'USDC', decimals: 6 }, known_cost_raw_collateral: '1500000', cost_basis_status: 'unknown', proceeds_raw_collateral: '0', holdings_value_raw_collateral: '2000000', valuation: { status: 'available', method: 'winning-share-settlement' } }, 'ETH')).toBe(
		'Unknown cost basis (1.5 USDC indexed payments) · 0 USDC received · 2 USDC settlement value · Profit unavailable',
	)
	expect(tradingPnlHoldings({ open: false })).toBe('Closed position')
	expect(tradingPnlHoldings({ collateral: { symbol: 'USDC', decimals: 6 }, open: false, invalid_atto_shares: '1000000', yes_atto_shares: '1900000', lp_tokens: '0' })).toBe('Closed position · 1 INVALID · 1.9 YES · 0 NO · 0 LP tokens')
	expect(tradingPnlHoldings({ collateral: { symbol: 'ETH', decimals: 18 }, open: true, invalid_atto_shares: '1000000000000000000', yes_atto_shares: '0', no_atto_shares: '0', lp_tokens: '0' })).toBe('Open · 1 INVALID · 0 YES · 0 NO · 0 LP tokens')
})

test('shows the collateral delivered by the router', () => {
	const receipt = { kind: 'exit', side: 'YES', shares: '1000000000000000000', collateral: { symbol: 'WETH', decimals: 18 }, native_collateral: true }
	expect(tradingActivitySummary({ ...receipt, received_raw_collateral: '0' }, 'ETH')).toBe('1 YES shares · No ETH moved')
	expect(tradingActivitySummary({ ...receipt, received_raw_collateral: '2000000000000000000' }, 'ETH')).toBe('1 YES shares · 2 ETH received')
	expect(tradingActivitySummary({ ...receipt, native_collateral: false, kind: 'settlement', side: null, received_raw_collateral: '2000000000000000000' }, 'ETH')).toBe('1 winning shares · 2 WETH received')
})

test('fee windows preserve fractional input shares and their outcome denomination', () => {
	const summary = { yes_fee_numerator_24h: '30', no_fee_numerator_24h: '70', yes_fee_numerator_7d: '101', no_fee_numerator_7d: '203' }
	expect(nominalFeeSummary(summary, '24h', 0)).toBe('0.003 YES / 0.007 NO nominal fees')
	expect(nominalFeeSummary(summary, '7d', 2)).toBe('0.000101 YES / 0.000203 NO nominal fees')
})
