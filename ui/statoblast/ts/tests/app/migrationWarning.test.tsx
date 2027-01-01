import { act } from 'preact/test-utils'
import { expect, test } from 'bun:test'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { createFakeBackend } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'
import type { ZoltarUniverseSummary } from '@zoltar/ui-core-shared/types/contracts.js'
import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { StatoblastUniverseMenu } from '../../app/components/StatoblastUniverseMenu.js'

const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
test('unreadable parent REP warns immediately and alerts only after the retry', async () => {
	const alerts: unknown[] = []
	window.addEventListener('zoltar:flow-alert', event => alerts.push(Reflect.get(event, 'detail')))
	const wallet = '0x0000000000000000000000000000000000000001'
	const universe = testDouble<ZoltarUniverseSummary>({ universeId: 1n, parentUniverseId: 0n, childUniverses: [], reputationToken: wallet, zoltarAddress: wallet })
	installActiveEnvironmentForTesting(createFakeBackend())
	await withFakeClock(async clock => {
		const view = lifecycle.trackRendered(await renderIntoDocument(<StatoblastUniverseMenu universe={universe} activeUniverse={1n} environmentKey={0} wallet={wallet} onOpenChange={() => undefined} onSelect={() => undefined} />))
		await act(() => {
			view.container.querySelector('button')?.click()
		})
		await act(async () => {
			await new Promise<void>(resolve => setImmediate(resolve))
		})
		expect(view.container.textContent).toContain('Couldn’t check parent REP')
		expect(alerts).toEqual([])
		await clock.advance(5000)
		await act(async () => {
			await new Promise<void>(resolve => setImmediate(resolve))
		})
		expect(alerts).toEqual(['rep_migration_balance_unknown'])
	})
})
