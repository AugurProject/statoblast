/// <reference types="bun-types" />
import { signal } from '@preact/signals'
import { GlobalTransactionPresentationProvider } from '@zoltar/ui-core-shared/components/GlobalTransactionPresentationContext.js'
import type { GlobalTransactionPresentation } from '@zoltar/ui-core-shared/types/components.js'
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { createWalletActions, expectWalletFixDescribesAction } from '@zoltar/ui-core-shared/tests/testUtils/walletActions.js'
import { WalletActionsProvider } from '@zoltar/ui-core-shared/components/WalletActionFix.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import type { OpenOracleReportDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'
import { getDefaultOpenOracleFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import type { AccountState } from '@zoltar/ui-zoltar-shared/types/app.js'
import { describe, expect, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { createOpenOracleReportDetails } from './openOracleReportFixture.js'
import { createOpenOracleSectionProps, expectPoliteFieldError, getDescriptionTexts, installOpenOracleSectionTests, REPORTER, TOKEN_UNITS, type OpenOracleSectionTestProps } from './openOracleSectionFixture.js'

describe('OpenOracleSection disputes', () => {
	const { renderSection, renderTracked } = installOpenOracleSectionTests()

	test('associates an invalid dispute amount with the affected field', async () => {
		const openOracleReportDetails = createOpenOracleReportDetails({
			currentAmount1: 10n * TOKEN_UNITS,
			currentAmount2: 5n * TOKEN_UNITS,
			currentReporter: REPORTER,
			currentTime: 200n,
			disputeDelay: 10n,
			escalationHalt: 20n * TOKEN_UNITS,
			multiplier: 20_000n,
			reportTimestamp: 100n,
			settlementTime: 200n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: {
				...getDefaultOpenOracleFormState(),
				disputeNewAmount2: 'not-a-number',
				reportId: openOracleReportDetails.reportId.toString(),
			},
			openOracleReportDetails,
		})

		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Dispute & swap' }))
		const dialog = documentQueries.getByRole('dialog', { name: 'Dispute & swap' })
		const dialogQueries = within(dialog)
		// Without flexible escalation the report fixes the base amount, so it is shown rather than entered.
		expect(dialog.querySelector('input[aria-label="New REPv2 amount"]')).toBeNull()
		expect(dialog.textContent).toContain('New REPv2 amount20.00 REPv2')
		const quoteTokenAmountInput = dialogQueries.getByLabelText('New WETH amount')
		expect(quoteTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		expect(document.getElementById('open-oracle-dispute-new-amount-2-error-7')).toBeNull()
		expect(dialog.textContent?.split('Enter a valid new WETH amount.')).toHaveLength(2)
		await act(() => {
			quoteTokenAmountInput.dispatchEvent(new Event('blur'))
		})
		expect(quoteTokenAmountInput.getAttribute('aria-invalid')).toBe('true')
		expect(quoteTokenAmountInput.getAttribute('aria-describedby')?.split(' ')[0]).toBe('open-oracle-dispute-new-amount-2-error-7')
		expect(expectPoliteFieldError('Enter a valid new WETH amount.').id).toBe('open-oracle-dispute-new-amount-2-error-7')
		expect(dialog.textContent?.split('Enter a valid new WETH amount.')).toHaveLength(2)
		expect(dialogQueries.getByRole('button', { name: 'Dispute & swap' }).getAttribute('aria-describedby')).toBe('open-oracle-dispute-new-amount-2-error-7')
		await act(() => {
			fireEvent.input(quoteTokenAmountInput, { target: { value: 'still-not-a-number' } })
		})
		expect(quoteTokenAmountInput.hasAttribute('aria-invalid')).toBe(false)
		expect(document.getElementById('open-oracle-dispute-new-amount-2-error-7')).toBeNull()
	})

	test('previews what a dispute pays, charges, and credits before submitting', async () => {
		const openOracleReportDetails = createOpenOracleReportDetails({
			currentAmount1: 10n * TOKEN_UNITS,
			currentAmount2: 5n * TOKEN_UNITS,
			currentReporter: REPORTER,
			currentTime: 200n,
			disputeDelay: 10n,
			escalationHalt: 20n * TOKEN_UNITS,
			feePercentage: 1_000_000n,
			multiplier: 20_000n,
			reportTimestamp: 100n,
			settlementTime: 200n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), disputeNewAmount2: '3', reportId: openOracleReportDetails.reportId.toString() },
			openOracleReportDetails,
		})
		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Dispute & swap' }))
		const dialog = documentQueries.getByRole('dialog', { name: 'Dispute & swap' })
		// There is no swap-token selector: the lower proposed price swaps out the base token.
		expect(dialog.querySelector('select')).toBeNull()
		expect(dialog.textContent).toContain('Token to swap outREPv2')
		expect(dialog.textContent).toContain('New price0.15 WETH per REPv2')
		// 20 new + 10 bought out + 1 fee (10% of 10) REPv2; the 3 WETH posted comes from the 5 WETH bought out.
		// Summary amounts use display rounding (payments round up like approvals); the exact amount stays in each value's title.
		const dialogText = dialog.textContent?.replaceAll(' ', ' ')
		expect(dialogText).toContain('You pay31.00 REPv2 + 0.00 WETH')
		expect(dialogText).toContain('Dispute fee (to current reporter)1.00 REPv2')
		expect(dialogText).toContain('Credited to your oracle balance2.00 WETH')
		expect(dialogText).toContain('Your new report20.00 REPv2 + 3.00 WETH')
		const youPayAmounts = within(dialog).getByText('You pay').parentElement?.querySelectorAll('.open-oracle-token-amount')
		expect([...(youPayAmounts ?? [])].map(amount => amount.textContent)).toEqual(['31.00\u00a0REPv2', '+\u00a00.00\u00a0WETH'])
		expect(youPayAmounts?.[0]?.querySelector('[title]')?.getAttribute('title')).toBe('31 REPv2')
		// The payment rounds up like the approval controls, so it never reads below the approval it requires.
		expect(dialogText).toContain('Required REPv231.00 REPv2')
	})

	test('shows a fixed base amount as a read-only value with its hint below and keeps pending prose out of the value font', async () => {
		const openOracleReportDetails = createOpenOracleReportDetails({
			currentAmount1: 10n * TOKEN_UNITS,
			currentAmount2: 5n * TOKEN_UNITS,
			currentReporter: REPORTER,
			currentTime: 200n,
			disputeDelay: 10n,
			escalationHalt: 20n * TOKEN_UNITS,
			multiplier: 20_000n,
			reportTimestamp: 100n,
			settlementTime: 200n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: openOracleReportDetails.reportId.toString() },
			openOracleReportDetails,
		})
		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Dispute & swap' }))
		const dialog = documentQueries.getByRole('dialog', { name: 'Dispute & swap' })
		const fixedAmountField = within(dialog).getByText('New REPv2 amount').parentElement
		expect(fixedAmountField?.querySelector('.field-read-only-value')?.textContent).toBe('20.00 REPv2')
		expect(fixedAmountField?.querySelector('.field-read-only-value [title]')?.getAttribute('title')).toBe('20 REPv2')
		const hint = within(dialog).getByText('Set by the report’s dispute rules.')
		expect(hint.classList.contains('field-hint')).toBe(true)
		expect(hint.closest('.field-read-only-value, strong')).toBeNull()
		// Without a valid quote amount the swap token is still pending; its explanation is prose, not a value.
		const pendingSwapToken = within(dialog).getByText('Determined by the new price')
		expect(pendingSwapToken.closest('strong')).toBeNull()
	})

	test('rounds a fractional fixed base amount for display and keeps the exact amount in its title', async () => {
		const openOracleReportDetails = createOpenOracleReportDetails({
			currentAmount1: 3_333_333_333_333_333_333n,
			reportId: 8n,
			currentAmount2: 5n * TOKEN_UNITS,
			currentReporter: REPORTER,
			currentTime: 200n,
			disputeDelay: 10n,
			escalationHalt: 20n * TOKEN_UNITS,
			multiplier: 200n,
			reportTimestamp: 100n,
			settlementTime: 200n,
		})
		await renderSection({
			activeView: 'selected-report',
			openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: openOracleReportDetails.reportId.toString() },
			openOracleReportDetails,
		})
		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Dispute & swap' }))
		const dialog = documentQueries.getByRole('dialog', { name: 'Dispute & swap' })
		const fixedAmountValue = within(dialog).getByText('New REPv2 amount').parentElement?.querySelector('.field-read-only-value .currency-value')
		expect(fixedAmountValue?.textContent).toBe('≈ 6.67 REPv2')
		expect(fixedAmountValue?.getAttribute('title')).toBe('6.666666666666666666 REPv2')
	})

	test('hides a revealed dispute amount error when another report is selected', async () => {
		const createDisputedReport = (reportId: bigint) =>
			createOpenOracleReportDetails({
				currentAmount1: 10n * TOKEN_UNITS,
				currentAmount2: 5n * TOKEN_UNITS,
				currentReporter: REPORTER,
				currentTime: 200n,
				disputeDelay: 10n,
				escalationHalt: 20n * TOKEN_UNITS,
				multiplier: 20_000n,
				reportId,
				reportTimestamp: 100n,
				settlementTime: 200n,
			})
		const renderReport = (openOracleReportDetails: OpenOracleReportDetails) => (
			<OpenOracleSection
				{...createOpenOracleSectionProps({
					activeView: 'selected-report',
					openOracleForm: { ...getDefaultOpenOracleFormState(), disputeNewAmount2: 'not-a-number', reportId: openOracleReportDetails.reportId.toString() },
					openOracleReportDetails,
				})}
			/>
		)
		const renderedComponent = await renderTracked(renderReport(createDisputedReport(7n)))
		const documentQueries = within(document.body)
		fireEvent.click(documentQueries.getByRole('button', { name: 'Dispute & swap' }))
		const firstInput = within(documentQueries.getByRole('dialog', { name: 'Dispute & swap' })).getByLabelText('New WETH amount')
		await act(() => {
			firstInput.dispatchEvent(new Event('blur'))
		})
		expect(document.getElementById('open-oracle-dispute-new-amount-2-error-7')).not.toBeNull()

		await act(() => {
			render(renderReport(createDisputedReport(8n)), renderedComponent.container)
		})
		const nextInput = within(documentQueries.getByRole('dialog', { name: 'Dispute & swap' })).getByLabelText('New WETH amount')
		expect(nextInput.hasAttribute('aria-invalid')).toBe(false)
		expect(document.getElementById('open-oracle-dispute-new-amount-2-error-8')).toBeNull()
	})

	test('automatically disables the dispute launcher when its submission reserve starts', async () => {
		await withFakeClock(async clock => {
			await renderSection({
				activeView: 'selected-report',
				openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 100n, disputeDelay: 0n, reportTimestamp: 100n, settlementTime: 61n, timeType: true }),
			})
			const page = within(document.body)
			expectTransactionButtonEnabled(document.body, 'Dispute & swap')
			await clock.advance(1000)
			expectTransactionButtonDisabled(document.body, 'Dispute & swap')
			expect(getDescriptionTexts(page.getByRole('button', { name: 'Dispute & swap' })).join(' ')).toContain('Dispute window ends too soon')
			expectTransactionButtonDisabled(document.body, 'Settle report')
		})
	})

	test('closes the dispute form only after the matching dispute succeeds', async () => {
		const presentation = signal<GlobalTransactionPresentation | undefined>(undefined)
		const result = signal<OpenOracleSectionTestProps['openOracleResult']>(undefined)
		function Harness() {
			return (
				<GlobalTransactionPresentationProvider transaction={presentation.value}>
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							activeView: 'selected-report',
							openOracleResult: result.value,
							openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 200n, disputeDelay: 10n, reportTimestamp: 100n, settlementTime: 200n }),
						})}
					/>
				</GlobalTransactionPresentationProvider>
			)
		}
		await renderTracked(<Harness />)
		const page = within(document.body)
		await act(() => {
			fireEvent.click(page.getByRole('button', { name: 'Dispute & swap' }))
		})
		expect(page.getByRole('dialog')).not.toBeNull()
		await act(() => {
			presentation.value = { tone: 'pending', title: 'Dispute pending', operationKey: 'dispute', hash: '0x01' }
		})
		await act(() => {
			result.value = { action: 'dispute', hash: '0x01' }
			presentation.value = { tone: 'success', title: 'Dispute confirmed', operationKey: 'dispute', hash: '0x01' }
		})
		expect(page.queryByRole('dialog')).toBeNull()
	})

	for (const [dialogName, launcherName, report] of [
		['Dispute & swap', 'Dispute & swap', { currentAmount1: 10n * TOKEN_UNITS, currentAmount2: 5n * TOKEN_UNITS, currentReporter: REPORTER, currentTime: 200n, disputeDelay: 10n, escalationHalt: 20n * TOKEN_UNITS, multiplier: 20_000n, reportTimestamp: 100n, settlementTime: 200n }],
	] as const)
		for (const [blockedAccount, fixLabel] of [
			[createAccountState({ address: undefined }), 'Connect wallet'],
			[createAccountState({ chainId: '0x1' }), 'Switch to Sepolia'],
		] as const)
			test(`offers the ${fixLabel} fix inside the ${dialogName} dialog when the wallet changes while it is open`, async () => {
				const { calls, walletActions } = createWalletActions()
				const section = (accountState: AccountState) => (
					<WalletActionsProvider walletActions={walletActions}>
						<OpenOracleSection
							{...createOpenOracleSectionProps({ accountState, activeView: 'selected-report', openOracleForm: { ...getDefaultOpenOracleFormState(), disputeNewAmount1: '11', disputeNewAmount2: '7', reportId: '7' }, openOracleReportDetails: createOpenOracleReportDetails(report), openOracleReportLookupState: 'ready' })}
						/>
					</WalletActionsProvider>
				)
				const rendered = await renderTracked(section(createAccountState()))
				await act(() => {
					fireEvent.click(within(document.body).getByRole('button', { name: launcherName }))
				})
				await act(() => {
					render(section(blockedAccount), rendered.container)
				})
				const dialog = within(document.body).getByRole('dialog', { name: dialogName })
				expect(within(dialog).getAllByRole('button', { name: fixLabel })).toHaveLength(1)
				const fix = expectWalletFixDescribesAction(dialog, dialogName, fixLabel)
				await act(() => {
					fireEvent.click(fix)
				})
				expect(calls).toEqual([fixLabel === 'Connect wallet' ? 'connect' : 'switch'])
			})
})
