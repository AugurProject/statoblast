/// <reference types="bun-types" />
import { getDecimalSeparatorError } from '@zoltar/ui-core-shared/forms/decimal.js'
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { ReportingSection } from '@zoltar/ui-statoblast-shared/features/reporting/components/ReportingSection.js'
import type { ReportingFormState } from '@zoltar/ui-statoblast-shared/types/app.js'
import { describe, expect, test } from 'bun:test'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { reportingButtonLabel, getReportOutcomeSection, createDeposit, createReportingDetails, createDynamicReportingDetails, createNotStartedReportingDetails, createReportingForm, createProps, requireButton, amountInput, installReportingSectionTests } from './reportingSectionFixture.js'
import { rep, side, sides } from './reportingSides.js'

describe('ReportingSection outcome and amount form', () => {
	const { renderInteractiveSection, renderReportingSection } = installReportingSectionTests()

	test('starts unselected until the user explicitly chooses an outcome side', async () => {
		await renderReportingSection({})
		const queries = within(document.body)
		const options = queries.getAllByRole('radio')
		expect(options).toHaveLength(3)
		expect(options.every(option => option instanceof HTMLInputElement && !option.checked)).toBe(true)
		expect(queries.getByText('Select an outcome side above to enable reporting.')).toBeDefined()
	})

	test('renders the active report form without a duplicate lifecycle overview', async () => {
		await renderReportingSection({ reportingForm: createReportingForm({ reportAmount: '3', selectedOutcome: 'yes' }) })
		const queries = within(document.body)
		expect(document.body.querySelector('[aria-current=step]')).toBeNull()
		expect(queries.getByRole('radio', { name: /^Yes/ })).toHaveProperty('checked', true)
		expect(queries.queryByRole('button', { name: /^Min/ })).toBeNull()
		expect(queries.getByRole('button', { name: /^Take the lead/ })).toBeDefined()
		expect(queries.getByRole('button', { name: /^Full reward share/ })).toBeDefined()
		expect(queries.queryByRole('heading', { name: 'Claim your REP' })).toBeNull()
	})

	test('omits empty positions and duplicate outcome-selection hints', async () => {
		const details = createReportingDetails()
		details.sides = details.sides.map(side => ({ ...side, userDeposits: [] }))
		await renderReportingSection({ reportingDetails: details })
		expect(within(document.body).queryByRole('heading', { name: 'Your positions' })).toBeNull()
		expect(document.body.textContent?.match(/Select an outcome side/g)).toHaveLength(1)
		expect(document.body.querySelector('.reporting-shared-action-region')?.textContent).toContain('Select an outcome side')
		expect(Array.from(document.querySelectorAll('p.detail')).some(element => element.textContent === '')).toBe(false)
	})

	test('disables the outcome picker when reporting is locked', async () => {
		await renderReportingSection({ lockedReason: 'Checking the response window' })
		expect(document.body.querySelector('fieldset.statoblast-report-outcomes')).toHaveProperty('disabled', true)
	})

	// The contracts accept reporting once block.timestamp >= the question end time.

	test('keeps the form hidden until the exact question end timestamp', async () => {
		const reportingDetails = createNotStartedReportingDetails()
		const rendered = await renderReportingSection({ currentTimestamp: 99n, reportingDetails })
		expect(within(document.body).queryByRole('textbox', { name: /^Report amount/ })).toBeNull()
		await act(() => render(h(ReportingSection, createProps({ currentTimestamp: 100n, reportingDetails })), rendered.container))
		expect(within(document.body).getByRole('textbox', { name: /^Report amount/ })).toBeDefined()
	})

	test('keeps the outcome picker in the report form while reporting details load', async () => {
		await renderReportingSection({ reportingDetails: undefined, loadingReportingDetails: true })
		const form = within(getReportOutcomeSection())
		expect(form.getAllByRole('radio')).toHaveLength(3)
		expect(getReportOutcomeSection().querySelector('fieldset.statoblast-report-outcomes')).toHaveProperty('disabled', true)
		expect(form.getByRole('textbox', { name: /^Report amount/ })).toHaveProperty('disabled', true)
	})

	test('updates the report button label when the user chooses an outcome', async () => {
		const updates: Partial<ReportingFormState>[] = []
		await renderInteractiveSection({ onReportingFormChange: update => updates.push(update) })
		const queries = within(document.body)
		const options = queries.getAllByRole('radio')
		expect(new Set(options.map(option => option.getAttribute('name'))).size).toBe(1)
		const yes = queries.getByRole('radio', { name: /^Yes/ })
		const no = queries.getByRole('radio', { name: /^No/ })
		await act(() => fireEvent.click(no))
		expect(updates).toEqual([{ selectedOutcome: 'no' }])
		expect(yes).toHaveProperty('checked', false)
		expect(no).toHaveProperty('checked', true)
		expect(queries.getByRole('button', { name: /^Report No ·/ })).toBeDefined()
		await act(() => fireEvent.click(yes))
		expect(updates.at(-1)).toEqual({ selectedOutcome: 'yes' })
		expect(yes).toHaveProperty('checked', true)
		expect(no).toHaveProperty('checked', false)
		expect(queries.getByRole('button', { name: /^Report Yes ·/ })).toBeDefined()
	})

	test('requires 1.3 times the bond for the first report even with a manual amount', async () => {
		const details = createNotStartedReportingDetails({ startBondAttoRep: rep(11n) / 10n, nonDecisionThresholdAttoRep: rep(275000n) })
		await renderInteractiveSection({ reportingDetails: details, reportingForm: createReportingForm({ reportAmount: '' }) })
		const queries = within(document.body)
		await act(() => fireEvent.click(queries.getByRole('radio', { name: /^Yes/ })))
		const input = queries.getByRole('textbox', { name: /^Report amount/ })
		expect(input).toHaveProperty('value', '1.43')
		expect(document.body.textContent).toContain('Above minimum')
		await act(() => fireEvent.click(queries.getByRole('button', { name: /^\+48h/ })))
		expect(document.body.textContent).toContain('48h 0m')
		await act(() => fireEvent.click(queries.getByRole('button', { name: /^Min / })))
		expect(input).toHaveProperty('value', '1.43')
		expect(document.body.textContent).toContain('Time to reply if overtaken at the deadline 24h 49m')
		expect(document.body.textContent).toContain('The first report normally requires')
		await act(() => fireEvent.input(input, { target: { value: '1.2' } }))
		expect(document.body.textContent).toContain('Enter at least 1.43')
		expect(document.body.textContent).not.toContain('After this report')
		await act(() => fireEvent.click(queries.getByRole('button', { name: /^\+24h/ })))
		expect(input).toHaveProperty('value', '1.43')
		expect(document.body.textContent).not.toContain('A last-second challenge')
	})

	test('shows explicit outcome-selection guidance before the first report starts escalation', async () => {
		await renderReportingSection({ reportingDetails: createNotStartedReportingDetails(), reportingForm: createReportingForm({ reportAmount: '3' }) })

		expect(document.body.textContent?.includes('Reporting is open. Select an outcome side below to enable reporting.')).toBe(false)
		expect(document.body.textContent?.includes('Select an outcome side above to enable reporting.')).toBe(true)
		expectTransactionButtonDisabled(document.body, 'Report on selected side', 'Select an outcome side above to enable reporting.')
	})

	test('disables report submission for a pre-start amount below the first-report minimum', async () => {
		await renderReportingSection({ reportingDetails: createNotStartedReportingDetails(), reportingForm: createReportingForm({ reportAmount: '2', selectedOutcome: 'yes' }) })

		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'), 'Enter at least 3.9 REP to start the reporting game.')
	})

	test('shows the REP unit and reveals an invalid contribution only after blur', async () => {
		await renderReportingSection({
			reportingForm: createReportingForm({
				reportAmount: '1.2.3',
				selectedOutcome: 'yes',
			}),
		})

		const input = amountInput()
		expect(input.inputMode).toBe('decimal')
		expect(input.closest('.form-input-adorned')?.querySelector('.form-input-adornment')?.textContent).toBe('REP')
		expect(input.hasAttribute('aria-invalid')).toBe(false)
		expect(document.body.querySelector('.field-error')).toBeNull()

		await act(() => {
			input.dispatchEvent(new Event('blur'))
		})
		// 1.2.3 repeats the separator, so the message names the separator rule.
		const error = within(document.body).getByText(getDecimalSeparatorError(), { selector: 'p.field-error' })
		expect(input.getAttribute('aria-invalid')).toBe('true')
		expect(input.getAttribute('aria-describedby')?.split(' ')[0]).toBe(error.id)
		expect(error.parentElement?.getAttribute('aria-live')).toBe('polite')
		expect(document.body.querySelector('[role="alert"]')).toBeNull()
	})

	test('accepts decimal report amounts without the removed profit preview', async () => {
		await renderReportingSection({
			reportingForm: createReportingForm({
				reportAmount: '3.5',
				selectedOutcome: 'yes',
			}),
		})

		expect(document.body.textContent?.includes('Enter a valid report amount to preview profit.')).toBe(false)
		expect(amountInput().value).toBe('3.5')
	})

	test.each([
		['exceeds the remaining room on the selected side', [1n, 19n, 3n], '5', 'from your wallet instead of the full amount.'],
		['would tie the leading outcome', [1n, 0n, 0n], '1', ', 1 attoREP less than entered, because a report cannot tie the leading outcome.'],
	] as const)('shows the accepted-deposit note when the typed contribution %s', async (_case, [invalid, yes, no], reportAmount, note) => {
		const sides = [
			{ balance: rep(invalid), key: 'invalid', label: 'Invalid' },
			{ balance: rep(yes), key: 'yes', label: 'Yes' },
			{ balance: rep(no), key: 'no', label: 'No' },
		] as const
		const reportingDetails = createDynamicReportingDetails({ activationTime: 10_000n, sides: sides.map(side => ({ ...side, deposits: [], importedUserDeposits: [], userDeposits: side.key === 'yes' && yes > 0n ? [createDeposit()] : [] })) })
		await renderReportingSection({ reportingDetails, reportingForm: createReportingForm({ reportAmount, selectedOutcome: 'yes' }) })

		expect(document.body.textContent?.includes(note)).toBe(true)
	})

	test.each([
		// The preset reads rounded up, keeps the exact amount on hover, and fills in the exact amount.
		{ opposing: rep(11n) / 10n, minimumPreset: /^Take the lead \(≈ 1\.11 REP/, fullShare: 'Full reward share (1.65 REP)', minimumExact: '1.100000000000000001', minimumTitle: '1.100000000000000001 REP', fullShareAmount: '1.65' },
		{ opposing: rep(1_000n), minimumPreset: /^Take the lead \(≈ 1 000\.01 REP/, fullShare: 'Full reward share (1 500.00 REP)', minimumExact: '1000.000000000000000001', minimumTitle: '1\u00a0000.000000000000000001 REP', fullShareAmount: '1500' },
	])('displays and autofills precise presets against $minimumExact REP', async ({ opposing, minimumPreset, minimumExact, minimumTitle, fullShare, fullShareAmount }) => {
		await renderInteractiveSection({
			reportingDetails: createReportingDetails({ nonDecisionThresholdAttoRep: opposing * 10n, sides: sides({ yes: opposing }), startBondAttoRep: rep(1n) }),
			reportingForm: createReportingForm({ selectedOutcome: 'no' }),
		})
		const button = (name: string | RegExp) => within(document.body).getByRole('button', { name })
		expect(button(minimumPreset).querySelector('.currency-value')?.getAttribute('title')).toBe(minimumTitle)
		await act(() => fireEvent.click(button(minimumPreset)))
		expect(amountInput().value).toBe(minimumExact)
		await act(() => fireEvent.click(button(fullShare)))
		expect(amountInput().value).toBe(fullShareAmount)
		expect(document.body.textContent).not.toContain('Estimated profit if No wins')
	})

	test('autofills the max contribution with the remaining selected-side threshold capacity when that is smaller', async () => {
		await renderInteractiveSection({
			reportingDetails: createReportingDetails({
				sides: sides({ yes: rep(18n), no: rep(4n) }),
				nonDecisionThresholdAttoRep: rep(20n),
				startBondAttoRep: rep(1n),
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		await act(() => fireEvent.click(within(document.body).getByRole('button', { name: 'Max' })))

		expect(amountInput().value).toBe('2')
	})

	test('autofills the pre-start max contribution with the threshold when it is smaller than pool-held vault REP backing', async () => {
		await renderInteractiveSection({
			reportingDetails: createNotStartedReportingDetails({
				nonDecisionThresholdAttoRep: rep(6n),
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		await act(() => fireEvent.click(within(document.body).getByRole('button', { name: 'Max' })))

		expect(amountInput().value).toBe('6')
	})

	test('fills Min from the opening curve requirement', async () => {
		await renderInteractiveSection({ reportingDetails: createNotStartedReportingDetails(), reportingForm: createReportingForm({ selectedOutcome: 'yes' }) })

		await act(() => fireEvent.click(within(document.body).getByRole('button', { name: /^Min / })))

		expect(amountInput().value).toBe('3.9')
	})

	test('disables Full reward share before the escalation game exists', async () => {
		await renderReportingSection({
			reportingDetails: createNotStartedReportingDetails(),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const maxProfitButton = requireButton(within(document.body).getByRole('button', { name: /^Full reward share/ }))
		expect(maxProfitButton.disabled).toBe(true)
		expect(maxProfitButton.title).toBe('Full reward share becomes available after the first report.')
		expect(document.body.textContent?.includes('Full reward share becomes available after the first report.')).toBe(true)
	})

	test('disables preset buttons when reporting details are missing without showing the load reason inline', async () => {
		await renderReportingSection({
			reportingDetails: undefined,
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const documentQueries = within(document.body)
		expect(requireButton(documentQueries.getByRole('button', { name: /^Take the lead/ })).disabled).toBe(true)
		expect(requireButton(documentQueries.getByRole('button', { name: /^Full reward share/ })).disabled).toBe(true)
		expect(document.body.textContent?.includes('Load reporting details before using presets.')).toBe(false)
	})

	test('shows one associated blocker when contribution capacity disables Take the lead and Full reward share', async () => {
		await renderReportingSection({
			reportingDetails: createReportingDetails({
				nonDecisionThresholdAttoRep: rep(20n),
				sides: sides({ yes: rep(20n), no: rep(20n) }),
				startBondAttoRep: rep(1n),
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const documentQueries = within(document.body)
		const blocker = documentQueries.getByText('The selected side has no remaining capacity.')
		const takeLeadButton = requireButton(documentQueries.getByRole('button', { name: /^Take the lead/ }))
		const maxProfitButton = requireButton(documentQueries.getByRole('button', { name: /^Full reward share/ }))
		expect(takeLeadButton.disabled).toBe(true)
		expect(maxProfitButton.disabled).toBe(true)
		expect(blocker.id).not.toBe('')
		expect(takeLeadButton.getAttribute('aria-describedby')).toBe(blocker.id)
		expect(maxProfitButton.getAttribute('aria-describedby')).toBe(blocker.id)
	})

	test('disables Take the lead when the selected side already leads', async () => {
		await renderReportingSection({
			reportingDetails: createReportingDetails({
				sides: [side('invalid', rep(2n)), side('yes', rep(9n), { userDeposits: [createDeposit()] }), side('no', rep(8n))],
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const minButton = requireButton(within(document.body).getByRole('button', { name: /^Take the lead/ }))
		expect(minButton.disabled).toBe(true)
		expect(minButton.title).toBe('Selected side already leads.')
		expect(document.body.textContent?.includes('Selected side already leads.')).toBe(true)
	})

	test('disables max reward and explains when its window is already filled', async () => {
		await renderReportingSection({
			reportingDetails: createReportingDetails({
				sides: [side('yes', rep(15n)), side('no', rep(8n)), side('invalid', rep(2n))],
			}),
			reportingForm: createReportingForm({
				selectedOutcome: 'yes',
			}),
		})

		const maxProfitButton = requireButton(within(document.body).getByRole('button', { name: /^Full reward share/ }))
		expect(maxProfitButton.disabled).toBe(true)
		expect(maxProfitButton.title).toBe('Full reward share is unavailable because the reward window is already filled on the selected side.')
		expect(document.body.textContent?.includes('Full reward share is unavailable because the reward window is already filled on the selected side.')).toBe(true)
	})

	test('disables pre-start report submission when the contribution would exceed the remaining selected-side threshold capacity', async () => {
		await renderReportingSection({
			reportingDetails: createNotStartedReportingDetails({
				nonDecisionThresholdAttoRep: rep(20n),
				startBondAttoRep: rep(1n),
			}),
			reportingForm: createReportingForm({
				reportAmount: '25',
				selectedOutcome: 'yes',
			}),
		})

		expectTransactionButtonDisabled(document.body, reportingButtonLabel('Yes'), 'Only 20 REP remains before the selected side reaches the non-decision threshold.')
	})

	test('allows active report submission when the entered amount is clamped to the remaining selected-side capacity', async () => {
		await renderReportingSection({
			reportingDetails: createReportingDetails({
				sides: sides({ yes: rep(18n), no: rep(4n) }),
				nonDecisionThresholdAttoRep: rep(20n),
				startBondAttoRep: rep(1n),
			}),
			reportingForm: createReportingForm({
				reportAmount: '5',
				selectedOutcome: 'yes',
			}),
		})

		expectTransactionButtonEnabled(document.body, reportingButtonLabel('Yes'))
	})

	describe('fork-triggering reports', () => {
		// Yes already sits at the 20 REP threshold, so filling No (12 REP) with 8 REP ends reporting without a decision.
		const forkReadyDetails = () =>
			createDynamicReportingDetails({
				sides: [side('invalid', 0n), side('yes', rep(20n)), side('no', rep(12n), { userDeposits: [createDeposit()] })],
			})

		test('Max stops below non-decision and Take the lead explains why it is disabled', async () => {
			await renderInteractiveSection({ reportingDetails: forkReadyDetails(), reportingForm: createReportingForm({ reportAmount: '', selectedOutcome: 'no' }) })
			const queries = within(document.body)
			await act(() => fireEvent.click(queries.getByRole('button', { name: 'Max' })))
			expect(amountInput().value).toBe('7.999999999999999999')
			// The cap reads rounded down, so typing the shown figure stays below the threshold; hovering shows the exact cap.
			expect(document.body.textContent).toContain('Max stops at ≈ 7.99 REP(exact 7.999999999999999999 REP), just below the non-decision threshold.')
			expect(document.querySelector('.reporting-fork-trigger-warning')).toBeNull()
			expect(reportingButtonLabel('No')).toBe('Report No · 7.999999999999999999 REP…')
			const takeLead = requireButton(queries.getByRole('button', { name: 'Take the lead' }))
			expect(takeLead.disabled).toBe(true)
			expect(takeLead.title).toBe('Two outcomes would reach the threshold and end reporting without a decision.')
			const maxReward = requireButton(queries.getByRole('button', { name: /^Full reward share/ }))
			expect(maxReward.disabled).toBe(true)
			expect(maxReward.title).toBe('Full reward share is unavailable because matching the other side would end reporting without a decision.')
		})

		test('a report that ends without a decision needs explicit confirmation', async () => {
			await renderInteractiveSection({ reportingDetails: forkReadyDetails(), reportingForm: createReportingForm({ reportAmount: '', selectedOutcome: 'no' }) })
			const queries = within(document.body)
			await act(() => {
				fireEvent.input(amountInput(), { target: { value: '8' } })
			})
			expect(amountInput().value).toBe('8')
			const warning = document.querySelector('.reporting-fork-trigger-warning')
			expect(warning?.classList.contains('warning-surface')).toBe(true)
			expect(warning?.textContent).toContain('This report ends reporting without a decision')
			expect(document.body.textContent).not.toContain('This deposit reaches the non-decision threshold')
			const label = 'Report No & end reporting · 8 REP…'
			expectTransactionButtonDisabled(document.body, label, 'Confirm that this report ends reporting without a decision.')
			const confirmation = queries.getByRole('checkbox', { name: 'I understand this report ends reporting and allows the universe to fork.' })
			await act(() => fireEvent.click(confirmation))
			expectTransactionButtonEnabled(document.body, label)
			// Max can reach the threshold after the user confirms the non-decision warning.
			await act(() => {
				fireEvent.input(amountInput(), { target: { value: '1' } })
			})
			expect(document.querySelector('.reporting-fork-trigger-warning')).toBeNull()
			await act(() => fireEvent.click(queries.getByRole('button', { name: 'Max' })))
			// Dropping below the fork amount cleared the confirmation, so Max stops below the fork again.
			expect(amountInput().value).toBe('7.999999999999999999')
		})

		test('wallet-funded fork reports group amounts like the warning and ask for both the confirmation and the approval', async () => {
			const details = createDynamicReportingDetails({
				nonDecisionThresholdAttoRep: rep(225_000n),
				sides: sides({ yes: rep(225_000n) }),
				startBondAttoRep: rep(1n),
				viewerWalletRepAllowanceAttoRep: 0n,
				viewerWalletRepBalanceAttoRep: rep(300_000n),
			})
			await renderInteractiveSection({ reportingDetails: details, reportingForm: createReportingForm({ reportAmount: '', selectedOutcome: 'no' }) })
			const queries = within(document.body)
			await act(() => {
				fireEvent.input(amountInput(), { target: { value: '225000' } })
			})
			expect(amountInput().value).toBe('225000')
			expect(document.querySelector('.reporting-fork-trigger-warning')?.textContent).toContain('225\u00a0000 REP')
			// The shared approval control abbreviates large approvals and keeps the exact amount in the button title.
			expectTransactionButtonEnabled(document.body, 'Approve 225k REP')
			const label = 'Report No & end reporting · 225 000 REP…'
			expectTransactionButtonDisabled(document.body, label, 'Confirm the non-decision warning and approve REP for this question before reporting.')
			await act(() => fireEvent.click(queries.getByRole('checkbox', { name: 'I understand this report ends reporting and allows the universe to fork.' })))
			expectTransactionButtonDisabled(document.body, label, 'Approve REP for this question before reporting.')
		})
	})
})
