import { DistributionPicker } from '@zoltar/ui-zoltar-shared/features/universes/components/DistributionPicker.js'
import { act } from 'preact/test-utils'
import { describe, expect, mock, test } from 'bun:test'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { ForkTargetPicker, type ForkTargetOption } from '@zoltar/ui-zoltar-shared/features/universes/components/ForkTargetPicker.js'

const MIGRATED = 'Already migrated to this child universe.'
const ready = { label: 'Child question ledger ready', tone: 'ok' } as const
const yes: ForkTargetOption = { label: 'Yes', outcomeIndex: 1n, status: ready }
const migratedNo: ForkTargetOption = { disabledReason: MIGRATED, label: 'No', outcomeIndex: 2n, status: ready }

let cleanup: (() => Promise<void>) | undefined
installDomTestLifecycle({
	afterTest: async () => {
		await cleanup?.()
		cleanup = undefined
	},
})

function describedText(element: HTMLElement) {
	return (element.getAttribute('aria-describedby') ?? '')
		.split(' ')
		.map(id => document.getElementById(id)?.textContent ?? '')
		.join(' ')
}

describe('ForkTargetPicker', () => {
	test('keeps an unavailable categorical target visible but disabled with its reason shown and announced', async () => {
		const onToggle = mock((_outcomeIndex: bigint) => undefined)
		cleanup = (await renderIntoDocument(<ForkTargetPicker disabled={false} onToggle={onToggle} question={{ kind: 'categorical', targets: [yes, migratedNo] }} selectedOutcomeIndexes={[]} />)).cleanup

		const page = within(document.body)
		const blocked = page.getByRole('button', { name: /^No/ })
		expect(blocked.hasAttribute('disabled')).toBe(true)
		expect(describedText(blocked)).toBe(MIGRATED)
		expect(page.getByText(MIGRATED)).not.toBeNull()
		fireEvent.click(blocked)
		fireEvent.click(page.getByRole('button', { name: /^Yes/ }))
		expect(onToggle.mock.calls).toEqual([[1n]])
	})

	test('lets a selected target with a reason be removed so a stale selection never sticks', async () => {
		const onToggle = mock((_outcomeIndex: bigint) => undefined)
		cleanup = (await renderIntoDocument(<ForkTargetPicker disabled={false} onToggle={onToggle} question={{ kind: 'categorical', targets: [migratedNo] }} selectedOutcomeIndexes={[2n]} />)).cleanup

		const selected = within(document.body).getByRole('button', { name: /^No/ })
		expect(selected.hasAttribute('disabled')).toBe(false)
		fireEvent.click(selected)
		expect(onToggle.mock.calls).toEqual([[2n]])
	})

	test('disables an unavailable scalar shortcut and states its reason as text', async () => {
		const onToggle = mock((_outcomeIndex: bigint) => undefined)
		const scalarTarget: ForkTargetOption = { disabledReason: MIGRATED, label: '5 USD', outcomeIndex: 6n, status: ready }
		cleanup = (
			await renderIntoDocument(
				<ForkTargetPicker
					disabled={false}
					onToggle={onToggle}
					question={{ kind: 'scalar', deployedTargets: [scalarTarget], details: { answerUnit: 'USD', displayValueMax: 10n * 10n ** 18n, displayValueMin: 0n, numTicks: 10n }, resolveTarget: outcomeIndex => (outcomeIndex === 6n ? scalarTarget : { label: 'Other', outcomeIndex, status: ready }) }}
					selectedOutcomeIndexes={[]}
				/>,
			)
		).cleanup

		const shortcut = within(document.body).getByRole('button', { name: '5 USD #6' })
		expect(shortcut.hasAttribute('disabled')).toBe(true)
		expect(describedText(shortcut)).toBe(`5 USD: ${MIGRATED}`)
		fireEvent.click(shortcut)
		expect(onToggle).not.toHaveBeenCalled()
	})
})

test('only enables complete allocations and keeps Invalid exclusive', async () => {
	const onToggle = mock((_outcomeIndex: bigint) => undefined)
	const details = { answerUnit: '', displayValueMax: 0n, displayValueMin: 0n, numTicks: 10n, outcomeLabels: ['A', 'B', 'C'] }
	cleanup = (await renderIntoDocument(<ForkTargetPicker disabled={false} onToggle={onToggle} question={{ kind: 'scalar', deployedTargets: [], details, resolveTarget: outcomeIndex => ({ label: outcomeIndex.toString(), outcomeIndex, status: ready }) }} selectedOutcomeIndexes={[]} />)).cleanup
	const page = within(document.body)
	const add = page.getByRole('button', { name: 'Add target' })
	await act(() => {
		fireEvent.input(page.getByRole('textbox', { name: 'A' }), { target: { value: '4' } })
	})
	expect(add.hasAttribute('disabled')).toBe(true)
	await act(() => {
		fireEvent.input(page.getByRole('textbox', { name: 'B' }), { target: { value: '6' } })
	})
	fireEvent.click(add)
	expect(onToggle.mock.calls).toEqual([[22n]])
	await act(() => {
		fireEvent.click(page.getByRole('checkbox', { name: 'Invalid' }))
	})
	expect(page.getByRole('textbox', { name: 'B' }).hasAttribute('disabled')).toBe(true)
	fireEvent.click(add)
	expect(onToggle.mock.calls).toEqual([[22n], [0n]])
})

test('an unselected branch shows no allocation until the user enters a split', async () => {
	const onChange = mock((_answer: bigint | undefined) => undefined)
	cleanup = (await renderIntoDocument(<DistributionPicker labels={['Alpha', 'Beta']} ticks={100n} answer={undefined} disabled={false} onChange={onChange} />)).cleanup
	const page = within(document.body)
	expect(page.getByText('Outcome weights (ticks)').tagName).toBe('LEGEND')
	expect(page.getByText('Allocated 0 of 100 ticks')).toBeDefined()
	fireEvent.input(page.getByRole('textbox', { name: 'Alpha' }), { target: { value: '40' } })
	fireEvent.input(page.getByRole('textbox', { name: 'Beta' }), { target: { value: '60' } })
	expect(onChange.mock.calls).toEqual([[undefined], [61n]])
})
