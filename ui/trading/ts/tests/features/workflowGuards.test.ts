import { liveMarketFixture } from '../support/liveMarketFixture.js'
import { describe, expect, test } from 'bun:test'
import { marketAcceptsNewRisk, marketNewRiskBlocker, type LiveMarket } from '../../protocol/live.js'
import { broadcastUncertainMessage, discoveryCommitAllowed, livePairInitialized, positionControlsWorkflowLocked } from '../../features/liveTradingControllerHelpers.js'
import { liquidityOperationAvailable } from '../../features/live/useLiquidityWorkflowController.js'

describe('live workflow guards', () => {
	test('invalidates new-risk liquidity operations at the exact end boundary while preserving removal', () => {
		const market = liveMarketFixture({ endTime: 2_000n })
		expect(liquidityOperationAvailable('initialize', market, 1_999n)).toBe(true)
		expect(liquidityOperationAvailable('add', market, 2_000n)).toBe(false)
		expect(liquidityOperationAvailable('initialize', market, 2_001n)).toBe(false)
		expect(liquidityOperationAvailable('remove', market, 2_001n)).toBe(true)
	})

	test('blocks new risk for every uninitialized lifecycle guard', () => {
		const open = { tradingStatus: undefined, systemState: 0, universeForkTime: 0n, questionOutcome: 3, endTime: 2_000n } satisfies Pick<LiveMarket, 'tradingStatus' | 'systemState' | 'universeForkTime' | 'questionOutcome' | 'endTime'>
		expect(marketAcceptsNewRisk(open, 1_000n)).toBeTrue()
		expect(marketAcceptsNewRisk({ ...open, tradingStatus: 3 }, 1_000n)).toBeTrue()
		expect(marketAcceptsNewRisk({ ...open, universeForkTime: 999n }, 1_000n)).toBeFalse()
		expect(marketAcceptsNewRisk({ ...open, questionOutcome: 1 }, 1_000n)).toBeFalse()
		expect(marketAcceptsNewRisk({ ...open, systemState: 3 }, 1_000n)).toBeFalse()
		expect(marketAcceptsNewRisk(open, 2_000n)).toBeFalse()
		expect(marketNewRiskBlocker({ ...open, tradingStatus: undefined, universeForkTime: 999n }, 1_000n)).toBe('Universe forked')
		expect(marketNewRiskBlocker({ ...open, tradingStatus: undefined, systemState: 3 }, 1_000n)).toBe('Question inactive')
		expect(marketNewRiskBlocker({ ...open, tradingStatus: undefined, questionOutcome: 0 }, 1_000n)).toBe('Resolved Invalid')
		expect(marketNewRiskBlocker({ ...open, tradingStatus: undefined }, 2_000n)).toBe('Question ended')
		expect(marketNewRiskBlocker({ ...open, tradingStatus: 0 }, 2_000n)).toBe('Question ended')
	})

	test('does not present a created pair as initialized before it has reserves and LP supply', () => {
		const pair = '0x0000000000000000000000000000000000000001' as const
		expect(livePairInitialized({ pair, lpTotalSupply: 0n, yesReserve: 0n, noReserve: 0n, tradingStatus: 3 })).toBeFalse()
		expect(livePairInitialized({ pair, lpTotalSupply: 1n, yesReserve: 1n, noReserve: 1n, tradingStatus: 0 })).toBeTrue()
	})

	test('blocks duplicate submission when a broadcast receipt is uncertain', () => {
		const hash = `0x${'55'.repeat(32)}` as const
		const warning = broadcastUncertainMessage('Settlement transaction', hash)
		expect(warning).toBe(`Settlement transaction ${hash} was broadcast, but its receipt could not be confirmed. Do not resubmit. Check this hash in your wallet or configured block explorer, then reload only after its final status is known.`)
		expect(positionControlsWorkflowLocked('error', warning)).toBeTrue()
		expect(positionControlsWorkflowLocked('preparing', undefined)).toBeTrue()
		expect(positionControlsWorkflowLocked('submitting', undefined)).toBeTrue()
		expect(positionControlsWorkflowLocked('idle', undefined)).toBeFalse()
	})

	test('does not let an older discovery response replace an active workflow', () => {
		expect(discoveryCommitAllowed(undefined, true, false)).toBeFalse()
		expect(discoveryCommitAllowed(undefined, false, true)).toBeFalse()
		expect(discoveryCommitAllowed(undefined, false, false)).toBeTrue()
		expect(discoveryCommitAllowed('position', true, false)).toBeTrue()
		expect(discoveryCommitAllowed('position', true, true)).toBeFalse()
		expect(discoveryCommitAllowed('liquidity', true, true)).toBeFalse()
		// A trade's refresh landing on another market whose own trade is running waits like any other refresh.
		expect(discoveryCommitAllowed('position', true, false, false)).toBeFalse()
		expect(discoveryCommitAllowed('position', false, false, false)).toBeTrue()
	})
})
