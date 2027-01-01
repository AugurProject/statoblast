/// <reference types="bun-types" />

import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { TokenApprovalControl } from '../../components/TokenApprovalControl.js'
import { AMOUNT_INPUT_PATTERN } from '../../forms/amountInput.js'
import { TransactionActionButton, TransactionActionGroup } from '../../components/TransactionActionButton.js'
import { fireEvent, within } from '../testUtils/queries'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'
import { expectTransactionButtonDisabled, getTransactionButtonState } from '../testUtils/transactionActionButton.js'

type TokenApprovalControlProps = Parameters<typeof TokenApprovalControl>[0]

/** Approving 18-decimal WETH from a zero allowance before the initial report, unless a test overrides it. */
function ApprovalControl({ tokenSymbol = 'WETH', ...overrides }: Partial<TokenApprovalControlProps> & Pick<TokenApprovalControlProps, 'requiredAmount'>) {
	return (
		<TokenApprovalControl
			actionLabel='submitting the initial report'
			allowanceError={undefined}
			allowanceLoading={false}
			approvedAmount={0n}
			guardMessage={undefined}
			onApprove={() => undefined}
			pending={false}
			pendingLabel={`Approving ${tokenSymbol}…`}
			resetKey='approval'
			tokenSymbol={tokenSymbol}
			tokenUnits={18}
			{...overrides}
		/>
	)
}

describe('TokenApprovalControl', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('shows exact required and approved recovery budgets without rounding ambiguity', async () => {
		const amount = 2_020_000_000_000_000_001n
		const rendered = trackRendered(await renderIntoDocument(<ApprovalControl amountPrecision='exact' actionLabel='minting complete sets' approvedAmount={amount} requiredAmount={amount} tokenSymbol='REP' />))
		const queries = within(rendered.container)
		for (const label of ['Required REP', 'Approved REP']) {
			const value = queries.getByText(label).parentElement?.querySelector('.currency-value')
			expect(value?.textContent).toBe('2.020000000000000001 REP')
		}
		expect(queries.getByRole('button').hasAttribute('disabled')).toBe(true)
	})

	for (const purpose of ['Vault deposit', 'Oracle report']) {
		for (const completed of [false, true]) {
			test(`keeps ${purpose} identifiable after approval: ${completed}`, async () => {
				trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='Submit vault operations' approvalPurpose={purpose} approvedAmount={completed ? 1000n : 0n} completedLabel={completed ? 'Approved' : undefined} pendingLabel='Approving REP' requiredAmount={500n} tokenSymbol='REP' tokenUnits={0} />))
				const amountInput = within(document.body).getByRole('textbox', { name: `${purpose}: REP approval amount` })
				// The decimal keypad and the shared amount pattern match every other amount field.
				expect(amountInput.getAttribute('inputmode')).toBe('decimal')
				expect(amountInput.getAttribute('pattern')).toBe(AMOUNT_INPUT_PATTERN)
			})
		}
	}

	test.each([
		[1791988085676923080n, 18, '≈ 1.8', '1.79198808567692308'],
		[1000000000000000001n, 18, '≈ 1.01', '1.000000000000000001'],
		[1n, 18, '≈ 0.01', '0.000000000000000001'],
		[180n, 2, '1.8', '1.8'],
		[1234567n, 0, '1\u00a0234\u00a0567.00', '1\u00a0234\u00a0567'],
		[999999n, 0, '999\u00a0999.00', '999\u00a0999'],
		[1000001n * 10n ** 18n, 18, '1\u00a0000\u00a0001.00', '1\u00a0000\u00a0001'],
		[100001n, 2, '1\u00a0000.01', '1\u00a0000.01'],
		[1200n * 10n ** 18n, 18, '1.2k', '1\u00a0200'],
		[10n ** 30n + 1n, 0, undefined, '1\u00a0000\u00a0000\u00a0000\u00a0000\u00a0000\u00a0000\u00a0000\u00a0000\u00a0000\u00a0001'],
	])('rounds button amounts upward while approving the exact value %s', async (amount, units, label, exact) => {
		const approvals: (bigint | undefined)[] = []
		const rendered = trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='queueing a commitment' onApprove={value => approvals.push(value)} requiredAmount={amount} tokenUnits={units} />))
		const button = within(rendered.container).getByRole('button', { name: label === undefined ? 'Approve WETH' : `Approve ${label} WETH` })
		expect(button.querySelector('[title]')?.getAttribute('title')).toBe(`Approve ${exact}\u00a0WETH`)
		await act(() => {
			fireEvent.click(button)
		})
		expect(approvals).toEqual([amount])
	})

	test('rounds the required amount, the shortfall notice and the button in the same upward direction', async () => {
		const requiredAmount = 121_153_846_238_653_846n
		const rendered = trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='disputing the report' requiredAmount={requiredAmount} />))
		const queries = within(rendered.container)
		const requiredValue = queries.getByText('Required WETH').parentElement?.querySelector('.currency-value')
		expect(requiredValue?.textContent).toBe('≈ 0.13 WETH')
		expect(requiredValue?.getAttribute('title')).toBe('0.121153846238653846 WETH')
		expect(queries.getByRole('button', { name: 'Approve ≈ 0.13 WETH' })).not.toBeNull()
		expect(rendered.container.textContent).toContain('Need ≈ 0.13\u00a0more\u00a0WETH approved before disputing the report.')
		expect(rendered.container.textContent).not.toContain('0.121153846238653846 more')
	})

	test('shows large required amounts in the same grouped notation as the approved balance', async () => {
		const rendered = trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='depositing REP' approvedAmount={2_250_000n * 10n ** 18n} requiredAmount={2_250_000n * 10n ** 18n} tokenSymbol='REP' />))
		const queries = within(rendered.container)
		const requiredValue = queries.getByText('Required REP').parentElement?.querySelector('.currency-value')
		const approvedValue = queries.getByText('Approved REP').parentElement?.querySelector('.currency-value')
		expect(requiredValue?.textContent).toBe('2\u00a0250\u00a0000.00 REP')
		expect(approvedValue?.textContent).toBe(requiredValue?.textContent)
	})

	test.each([true, false])('preserves partial and invalid notices with showRequirementNotice=%s', async showRequirementNotice => {
		const rendered = trackRendered(
			await renderIntoDocument(
				<ApprovalControl
					showRequirementNotice={showRequirementNotice}
					actionLabel='splitting REP'
					requiredAmount={10n ** 18n}
					tokenSymbol='REP'
					renderActions={({ button, notice, noticeId }) => (
						<TransactionActionGroup id={noticeId} message={notice}>
							{button}
							<TransactionActionButton idleLabel='Split REP' pendingLabel='Splitting REP…' onClick={() => undefined} availability={{ disabled: true, reason: 'Approval required' }} />
						</TransactionActionGroup>
					)}
				/>,
			),
		)
		const input = within(rendered.container).getByRole('textbox')
		expect(rendered.container.querySelectorAll<HTMLElement>('.tx-action-notice').length).toBe(showRequirementNotice ? 1 : 0)
		await act(() => {
			fireEvent.input(input, { target: { value: '0.5' } })
		})
		expect(rendered.container.querySelector('.tx-action-notice')?.textContent).toContain('will still leave')
		await act(() => {
			fireEvent.input(input, { target: { value: 'invalid' } })
		})
		const notices = rendered.container.querySelectorAll<HTMLElement>('.tx-action-notice')
		expect(notices.length).toBe(1)
		const notice = notices[0]
		if (notice === undefined) throw new Error('Expected one approval notice')
		expect(input.getAttribute('aria-describedby')).toBe(notice.id)
		expect(notices[0]?.textContent).toBe('Approval amount must be a decimal number.')
		expect(rendered.container.querySelectorAll('.field-error').length).toBe(0)
		expect(within(rendered.container).getByRole('button', { name: 'Approve REP' }).hasAttribute('disabled')).toBe(true)
	})

	test('disables non-increasing custom approvals without rendering the removed validation copy', async () => {
		trackRendered(await renderIntoDocument(<ApprovalControl approvedAmount={25n * 10n ** 18n} requiredAmount={30n * 10n ** 18n} />))

		const documentQueries = within(document.body)
		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), {
				target: { value: '25' },
			})
		})

		const approveButton = documentQueries.getByRole('button', { name: 'Approve 25 WETH' }) as HTMLButtonElement
		expect(approveButton.disabled).toBe(true)
		expect(documentQueries.queryByText(/must be greater than the current approved/i)).toBeNull()
		expectTransactionButtonDisabled(document.body, 'Approve 25 WETH', 'Already approved 25\u00a0WETH. Enter a higher amount, or leave blank for the required total.')
	})

	test.each([
		['-1', 'Enter a valid non-negative amount.'],
		[(2n ** 256n).toString(), 'Approval amount is too large.'],
	])('rejects the out-of-range approval amount %s with a field error instead of crashing the render', async (value, error) => {
		const approvals: (bigint | undefined)[] = []
		trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='forking the universe' onApprove={amount => approvals.push(amount)} requiredAmount={450_000n * 10n ** 18n} tokenSymbol='REP' />))
		const documentQueries = within(document.body)
		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), { target: { value } })
		})
		expect(documentQueries.getByText(error).id).not.toBe('')
		const approveButton = documentQueries.getByRole('button', { name: 'Approve REP' }) as HTMLButtonElement
		expect(approveButton.disabled).toBe(true)
		await act(() => {
			fireEvent.click(approveButton)
		})
		expect(approvals).toEqual([])
		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), { target: { value: '' } })
		})
		expect(documentQueries.queryByText(error)).toBeNull()
		expect((documentQueries.getByRole('button', { name: 'Approve 450k REP' }) as HTMLButtonElement).disabled).toBe(false)
	})

	test('names an effectively unlimited custom approval on the button', async () => {
		trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='depositing REP' requiredAmount={10n} tokenSymbol='REP' tokenUnits={0} />))
		const documentQueries = within(document.body)
		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), { target: { value: (2n ** 256n - 1n).toString() } })
		})
		expect((documentQueries.getByRole('button', { name: 'Approve unlimited REP' }) as HTMLButtonElement).disabled).toBe(false)
	})

	test.each([true, false])('preserves guard messages with showRequirementNotice=%s', async showRequirementNotice => {
		trackRendered(await renderIntoDocument(<ApprovalControl showRequirementNotice={showRequirementNotice} guardMessage='Connect a wallet before approving.' requiredAmount={10n * 10n ** 18n} />))

		const documentQueries = within(document.body)
		const approveButton = documentQueries.getByRole('button', { name: 'Approve WETH' }) as HTMLButtonElement

		expect(approveButton.disabled).toBe(true)
		expectTransactionButtonDisabled(document.body, 'Approve WETH', 'Connect a wallet before approving.')
	})

	test.each([true, false])('preserves a single allowance error with showRequirementNotice=%s', async showRequirementNotice => {
		trackRendered(await renderIntoDocument(<ApprovalControl showRequirementNotice={showRequirementNotice} allowanceError='Unable to read current WETH allowance.' requiredAmount={10n * 10n ** 18n} />))

		const documentQueries = within(document.body)
		const approveButton = documentQueries.getByRole('button', { name: 'Approve 10 WETH' }) as HTMLButtonElement
		const expectedMessage = 'Unable to verify WETH approval before submitting the initial report. Reason: Unable to read current WETH allowance. Retry loading the approval status before continuing.'

		expect(approveButton.disabled).toBe(true)
		expect(approveButton.getAttribute('title')).toBeNull()
		expect(documentQueries.queryByRole('note')).toBeNull()
		expect(documentQueries.getAllByText(expectedMessage)).toHaveLength(1)
		expect(documentQueries.getByRole('alert').textContent).toContain(expectedMessage)
		expect(getTransactionButtonState(document.body, 'Approve 10 WETH').reason).toBe(expectedMessage)
	})

	test('shows loading state while approval is pending', async () => {
		let approveCalls = 0
		trackRendered(
			await renderIntoDocument(
				<ApprovalControl
					onApprove={() => {
						approveCalls += 1
					}}
					pending={true}
					requiredAmount={10n * 10n ** 18n}
				/>,
			),
		)

		const documentQueries = within(document.body)
		const approveButton = documentQueries.getByRole('button', { name: 'Approving WETH…' }) as HTMLButtonElement

		// The pending button stays focusable so keyboard focus is not dropped while the wallet works.
		expect(approveButton.getAttribute('aria-disabled')).toBe('true')
		fireEvent.click(approveButton)
		expect(approveCalls).toBe(0)
	})

	test('approves exactly the required amount by default and offers no unlimited approval', async () => {
		const approvals: (bigint | undefined)[] = []
		trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='depositing REP' onApprove={amount => approvals.push(amount)} requiredAmount={1200n * 10n ** 18n} tokenSymbol='REP' />))

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('button', { name: /max/i })).toBeNull()
		await act(() => {
			fireEvent.click(documentQueries.getByRole('button', { name: 'Approve 1.2k REP' }))
		})
		expect(approvals).toEqual([1200n * 10n ** 18n])

		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), { target: { value: 'max' } })
		})
		expect(documentQueries.getByText('Approval amount must be a decimal number.')).not.toBeNull()
		expect((documentQueries.getByRole('button', { name: 'Approve REP' }) as HTMLButtonElement).disabled).toBe(true)
	})

	test('reports and blocks an invalid custom approval input', async () => {
		trackRendered(await renderIntoDocument(<ApprovalControl requiredAmount={10n * 10n ** 18n} />))

		const documentQueries = within(document.body)
		await act(() => {
			fireEvent.input(documentQueries.getByPlaceholderText('Blank uses required total'), {
				target: { value: 'not-a-number' },
			})
		})

		const approveButton = documentQueries.getByRole('button', { name: 'Approve WETH' }) as HTMLButtonElement
		const amountInput = documentQueries.getByPlaceholderText('Blank uses required total')
		const validationMessage = documentQueries.getByText('Approval amount must be a decimal number.')
		expect(approveButton.disabled).toBe(true)
		expect(approveButton.getAttribute('title')).toBeNull()
		expect(amountInput.getAttribute('aria-describedby')).toBe(validationMessage.id)
		expect(approveButton.getAttribute('aria-describedby')).toBe(validationMessage.id)
		expect(document.body.querySelectorAll('.field-error')).toHaveLength(1)
	})
	for (const [approved, required] of [
		[5n, 10n],
		[20n, 10n],
	]) {
		test(`approves a custom increase over an existing allowance of ${approved} in one step`, async () => {
			const approvals: (bigint | undefined)[] = []
			const view = trackRendered(await renderIntoDocument(<ApprovalControl actionLabel='Buy complete sets' approvedAmount={approved} onApprove={amount => approvals.push(amount)} pendingLabel='Approving USDC' requiredAmount={required} tokenSymbol='USDC' tokenUnits={0} />))
			await act(() => {
				fireEvent.input(within(view.container).getByPlaceholderText('Blank uses required total'), { target: { value: '30' } })
			})
			await act(() =>
				within(view.container)
					.getByRole('button', { name: /Approve/ })
					.click(),
			)
			expect(approvals).toEqual([30n])
		})
	}
})
