/// <reference types="bun-types" />
import * as pricingCopy from '@zoltar/ui-core-shared/copy/pricing.js'
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { createWalletActions, expectWalletFixDescribesAction } from '@zoltar/ui-core-shared/tests/testUtils/walletActions.js'
import { WalletActionsProvider } from '@zoltar/ui-core-shared/components/WalletActionFix.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { ReportingSection } from '@zoltar/ui-statoblast-shared/features/reporting/components/ReportingSection.js'
import type { AccountState } from '@zoltar/ui-zoltar-shared/types/app.js'
import { describe, expect, test } from 'bun:test'
import { signal } from '@preact/signals'
import { act } from 'preact/test-utils'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { reportingButtonLabel, getClosestSection, getReportOutcomeSection, createReportingDetails, createDynamicReportingDetails, createNotStartedReportingDetails, createReportingForm, createProps, requireButton, amountInput, installReportingSectionTests } from './reportingSectionFixture.js'
import { ATTO_REP, rep } from './reportingSides.js'

describe('ReportingSection submission', () => {
	const { renderInteractiveSection, renderReportingSection, renderTracked } = installReportingSectionTests()

	test('shows the age of stale reporting inputs under the report title without blocking the report', async () => {
		const details = createReportingDetails({ currentTime: 150n, escalationEndTime: 1_000n })
		await renderReportingSection({ currentTimestamp: details.currentTime, reportingDetails: details, reportingForm: createReportingForm({ selectedOutcome: 'yes', reportAmount: '5' }), actionDataReadAt: Date.now() - 360_000 })
		const section = getClosestSection(within(document.body).getByRole('heading', { name: 'Report an outcome' }))

		expect(within(section).getByText('Data from 6m ago. Checked again before sending.')).toBeDefined()
		expectTransactionButtonEnabled(section, reportingButtonLabel('Yes'))
	})

	test.each([0n, 1n, 60n, 61n])('reserves report submission time without resolving early (%s)', async remaining => {
		const currentTime = 1000n - remaining
		const reportingDetails = createReportingDetails({ currentTime, escalationEndTime: 1000n, viewerWalletRepAllowanceAttoRep: rep(10n), viewerWalletRepBalanceAttoRep: rep(10n) })
		const reportingForm = createReportingForm({ selectedOutcome: 'yes', reportAmount: '5' })

		await renderReportingSection({ currentTimestamp: currentTime, reportingDetails, reportingForm })
		const button = within(document.body).getByRole('button', { name: /Report Yes/ })
		if (remaining > 60n) expectTransactionButtonEnabled(document.body, button.textContent ?? '')
		else expectTransactionButtonDisabled(document.body, button.textContent ?? '', 'The response window ends too soon to report. Wait for the result.')
		expect(within(document.body).queryByText('Resolved as Yes.')).toBeNull()
	})

	test.each([0n, 60n, 61n])('stops the approval when the report it unlocks can no longer be sent (%s)', async remaining => {
		const currentTime = 1000n - remaining
		const reportingDetails = createReportingDetails({ currentTime, escalationEndTime: 1000n, viewerWalletRepAllowanceAttoRep: 0n, viewerWalletRepBalanceAttoRep: rep(10n) })
		const reportingForm = createReportingForm({ selectedOutcome: 'yes', reportAmount: '5' })

		await renderReportingSection({ currentTimestamp: currentTime, reportingDetails, reportingForm })
		const approval = within(document.body).getByRole('button', { name: /^Approve/ })
		expect((approval as HTMLButtonElement).disabled).toBe(remaining <= 60n)
		if (remaining <= 60n) expect(document.body.textContent?.split('The response window ends too soon to report.')).toHaveLength(2)
	})

	test('does not render inline button-local reporting feedback when no reporting result is present', async () => {
		await renderReportingSection()

		const documentQueries = within(document.body)
		expect(documentQueries.queryByText('Reporting submitted')).toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Latest Reporting Action' })).toBeNull()
	})

	test('blocks every reporting input while the oracle price is unavailable', async () => {
		await renderReportingSection({ reportActionGuardMessage: 'Price expired', reportingForm: createReportingForm({ selectedOutcome: 'yes' }) })
		for (const input of document.body.querySelectorAll('input')) expect(input.disabled || input.closest('fieldset')?.disabled).toBe(true)
	})

	test('disables reporting when deterministic prerequisites are missing', async () => {
		await renderReportingSection({
			accountState: createAccountState({ address: undefined }),
			reportingForm: createReportingForm({
				reportAmount: '',
				selectedOutcome: 'no',
			}),
		})

		expectTransactionButtonDisabled(document.body, reportingButtonLabel('No'), 'Connect a wallet before reporting on a question.')
		expect(document.body.querySelector('button[title="Connect a wallet before claiming reporting deposits."]')).toBeNull()
	})

	test('blocks stale-price submission and links to the pool oracle recovery view', async () => {
		let openOracleCalls = 0
		const reason = pricingCopy.poolOraclePriceExpiredError
		await renderReportingSection({
			onOpenPriceOracle: () => {
				openOracleCalls += 1
			},
			reportActionGuardMessage: reason,
			reportingForm: createReportingForm({
				reportAmount: '1',
				selectedOutcome: 'no',
			}),
		})

		expectTransactionButtonDisabled(document.body, reportingButtonLabel('No'), 'A current security pool oracle price is required before reporting.')
		expect(within(getReportOutcomeSection()).getByRole('status').textContent).toContain(reason)
		expect(document.body.textContent?.match(new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).toHaveLength(1)
		fireEvent.click(within(document.body).getByRole('button', { name: 'Manage security pool price' }))
		expect(openOracleCalls).toBe(1)
	})

	for (const reason of ['This branch inherits a fixed question outcome; new reports are closed.', 'Resume the continuation game before reporting.']) {
		test(`blocks reports when ${reason}`, async () => {
			await renderReportingSection({ reportingDetails: createReportingDetails({ reportingBlockedReason: reason }), reportingForm: createReportingForm({ selectedOutcome: 'yes', reportAmount: '5' }) })
			expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'))
			expect(document.body.textContent).toContain(reason)
		})
	}

	test('blocks reporting when wallet REP is insufficient', async () => {
		await renderReportingSection({
			reportingDetails: createReportingDetails({
				viewerWalletRepBalanceAttoRep: 2n * ATTO_REP,
			}),
			reportingForm: createReportingForm({
				reportAmount: '5',
				selectedOutcome: 'yes',
			}),
		})
		expect(document.body.textContent?.includes('It does not spend wallet REP directly or require a wallet approval.')).toBe(false)
		expect(document.body.textContent?.includes('Paid from: wallet REP')).toBe(true)
		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'), 'Add 3\u00a0more\u00a0REP to this wallet before reporting.')
	})

	test('keeps wallet approval visible and disabled when its allowance is sufficient', async () => {
		const details = createReportingDetails({ viewerWalletRepAllowanceAttoRep: rep(100n), viewerWalletRepBalanceAttoRep: rep(100n) })
		await renderReportingSection({ reportingDetails: details, reportingForm: createReportingForm({ reportAmount: '10', selectedOutcome: 'yes' }) })
		expectTransactionButtonDisabled(document.body, 'Approval satisfied')
		expect(document.body.querySelector('table caption')?.textContent).toBe('After this report')
	})

	test.each(['not-started', 'active'] as const)('offers wallet REP approval to a %s ordinary-game participant without a vault', async status => {
		let approvalCalls = 0
		await renderInteractiveSection({
			onApproveReportingRep: () => {
				approvalCalls += 1
			},
			reportingDetails: (status === 'active' ? createReportingDetails : createNotStartedReportingDetails)({
				viewerWalletRepAllowanceAttoRep: 0n,
				viewerWalletRepBalanceAttoRep: rep(10n),
			}),
			reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
		})

		expect(document.body.textContent).toContain('Paid from: wallet REP')
		expect(document.body.textContent).not.toContain('Paid from: pool vault REP')
		expectTransactionButtonEnabled(document.body, 'Approve 5 REP')
		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'), 'Approve REP for this question before reporting.')
		const reportButton = within(document.body).getByRole('button', { name: /^Report Yes ·/ })
		const approvalButton = within(document.body).getByRole('button', { name: /^Approve [\d.]+ REP$/ })
		const reportAction = reportButton.closest('.tx-action')
		const actionRow = reportButton.closest('.actions')
		const disabledReason = document.getElementById(reportButton.getAttribute('aria-describedby') ?? '')
		// The approval prerequisite sits before the report it unlocks, in the same action region.
		expect(approvalButton.compareDocumentPosition(reportButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		expect(approvalButton.closest('.reporting-shared-action-region')).toBe(reportButton.closest('.reporting-shared-action-region'))
		expect(actionRow?.contains(disabledReason)).toBe(false)
		expect(reportAction?.contains(disabledReason)).toBe(false)
		expect(reportButton.closest('.reporting-shared-action-region')?.contains(disabledReason)).toBe(true)
		fireEvent.click(within(document.body).getByRole('button', { name: /^Approve [\d.]+ REP$/ }))
		expect(approvalCalls).toBe(1)
	})

	test('states the missing report amount, and a lock still takes priority over it', async () => {
		const details = createReportingDetails({ viewerWalletRepAllowanceAttoRep: 0n, viewerWalletRepBalanceAttoRep: rep(10n) })
		const form = createReportingForm({ reportAmount: '', selectedOutcome: 'yes' })
		const missing = await renderInteractiveSection({ reportingDetails: details, reportingForm: form })
		expect(document.body.querySelector('.reporting-shared-action-region')?.textContent).toContain('Enter a report amount.')
		await missing.cleanup()
		await renderInteractiveSection({ lockedReason: 'Reporting opens after market end.', reportingDetails: details, reportingForm: form })
		expect(document.body.textContent).toContain('Reporting opens after market end.')
		expect(document.body.textContent).not.toContain('Enter a report amount.')
		const approvalAmount = document.body.querySelector('.approval-amount-field input')
		if (!(approvalAmount instanceof HTMLInputElement)) throw new Error('Expected the approval amount field')
		expect(approvalAmount.disabled).toBe(true)
	})

	test('keeps approval messages out of the way of the wallet-report actions', async () => {
		await renderInteractiveSection({
			reportingDetails: createReportingDetails({ viewerWalletRepAllowanceAttoRep: 0n, viewerWalletRepBalanceAttoRep: rep(10n) }),
			reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
		})
		const approvalAmount = document.body.querySelector('.approval-amount-field input')
		if (!(approvalAmount instanceof HTMLInputElement)) throw new Error('Expected the approval amount field')
		await act(async () => {
			fireEvent.input(approvalAmount, { target: { value: '1' } })
		})
		const reportButton = within(document.body).getByRole('button', { name: reportingButtonLabel('Yes') })
		const approvalButton = within(document.body).getByRole('button', { name: /^Approve 1\sREP$/ })
		const row = reportButton.closest('.reporting-wallet-actions')
		expect(row).not.toBeNull()
		expect(approvalButton.closest('.reporting-wallet-actions')).toBe(row)
		const slot = row?.previousElementSibling
		expect(slot?.classList.contains('tx-action-feedback')).toBe(true)
		expect(slot?.textContent?.replaceAll('\u00a0', ' ')).toContain('more REP needed')
	})

	test('approves a custom wallet REP amount through the shared approval control', async () => {
		const approvedAmounts: Array<bigint | undefined> = []
		await renderInteractiveSection({
			onApproveReportingRep: amount => {
				approvedAmounts.push(amount)
			},
			reportingDetails: createReportingDetails({ viewerWalletRepAllowanceAttoRep: 0n, viewerWalletRepBalanceAttoRep: rep(10n) }),
			reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
		})
		const approvalAmount = document.body.querySelector('.approval-amount-field input')
		if (!(approvalAmount instanceof HTMLInputElement)) throw new Error('Expected the approval amount field')
		await act(async () => {
			fireEvent.input(approvalAmount, { target: { value: '8' } })
		})
		await act(async () => {
			fireEvent.click(within(document.body).getByRole('button', { name: /^Approve 8\sREP$/ }))
		})
		expect(approvedAmounts).toEqual([rep(8n)])
	})

	test('preserves the wallet-report action positions after REP approval', async () => {
		await renderInteractiveSection({
			reportingDetails: createReportingDetails({
				viewerWalletRepAllowanceAttoRep: rep(10n),
				viewerWalletRepBalanceAttoRep: rep(10n),
			}),
			reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
		})

		expect(within(document.body).queryByRole('button', { name: /Approve|REP approved/ })).toBeNull()
		expectTransactionButtonEnabled(document.body, 'Report Yes · 5 REP…')
	})

	test('keeps the network recovery visible before an outcome is selected', async () => {
		await renderReportingSection({ accountState: createAccountState({ chainId: '0x1' }) })
		expect(document.body.textContent).toContain('Switch to Sepolia')
	})

	test('keeps reporting disabled off Sepolia and shows the switch-network recovery', async () => {
		await renderReportingSection({
			accountState: createAccountState({ chainId: '0x1' }),
			reportingForm: createReportingForm({
				reportAmount: '1',
				selectedOutcome: 'yes',
			}),
		})

		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'))
		expect(document.body.textContent?.includes('Switch to Sepolia')).toBe(true)
	})

	test('shows the report submission pending label while the report action is in flight', async () => {
		await renderReportingSection({
			reportingActiveAction: 'reportOutcome',
			reportingForm: createReportingForm({
				reportAmount: '4',
				selectedOutcome: 'yes',
			}),
		})

		expect(document.body.textContent?.includes('Reporting Yes · 4 REP…')).toBe(true)
		expect(document.body.textContent?.includes('Loading…')).toBe(false)
	})

	test('disables reporting after the escalation timer ends', async () => {
		const reportingDetails = createDynamicReportingDetails()
		await renderReportingSection({
			currentTimestamp: reportingDetails.escalationEndTime + 1n,
			reportingDetails: createDynamicReportingDetails({
				currentTime: reportingDetails.escalationEndTime + 1n,
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByRole('radio', { name: /^Yes/ }).closest('fieldset')).toHaveProperty('disabled', true)
		expect(amountInput().disabled).toBe(true)
		expect((documentQueries.getByRole('button', { name: 'Max' }) as HTMLButtonElement).disabled).toBe(true)
		expect(requireButton(documentQueries.getByRole('button', { name: /^Take the lead/ })).disabled).toBe(true)
		expect(requireButton(documentQueries.getByRole('button', { name: /^Full reward share/ })).disabled).toBe(true)
		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'))
	})

	describe('wallet fixes', () => {
		const settlementProps = (accountState: AccountState) =>
			createProps({
				accountState,
				reportingDetails: createReportingDetails({ questionOutcome: 'yes', settlementState: 'resolved', parentWithdrawalEnabled: true }),
			})

		test('offers the connect fix in place of the report reason and connects from it', async () => {
			const { calls, walletActions } = createWalletActions()
			await renderTracked(
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection {...createProps({ accountState: createAccountState({ address: undefined }), reportingForm: createReportingForm({ reportAmount: '1', selectedOutcome: 'yes' }) })} />
				</WalletActionsProvider>,
			)
			const fix = expectWalletFixDescribesAction(document.body, reportingButtonLabel('Yes'), 'Connect wallet')
			expect(document.body.textContent).not.toContain('Connect a wallet before reporting on a question.')
			await act(() => fireEvent.click(fix))
			expect(calls).toEqual(['connect'])
		})

		test('describes the approval and the report by the one switch fix off Sepolia', async () => {
			const { walletActions } = createWalletActions()
			await renderTracked(
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection
						{...createProps({
							accountState: createAccountState({ chainId: '0x1' }),
							reportingDetails: createReportingDetails({ viewerWalletRepAllowanceAttoRep: 0n, viewerWalletRepBalanceAttoRep: rep(10n) }),
							reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
						})}
					/>
				</WalletActionsProvider>,
			)
			expect(within(document.body).getAllByRole('button', { name: 'Switch to Sepolia' })).toHaveLength(1)
			expectWalletFixDescribesAction(document.body, 'Approve REP', 'Switch to Sepolia')
			expectWalletFixDescribesAction(document.body, reportingButtonLabel('Yes'), 'Switch to Sepolia')
			// The fix sits with the actions it unlocks, after both of them.
			const switchButton = within(document.body).getByRole('button', { name: 'Switch to Sepolia' })
			const reportButton = within(document.body).getByRole('button', { name: reportingButtonLabel('Yes') })
			expect(reportButton.compareDocumentPosition(switchButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		})

		test('returns focus to the report action once the connect fix unblocks it', async () => {
			const accountState = signal<AccountState>(createAccountState({ address: undefined }))
			const walletActions = { isConnectingWallet: false, isManagingWallet: false, onConnect: () => undefined, onSwitchNetwork: () => undefined }
			const props = createProps({
				reportingDetails: createReportingDetails({}),
				reportingForm: createReportingForm({ reportAmount: '5', selectedOutcome: 'yes' }),
			})
			const Harness = () => (
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection {...props} accountState={accountState.value} />
				</WalletActionsProvider>
			)
			await renderTracked(<Harness />)
			const fix = expectWalletFixDescribesAction(document.body, reportingButtonLabel('Yes'), 'Connect wallet')
			fix.focus()
			await act(() => fireEvent.click(fix))
			fix.blur()
			await act(() => {
				accountState.value = createAccountState()
			})
			expectTransactionButtonEnabled(document.body, reportingButtonLabel('Yes'))
			expect(document.activeElement).toBe(within(document.body).getByRole('button', { name: reportingButtonLabel('Yes') }))
		})

		test('returns focus to the claim action once the connect fix unblocks it', async () => {
			const accountState = signal<AccountState>(createAccountState({ address: undefined }))
			const walletActions = { isConnectingWallet: false, isManagingWallet: false, onConnect: () => undefined, onSwitchNetwork: () => undefined }
			const Harness = () => (
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection {...settlementProps(accountState.value)} />
				</WalletActionsProvider>
			)
			await renderTracked(<Harness />)
			const fix = within(document.body).getByRole('button', { name: 'Connect wallet' })
			fix.focus()
			await act(() => fireEvent.click(fix))
			fix.blur()
			await act(() => {
				accountState.value = createAccountState()
			})
			expect(document.activeElement).toBe(within(document.body).getByRole('button', { name: /^Claim .* REP$/ }))
		})

		test('keeps an earlier reporting reason as text while the wallet is disconnected', async () => {
			const { walletActions } = createWalletActions()
			await renderTracked(
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection {...createProps({ accountState: createAccountState({ address: undefined }), reportActionGuardMessage: 'Price expired', reportingForm: createReportingForm({ reportAmount: '1', selectedOutcome: 'yes' }) })} />
				</WalletActionsProvider>,
			)
			expect(within(document.body).queryByRole('button', { name: 'Connect wallet' })).toBeNull()
			expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'))
		})

		test('describes the claim action with the connect fix', async () => {
			const { walletActions } = createWalletActions()
			await renderTracked(
				<WalletActionsProvider walletActions={walletActions}>
					<ReportingSection {...settlementProps(createAccountState({ address: undefined }))} />
				</WalletActionsProvider>,
			)
			expect(within(document.body).getAllByRole('button', { name: 'Connect wallet' })).toHaveLength(1)
			expectWalletFixDescribesAction(document.body, /^Claim .* REP$/, 'Connect wallet')
		})
	})
})
