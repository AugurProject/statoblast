/// <reference types="bun-types" />
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { expectTransactionButtonDisabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { getDefaultOpenOracleFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { createOpenOracleReportDetails } from './openOracleReportFixture.js'
import { installOpenOracleSectionTests, REPORTER } from './openOracleSectionFixture.js'

describe('OpenOracleSection report lookup', () => {
	const { renderSection } = installOpenOracleSectionTests()

	test('renders selected report actions without readiness cards or visible blocker copy', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				currentTime: 100n,
				disputeDelay: 10n,
				reportTimestamp: 100n,
				settlementTime: 60n,
			}),
		})

		const documentQueries = within(document.body)
		expect(documentQueries.queryByText('Available')).toBeNull()
		expect(documentQueries.queryByText('Blocked')).toBeNull()
		expect(documentQueries.queryByText('Action Readiness')).toBeNull()
		expect(documentQueries.getByRole('heading', { name: 'Report actions' })).not.toBeNull()
		expect(documentQueries.queryByText(/^Blocked:/)).toBeNull()
		expect(document.body.querySelector('.open-oracle-report-stack')).not.toBeNull()
		expectTransactionButtonDisabled(document.body, 'Dispute & swap', 'This report is not ready to dispute.')
	})

	test('keeps the loaded report while a different report ID is typed and opens it only on submit', async () => {
		const formChanges: Array<Record<string, unknown>> = []
		const loadedReportIds: Array<string | undefined> = []
		await renderSection({
			activeView: 'selected-report',
			onLoadOracleReport: reportId => loadedReportIds.push(reportId),
			onOpenOracleFormChange: update => formChanges.push(update),
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '7' },
			openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 120n, disputeDelay: 10n, reportTimestamp: 100n, settlementTime: 60n }),
		})
		const documentQueries = within(document.body)
		const reportIdInput = documentQueries.getByLabelText('Report ID')
		expect(documentQueries.getByRole('button', { name: 'Refresh report' })).not.toBeNull()

		await act(() => {
			fireEvent.input(reportIdInput, { target: { value: '8' } })
		})
		// Typing is only a lookup draft: the loaded report stays on screen and nothing is reloaded yet.
		expect(formChanges).toEqual([])
		expect(loadedReportIds).toEqual([])
		expect(documentQueries.getByRole('heading', { name: 'Report #7' })).not.toBeNull()
		expect(documentQueries.getByRole('button', { name: 'Open report' })).not.toBeNull()

		await act(() => {
			fireEvent.input(reportIdInput, { target: { value: '7' } })
		})
		expect(documentQueries.getByRole('button', { name: 'Refresh report' })).not.toBeNull()

		await act(() => {
			fireEvent.input(reportIdInput, { target: { value: ' 8 ' } })
		})
		await act(() => {
			fireEvent.click(documentQueries.getByRole('button', { name: 'Open report' }))
		})
		expect(loadedReportIds).toEqual(['8'])
	})

	test('keeps blank and unsubmitted report lookups quiet', async () => {
		const first = await renderSection({
			activeView: 'selected-report',
			openOracleForm: getDefaultOpenOracleFormState(),
		})

		const documentQueries = within(document.body)
		expect(documentQueries.queryByText('Not checked')).toBeNull()
		expect(document.body.textContent?.includes('Refresh reports')).toBe(false)

		await first.cleanup()
		const second = await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '999' },
		})

		expect(within(document.body).queryByText('No report matches this ID. Try another report ID.')).toBeNull()

		await second.cleanup()
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '999' },
			openOracleReportLookupState: 'missing',
		})

		expect(within(document.body).getByText('No report matches this ID. Try another report ID.')).not.toBeNull()
	})

	test('does not let an older pending lookup block a replacement report ID', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '2' },
			openOracleReportLookupState: 'unknown',
		})

		const openReportButton = within(document.body).getByRole('button', { name: 'Open report' })
		expect(openReportButton.hasAttribute('disabled')).toBe(false)
		expect(within(document.body).queryByText('Loading…')).toBeNull()
	})
})
