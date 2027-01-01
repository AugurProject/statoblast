import { describe, expect, test } from 'bun:test'
import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { questionLedgerAddressFromRoute } from '../../features/liveTradingControllerHelpers.js'
import { isTradingLookupRoute, tradingListKindFor, tradingRouting } from '../../lib/routing.js'
import { liveLookupRoutePresentation, liveRouteLoadingPresentation, liveWorkflowRoutePresentation } from '../../features/live/routePresentation.js'

describe('trading route presentation', () => {
	test('keeps the header badge as the only network disclosure on route headers', () => {
		expect(liveWorkflowRoutePresentation('market').description).not.toContain('Browser simulation')
		expect(liveWorkflowRoutePresentation('market').description).not.toContain('Ethereum mainnet')
	})

	test('names the route the user is on while contracts load so the header does not change once they resolve', () => {
		const pool = `0x${'ab'.repeat(20)}`
		expect(liveRouteLoadingPresentation('portfolio')).toEqual({ title: 'Portfolio' })
		expect(liveRouteLoadingPresentation(`security-pool/${pool}`)).toEqual({ description: 'Identity, lifecycle, and minting capacity of the question this market trades.', title: 'Question' })
		expect(liveRouteLoadingPresentation(`market/${pool}`)).toEqual(liveWorkflowRoutePresentation('market'))
		expect(liveRouteLoadingPresentation(`liquidity/${pool}`)).toEqual(liveWorkflowRoutePresentation('liquidity'))
		expect(liveRouteLoadingPresentation('create-market')).toEqual(liveWorkflowRoutePresentation('create-market'))
		expect(liveRouteLoadingPresentation('market')).toEqual(liveLookupRoutePresentation('market'))
	})

	test('names the market list after the Markets tab while an addressed market keeps the singular title', () => {
		expect(liveLookupRoutePresentation('market').title).toBe('Markets')
		expect(liveLookupRoutePresentation('market').description).toBe(liveWorkflowRoutePresentation('market').description)
		expect(liveRouteLoadingPresentation(`market/0x${'ab'.repeat(20)}`).title).toBe('Market')
		expect(liveLookupRoutePresentation('liquidity')).toEqual(liveWorkflowRoutePresentation('liquidity'))
		expect(liveLookupRoutePresentation('create-market')).toEqual(liveWorkflowRoutePresentation('create-market'))
	})

	test('presents liquidity as its own workflow instead of repeating the market header', () => {
		expect(liveWorkflowRoutePresentation('liquidity').title).toBe('Liquidity')
		expect(liveWorkflowRoutePresentation('liquidity').description).not.toBe(liveWorkflowRoutePresentation('market').description)
		expect(liveWorkflowRoutePresentation('market').title).toBe('Market')
		expect(liveWorkflowRoutePresentation('create-market').title).toBe('Create market')
	})

	test('defaults to the address lookup and keys each lookup workflow to its own candidate list', () => {
		expect(tradingRouting.resolve('#/')).toBe('market')
		expect(tradingRouting.resolve('')).toBe('market')
		expect(tradingRouting.resolve('#/markets')).toBe('market')
		expect(tradingRouting.resolve('#/developer?simulate=1')).toBe('market')
		expect(tradingRouting.resolve('#/security-pools')).toBe('create-market')
		expect(isTradingLookupRoute('market')).toBeTrue()
		expect(isTradingLookupRoute('markets')).toBeFalse()
		expect(isTradingLookupRoute('security-pool/0x1111111111111111111111111111111111111111')).toBeFalse()
		expect(tradingListKindFor('market')).toBe('markets')
		expect(tradingListKindFor('liquidity')).toBe('markets')
		expect(tradingListKindFor('create-market')).toBe('security-pools')
		expect(tradingListKindFor('portfolio')).toBeUndefined()
		expect(tradingListKindFor('market/0x1111111111111111111111111111111111111111')).toBeUndefined()
	})

	test('parses only exact question ledger detail routes', () => {
		const address = `0x${'AB'.repeat(20)}`
		expect(questionLedgerAddressFromRoute(`security-pool/${address}`)).toBe(getAddress(address))
		expect(questionLedgerAddressFromRoute('security-pool/not-an-address')).toBeUndefined()
	})
})
