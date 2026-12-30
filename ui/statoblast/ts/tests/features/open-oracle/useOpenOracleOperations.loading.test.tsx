/// <reference types="bun-types" />
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import type { OpenOracleReportDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { installOracleHookTests, oracleReport, REPORT_ID } from './openOracleOperationsFixture.js'

describe('useOpenOracleOperations report loading', () => {
	const renderOracle = installOracleHookTests()

	test('uses consistent OpenOracle capitalization in disconnected-wallet recovery', async () => {
		const oracle = await renderOracle({}, { accountAddress: undefined })

		await act(() => oracle.state().approveToken1(1n))

		expect(oracle.state().openOracleFeedback?.status.detail).toBe('Connect a wallet before operating OpenOracle.')
	})

	test('distinguishes unsubmitted, missing, and failed report lookups', async () => {
		const secondReportId = 2n
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async (_openOracleAddress: Address, reportId: bigint) => {
				if (reportId === REPORT_ID) throw Object.assign(new Error(`Oracle report #${reportId.toString()} does not exist`), { name: 'OpenOracleReportMissingError' })
				throw new Error('RPC unavailable')
			}),
		})

		expect(oracle.state().openOracleReportLookupState).toBe('unknown')
		await oracle.fillForm({ reportId: REPORT_ID.toString() })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')

		await oracle.load()
		expect(oracle.state().openOracleReportLookupState).toBe('missing')
		expect(oracle.state().openOracleError).toBeUndefined()

		await oracle.fillForm({ reportId: secondReportId.toString() })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')

		await oracle.load(secondReportId)
		expect(oracle.state().openOracleReportLookupState).toBe('load-failed')
		expect(oracle.state().openOracleError).toContain('RPC unavailable')

		await oracle.fillForm({ reportId: '3' })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')
		expect(oracle.state().openOracleError).toBeUndefined()
	})

	test('keeps a replacement report load independent from an older pending request', async () => {
		const secondReportId = 2n
		const firstReportLoad = createDeferred<OpenOracleReportDetails>()
		const secondReportLoad = createDeferred<OpenOracleReportDetails>()
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async (_openOracleAddress: Address, reportId: bigint) => {
				if (reportId === REPORT_ID) return await firstReportLoad.promise
				if (reportId === secondReportId) return await secondReportLoad.promise
				throw new Error(`Unexpected report ${reportId.toString()}`)
			}),
		})

		let firstLoadPromise = Promise.resolve()
		await act(async () => {
			firstLoadPromise = oracle.state().loadOracleReport(REPORT_ID.toString())
		})
		await waitFor(() => expect(oracle.state().openOracleReportLookupState).toBe('loading'))

		await oracle.fillForm({ reportId: secondReportId.toString() })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')

		let secondLoadPromise = Promise.resolve()
		await act(async () => {
			secondLoadPromise = oracle.state().loadOracleReport(secondReportId.toString())
		})
		await waitFor(() => expect(oracle.state().openOracleReportLookupState).toBe('loading'))

		await act(async () => {
			secondReportLoad.resolve(oracleReport({ reportId: secondReportId }))
			await secondLoadPromise
		})
		expect(oracle.state().openOracleReportLookupState).toBe('ready')
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId)

		await act(async () => {
			firstReportLoad.resolve(oracleReport())
			await firstLoadPromise
		})
		expect(oracle.state().openOracleReportLookupState).toBe('ready')
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId)
	})

	test('invalidates loaded report state when the selected report ID changes', async () => {
		const reportDetails = oracleReport()
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async () => reportDetails),
		})

		await oracle.load()
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID)
		expect(oracle.state().openOracleReportLookupState).toBe('ready')

		await oracle.fillForm({ reportId: '2' })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')
		expect(oracle.state().openOracleReportDetails).toBeUndefined()
		expect(oracle.state().openOracleError).toBeUndefined()
	})

	test('clears stale details for a direct replacement load and ignores it after the selection is cleared', async () => {
		const secondReportId = 2n
		const secondReportLoad = createDeferred<OpenOracleReportDetails>()
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async (_openOracleAddress: Address, reportId: bigint) => {
				if (reportId === REPORT_ID) return oracleReport()
				if (reportId === secondReportId) return await secondReportLoad.promise
				throw new Error(`Unexpected report ${reportId.toString()}`)
			}),
		})

		await oracle.load()
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID)

		let replacementLoadPromise = Promise.resolve()
		await act(async () => {
			replacementLoadPromise = oracle.state().loadOracleReport(secondReportId.toString())
		})
		await waitFor(() => expect(oracle.state().openOracleReportLookupState).toBe('loading'))
		expect(oracle.state().openOracleForm.reportId).toBe(secondReportId.toString())
		expect(oracle.state().openOracleReportDetails).toBeUndefined()

		await oracle.fillForm({ reportId: '' })
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')

		await act(async () => {
			secondReportLoad.resolve(oracleReport({ reportId: secondReportId }))
			await replacementLoadPromise
		})
		expect(oracle.state().openOracleForm.reportId).toBe('')
		expect(oracle.state().openOracleReportDetails).toBeUndefined()
		expect(oracle.state().openOracleReportLookupState).toBe('unknown')
	})
})
