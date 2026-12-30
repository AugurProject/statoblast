/// <reference types="bun-types" />
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { confirmed, installOracleHookTests, oracleReport, WALLET_ADDRESS, type OracleState } from './openOracleOperationsFixture.js'

describe('useOpenOracleOperations balance withdrawals', () => {
	const renderOracle = installOracleHookTests()

	test('keeps a failed post-settlement balance withdrawal visible and retryable', async () => {
		const settledReport = oracleReport({
			currentReporter: WALLET_ADDRESS,
			isDistributed: true,
			reportTimestamp: 1n,
			settlementTimestamp: 11n,
		})
		const loadOpenOracleWithdrawableBalances = mock(async () => ({ ethAttoEth: 7n, token1: 100n, token2: 25n }))
		let withdrawalAttempts = 0
		const withdrawOpenOracleBalance = mock(async () => {
			withdrawalAttempts += 1
			if (withdrawalAttempts === 1) throw new Error('wallet rejected withdrawal')
			return confirmed('withdrawBalance')
		})
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: async () => settledReport,
			loadOpenOracleWithdrawableBalances,
			withdrawOpenOracleBalance,
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleWithdrawableBalances).toEqual({ ethAttoEth: 7n, token1: 100n, token2: 25n }))

		await act(() => oracle.state().withdrawBalance('token1', 100n))
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
		expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n)

		await act(() => oracle.state().withdrawBalance('token1', 100n))
		expect(withdrawOpenOracleBalance).toHaveBeenCalledTimes(2)
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('success')
		expect(loadOpenOracleWithdrawableBalances.mock.calls.length).toBeGreaterThanOrEqual(2)
	})

	test('requires withdrawal reconfirmation when the reviewed balance changes', async () => {
		const settledReport = oracleReport({
			currentReporter: WALLET_ADDRESS,
			isDistributed: true,
			reportTimestamp: 1n,
			settlementTimestamp: 11n,
		})
		let currentBalances = { ethAttoEth: 7n, token1: 100n, token2: 25n }
		const preflightBalanceRefresh = createDeferred<typeof currentBalances>()
		let deferBalanceRefresh = false
		const loadOpenOracleWithdrawableBalances = mock(async () => (deferBalanceRefresh ? await preflightBalanceRefresh.promise : currentBalances))
		const withdrawOpenOracleBalance = mock(async (_client: unknown, _oracleAddress: Address, _token: Address, amount: bigint) => {
			expect(amount).toBe(125n)
			currentBalances = { ...currentBalances, token1: 0n }
			return confirmed('withdrawBalance')
		})
		const onTransactionFailed = mock(() => undefined)
		const onTransactionRequested = mock(() => undefined)
		const oracle = await renderOracle(
			{
				loadOpenOracleReportDetails: async () => settledReport,
				loadOpenOracleWithdrawableBalances,
				withdrawOpenOracleBalance,
			},
			{ onTransactionFailed, onTransactionRequested },
		)

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n))

		currentBalances = { ...currentBalances, token1: 125n }
		deferBalanceRefresh = true
		let withdrawalPromise = Promise.resolve()
		await act(async () => {
			withdrawalPromise = oracle.state().withdrawBalance('token1', 100n)
		})
		await waitFor(() => expect(oracle.state().openOracleWithdrawalBalanceChecking).toBe(true))
		const balanceLoadCount = loadOpenOracleWithdrawableBalances.mock.calls.length
		await act(() => oracle.state().withdrawBalance('token1', 100n))
		expect(loadOpenOracleWithdrawableBalances).toHaveBeenCalledTimes(balanceLoadCount)
		await act(async () => {
			preflightBalanceRefresh.resolve(currentBalances)
			await withdrawalPromise
		})
		deferBalanceRefresh = false

		expect(withdrawOpenOracleBalance).not.toHaveBeenCalled()
		expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(125n)
		expect(oracle.state().openOracleWithdrawalReviewMessage).toEqual({
			balance: 'token1',
			message: 'Your withdrawable REP balance changed. Try withdrawing the updated balance again.',
		})
		expect(oracle.state().openOracleActiveWithdrawalBalance).toBeUndefined()
		expect(onTransactionRequested).not.toHaveBeenCalled()
		expect(onTransactionFailed).not.toHaveBeenCalled()

		await act(() => oracle.state().withdrawBalance('token1', 125n))

		expect(withdrawOpenOracleBalance).toHaveBeenCalledTimes(1)
		expect(onTransactionRequested).toHaveBeenCalledTimes(1)
		expect(onTransactionFailed).not.toHaveBeenCalled()
		expect(oracle.state().openOracleWithdrawalReviewMessage).toBeUndefined()
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('success')
	})

	test('cancels an obsolete withdrawal preflight and reserves other Oracle actions while it is current', async () => {
		const settleableReport = oracleReport({
			currentReporter: WALLET_ADDRESS,
			currentTime: 12n,
			reportTimestamp: 1n,
			settlementTime: 10n,
		})
		const balances = { ethAttoEth: 7n, token1: 100n, token2: 25n }
		const deferredBalanceRefresh = createDeferred<typeof balances>()
		let deferBalanceRefresh = false
		const loadOpenOracleWithdrawableBalances = mock(async () => (deferBalanceRefresh ? await deferredBalanceRefresh.promise : balances))
		const settleOracleReport = mock(async () => confirmed('settle'))
		const withdrawOpenOracleBalance = mock(async () => confirmed('withdrawBalance'))
		const onTransactionRequested = mock(() => undefined)
		const onReportSettled = mock(() => undefined)
		const oracle = await renderOracle(
			{
				loadOpenOracleReportDetails: async () => settleableReport,
				loadOpenOracleWithdrawableBalances,
				settleOracleReport,
				withdrawOpenOracleBalance,
			},
			{ onReportSettled, onTransactionRequested },
		)

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n))

		deferBalanceRefresh = true
		let withdrawalPromise = Promise.resolve()
		await act(async () => {
			withdrawalPromise = oracle.state().withdrawBalance('token1', 100n)
		})
		await waitFor(() => expect(oracle.state().openOracleWithdrawalBalanceChecking).toBe(true))

		await act(() => oracle.state().settleReport())
		expect(settleOracleReport).not.toHaveBeenCalled()
		expect(onTransactionRequested).not.toHaveBeenCalled()

		await act(() => oracle.state().cancelWithdrawalBalanceCheck())
		expect(oracle.state().openOracleWithdrawalBalanceChecking).toBe(false)

		let settlementPromise = Promise.resolve()
		await act(async () => {
			settlementPromise = oracle.state().settleReport()
		})
		await waitFor(() => expect(settleOracleReport).toHaveBeenCalledTimes(1))

		await act(async () => {
			deferredBalanceRefresh.resolve(balances)
			await Promise.all([withdrawalPromise, settlementPromise])
		})

		expect(withdrawOpenOracleBalance).not.toHaveBeenCalled()
		expect(settleOracleReport).toHaveBeenCalledTimes(1)
		expect(onReportSettled).toHaveBeenCalledTimes(1)
		expect(onTransactionRequested).toHaveBeenCalledTimes(1)
		expect(oracle.state().openOracleActiveAction).toBeUndefined()
		expect(oracle.state().openOracleActiveWithdrawalBalance).toBeUndefined()
	})

	test('silently discards a withdrawal preflight when its enabled context changes before effects flush', async () => {
		const settledReport = oracleReport({
			currentReporter: WALLET_ADDRESS,
			isDistributed: true,
			reportTimestamp: 1n,
			settlementTimestamp: 11n,
		})
		const initialBalances = { ethAttoEth: 7n, token1: 100n, token2: 25n }
		const changedBalances = { ...initialBalances, token1: 125n }
		const deferredBalanceRefresh = createDeferred<typeof changedBalances>()
		let deferBalanceRefresh = false
		const loadOpenOracleWithdrawableBalances = mock(async () => (deferBalanceRefresh ? await deferredBalanceRefresh.promise : initialBalances))
		const withdrawOpenOracleBalance = mock(async () => confirmed('withdrawBalance'))
		const onTransactionRequested = mock(() => undefined)
		const oracle = await renderOracle(
			{
				loadOpenOracleReportDetails: async () => settledReport,
				loadOpenOracleWithdrawableBalances,
				withdrawOpenOracleBalance,
			},
			{ onTransactionRequested },
		)

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n))

		deferBalanceRefresh = true
		let withdrawalPromise = Promise.resolve()
		await act(async () => {
			withdrawalPromise = oracle.state().withdrawBalance('token1', 100n)
		})
		await waitFor(() => expect(oracle.state().openOracleWithdrawalBalanceChecking).toBe(true))

		await act(async () => {
			oracle.renderProps({ enabled: false })
			deferredBalanceRefresh.resolve(changedBalances)
			await withdrawalPromise
		})

		expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n)
		expect(oracle.state().openOracleWithdrawalReviewMessage).toBeUndefined()
		expect(oracle.state().openOracleActiveWithdrawalBalance).toBeUndefined()
		expect(withdrawOpenOracleBalance).not.toHaveBeenCalled()
		expect(onTransactionRequested).not.toHaveBeenCalled()
	})

	test('silently discards a withdrawal preflight when the selected report changes before it resolves', async () => {
		const settledReport = oracleReport({
			currentReporter: WALLET_ADDRESS,
			isDistributed: true,
			reportTimestamp: 1n,
			settlementTimestamp: 11n,
		})
		const initialBalances = { ethAttoEth: 7n, token1: 100n, token2: 25n }
		const changedBalances = { ...initialBalances, token1: 125n }
		const deferredBalanceRefresh = createDeferred<typeof changedBalances>()
		let deferBalanceRefresh = false
		const loadOpenOracleWithdrawableBalances = mock(async () => (deferBalanceRefresh ? await deferredBalanceRefresh.promise : initialBalances))
		const withdrawOpenOracleBalance = mock(async () => confirmed('withdrawBalance'))
		const onTransactionRequested = mock(() => undefined)
		const observedReviewMessages: Array<OracleState['openOracleWithdrawalReviewMessage']> = []
		const oracle = await renderOracle(
			{
				loadOpenOracleReportDetails: async () => settledReport,
				loadOpenOracleWithdrawableBalances,
				withdrawOpenOracleBalance,
			},
			{ onTransactionRequested },
			state => observedReviewMessages.push(state.openOracleWithdrawalReviewMessage),
		)

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleWithdrawableBalances?.token1).toBe(100n))

		deferBalanceRefresh = true
		let withdrawalPromise = Promise.resolve()
		await act(async () => {
			withdrawalPromise = oracle.state().withdrawBalance('token1', 100n)
		})
		await waitFor(() => expect(oracle.state().openOracleWithdrawalBalanceChecking).toBe(true))

		await act(async () => {
			oracle.state().setOpenOracleForm(current => ({ ...current, reportId: '2' }))
			deferredBalanceRefresh.resolve(changedBalances)
			await withdrawalPromise
		})

		expect(observedReviewMessages.every(message => message === undefined)).toBe(true)
		expect(oracle.state().openOracleActiveWithdrawalBalance).toBeUndefined()
		expect(withdrawOpenOracleBalance).not.toHaveBeenCalled()
		expect(onTransactionRequested).not.toHaveBeenCalled()
	})
})
