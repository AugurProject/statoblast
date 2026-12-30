/// <reference types='bun-types' />

import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { describe, expect, test } from 'bun:test'
import { ActionLauncherButton } from '../../components/ActionLauncherButton.js'
import { within } from '../testUtils/queries.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'

describe('ActionLauncherButton', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('associates its visible disabled reason with the action', async () => {
		trackRendered(
			await renderIntoDocument(
				<>
					<p id='action-context'>Current fork</p>
					<ActionLauncherButton availability={{ disabled: true, reason: 'Select a question first.' }} describedBy='action-context' idleLabel='Start fork' onClick={() => undefined} pendingLabel='Starting fork' showDisabledReason />
				</>,
			),
		)
		const documentQueries = within(document.body)
		const button = documentQueries.getByRole('button', { name: 'Start fork' })
		const reason = documentQueries.getByRole('note')
		const descriptionIds = button.getAttribute('aria-describedby')?.split(' ') ?? []

		expect(reason.textContent).toContain('Select a question first.')
		expect(descriptionIds).toContain('action-context')
		expect(reason.id).not.toBe('')
		expect(descriptionIds).toContain(reason.id)
		expect(button.getAttribute('title')).toBeNull()
		expect(button.getAttribute('aria-busy')).toBe('false')
	})

	test('shows the disabled reason by default and shares pending presentation with transaction actions', async () => {
		trackRendered(await renderIntoDocument(<ActionLauncherButton availability={{ disabled: true, reason: 'Connect a wallet first.' }} idleLabel='Open dialog' onClick={() => undefined} pending pendingLabel='Opening…' />))

		const documentQueries = within(document.body)
		const button = documentQueries.getByRole('button', { name: 'Opening…' })
		if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a button')
		// The pending launcher stays focusable so keyboard focus is not dropped while it works.
		expect(button.getAttribute('aria-disabled')).toBe('true')
		expect(button.getAttribute('aria-busy')).toBe('true')
		expect(button.querySelector('.tx-action-label-placeholder[data-label="Open dialog"]')).not.toBeNull()
		expect(button.querySelector('.tx-action-label-placeholder[data-label="Opening…"]')).not.toBeNull()
		expect(button.querySelector('.spinner')).not.toBeNull()
		const reason = documentQueries.getByRole('note')
		expect(reason.textContent).toContain('Connect a wallet first.')
		expect(reason.hasAttribute('aria-label')).toBe(false)
		expect(button.getAttribute('aria-describedby')).toBe(reason.id)
	})

	test('renders no feedback slot while the action is available', async () => {
		trackRendered(await renderIntoDocument(<ActionLauncherButton idleLabel='Deposit REP' pendingLabel='Depositing' onClick={() => undefined} availability={{ disabled: false, reason: undefined }} />))

		expect(document.body.querySelector('.tx-action-feedback')).toBeNull()
	})

	test('hides the disabled reason when explicitly disabled', async () => {
		trackRendered(await renderIntoDocument(<ActionLauncherButton availability={{ disabled: true, reason: 'Connect a wallet first.' }} idleLabel='Open dialog' onClick={() => undefined} pendingLabel='Opening…' showDisabledReason={false} />))

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('note')).toBeNull()
		expect(documentQueries.queryByText('Connect a wallet first.')).toBeNull()
	})
})
