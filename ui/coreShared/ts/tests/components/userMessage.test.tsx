import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { UserMessageShowcase } from '../fixtures/userMessageShowcase.js'
import { StateHint } from '../../components/StateHint.js'
import { UserMessage } from '../../components/UserMessage.js'
import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'
import { fireEvent, within } from '../testUtils/queries'

describe('UserMessage', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('renders the browser showcase through the same shared components used by both apps', async () => {
		const rendered = trackRendered(await renderIntoDocument(<UserMessageShowcase />))
		expect(new Set(Array.from(rendered.container.querySelectorAll('[data-message-placement]')).map(element => element.getAttribute('data-message-placement')))).toEqual(new Set(['field', 'inline', 'section', 'page']))
		expect(within(rendered.container).getByRole('button', { name: 'Submit trade' }).hasAttribute('disabled')).toBe(true)
	})

	test('renders field guidance as phrasing content inside a label without an announcement', async () => {
		const rendered = trackRendered(
			await renderIntoDocument(
				<label>
					<select aria-label='Oracle' aria-describedby='oracle-help' />
					<UserMessage placement='field' as='span' id='oracle-help' detail='Choose the price source.' />
				</label>,
			),
		)
		expect(rendered.container.querySelector('label p, label div')).toBeNull()
		expect(within(rendered.container).getByText('Choose the price source.').tagName).toBe('SPAN')
		expect(rendered.container.querySelector('[aria-live]')).toBeNull()
	})

	test('keeps explanatory guidance quiet regardless of tone or placement', async () => {
		const rendered = trackRendered(
			await renderIntoDocument(
				<>
					<UserMessage placement='field' tone='warning' id='amount-help' detail='Leave enough ETH for gas.' />
					<UserMessage placement='section' tone='error' title='Unavailable' detail='Choose another pool.' />
				</>,
			),
		)
		expect(rendered.container.querySelector('[aria-live]')).toBeNull()
		expect(within(rendered.container).queryByRole('alert')).toBeNull()
		expect(rendered.container.querySelector('p.field-hint')?.id).toBe('amount-help')
		expect(within(rendered.container).getByRole('heading', { name: 'Unavailable' })).not.toBeNull()
	})

	test('keeps an inline reason on the element referenced by a disabled action', async () => {
		const rendered = trackRendered(await renderIntoDocument(<UserMessage id='trade-reason' detail='Connect your wallet to trade.' />))
		expect(within(rendered.container).getByText('Connect your wallet to trade.').id).toBe('trade-reason')
	})

	test('maps failed state presentations to error tone without forcing an announcement', async () => {
		const rendered = trackRendered(await renderIntoDocument(<StateHint presentation={{ key: 'load_failed', badgeTone: 'blocked', detail: 'Pool read failed.' }} />))
		expect(rendered.container.querySelector('[data-message-tone=error]')).not.toBeNull()
		expect(rendered.container.querySelector('[aria-live]')).toBeNull()
	})

	test('announces loading once when a section has its own live region', async () => {
		const rendered = trackRendered(await renderIntoDocument(<UserMessage placement='section' announcement='polite' loading detail='Refreshing pools…' />))
		expect(rendered.container.querySelectorAll('[aria-live]').length).toBe(1)
		expect(within(rendered.container).getByRole('status').textContent).toBe('Refreshing pools…')
		expect(rendered.container.querySelector('.spinner')).not.toBeNull()
	})

	test('lets an inline error announce assertively and a success announce politely', async () => {
		const rendered = trackRendered(
			await renderIntoDocument(
				<>
					<UserMessage tone='error' announcement='assertive' detail='Enter a valid amount.' />
					<UserMessage placement='page' tone='success' announcement='polite' detail='Settings saved.' />
				</>,
			),
		)
		expect(within(rendered.container).getByRole('alert').getAttribute('aria-atomic')).toBe('true')
		expect(within(rendered.container).getByRole('status').getAttribute('data-message-tone')).toBe('success')
	})

	test('keeps next steps, recovery actions, and optional details in the same context', async () => {
		let retries = 0
		const rendered = trackRendered(
			await renderIntoDocument(
				<UserMessage
					placement='section'
					title='Pool unavailable'
					detail='The read timed out.'
					actionHint='Retry to refresh this pool.'
					actions={
						<button
							type='button'
							onClick={() => {
								retries += 1
							}}
						>
							Retry
						</button>
					}
					expandableDetail={{ label: 'Technical details', content: 'RPC request timed out after 30 seconds.' }}
				/>,
			),
		)
		const queries = within(rendered.container)
		expect(queries.getByText('Retry to refresh this pool.')).not.toBeNull()
		expect(rendered.container.querySelector('details')?.open).toBe(false)
		await act(() => {
			fireEvent.click(queries.getByRole('button', { name: 'Retry' }))
		})
		expect(retries).toBe(1)
	})
})
