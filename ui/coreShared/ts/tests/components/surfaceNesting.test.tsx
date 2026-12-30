/// <reference types="bun-types" />

import { installDomTestLifecycle } from '../testUtils/domTestLifecycle.js'
import { describe, expect, test } from 'bun:test'
import { EntityCard } from '../../components/EntityCard.js'
import { WarningSurface } from '../../components/WarningSurface.js'
import { renderIntoDocument } from '../testUtils/renderIntoDocument.js'
import { readFileSync } from 'node:fs'

const readFeatureCssSource = (owner: 'statoblastShared' | 'zoltarShared', stylesheet = 'index.css') => readFileSync(`ui/${owner}/css/${stylesheet}`, 'utf8')

describe('flat nested surfaces', () => {
	const { trackRendered } = installDomTestLifecycle()

	test('marks entity cards as flat when they are composed inside another surface', async () => {
		trackRendered(
			await renderIntoDocument(
				<EntityCard surface='flat' title='Nested record'>
					<p>Record details</p>
				</EntityCard>,
			),
		)

		expect(document.body.querySelector('.entity-card.flat')).not.toBeNull()
	})

	test('marks warning callouts as flat when they are composed inside another surface', async () => {
		trackRendered(await renderIntoDocument(<WarningSurface surface='flat'>Check this state.</WarningSurface>))

		expect(document.body.querySelector('.warning-surface.flat')).not.toBeNull()
	})

	test('keeps question preview timeline rows flat', () => {
		const zoltarCssSource = readFeatureCssSource('zoltarShared', 'questions.css')
		const timelineItemRule = zoltarCssSource.slice(zoltarCssSource.indexOf('.question-preview-timeline-item {'), zoltarCssSource.indexOf('.question-preview-timeline-label,'))

		expect(timelineItemRule).toContain('border-radius: 0')
		expect(timelineItemRule).toContain('background: transparent')
	})

	test('keeps share totals with the distribution', () => {
		const cssSource = readFeatureCssSource('statoblastShared')
		const distributionRule = cssSource.match(/\.trading-share-distribution \.ranked-bar-item-value button\.currency-value\.copyable \{[^}]*\}/)?.[0]

		expect(cssSource).toContain('.trading-holdings-layout {\n\tgrid-template-columns: minmax(0, 1fr)')
		expect(distributionRule).toContain('white-space: nowrap')
	})
})
