import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import example from '../../config/operator.example.json'
import { type PendingTransaction, configuration, control, dashboard, mainnetConfiguration, releaseDashboards, state } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('liquidator dashboard operator safeguards', () => {
	const pending: PendingTransaction = {
		hash: `0x${'1'.repeat(64)}`,
		kind: 'liquidate',
		label: 'Liquidate pool',
		maxBlockNumber: '120',
		mode: 'private',
		nonce: '8',
		requiresMarketEvidence: true,
		submissionBlock: '100',
	}

	test('shows safe signer and resume recovery guidance in their status areas', async () => {
		const page = await dashboard(mainnetConfiguration(), state(undefined, [], { execute: true, paused: true }))
		const message = 'The saved key differs from the active signer; return to dry run and save or remove the conflicting saved key before rearming live execution'
		page.rejectSigner(message)
		const input = page.window.document.querySelector('#signer-form input[name="privateKey"]')
		const form = page.window.document.getElementById('signer-form')
		if (!(input instanceof page.window.HTMLInputElement) || !(form instanceof page.window.HTMLFormElement)) throw new Error('Expected signer form')
		input.value = `0x${'22'.repeat(32)}`
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		expect(page.window.document.getElementById('signer-status')?.textContent).toBe(message)
		page.rejectPause(message)
		const pauseButton = page.window.document.getElementById('pause-button')
		if (!(pauseButton instanceof page.window.HTMLButtonElement)) throw new Error('Expected resume button')
		pauseButton.click()
		const confirm = page.window.document.getElementById('confirm-resume')
		if (!(confirm instanceof page.window.HTMLButtonElement)) throw new Error('Expected resume confirmation')
		confirm.click()
		await page.waitUntilComplete()
		expect(page.window.document.getElementById('resume-dialog')?.hasAttribute('open')).toBe(false)
		expect(page.window.document.getElementById('pause-status')?.textContent).toBe(message)
	})

	test('links recovery blockers and confirms before resuming live execution', async () => {
		const page = await dashboard(configuration(['1'], { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' }), state())
		page.setSnapshot({ ...state(undefined, [], { execute: true, pendingTransactions: [pending] }), operatorCapable: false })
		await page.refresh()
		expect(page.window.document.getElementById('attention-badge')?.textContent).toBe('1 action')
		expect(page.window.document.getElementById('attention-badge')?.getAttribute('href')).toBe('/operations#recovery')
		const recoveryGuidance = page.window.document.getElementById('recovery-guidance')
		if (!(recoveryGuidance instanceof page.window.HTMLElement)) throw new Error('Expected recovery guidance')
		expect(recoveryGuidance.hidden).toBe(false)
		expect(recoveryGuidance.textContent).toContain('Pause the bot')

		page.setSnapshot(state(undefined, [], { execute: true, paused: true, pendingTransactions: [pending] }))
		await page.refresh()
		expect(recoveryGuidance.hidden).toBe(true)

		const recoveryLink = page.window.document.querySelector('#operator-alerts a[href="/operations#recovery"]')
		expect(recoveryLink?.textContent).toBe('Review recovery')
		if (!(recoveryLink instanceof page.window.HTMLAnchorElement)) throw new Error('Expected recovery link')
		expect(page.window.document.getElementById('attention-badge')?.textContent).toContain('action')
		const pauseButton = page.window.document.getElementById('pause-button')
		if (!(pauseButton instanceof page.window.HTMLButtonElement)) throw new Error('Expected pause button')
		expect(pauseButton.textContent).toBe('Resume')
		expect(page.window.document.getElementById('mode-badge')?.textContent).toBe('Live armed')
		expect(page.pauseRequests).toHaveLength(0)
		pauseButton.click()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('resume-dialog')?.hasAttribute('open') === true, 'the resume dialog')
		const dialog = page.window.document.getElementById('resume-dialog')
		expect(page.pauseRequests).toHaveLength(0)
		expect(dialog?.hasAttribute('open')).toBe(true)
		expect(page.window.document.getElementById('resume-preflight')?.textContent).toContain('Recovery work')

		page.setSnapshot(state(undefined, [{ message: '1 transaction intent(s) require recovery before execution can continue', severity: 'error' }], { execute: true, paused: true, pendingTransactions: [pending] }))
		await page.refresh()
		expect(page.window.document.getElementById('recovery-list')?.textContent).toContain('Liquidate pool')
		expect(page.window.document.getElementById('attention-badge')?.textContent).toContain('action')

		const confirm = page.window.document.getElementById('confirm-resume')
		if (!(confirm instanceof page.window.HTMLButtonElement)) throw new Error('Expected resume confirmation')
		confirm.click()
		await page.waitUntilComplete()
		await waitFor(() => page.pauseRequests.length > 0, 'the resume request')
		expect(page.pauseRequests.length).toBeGreaterThan(0)
		expect(page.pauseRequests).toEqual(page.pauseRequests.map(() => ({ paused: false, revision: 'fixture-revision' })))
	})

	test('keeps unsaved strategy, network, and market edits when another panel saves', async () => {
		const saved = { ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: [], readRpcUrl: 'https://read.example', rpcQuorum: 1 as const } }
		saved.strategy = { ...example.strategy }
		saved.centralizedMarkets = { ...example.centralizedMarkets }
		const page = await dashboard(saved, state())
		const reserve = control(page, '#strategy-form input[name="walletReserveRep"]', page.window.HTMLInputElement)
		const readRpcUrl = control(page, '#read-rpc-url', page.window.HTMLInputElement)
		const symbol = control(page, '#market-configuration-editor input:not([type])', page.window.HTMLInputElement)
		reserve.value = '321'
		reserve.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		readRpcUrl.value = 'https://edited.example'
		readRpcUrl.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		symbol.value = 'EDITED'
		symbol.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		await waitFor(() => page.window.document.querySelector('.settings-badges[data-form="market-configuration-form"] .settings-badge') !== null, 'the unsaved market edit')

		const relays = control(page, '#relay-urls', page.window.HTMLTextAreaElement)
		relays.value = 'https://relay.example'
		relays.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		control(page, '#submission-form', page.window.HTMLFormElement).dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('submission-status')?.textContent?.includes('saved') === true, 'the delivery settings to be saved')
		expect(page.submissionRequests).toHaveLength(1)
		// A poll that notices the new operator-file revision reloads in the background without touching the edits either.
		page.setSnapshot({ ...state(), configurationRevision: 'revision-a' })
		await page.refresh()
		page.setSnapshot({ ...state(), configurationRevision: 'revision-b' })
		await page.refresh()

		expect(reserve.value).toBe('321')
		expect(readRpcUrl.value).toBe('https://edited.example')
		expect(control(page, '#market-configuration-editor input:not([type])', page.window.HTMLInputElement).value).toBe('EDITED')
		for (const formId of ['strategy-form', 'network-form', 'market-configuration-form']) {
			expect(Array.from(page.window.document.querySelectorAll(`.settings-badges[data-form="${formId}"] .settings-badge`), badge => badge.textContent)).toEqual(['Unsaved changes'])
		}
	})

	test('reloads the configuration when the bot reports a newer operator file', async () => {
		const page = await dashboard(mainnetConfiguration(), { ...state(), configurationRevision: 'revision-a' })
		await page.refresh()
		const loads = page.configurationRequestCount()
		await page.refresh()
		expect(page.configurationRequestCount()).toBe(loads)
		// The scan loop added a supported pool on its own: the snapshot's revision changes and the page follows.
		page.setConfiguration({ ...mainnetConfiguration(), selectedSecurityPools: [], strategy: { walletReserveRep: '77' } })
		page.setSnapshot({ ...state(), configurationRevision: 'revision-b' })
		await page.refresh()
		expect(page.configurationRequestCount()).toBe(loads + 1)
		expect(control(page, '#strategy-form input[name="walletReserveRep"]', page.window.HTMLInputElement).value).toBe('77')
		await page.refresh()
		expect(page.configurationRequestCount()).toBe(loads + 1)
	})

	test('resume preflight names the saved automatic actions instead of unsaved form edits', async () => {
		const saved = mainnetConfiguration()
		saved.securityPoolPolicy = { ...saved.securityPoolPolicy, allowFundedTakeovers: true, maximumPrincipalRep: '1000', maximumTotalPrincipalRep: '1000', maximumCommitmentCollateral: '100' }
		const page = await dashboard(saved, state(undefined, [], { execute: true, paused: true }))
		for (const name of ['allowFundedTakeovers']) {
			const toggle = control(page, `#strategy-form input[name="${name}"]`, page.window.HTMLInputElement)
			toggle.checked = false
			toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		}
		control(page, '#pause-button', page.window.HTMLButtonElement).click()
		await page.waitUntilComplete()
		const preflight = page.window.document.getElementById('resume-preflight')?.textContent ?? ''
		expect(preflight).toContain('Automatic actions enabled2 · funded takeovers, earnings claims')
		expect(preflight).toContain('unsaved strategy edits are not applied')
	})

	test('keeps a reconcile card, its typed hash, and its progress across polls during confirmation', async () => {
		const page = await dashboard(mainnetConfiguration(), state(undefined, [], { paused: true, pendingTransactions: [pending] }))
		const input = control(page, '#recovery-list input', page.window.HTMLInputElement)
		const form = control(page, '#recovery-list form', page.window.HTMLFormElement)
		expect(page.window.document.querySelector('#recovery-list a')?.getAttribute('href')).toBe(`https://etherscan.io/tx/${pending.hash}`)
		const replacement = `0x${'2'.repeat(64)}`
		input.value = replacement
		// Focus leaves the list, as it does when the confirmation dialog opens, and polls keep arriving.
		control(page, '#activity-filter', page.window.HTMLSelectElement).focus()
		await page.refresh()
		expect(page.window.document.querySelector('#recovery-list input')).toBe(input)
		expect(input.value).toBe(replacement)

		page.suspendNextReconcileRequest()
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.confirmationReview()
		await page.refresh()
		await page.confirmOperatorAction('RECONCILE')
		await waitFor(() => page.reconcileRequests.length > 0, 'the reconcile request')
		expect(page.reconcileRequests).toEqual([{ intentHash: pending.hash, replacementHash: replacement }])
		await page.refresh()
		const button = control(page, '#recovery-list button[type="submit"]', page.window.HTMLButtonElement)
		expect(page.window.document.querySelector('#recovery-list input')).toBe(input)
		expect(page.window.document.querySelector('#recovery-list .action-status')?.textContent).toBe('Checking RPC quorum and canonical finality…')
		expect(button.disabled).toBe(true)
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await Bun.sleep(10)
		expect(page.window.document.querySelector('.operator-confirm-dialog')).toBeNull()
		page.releaseReconcileRequest()
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.querySelector('#recovery-list .action-status')?.textContent === 'Reconciled', 'the reconciliation result')
		expect(page.reconcileRequests).toHaveLength(1)
		expect(page.window.document.querySelector('#recovery-list .action-status')?.textContent).toBe('Reconciled')
		expect(button.disabled).toBe(false)
	})

	test('shows a configuration failure on every page and recovers on the next poll', async () => {
		const page = await dashboard(mainnetConfiguration(), state(), false, true)
		const status = control(page, '#configuration-status', page.window.HTMLDivElement)
		expect(status.closest('[data-page-content]')).toBeNull()
		expect(status.classList.contains('hidden')).toBe(false)
		expect(status.textContent).toContain('Configuration is unavailable')
		expect(status.querySelector('button')?.textContent).toBe('Retry configuration')
		// Failed background retries leave the notice alone, so it is not re-announced and Retry keeps keyboard focus.
		const retry = status.querySelector('button')
		await page.refresh()
		await page.refresh()
		expect(status.classList.contains('hidden')).toBe(false)
		// Compared by identity: a failed element comparison would print both DOM trees.
		expect(status.querySelector('button') === retry).toBe(true)
		page.setConfigurationRequestFailure(false)
		await page.refresh()
		expect(status.classList.contains('hidden')).toBe(true)
		expect(page.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · chain 1')
		expect(page.window.document.getElementById('strategy-fields')?.hasAttribute('disabled')).toBe(false)
	})

	test('sends a signer once and refreshes the snapshot before reporting it', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		const input = control(page, '#private-key', page.window.HTMLInputElement)
		const form = control(page, '#signer-form', page.window.HTMLFormElement)
		input.value = `0x${'22'.repeat(32)}`
		input.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		page.suspendNextSignerRequest()
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await waitFor(() => page.signerRequests.length === 1, 'the signer request')
		await page.refresh()
		expect(input.disabled).toBe(true)
		expect(control(page, '#clear-signer-button', page.window.HTMLButtonElement).disabled).toBe(true)
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await Bun.sleep(10)
		expect(page.signerRequests).toHaveLength(1)
		const polls = page.stateRequestCount()
		page.releaseSignerRequest()
		await page.waitUntilComplete()
		await waitFor(() => !input.disabled, 'the signer form to unlock')
		expect(page.stateRequestCount()).toBeGreaterThan(polls)
		expect(input.disabled).toBe(false)
		expect(input.value).toBe('')
	})

	test('tells a bot that answers with unreadable state apart from an unreachable one', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		const errors = spyOn(page.window.console, 'error').mockImplementation(() => undefined)
		page.setStateResponse({ ...state(), execute: 'false' })
		await page.refresh()
		expect(page.window.document.getElementById('global-error')?.textContent).toContain('Reload the page')
		expect(errors).toHaveBeenCalled()
		page.setStateResponse(undefined)
		page.setStateRequestFailure(true)
		await page.refresh()
		expect(page.window.document.getElementById('global-error')?.textContent).toContain('State polling failed')
	})

	test('labels security pool selection, recovery refresh, and activity filters in operator terms', async () => {
		const saved = mainnetConfiguration()
		const page = await dashboard(saved, state())
		expect(page.window.document.querySelector('#security-pool-selection-form')?.textContent).toContain('Universe ID')
		expect(page.window.document.getElementById('recheck-recovery')?.textContent).toBe('Refresh')
		expect(Array.from(page.window.document.querySelectorAll('#activity-filter option'), option => option.getAttribute('value'))).toEqual(['all', 'failed', 'pending', 'confirmed', 'dry-run', 'info'])
		expect(Array.from(page.window.document.querySelectorAll('#metrics dt'), term => term.textContent).slice(0, 2)).toEqual(['Managed security pools', 'Selected security pools'])
	})
})
