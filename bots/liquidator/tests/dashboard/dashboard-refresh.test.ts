import { STATE_REQUEST_TIMEOUT_MS } from '@zoltar/bot-shared/dashboard/polling'
import type { MarketSourceRow } from '../../src/dashboard/api-validation.ts'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { configuration, dashboard, mainnetConfiguration, releaseDashboards, state } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('liquidator dashboard refresh behavior', () => {
	test('shows the current block and when it appeared', async () => {
		const nowSeconds = Math.floor(Date.now() / 1_000)
		const page = await dashboard(configuration(), state(undefined, [], { lastScannedBlock: '12345678', lastScannedTimestamp: (nowSeconds - 12).toString() }))
		const clock = spyOn(page.window.Date, 'now').mockReturnValue(nowSeconds * 1_000)
		try {
			await page.refresh()
			await page.blockTick()
			expect(page.window.document.getElementById('block-status')?.textContent).toBe('Block 12345678 · seen 12s ago')
		} finally {
			clock.mockRestore()
		}
	})

	test('shows the missing deployment and checked block instead of generic readiness guidance', async () => {
		const waiting = { ...state(), operatorCapable: false, deploymentMissingName: 'Zoltar', deploymentCheckedBlock: '11662177', deploymentCheckedTimestamp: '123' }
		const page = await dashboard(mainnetConfiguration(), waiting)
		expect(page.window.document.getElementById('global-error')?.textContent).toContain('Zoltar is not deployed at block 11662177')
		expect(page.window.document.getElementById('global-error')?.textContent).not.toContain('logs')
		expect(page.window.document.getElementById('global-error')?.getAttribute('role')).toBe('status')
		expect(page.window.document.getElementById('attention-badge')?.textContent).toBe('Not deployed')
		expect(page.window.document.getElementById('attention-badge')?.getAttribute('href')).toBe('/overview#global-error')
		expect(page.window.document.getElementById('run-status-badge')?.textContent).toBe('Waiting')
		page.setSnapshot({ ...waiting, error: 'RPC timed out', status: 'connectivity-degraded' })
		await page.refresh()
		expect(page.window.document.getElementById('global-error')?.getAttribute('role')).toBe('alert')
		expect(page.window.document.getElementById('global-error')?.textContent).toContain('RPC connectivity is degraded')
		page.setSnapshot({ ...state(), operatorCapable: true })
		await page.refresh()
		expect(page.window.document.getElementById('global-error')?.classList.contains('hidden')).toBe(true)
	})

	for (const [label, snapshot, guidance] of [
		['startup', { ...state(), operatorCapable: false }, 'first scan has not completed'],
		['scanning', { ...state(), scanning: true, operatorCapable: false }, 'Scan in progress'],
		['paused', { ...state(undefined, [], { paused: true }), operatorCapable: false }, 'Use Resume'],
		['missing signer', { ...state(undefined, [], { execute: true }), operatorCapable: false }, 'Execution signer'],
	] as const) {
		test(`explains capability-only ${label} blockers`, async () => {
			const pending = label === 'startup' || label === 'scanning'
			const page = await dashboard(mainnetConfiguration(), snapshot)
			const pendingBadge = label === 'scanning' ? 'Scanning pools' : 'Awaiting first scan'
			expect(page.window.document.getElementById('attention-badge')?.textContent).toBe(pending ? pendingBadge : '1 action')
			expect(page.window.document.getElementById('attention-badge')?.getAttribute('href')).toBe(pending ? null : '/overview#global-error')
			expect(page.window.document.getElementById('global-error')?.classList.contains('warning')).toBe(!pending)
			if (pending) expect(page.window.document.getElementById('global-error')?.textContent).toContain('automatically')
			expect(page.window.document.getElementById('global-error')?.textContent).toContain(guidance)
			page.setSnapshot({ ...state(), operatorCapable: true })
			await page.refresh()
			expect(page.window.document.getElementById('global-error')?.classList.contains('hidden')).toBe(true)
			expect(page.window.document.getElementById('attention-badge')?.hasAttribute('hidden')).toBe(true)
		})
	}
	test('keeps polling automatically across success and failure', async () => {
		const page = await dashboard()
		expect(page.window.document.getElementById('refresh-button')).toBeNull()
		const before = page.stateRequestCount()

		await page.refresh()
		expect(page.stateRequestCount()).toBe(before + 1)

		page.setStateRequestFailure(true)
		await page.refresh()
		expect(page.stateRequestCount()).toBe(before + 2)
		expect(page.window.document.getElementById('run-status-badge')?.textContent).toBe('State stale')
	})

	test('keeps a run-state mutation single-flight across an intervening successful poll', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		const pauseButton = page.window.document.getElementById('pause-button')
		if (!(pauseButton instanceof page.window.HTMLButtonElement)) throw new Error('Expected pause control')
		page.suspendNextPauseRequest()

		pauseButton.click()
		await waitFor(() => page.pauseRequests.length === 1, 'the pause request')
		expect(page.pauseRequests).toEqual([{ paused: true }])
		expect(pauseButton.disabled).toBe(true)
		expect(pauseButton.textContent).toBe('Pausing…')
		expect(pauseButton.getAttribute('aria-busy')).toBe('true')

		await page.refresh()
		expect(pauseButton.disabled).toBe(true)
		expect(pauseButton.textContent).toBe('Pausing…')
		pauseButton.click()
		expect(page.pauseRequests).toHaveLength(1)

		page.setSnapshot(state(undefined, [], { paused: true }))
		page.releasePauseRequest()
		await page.waitUntilComplete()
		await waitFor(() => !pauseButton.disabled, 'the pause button to unlock')
		expect(pauseButton.disabled).toBe(false)
		expect(pauseButton.textContent).toBe('Resume')
		expect(pauseButton.hasAttribute('aria-busy')).toBe(false)
	})

	test('makes initial and post-success state request failures explicit and recovers', async () => {
		const mainnet = { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' as const }
		const initialFailure = await dashboard(configuration(['1'], mainnet), state(), true)
		expect(initialFailure.window.document.getElementById('mode-badge')?.textContent).toBe('Mode unavailable')
		expect(initialFailure.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · chain 1 · unverified')
		expect(initialFailure.window.document.getElementById('run-status-badge')?.textContent).toBe('Disconnected')
		expect(initialFailure.window.document.getElementById('capability-badge')?.textContent).toBe('Capability unavailable')
		expect(initialFailure.window.document.getElementById('attention-badge')?.getAttribute('data-tone')).toBe('warning')
		expect(initialFailure.window.document.getElementById('attention-badge')?.textContent).toBe('1 action')
		expect(initialFailure.window.document.getElementById('attention-badge')?.getAttribute('href')).toBe('/overview#global-error')
		expect(initialFailure.window.document.getElementById('pause-button')?.hasAttribute('disabled')).toBe(true)
		expect(initialFailure.window.document.getElementById('global-error')?.textContent).toContain('Automatic retry is active')
		expect(initialFailure.window.document.body.textContent).not.toContain('state fixture unavailable')

		const recovered = await dashboard(configuration(['1'], mainnet), state())
		recovered.setStateRequestFailure(true)
		await recovered.refresh()
		expect(recovered.window.document.getElementById('mode-badge')?.textContent).toBe('Dry run · last known')
		expect(recovered.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · chain 1 · last known')
		expect(recovered.window.document.getElementById('run-status-badge')?.textContent).toBe('State stale')
		expect(recovered.window.document.getElementById('global-error')?.classList.contains('error')).toBe(true)
		expect(recovered.window.document.getElementById('capability-badge')?.textContent).toBe('Capability unavailable')
		expect(recovered.window.document.getElementById('attention-badge')?.getAttribute('data-tone')).toBe('warning')
		expect(recovered.window.document.getElementById('attention-badge')?.textContent).toBe('1 action')
		expect(recovered.window.document.getElementById('pause-button')?.hasAttribute('disabled')).toBe(false)
		const stalePause = recovered.window.document.getElementById('pause-button')
		if (!(stalePause instanceof recovered.window.HTMLButtonElement)) throw new Error('Expected stale-state pause control')
		stalePause.click()
		await recovered.waitUntilComplete()
		expect(recovered.pauseRequests).toContainEqual({ paused: true })
		recovered.setStateRequestFailure(false)
		await recovered.refresh()
		expect(recovered.window.document.getElementById('mode-badge')?.textContent).toBe('Dry run')
		expect(recovered.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · chain 1')
		expect(recovered.window.document.getElementById('run-status-badge')?.textContent).toBe('Running')
		expect(recovered.window.document.getElementById('attention-badge')?.hasAttribute('hidden')).toBe(true)
		expect(recovered.window.document.getElementById('capability-badge')?.hasAttribute('hidden')).toBe(true)
		expect(recovered.window.document.getElementById('attention-badge')?.getAttribute('data-tone')).toBe('ok')
		expect(recovered.window.document.getElementById('pause-button')?.hasAttribute('disabled')).toBe(false)
		expect(recovered.window.document.getElementById('global-error')?.classList.contains('hidden')).toBe(true)
	})

	test('configuration retry does not refresh retained health after a state failure', async () => {
		const page = await dashboard(mainnetConfiguration(), state(), false, true)
		page.setStateRequestFailure(true)
		await page.refresh()
		expect(page.window.document.getElementById('operator-health')?.textContent).toContain('Dashboard state is stale; retrying.')
		page.setConfigurationRequestFailure(false)
		const retry = page.window.document.querySelector('#configuration-status button')
		if (!(retry instanceof page.window.HTMLButtonElement)) throw new Error('Expected configuration retry')
		retry.click()
		await page.waitUntilComplete()
		expect(page.window.document.getElementById('operator-health')?.textContent).toContain('Dashboard state is stale; retrying.')
	})

	test('keeps emergency Pause available while identity-dependent controls fail closed', async () => {
		const page = await dashboard(configuration(['1'], { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' }), state())
		page.setStateRequestFailure(true)
		const pauseButton = page.window.document.getElementById('pause-button')
		if (!(pauseButton instanceof page.window.HTMLButtonElement)) throw new Error('Expected pause control')
		pauseButton.click()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('network-fields')?.hasAttribute('disabled') === true, 'identity-dependent controls to lock')
		expect(pauseButton.disabled).toBe(false)
		for (const id of ['network-fields', 'market-configuration-fields', 'strategy-fields', 'submission-fieldset', 'execution-fieldset', 'clear-signer-button']) {
			const control = page.window.document.getElementById(id)
			expect(control?.hasAttribute('disabled')).toBe(true)
		}
		const signerInput = page.window.document.querySelector('#signer-form input[name="privateKey"]')
		const poolInput = page.window.document.querySelector('#security-pool-selection-form input[name="address"]')
		const universeInput = page.window.document.querySelector('#universe-rows input')
		if (!(signerInput instanceof page.window.HTMLInputElement) || !(poolInput instanceof page.window.HTMLInputElement) || !(universeInput instanceof page.window.HTMLInputElement)) throw new Error('Expected mutation controls')
		expect(signerInput.disabled).toBe(true)
		expect(poolInput.closest('fieldset')?.hasAttribute('disabled')).toBe(true)
		expect(universeInput.disabled).toBe(true)

		page.setStateRequestFailure(false)
		await page.refresh()
		expect(pauseButton.disabled).toBe(false)
		expect(page.window.document.getElementById('network-fields')?.hasAttribute('disabled')).toBe(false)
		expect(page.window.document.getElementById('market-configuration-fields')?.hasAttribute('disabled')).toBe(false)
		expect(page.window.document.getElementById('strategy-fields')?.hasAttribute('disabled')).toBe(false)
		expect(page.window.document.getElementById('clear-signer-button')?.hasAttribute('disabled')).toBe(false)
		expect(signerInput.disabled).toBe(false)
		await page.openMonitoredPools()
		const recoveredPoolInput = page.window.document.querySelector('#security-pool-selection-form input[name="address"]')
		const recoveredUniverseInput = page.window.document.querySelector('#universe-rows input')
		if (!(recoveredPoolInput instanceof page.window.HTMLInputElement) || !(recoveredUniverseInput instanceof page.window.HTMLInputElement)) throw new Error('Expected recovered mutation controls')
		expect(recoveredPoolInput.closest('fieldset')?.hasAttribute('disabled')).toBe(false)
		expect(recoveredUniverseInput.disabled).toBe(false)
	})

	test('turns a scan-only error into an actionable blocker', async () => {
		const page = await dashboard(configuration(['1'], { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' }), { ...state('read RPC stalled'), operatorCapable: false })
		expect(page.window.document.getElementById('run-status-badge')?.textContent).toBe('Error')
		expect(page.window.document.getElementById('attention-badge')?.textContent).toBe('1 action')
		const action = page.window.document.querySelector('#attention-badge[href="/overview#global-error"]')
		expect(action?.textContent).toBe('1 action')
		if (!(action instanceof page.window.HTMLAnchorElement)) throw new Error('Expected scan-error action')
		const globalError = page.window.document.getElementById('global-error')
		expect(globalError?.textContent).toContain('RPC connectivity or chain reads failed.')
		expect(globalError?.textContent).toContain('Automatic retry is active.')
		expect(globalError?.textContent).not.toContain('read RPC stalled')
		expect(page.window.document.getElementById('operator-alerts')?.classList.contains('hidden')).toBe(true)
	})

	test('serializes overlapping polling refreshes and preserves one trailing request', async () => {
		const page = await dashboard()
		const before = page.stateRequestCount()
		page.suspendNextStateRequest()
		const first = page.refresh()
		const second = page.refresh()
		await Bun.sleep(1)
		expect(page.stateRequestCount()).toBe(before + 1)
		page.releaseStateRequest()
		await Promise.all([first, second])
		expect(page.stateRequestCount()).toBe(before + 2)
	})

	test('fails closed when a state request never resolves', async () => {
		const page = await dashboard(configuration(), state(undefined, [], { execute: true }))
		// Shortens only the state request deadline, so the test does not wait out the real one.
		const originalSetTimeout = page.window.setTimeout.bind(page.window)
		page.window.setTimeout = (handler, delay, ...rest) => originalSetTimeout(handler, delay === STATE_REQUEST_TIMEOUT_MS ? 5 : delay, ...rest)
		page.hangNextStateRequest()
		await page.refresh()

		expect(page.window.document.getElementById('run-status-badge')?.textContent).toBe('State stale')
		expect(page.window.document.getElementById('pause-button')?.hasAttribute('disabled')).toBe(false)
		expect(page.window.document.getElementById('resume-dialog')?.hasAttribute('open')).toBe(false)
	})

	test('keeps unchanged market-source rows mounted across polls and updates changed evidence', async () => {
		const source: MarketSourceRow = { assetId: '0x1111111111111111111111111111111111111111', id: 'kraken', kind: 'cex', market: 'REP/USDC', status: 'admitted' }
		const page = await dashboard(mainnetConfiguration(), state(undefined, [], { marketSources: [source] }))
		const rows = page.window.document.getElementById('market-source-rows')
		const first = rows?.querySelector('tr')
		if (rows === null || first === null || first === undefined) throw new Error('Expected market source row')
		page.setSnapshot(state(undefined, [], { marketSources: [{ ...source }] }))
		await page.refresh()
		expect(rows.querySelector('tr') === first).toBe(true)
		page.setSnapshot(state(undefined, [], { marketSources: [{ ...source, reason: 'Quorum failed', status: 'failed' }] }))
		await page.refresh()
		expect(rows.querySelector('tr') === first).toBe(true)
		expect(rows.textContent).toContain('Quorum failed')
	})

	test('does not repeat unchanged alerts and sanitizes mutation failures', async () => {
		const page = await dashboard()
		const globalError = page.window.document.getElementById('global-error')
		const operatorAlerts = page.window.document.getElementById('operator-alerts')
		if (globalError === null || operatorAlerts === null) throw new Error('Expected dashboard alerts')
		// The live region wraps the list, so the list keeps its own semantics for its items.
		expect(operatorAlerts.getAttribute('role')).toBeNull()
		expect(operatorAlerts.parentElement?.getAttribute('role')).toBe('alert')
		expect(operatorAlerts.parentElement?.getAttribute('aria-live')).toBe('assertive')
		expect(globalError.textContent).toContain('Check the bot logs')
		expect(globalError.textContent).not.toContain('/api/internal')
		let mutations = 0
		const observer = new page.window.MutationObserver(records => {
			mutations += records.length
		})
		observer.observe(globalError, { attributes: true, childList: true, subtree: true })

		await page.refresh()
		await page.refresh()
		expect(mutations).toBe(0)
		page.setSnapshot(state(undefined, [{ message: 'Execution is blocked for recovery', severity: 'error' }]))
		await page.refresh()
		let alertMutations = 0
		const alertObserver = new page.window.MutationObserver(records => {
			alertMutations += records.length
		})
		alertObserver.observe(operatorAlerts, { attributes: true, childList: true, subtree: true })
		await page.refresh()
		expect(alertMutations).toBe(0)
		const testSources = page.window.document.getElementById('test-market-sources')
		if (!(testSources instanceof page.window.HTMLButtonElement)) throw new Error('Expected source test control')
		testSources.click()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('market-source-test-status')?.textContent === 'Source test completed at block 42', 'the market source test to finish')
		const sourceRows = page.window.document.getElementById('market-source-rows')
		expect(sourceRows?.textContent).toContain('Observed')
		expect(sourceRows?.textContent).toContain('admission still requires the persistence and consensus policy')
		expect(sourceRows?.textContent).not.toContain('Admitted')
		await page.refresh()
		expect(sourceRows?.textContent).toContain('Observed')
		expect(sourceRows?.textContent).not.toContain('Admitted')
		expect(page.window.document.getElementById('market-source-test-status')?.textContent).toBe('Source test completed at block 42')
		expect(page.window.document.getElementById('market-source-caption')?.textContent).toBe('Latest source probe (not admission)')
		const showAdmission = page.window.document.getElementById('show-active-admission')
		if (!(showAdmission instanceof page.window.HTMLButtonElement)) throw new Error('Expected active admission control')
		showAdmission.click()
		expect(sourceRows?.textContent).toContain('No market sources are configured.')
		expect(page.window.document.getElementById('market-source-caption')?.textContent).toBe('Configured source admission')
		expect(page.window.document.getElementById('market-source-test-status')?.textContent).toBe('Showing active admission from persisted consensus evidence')

		page.setSnapshot(state())
		await page.refresh()
		expect(globalError.classList.contains('hidden')).toBe(true)
		expect(globalError.textContent).toBe('')

		page.rejectPause(true)
		const pauseButton = page.window.document.getElementById('pause-button')
		if (!(pauseButton instanceof page.window.HTMLButtonElement)) throw new Error('Expected pause button')
		pauseButton.click()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('pause-status')?.textContent?.includes('Check the bot connection and retry') === true, 'the pause failure guidance')
		const pauseStatus = page.window.document.getElementById('pause-status')
		expect(pauseStatus?.textContent).toContain('Check the bot connection and retry')
		expect(pauseStatus?.textContent).not.toContain('/api/paused')
		expect(page.window.document.body.textContent).not.toContain('Fixture rejected')
	})
})

test('rejects malformed successful state responses before rendering and recovers on a valid response', async () => {
	const page = await dashboard(mainnetConfiguration(), state())
	page.setStateResponse({ ...state(), execute: 'false' })
	await page.refresh()
	expect(page.window.document.querySelector('#run-status-badge')?.textContent).toContain('State stale')
	expect(page.window.document.querySelector('#strategy-fields')?.hasAttribute('disabled')).toBe(true)
	page.setStateResponse(undefined)
	await page.refresh()
	expect(page.window.document.querySelector('#run-status-badge')?.textContent).not.toContain('Disconnected')
})

test('uses informational dry run, warning live and pending, and error failure badges', async () => {
	const page = await dashboard(mainnetConfiguration(), state())
	expect(page.window.document.getElementById('mode-badge')?.className).toBe('badge info')
	page.setStateResponse({
		...state('Execution failed', [], { execute: true }),
		activities: [
			{ at: '2026-09-17T00:00:00.000Z', message: 'Planned', status: 'dry-run' },
			{ at: '2026-09-17T00:00:00.000Z', message: 'Submitted', status: 'pending' },
			{ at: '2026-09-17T00:00:00.000Z', message: 'Rejected', status: 'failed' },
		],
	})
	await page.refresh()
	expect(page.window.document.getElementById('mode-badge')?.className).toBe('badge warning')
	expect(page.window.document.getElementById('run-status-badge')?.className).toBe('badge error')
	for (const [status, tone] of [
		['dry-run', 'info'],
		['pending', 'warning'],
		['failed', 'error'],
	]) {
		const badge = [...page.window.document.querySelectorAll('.badge')].find(element => element.textContent === status)
		expect(badge?.className).toBe(`badge ${tone}`)
	}
})

test('links confirmed liquidation activity from its durable transaction hash', async () => {
	const page = await dashboard(mainnetConfiguration(), state())
	const hash = `0x${'ab'.repeat(32)}`
	page.setStateResponse({ ...state(), activities: [{ at: '2026-09-17T00:00:00.000Z', hash, message: 'Liquidation confirmed', status: 'confirmed' }] })
	await page.refresh()
	const link = page.window.document.querySelector('#activity-list a')
	expect(link?.getAttribute('href')).toBe(`https://etherscan.io/tx/${hash}`)
})
