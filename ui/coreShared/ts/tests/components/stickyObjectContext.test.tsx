import { describe, expect, test } from 'bun:test'
import { createRef } from 'preact'
import { StickyObjectContext } from '../../components/StickyObjectContext.js'
import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'

describe('StickyObjectContext', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('exposes the title heading as a programmatic focus target through titleRef', async () => {
		const titleRef = createRef<HTMLHeadingElement>()
		const rendered = trackRendered(await renderIntoDocument(<StickyObjectContext title='Will it rain?' items={[{ label: 'Pool', value: '0x1111' }]} titleRef={titleRef} />))

		const heading = rendered.container.querySelector<HTMLHeadingElement>('.sticky-object-context-copy h3')
		expect(heading).not.toBeNull()
		expect(titleRef.current).toBe(heading)
		expect(heading?.getAttribute('tabindex')).toBe('-1')
		titleRef.current?.focus()
		expect(document.activeElement).toBe(heading)
	})

	test('keeps the title heading out of the focus order without titleRef', async () => {
		const rendered = trackRendered(await renderIntoDocument(<StickyObjectContext title='Will it rain?' items={[]} />))

		const heading = rendered.container.querySelector<HTMLHeadingElement>('.sticky-object-context-copy h3')
		expect(heading?.textContent).toBe('Will it rain?')
		expect(heading?.hasAttribute('tabindex')).toBeFalse()
	})
})
