/// <reference types="bun-types" />

import { AUGUR_GENESIS_FORK_QUESTION, type GenesisOutcome } from '@zoltar/zoltar-shared/deployment/genesisUniverses'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { ChooseGenesisUniverse } from '../../app/components/ChooseGenesisUniverse.js'

describe('ChooseGenesisUniverse', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('shows the fork question with a link to its Augur contract', async () => {
		trackRendered(await renderIntoDocument(<ChooseGenesisUniverse onSelect={async () => undefined} />))

		const page = within(document.body)
		expect(page.getByRole('heading', { name: AUGUR_GENESIS_FORK_QUESTION.title })).not.toBeNull()
		expect(page.getByRole('link', { name: 'View question on Etherscan' }).getAttribute('href')).toBe(`https://etherscan.io/address/${AUGUR_GENESIS_FORK_QUESTION.marketAddress}`)
	})

	test.each([
		['yes', 'Yes', 'No'],
		['no', 'No', 'Yes'],
	] as const)('opens the %s universe once and locks both choices while it opens', async (outcome, chosenLabel, otherLabel) => {
		const selected: GenesisOutcome[] = []
		trackRendered(
			await renderIntoDocument(
				<ChooseGenesisUniverse
					onSelect={async choice => {
						selected.push(choice)
					}}
				/>,
			),
		)

		const page = within(document.body)
		const chosen = page.getByRole('button', { name: `Open ${chosenLabel} universe` })
		const other = page.getByRole('button', { name: `Open ${otherLabel} universe` })
		await act(() => fireEvent.click(chosen))

		expect(selected).toEqual([outcome])
		expect(chosen.textContent).toBe('Opening…')
		expect(other.textContent).toBe('Open →')
		expect(chosen.hasAttribute('disabled')).toBe(true)
		expect(other.hasAttribute('disabled')).toBe(true)
	})
})
