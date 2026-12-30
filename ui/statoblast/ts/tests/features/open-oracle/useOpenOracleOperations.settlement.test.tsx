/// <reference types="bun-types" />
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import type { GlobalTransactionPresentation, TransactionIntent } from '@zoltar/ui-core-shared/types/components.js'
import type { OpenOracleReportDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { describe, expect, mock, test } from 'bun:test'
import { isValidElement } from 'preact'
import { act } from 'preact/test-utils'
import { confirmed, installOracleHookTests, oracleReport, REPORT_ID, STATE_HASH, WALLET_ADDRESS } from './openOracleOperationsFixture.js'

describe('useOpenOracleOperations settlement', () => {
	const renderOracle = installOracleHookTests()

	test('keeps equivalent numeric report IDs actionable after loading', async () => {
		const report = oracleReport({ currentReporter: WALLET_ADDRESS, currentTime: 11n, reportTimestamp: 1n, settlementTime: 10n })
		const settleOracleReport = mock(async () => confirmed('settle'))
		const oracle = await renderOracle({ loadOpenOracleReportDetails: async () => report, settleOracleReport })
		await act(() => oracle.state().loadOracleReport('0001'))
		expect(oracle.state().openOracleForm.reportId).toBe('1')
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID)
		await act(() => oracle.state().settleReport())
		expect(oracle.state().openOracleError).toBeUndefined()
		expect(settleOracleReport).toHaveBeenCalledTimes(1)
	})

	test('uses the canonical report scope and displays receipt prices in the loaded report token units', async () => {
		const report = oracleReport({ reportId: 7n, currentReporter: WALLET_ADDRESS, currentTime: 11n, reportTimestamp: 1n, settlementTime: 10n, token1Decimals: 6, token1Symbol: 'USDC', token2Decimals: 18, token2Symbol: 'REP' })
		const settleOracleReport = mock(async () => ({
			action: 'settle' as const,
			hash: STATE_HASH,
			priceSettlement: { status: 'accepted' as const, price: 3n * 10n ** 30n },
		}))
		const onTransactionRequested = mock((_intent: TransactionIntent) => undefined)
		const onTransactionPresented = mock((_presentation: GlobalTransactionPresentation) => undefined)
		const oracle = await renderOracle({ loadOpenOracleReportDetails: async () => report, settleOracleReport }, { onTransactionRequested, onTransactionPresented })
		await oracle.fillForm({ reportId: '07' })
		expect(oracle.state().openOracleForm.reportId).toBe('07')
		await act(() => oracle.state().settleReport())
		expect(oracle.state().openOracleError).toBeUndefined()
		expect(settleOracleReport).toHaveBeenCalledTimes(1)
		expect(onTransactionRequested).toHaveBeenCalledTimes(1)
		expect(onTransactionRequested).toHaveBeenCalledWith(expect.objectContaining({ scope: ['open-oracle-report:7'] }))
		const receipt = onTransactionPresented.mock.calls.at(-1)?.[0]
		expect(receipt?.title).toBe('Report #7 settled')
		const priceRow = receipt?.rows?.at(-1)
		expect(priceRow?.label).toBe('Pool price')
		expect(isValidElement(priceRow?.value) ? priceRow.value.props.children : priceRow?.value).toBe('3 REP per USDC')
	})

	test('retains the stale-price rejection in hook feedback and the transaction presentation', async () => {
		const report = oracleReport({ currentTime: 400n, currentReporter: WALLET_ADDRESS, reportTimestamp: 1n, settlementTime: 10n })
		let presentedTone: string | undefined
		const oracle = await renderOracle(
			{
				loadOpenOracleReportDetails: async () => report,
				settleOracleReport: async () => ({ action: 'settle', hash: STATE_HASH, priceSettlement: { status: 'rejected', reason: 'Report stale' } }),
			},
			{
				onTransactionPresented: presentation => {
					presentedTone = presentation.tone
				},
			},
		)
		await oracle.load()
		await act(() => oracle.state().settleReport())
		expect(presentedTone).toBe('warning')
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('warning')
		expect(oracle.state().openOracleFeedback?.status.detail).toBe('Price expired before settlement. Report a new price.')
	})

	test('settleReport ignores a stale post-success refresh after the selected report changes', async () => {
		const secondReportId = 2n
		const firstReportDetails = oracleReport({
			currentTime: 11n,
			settlementTime: 10n,
			currentReporter: WALLET_ADDRESS,
			reportId: REPORT_ID,
			reportTimestamp: 1n,
		})
		const secondReportDetails = oracleReport({
			currentTime: 11n,
			settlementTime: 10n,
			currentReporter: WALLET_ADDRESS,
			reportId: secondReportId,
			reportTimestamp: 1n,
		})
		const staleRefresh = createDeferred<OpenOracleReportDetails>()
		let firstReportLoadCount = 0
		const loadOpenOracleReportDetails = mock(async (_openOracleAddress: Address, reportId: bigint) => {
			if (reportId === REPORT_ID) {
				firstReportLoadCount += 1
				if (firstReportLoadCount <= 2) return firstReportDetails
				return await staleRefresh.promise
			}
			if (reportId === secondReportId) return secondReportDetails
			throw new Error(`Unexpected report ${reportId.toString()}`)
		})
		const settleOracleReport = mock(async () => confirmed('settle'))
		const oracle = await renderOracle({
			loadOpenOracleReportDetails,
			settleOracleReport,
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))

		let settlePromise = Promise.resolve()
		await act(async () => {
			settlePromise = oracle.state().settleReport()
		})

		await waitFor(() => expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(3))

		await oracle.fillForm({ reportId: secondReportId.toString() })

		await oracle.load(secondReportId)
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId))

		await act(async () => {
			staleRefresh.resolve(firstReportDetails)
			await settlePromise
		})

		expect(oracle.state().openOracleForm.reportId).toBe(secondReportId.toString())
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId)
		expect(settleOracleReport).toHaveBeenCalledTimes(1)
	})

	test('settleReport blocks a stale pre-write reload after the selected report changes', async () => {
		const secondReportId = 2n
		const firstReportDetails = oracleReport({
			currentTime: 11n,
			settlementTime: 10n,
			currentReporter: WALLET_ADDRESS,
			reportId: REPORT_ID,
			reportTimestamp: 1n,
		})
		const secondReportDetails = oracleReport({
			currentTime: 11n,
			settlementTime: 10n,
			currentReporter: WALLET_ADDRESS,
			reportId: secondReportId,
			reportTimestamp: 1n,
		})
		const stalePreflightReload = createDeferred<OpenOracleReportDetails>()
		let firstReportLoadCount = 0
		const loadOpenOracleReportDetails = mock(async (_openOracleAddress: Address, reportId: bigint) => {
			if (reportId === REPORT_ID) {
				firstReportLoadCount += 1
				if (firstReportLoadCount === 1) return firstReportDetails
				return await stalePreflightReload.promise
			}
			if (reportId === secondReportId) return secondReportDetails
			throw new Error(`Unexpected report ${reportId.toString()}`)
		})
		const settleOracleReport = mock(async () => confirmed('settle'))
		const oracle = await renderOracle({
			loadOpenOracleReportDetails,
			settleOracleReport,
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))

		let settlePromise = Promise.resolve()
		await act(async () => {
			settlePromise = oracle.state().settleReport()
		})

		await waitFor(() => expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(2))

		await oracle.fillForm({ reportId: secondReportId.toString() })

		await oracle.load(secondReportId)
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId))

		await act(async () => {
			stalePreflightReload.resolve(firstReportDetails)
			await settlePromise
		})

		expect(oracle.state().openOracleForm.reportId).toBe(secondReportId.toString())
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId)
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
		expect(oracle.state().openOracleFeedback?.status.detail).toBe('Selected report changed. Review the current report and try again.')
		expect(settleOracleReport).not.toHaveBeenCalled()
	})
})
