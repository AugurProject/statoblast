import { describe, expect, test } from 'bun:test'
import { forkMigrationBatchBlocker, forkMigrationBatchWarning, forkMigrationBranchBlocker, settlementBalanceLabel, settlementBalanceStatus, settlementInputBlocker, settlementUnavailableReason } from '../../features/LiveSettlementModel.js'
import { marketSettlementPath, settlementAvailability, type SettlementOperation } from '../../protocol/live.js'
import * as liquidityCopy from '../../copy/liquidity.js'
import * as ticketCopy from '../../copy/tradeTicket.js'

describe('settlement model', () => {
	test('derives bounded settlement actions from lifecycle and aggregate balances', () => {
		const open = { tradingStatus: 3, systemState: 0, universeForkTime: 0n, questionOutcome: 3, endTime: 2_000n }
		const balances = { invalid: 5n, yes: 7n, no: 6n }
		expect(settlementAvailability(open, balances)).toEqual({ completeSets: 5n, winningBalance: 0n, canRedeemCompleteSets: true, canRedeemWinningShares: false, canMigrateShares: false })
		expect(settlementAvailability({ ...open, questionOutcome: 2 }, balances)).toEqual({ completeSets: 5n, winningBalance: 6n, canRedeemCompleteSets: true, canRedeemWinningShares: true, canMigrateShares: false })
		expect(settlementAvailability({ ...open, universeForkTime: 1n, systemState: 1 }, balances)).toEqual({ completeSets: 5n, winningBalance: 0n, canRedeemCompleteSets: false, canRedeemWinningShares: false, canMigrateShares: true })
	})

	for (const questionOutcome of [0, 1, 2])
		test(`keeps resolved outcome ${questionOutcome.toString()} redeemable after a later universe fork`, () => {
			const market = { systemState: 0, universeForkTime: 9n, questionOutcome }
			const balances = { invalid: 5n, yes: 7n, no: 6n }
			const winningBalances = [balances.invalid, balances.yes, balances.no]
			const winningBalance = winningBalances[questionOutcome]
			if (winningBalance === undefined) throw new Error('Invalid outcome fixture')
			expect(marketSettlementPath(market)).toBe('redeem-winning-shares')
			expect(settlementAvailability(market, balances)).toEqual({ completeSets: 5n, winningBalance, canRedeemCompleteSets: false, canRedeemWinningShares: true, canMigrateShares: false })
			expect(settlementUnavailableReason('migrate-shares', market, balances)).toBe('The question resolved. Redeem your winning shares instead.')
			expect(settlementUnavailableReason('redeem-complete-set', market, balances)).toBe('The question resolved. Redeem your winning shares instead.')
			expect(marketSettlementPath({ ...market, systemState: 1 })).toBe('unavailable')
			expect(settlementAvailability({ ...market, systemState: 1 }, balances).canMigrateShares).toBe(false)
			expect(settlementUnavailableReason('redeem-winning-shares', { ...market, systemState: 1 }, balances)).toBe('The question is not operational, so its shares cannot be redeemed.')
		})

	test('allows many ready fork children while requiring missing children to be created singly', () => {
		const ready = { outcomeIndex: 1n, universeId: 11n, label: 'Ready', canonicalPool: `0x${'11'.repeat(20)}` as const }
		const missing = { outcomeIndex: 2n, universeId: 12n, label: 'Missing', canonicalPool: undefined }
		expect(forkMigrationBatchBlocker([ready, { ...ready, outcomeIndex: 3n }])).toBeUndefined()
		expect(forkMigrationBatchBlocker([missing])).toBeUndefined()
		expect(forkMigrationBatchBlocker([ready, missing])).toContain('Migrate into each such child universe separately.')
		// The picker marks a child universe that already holds the share as migrated, so the warning no longer asks the holder to remember it.
		expect(forkMigrationBatchWarning([missing, { ...missing, outcomeIndex: 3n }])).toContain('in a separate transaction')
		expect(forkMigrationBatchWarning([missing, { ...missing, outcomeIndex: 3n }])).not.toContain('do not select that child universe again')
		expect(forkMigrationBatchWarning([ready, missing])).toContain('Another share can migrate into those child universes together once their question ledgers are ready')
		expect(forkMigrationBatchWarning([ready, { ...ready, outcomeIndex: 3n }])).toBeUndefined()
	})

	test('blocks migration into a child universe without a pool until its fork branch is active', () => {
		const ready = { canonicalPool: `0x${'11'.repeat(20)}` as const, branchActive: true }
		const activeWithoutPool = { canonicalPool: undefined, branchActive: true }
		const inactive = { canonicalPool: undefined, branchActive: false }
		expect(forkMigrationBranchBlocker([ready, activeWithoutPool])).toBeUndefined()
		expect(forkMigrationBranchBlocker([inactive])).toContain('Activate this branch in the pool’s Fork tab')
		expect(forkMigrationBranchBlocker([ready, inactive])).toContain('Fork tab in Statoblast')
	})

	test('explains every settlement input that keeps simulation disabled', () => {
		const unit = { settlementRawCollateral: 10n ** 18n, shareTokenSupplyAttoShares: 10n ** 18n }
		// A missing or zero amount uses the same neutral reasons as the trade and liquidity tickets.
		expect(settlementInputBlocker('redeem-complete-set', undefined, 5n, undefined, [], 'YES', 1n, unit)).toBe('Enter an amount.')
		expect(settlementInputBlocker('redeem-complete-set', undefined, 5n, 0n, [], 'YES', 1n, unit)).toBe('Enter an amount greater than 0.')
		// The limit is stated in the field's unit, ETH, with the complete sets it corresponds to.
		expect(settlementInputBlocker('redeem-complete-set', undefined, 5n * 10n ** 18n, 6n * 10n ** 18n, [], 'YES', 1n, unit)).toBe('Enter no more than 5 ETH (your 5 complete sets).')
		expect(settlementInputBlocker('redeem-complete-set', undefined, 5n * 10n ** 18n, 1n, [], 'YES', 1n, { settlementRawCollateral: 5n * 10n ** 17n, shareTokenSupplyAttoShares: 10n ** 18n })).toBe('Amount too small to redeem any collateral.')
		expect(settlementInputBlocker('migrate-shares', undefined, 0n, undefined, [], 'YES', 1n, unit)).toContain('at least one child universe')
		expect(settlementInputBlocker('migrate-shares', undefined, 0n, undefined, [0n], 'YES', 0n, unit)).toBe('Your Yes balance is zero.')
		expect(settlementInputBlocker('redeem-winning-shares', 'The question has not resolved yet.', 0n, undefined, [], 'NO', 0n, unit)).toBe('The question has not resolved yet.')
	})

	test('points a closed market at the settlement step its state actually offers', () => {
		const open = { systemState: 0, universeForkTime: 0n, questionOutcome: 3 }
		expect(marketSettlementPath(open)).toBe('redeem-complete-sets')
		expect(marketSettlementPath({ ...open, questionOutcome: 1 })).toBe('redeem-winning-shares')
		expect(marketSettlementPath({ ...open, questionOutcome: 1, universeForkTime: 9n })).toBe('redeem-winning-shares')
		expect(marketSettlementPath({ ...open, universeForkTime: 9n, systemState: 1 })).toBe('migrate-shares')
		expect(marketSettlementPath({ ...open, systemState: 3 })).toBe('unavailable')
		expect(marketSettlementPath({ ...open, loadError: 'RPC failed.' })).toBe('unavailable')
		expect(ticketCopy.formatTradingEndedDetail('redeem-winning-shares')).toBe('Trading has ended for this market. Use Settlement to redeem.')
		expect(ticketCopy.formatTradingEndedDetail('migrate-shares')).toContain('migrate your shares to a child universe')
		expect(ticketCopy.formatTradingEndedDetail('unavailable')).not.toContain('Use Settlement')
		expect(liquidityCopy.formatRemovalGuidance(undefined, 3)).toContain('If you hold matching Invalid shares, you can sell insured shares on the Trade tab')
		expect(liquidityCopy.formatRemovalGuidance('redeem-complete-sets', 3)).toContain('hold them until the question resolves')
		expect(liquidityCopy.formatRemovalGuidance('redeem-winning-shares', 1)).not.toContain('until the question resolves')
		expect(liquidityCopy.formatRemovalGuidance('migrate-shares', 3)).toContain('migrate them to a child universe')
		expect(liquidityCopy.formatRemovalGuidance('unavailable', 3)).not.toContain('Settlement tab')
	})

	test('names the specific lifecycle or balance reason a settlement action is unavailable', () => {
		const open = { systemState: 0, universeForkTime: 0n, questionOutcome: 3 }
		const holdings = { invalid: 5n, yes: 7n, no: 6n }
		const empty = { invalid: 0n, yes: 0n, no: 0n }
		expect(settlementUnavailableReason('redeem-complete-set', open, holdings)).toBeUndefined()
		expect(settlementUnavailableReason('redeem-complete-set', open, empty)).toBe('You hold no complete sets. Redeeming needs equal Yes, No, and Invalid shares.')
		expect(settlementUnavailableReason('redeem-complete-set', open, undefined)).toBe('You hold no complete sets. Redeeming needs equal Yes, No, and Invalid shares.')
		expect(settlementUnavailableReason('redeem-complete-set', { ...open, universeForkTime: 1n }, holdings)).toBe('The universe forked; migrate your shares instead.')
		expect(settlementUnavailableReason('redeem-complete-set', { ...open, systemState: 1 }, holdings)).toBe('The question is not operational, so its shares cannot be redeemed.')
		expect(settlementUnavailableReason('redeem-winning-shares', open, holdings)).toBe('The question has not resolved yet.')
		expect(settlementUnavailableReason('redeem-winning-shares', { ...open, questionOutcome: 2 }, { ...holdings, no: 0n })).toBe('You hold no No shares to redeem.')
		expect(settlementUnavailableReason('redeem-winning-shares', { ...open, questionOutcome: 2 }, { ...holdings, no: 1n })).toBeUndefined()
		expect(settlementUnavailableReason('migrate-shares', open, holdings)).toBe('The universe has not forked, so there is nothing to migrate.')
		expect(settlementUnavailableReason('migrate-shares', { ...open, universeForkTime: 1n }, empty)).toBe('You hold no Yes, No, or Invalid shares to migrate.')
		expect(settlementUnavailableReason('migrate-shares', { ...open, universeForkTime: 1n }, holdings)).toBeUndefined()
		expect(settlementUnavailableReason('migrate-shares', { ...open, loadError: 'boom' }, holdings)).toBe('Market data is unavailable. Refresh the market.')
	})

	test('settlement reasons agree with the availability flags for every operation and lifecycle', () => {
		const open = { systemState: 0, universeForkTime: 0n, questionOutcome: 1 }
		const balances = { invalid: 5n, yes: 7n, no: 6n }
		const fixtures = [
			{ name: 'resolved and operational', market: open, balances },
			{ name: 'forked', market: { ...open, universeForkTime: 1n }, balances },
			{ name: 'forked and non-operational', market: { ...open, universeForkTime: 1n, systemState: 1 }, balances },
			{ name: 'non-operational', market: { ...open, systemState: 1 }, balances },
			{ name: 'unresolved', market: { ...open, questionOutcome: 3 }, balances },
			{ name: 'zero balances', market: open, balances: { invalid: 0n, yes: 0n, no: 0n } },
			{ name: 'zero winning balance', market: open, balances: { ...balances, yes: 0n } },
			{ name: 'balances not loaded', market: open, balances: undefined },
			{ name: 'load error', market: { ...open, loadError: 'boom' }, balances },
			{ name: 'forked load error', market: { ...open, universeForkTime: 1n, loadError: 'boom' }, balances },
		]
		const operations: readonly SettlementOperation[] = ['redeem-complete-set', 'redeem-winning-shares', 'migrate-shares']
		for (const fixture of fixtures) {
			const availability = settlementAvailability(fixture.market, fixture.balances)
			const flags: Readonly<Record<SettlementOperation, boolean>> = { 'redeem-complete-set': availability.canRedeemCompleteSets, 'redeem-winning-shares': availability.canRedeemWinningShares, 'migrate-shares': availability.canMigrateShares }
			for (const operation of operations) {
				expect({ fixture: fixture.name, operation, available: settlementUnavailableReason(operation, fixture.market, fixture.balances) === undefined }).toEqual({ fixture: fixture.name, operation, available: flags[operation] })
			}
		}
	})

	test('never presents unavailable settlement balances as zero', () => {
		const unit = { settlementRawCollateral: 10n ** 18n, shareTokenSupplyAttoShares: 10n ** 18n }
		expect(settlementBalanceLabel('disconnected', undefined, unit)).toBeUndefined()
		expect(settlementBalanceLabel('loading', 0n, unit)).toBeUndefined()
		expect(settlementBalanceLabel('error', 0n, unit)).toBeUndefined()
		expect(settlementBalanceStatus('disconnected', undefined, unit)).toBe('Connect a wallet to see your balance.')
		expect(settlementBalanceStatus('loading', 0n, unit)).toBe('Balance: Loading…')
		expect(settlementBalanceStatus('error', 0n, unit)).toBe('Balance: Unavailable')
		expect(settlementBalanceStatus('ready', 5n * 10n ** 18n, unit, 'YES')).toBe('Balance: 5.0000 Yes (5.00 ETH if the question resolves Yes)')
		expect(settlementBalanceLabel('ready', 5n * 10n ** 18n, unit)).toBe('5 ETH')
		expect(settlementBalanceLabel('ready', 5n * 10n ** 18n, unit, 'YES')).toBe('5.0000 Yes (5.00 ETH if the question resolves Yes)')
		expect(settlementBalanceLabel('ready', 5n * 10n ** 18n, unit, 'NO')).toBe('5.0000 No (5.00 ETH if the question resolves No)')
		expect(settlementBalanceLabel('ready', 5n * 10n ** 18n, unit, 'INVALID')).toBe('5.0000 Invalid (5.00 ETH if the question resolves Invalid)')
		// The settlement panel already says a forked market cannot redeem, so its balance line does not repeat it.
		expect(settlementBalanceLabel('ready', 5n * 10n ** 18n, { ...unit, questionOutcome: 3, universeForkTime: 1n }, 'YES')).toBe('5.0000 Yes (5.00 ETH if the question resolves Yes)')
	})
})
