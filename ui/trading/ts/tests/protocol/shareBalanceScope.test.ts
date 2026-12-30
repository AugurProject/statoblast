import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { describe, expect, test } from 'bun:test'
import { liveBalancesForMarket, shareBalanceScope } from '../../protocol/live.js'

describe('share balance scope', () => {
	test('scopes portfolio share balances to one exact QuestionLedger token namespace', () => {
		const first = shareBalanceScope({ pool: `0x${'11'.repeat(20)}`, shareToken: `0x${'22'.repeat(20)}`, universeId: 7n })
		const second = shareBalanceScope({ pool: `0x${'33'.repeat(20)}`, shareToken: `0x${'44'.repeat(20)}`, universeId: 8n })
		expect(first).toEqual({
			pool: `0x${'11'.repeat(20)}`,
			shareToken: `0x${'22'.repeat(20)}`,
			invalidTokenId: getShareId(7n, 0),
			yesTokenId: getShareId(7n, 1),
			noTokenId: getShareId(7n, 2),
		})
		expect(second.invalidTokenId).not.toBe(first.invalidTokenId)
		expect(second.shareToken).not.toBe(first.shareToken)
		expect(second.pool).not.toBe(first.pool)
	})

	test('keeps maximum universe outcome token IDs within uint256', () => {
		const scope = shareBalanceScope({ pool: `0x${'11'.repeat(20)}`, shareToken: `0x${'22'.repeat(20)}`, universeId: (1n << 256n) - 1n })
		expect(scope.invalidTokenId).toBe(getShareId((1n << 256n) - 1n, 0))
		expect(scope.yesTokenId).toBe(getShareId((1n << 256n) - 1n, 1))
		expect(scope.noTokenId).toBe(getShareId((1n << 256n) - 1n, 2))
	})

	test('never exposes balances under another QuestionLedger identity', () => {
		const firstMarket = { pool: `0x${'11'.repeat(20)}`, shareToken: `0x${'22'.repeat(20)}`, universeId: 7n } as const
		const secondMarket = { pool: `0x${'33'.repeat(20)}`, shareToken: `0x${'44'.repeat(20)}`, universeId: 8n } as const
		const firstBalances = { scope: shareBalanceScope(firstMarket), invalid: 1n, yes: 2n, no: 3n, lp: 4n }
		expect(liveBalancesForMarket(firstBalances, firstMarket)).toBe(firstBalances)
		expect(liveBalancesForMarket(firstBalances, secondMarket)).toBeUndefined()
	})
})
