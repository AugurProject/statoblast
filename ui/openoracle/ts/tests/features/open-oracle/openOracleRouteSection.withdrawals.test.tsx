/// <reference types="bun-types" />
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import * as openOracleCopy from '@zoltar/ui-statoblast-shared/copy/openOracle.js'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'
import { describe, expect, mock, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { createOpenOracleReportDetails } from './openOracleReportFixture.js'
import { createOpenOracleSectionProps, installOpenOracleSectionTests, REPORTER, TOKEN_UNITS } from './openOracleSectionFixture.js'

describe('OpenOracleSection withdrawals', () => {
	const { renderSection, renderTracked } = installOpenOracleSectionTests()

	test('does not claim oracle balances are empty before their lookup completes', async () => {
		const props = createOpenOracleSectionProps({ activeView: 'selected-report', openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, isDistributed: true, reportTimestamp: 100n, settlementTimestamp: 160n }) })
		const rendered = await renderTracked(<OpenOracleSection {...props} />)
		const queries = within(rendered.container)
		expect(queries.queryByText(openOracleCopy.noOracleBalances) === null).toBe(true)
		expect(queries.getByText(openOracleCopy.loadingOracleBalances)).not.toBeNull()
		await act(() => {
			render(<OpenOracleSection {...props} openOracleWithdrawableBalancesLoading />, rendered.container)
		})
		expect(queries.queryByText(openOracleCopy.noOracleBalances) === null).toBe(true)
		expectTransactionButtonDisabled(document.body, 'Withdraw ETH', openOracleCopy.loadingOracleBalances)
		await act(() => {
			render(<OpenOracleSection {...props} openOracleWithdrawableBalances={{ ethAttoEth: 0n, token1: 0n, token2: 0n }} />, rendered.container)
		})
		expect(queries.getByText(openOracleCopy.noOracleBalances)).not.toBeNull()
		expect(queries.queryByText(openOracleCopy.loadingOracleBalances)).toBeNull()
		// Every withdraw button stays in place, disabled with the shared reason, rather than disappearing at a zero balance.
		for (const symbol of ['ETH', props.openOracleReportDetails?.token1Symbol, props.openOracleReportDetails?.token2Symbol]) expectTransactionButtonDisabled(document.body, `Withdraw ${symbol ?? ''}`, openOracleCopy.noOracleBalances)
	})

	test('shows independent credited-balance withdrawals after settlement', async () => {
		const withdrawnBalances: string[] = []
		const reportDetails = createOpenOracleReportDetails({
			currentReporter: REPORTER,
			isDistributed: true,
			reportTimestamp: 100n,
			settlementTimestamp: 160n,
		})
		await renderSection({
			activeView: 'selected-report',
			onWithdrawOpenOracleBalance: balance => withdrawnBalances.push(balance),
			openOracleReportDetails: reportDetails,
			openOracleWithdrawableBalances: { ethAttoEth: 7n * TOKEN_UNITS, token1: 100n * TOKEN_UNITS, token2: 0n },
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByText('Your oracle balances')).not.toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Report actions' })).toBeNull()
		fireEvent.click(documentQueries.getByRole('button', { name: 'Withdraw ETH' }))
		expect(documentQueries.queryByRole('dialog')).toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Transaction review' })).toBeNull()
		expectTransactionButtonDisabled(document.body, `Withdraw ${reportDetails.token2Symbol}`, openOracleCopy.nothingToWithdraw)
		expect(withdrawnBalances).toEqual(['ethAttoEth'])
	})

	test('shows pending copy only for the balance being withdrawn', async () => {
		const reportDetails = createOpenOracleReportDetails({
			currentReporter: REPORTER,
			isDistributed: true,
			reportTimestamp: 100n,
			settlementTimestamp: 160n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleActiveAction: 'withdrawBalance',
			openOracleActiveWithdrawalBalance: 'ethAttoEth',
			openOracleReportDetails: reportDetails,
			openOracleWithdrawableBalances: { ethAttoEth: 7n, token1: 100n, token2: 0n },
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByRole('button', { name: 'Withdrawing ETH…' })).not.toBeNull()
		expect(documentQueries.getByRole('button', { name: `Withdraw ${reportDetails.token1Symbol}` })).not.toBeNull()
		expectTransactionButtonDisabled(document.body, `Withdraw ${reportDetails.token1Symbol}`)
	})

	test('shows changed-balance recovery beside the withdrawal action', async () => {
		const reportDetails = createOpenOracleReportDetails({
			currentReporter: REPORTER,
			isDistributed: true,
			reportTimestamp: 100n,
			settlementTimestamp: 160n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: reportDetails,
			openOracleWithdrawalReviewMessage: {
				balance: 'token1',
				message: 'Your withdrawable REPv2 balance changed. Try withdrawing the updated balance again.',
			},
			openOracleWithdrawableBalances: { ethAttoEth: 0n, token1: 125n * TOKEN_UNITS, token2: 0n },
		})

		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Withdraw REPv2' }))

		expect(documentQueries.queryByRole('dialog')).toBeNull()
		expect(documentQueries.getByRole('alert').textContent).toContain('Your withdrawable REPv2 balance changed. Try withdrawing the updated balance again.')
		expectTransactionButtonEnabled(document.body, 'Withdraw REPv2')
	})

	test('cancels an in-progress withdrawal balance check when leaving the report', async () => {
		const cancelWithdrawalBalanceCheck = mock(() => undefined)
		const reportDetails = createOpenOracleReportDetails({
			currentReporter: REPORTER,
			isDistributed: true,
			reportTimestamp: 100n,
			settlementTimestamp: 160n,
		})
		const renderedComponent = await renderSection({
			activeView: 'selected-report',
			onCancelOpenOracleWithdrawalBalanceCheck: cancelWithdrawalBalanceCheck,
			openOracleReportDetails: reportDetails,
			openOracleWithdrawableBalances: { ethAttoEth: 7n * TOKEN_UNITS, token1: 0n, token2: 0n },
		})

		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Withdraw ETH' }))
		await renderedComponent.cleanup()

		expect(cancelWithdrawalBalanceCheck).toHaveBeenCalledTimes(1)
		expect(documentQueries.queryByRole('dialog', { name: 'Withdraw ETH' })).toBeNull()
	})

	test('shows a terminal balance-load error without stale loading copy', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				initialReporter: REPORTER,
				isDistributed: true,
				reportTimestamp: 100n,
				settlementTimestamp: 160n,
			}),
			openOracleWithdrawableBalancesError: 'Failed to load OpenOracle balances',
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByText('Failed to load OpenOracle balances')).not.toBeNull()
		expect(documentQueries.queryByText(openOracleCopy.loadingOracleBalances)).toBeNull()
	})
})
