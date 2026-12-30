/// <reference types="bun-types" />

import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { describe, expect, test } from 'bun:test'
import { LoadingAwareText, LoadingText } from '../../components/LoadingText.js'
import { within } from '../testUtils/queries'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'

describe('LoadingText', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('renders the default text and spinner when no child content is given', async () => {
		trackRendered(await renderIntoDocument(<LoadingText />))

		const documentQueries = within(document.body)
		const wrapper = documentQueries.getByText('Loading…')

		expect(wrapper).not.toBeNull()
		expect(wrapper.className).toContain('loading-value')
		expect(wrapper.getAttribute('role')).toBe('status')
		expect(wrapper.getAttribute('aria-live')).toBe('polite')
		expect(document.body.querySelector('.loading-value .spinner')).not.toBeNull()
	})

	test('applies custom classes and custom children', async () => {
		trackRendered(
			await renderIntoDocument(
				<LoadingText className='compact'>
					<span>Working</span>
				</LoadingText>,
			),
		)

		expect(document.body.querySelector('.loading-value.compact')).not.toBeNull()
		expect(document.body.querySelector('.loading-value .spinner')).not.toBeNull()
		expect(document.body.querySelector('.loading-value')?.textContent).toContain('Working')
	})

	test('decorates messages explicitly marked as loading', async () => {
		trackRendered(await renderIntoDocument(<LoadingAwareText loading>Loading collateral repair auction status…</LoadingAwareText>))

		expect(within(document.body).getByRole('status').textContent).toContain('Loading collateral repair auction status…')
		expect(document.body.querySelector('.loading-value .spinner')).not.toBeNull()
	})

	test('leaves messages unchanged unless loading is set, regardless of their wording', async () => {
		trackRendered(
			await renderIntoDocument(
				<>
					<span>
						<LoadingAwareText>Connect a wallet before submitting.</LoadingAwareText>
					</span>
					<span>
						<LoadingAwareText>Loading collateral repair auction status…</LoadingAwareText>
					</span>
				</>,
			),
		)

		expect(within(document.body).getByText('Connect a wallet before submitting.')).not.toBeNull()
		expect(within(document.body).getByText('Loading collateral repair auction status…')).not.toBeNull()
		expect(document.body.querySelector('.spinner')).toBeNull()
		expect(within(document.body).queryByRole('status')).toBeNull()
	})
})
