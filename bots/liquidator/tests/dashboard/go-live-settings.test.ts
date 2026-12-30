import { afterEach, describe, expect, test } from 'bun:test'
import { configuration, dashboard, mainnetConfiguration, readiness, releaseDashboards, state } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('liquidator go-live settings', () => {
	test('groups Settings into numbered steps with a jump bar and shared panels', async () => {
		const page = await dashboard()
		expect(Array.from(page.window.document.querySelectorAll('#settings-nav a'), chip => chip.textContent)).toEqual(['1Connect', '2Markets', '3Liquidation policy', '4Go live'])
		expect(Array.from(page.window.document.querySelectorAll('.settings-section'), section => section.id)).toEqual(['settings-connect', 'settings-markets', 'settings-policy', 'settings-go-live'])
		expect(Array.from(page.window.document.querySelectorAll('#settings-go-live .settings-group > summary strong'), title => title.textContent)).toEqual(['Execution signer', 'Submission', 'Execution mode'])
		expect(page.window.document.querySelector('#settings-nav a[aria-current="true"]')?.getAttribute('data-settings-target')).toBe('settings-connect')
		expect(page.window.document.querySelector('.settings-badges[data-form="strategy-form"]')).not.toBeNull()
		const strategySave = page.window.document.querySelector('#strategy-form button[type="submit"]')
		if (!(strategySave instanceof page.window.HTMLButtonElement)) throw new Error('Expected strategy save button')
		expect(strategySave.disabled).toBe(true)
		const reserve = page.window.document.querySelector('#strategy-form input[name="walletReserveRep"]')
		if (!(reserve instanceof page.window.HTMLInputElement)) throw new Error('Expected strategy input')
		reserve.value = '250'
		reserve.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		expect(strategySave.disabled).toBe(false)
		expect(Array.from(page.window.document.querySelectorAll('.settings-badges[data-form="strategy-form"] .settings-badge'), badge => badge.textContent)).toEqual(['Unsaved changes'])
	})

	test('lists every live-execution prerequisite and locks the switch until they hold', async () => {
		const page = await dashboard(configuration(), state(undefined, [], { lastScannedBlock: '120' }))
		expect(readiness(page)).toEqual([
			'false:Execution signer=Set one under Execution signer',
			'false:Chain and RPC endpoints=Save the chain and RPC endpoints under Connect',
			'true:Independent quorum RPCs=0 configured · 0 required',
			'true:Canonical contracts=Verified at block 120',
			'true:Delivery=Public mempool',
			'true~:Approved universes=1 approved',
			'true~:Selected security pools=1 selected',
			'false~:Market evidence=No market sources configured · optional',
		])
		const toggle = page.window.document.getElementById('execution-enabled')
		if (!(toggle instanceof page.window.HTMLInputElement)) throw new Error('Expected execution switch')
		expect(toggle.disabled).toBe(true)
		expect(page.window.document.getElementById('execution-mode-summary')?.textContent).toBe('Dry run · prerequisites missing')

		// The configuration only reloads through a save, so the delivery form carries each connectivity change into the checklist.
		const saveDelivery = async (mode: 'private' | 'public', relays: string) => {
			const form = page.window.document.getElementById('submission-form')
			const modeSelect = page.window.document.getElementById('submission-mode')
			const relayInput = page.window.document.getElementById('relay-urls')
			const fieldset = page.window.document.getElementById('submission-fieldset')
			if (!(form instanceof page.window.HTMLFormElement) || !(modeSelect instanceof page.window.HTMLSelectElement) || !(relayInput instanceof page.window.HTMLTextAreaElement) || !(fieldset instanceof page.window.HTMLFieldSetElement)) throw new Error('Expected submission controls')
			modeSelect.value = mode
			relayInput.value = relays
			const sent = page.submissionRequests.length
			form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
			await page.waitUntilComplete()
			await waitFor(() => page.submissionRequests.length > sent && !fieldset.disabled, 'the delivery settings to be saved')
		}
		page.setConfiguration({ ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: ['https://one.example'], readRpcUrl: 'https://read.example', rpcQuorum: 2 } })
		page.setSnapshot(state(undefined, [], { deploymentCheckedBlock: '121', deploymentMissingName: 'Security pool factory', lastScannedBlock: '120', wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }))
		await page.refresh()
		await saveDelivery('private', '')
		expect(readiness(page)).toEqual([
			'true:Execution signer=0xabcdef…efabcd',
			'true:Chain and RPC endpoints=Ethereum mainnet · chain 1',
			'false:Independent quorum RPCs=1 configured · 2 required',
			'false:Canonical contracts=Missing Security pool factory at block 121',
			'false:Delivery=Private · 0 relays',
			'true~:Approved universes=1 approved',
			'true~:Selected security pools=1 selected',
			'false~:Market evidence=No market sources configured · optional',
		])
		expect(toggle.disabled).toBe(true)

		page.setConfiguration({ ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: ['https://one.example', 'https://two.example'], readRpcUrl: 'https://read.example', rpcQuorum: 2 } })
		page.setSnapshot(state(undefined, [], { lastScannedBlock: '122', wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }))
		await page.refresh()
		await saveDelivery('private', 'https://relay.example')
		expect(readiness(page).slice(0, 5)).toEqual(['true:Execution signer=0xabcdef…efabcd', 'true:Chain and RPC endpoints=Ethereum mainnet · chain 1', 'true:Independent quorum RPCs=2 configured · 2 required', 'true:Canonical contracts=Verified at block 122', 'true:Delivery=Private · 1 relay'])
		expect(toggle.disabled).toBe(false)
		expect(page.window.document.getElementById('execution-mode-summary')?.textContent).toBe('Dry run · ready to go live')
	})

	test('arms live execution through the readiness-gated switch and returns to the saved mode when the bot rejects it', async () => {
		const ready = { ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: [], readRpcUrl: 'https://read.example', rpcQuorum: 1 as const }, networkConfigured: true }
		const page = await dashboard(ready, state(undefined, [], { lastScannedBlock: '120', wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }))
		const form = page.window.document.getElementById('execution-form')
		const toggle = page.window.document.getElementById('execution-enabled')
		const save = page.window.document.querySelector('#execution-form button[type="submit"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(toggle instanceof page.window.HTMLInputElement) || !(save instanceof page.window.HTMLButtonElement)) throw new Error('Expected execution mode controls')
		expect(toggle.disabled).toBe(false)
		expect(save.disabled).toBe(true)
		toggle.checked = true
		toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		expect(save.disabled).toBe(false)
		// Another form's save reloads the configuration without discarding the unsaved switch.
		const submissionForm = page.window.document.getElementById('submission-form')
		if (!(submissionForm instanceof page.window.HTMLFormElement)) throw new Error('Expected submission form')
		submissionForm.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('submission-status')?.textContent?.includes('saved') === true, 'the delivery settings to be saved')
		expect(page.submissionRequests).toHaveLength(1)
		expect(toggle.checked).toBe(true)
		expect(save.disabled).toBe(false)
		expect(Array.from(page.window.document.querySelectorAll('.settings-badges[data-form="execution-form"] .settings-badge'), badge => badge.textContent)).toEqual(['Unsaved changes'])
		page.rejectExecution('Live execution requires an active signer')
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('execution-status')?.classList.contains('error') === true, 'the execution mode rejection')
		expect(page.executionRequests).toEqual([{ execute: true }])
		expect(toggle.checked).toBe(false)
		expect(page.window.document.getElementById('execution-status')?.textContent).toBe('Live execution requires an active signer')
		expect(page.window.document.getElementById('execution-status')?.classList.contains('error')).toBe(true)

		page.rejectExecution(undefined)
		toggle.checked = true
		toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('execution-status')?.textContent?.includes('Live execution armed') === true, 'live execution to be armed')
		expect(page.executionRequests).toEqual([{ execute: true }, { execute: true }])
		expect(toggle.checked).toBe(true)
		expect(page.window.document.getElementById('execution-status')?.textContent).toContain('Live execution armed')
		expect(page.window.document.getElementById('execution-mode-summary')?.textContent).toBe('Dry run · ready to go live')
		expect(Array.from(page.window.document.querySelectorAll('.settings-badges[data-form="execution-form"] .settings-badge'), badge => badge.textContent)).toEqual([])
		page.setSnapshot(state(undefined, [], { execute: true, lastScannedBlock: '120', paused: true, wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }))
		await page.refresh()
		expect(page.window.document.getElementById('execution-mode-summary')?.textContent).toBe('Live')
		expect(page.window.document.getElementById('mode-badge')?.textContent).toBe('Live armed')
	})

	test('keeps a delivery save locked across polls until the bot answers', async () => {
		const page = await dashboard()
		const form = page.window.document.getElementById('submission-form')
		const fieldset = page.window.document.getElementById('submission-fieldset')
		const relays = page.window.document.getElementById('relay-urls')
		const save = page.window.document.querySelector('#submission-form button[type="submit"]')
		if (!(form instanceof page.window.HTMLFormElement) || !(fieldset instanceof page.window.HTMLFieldSetElement) || !(relays instanceof page.window.HTMLTextAreaElement) || !(save instanceof page.window.HTMLButtonElement)) throw new Error('Expected submission controls')
		relays.value = 'https://relay.example'
		relays.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		page.suspendNextSubmissionRequest()
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.submissionRequests.length === 1, 'the delivery request')
		expect(page.submissionRequests).toHaveLength(1)
		expect(fieldset.disabled).toBe(true)
		// A poll re-derives every control's state; the in-flight save must stay locked and must not be sent again.
		await page.refresh()
		expect(fieldset.disabled).toBe(true)
		expect(save.disabled).toBe(true)
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		expect(page.submissionRequests).toHaveLength(1)
		page.releaseSubmissionRequest()
		await page.waitUntilComplete()
		await waitFor(() => !fieldset.disabled, 'the delivery form to unlock')
		expect(fieldset.disabled).toBe(false)
		expect(save.disabled).toBe(true)
		expect(page.window.document.getElementById('submission-status')?.textContent).toContain('saved')
	})

	test('reloads the saved execution mode when an arming response is lost and keeps the switch locked until it can', async () => {
		const ready = { ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: [], readRpcUrl: 'https://read.example', rpcQuorum: 1 as const }, networkConfigured: true }
		const page = await dashboard(ready, state(undefined, [], { lastScannedBlock: '120', wallet: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }))
		const form = page.window.document.getElementById('execution-form')
		const fieldset = page.window.document.getElementById('execution-fieldset')
		const toggle = page.window.document.getElementById('execution-enabled')
		const status = page.window.document.getElementById('execution-status')
		if (!(form instanceof page.window.HTMLFormElement) || !(fieldset instanceof page.window.HTMLFieldSetElement) || !(toggle instanceof page.window.HTMLInputElement) || status === null) throw new Error('Expected execution mode controls')
		const submit = async (expectedStatus: string) => {
			form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
			await page.waitUntilComplete()
			await waitFor(() => status.textContent.includes(expectedStatus), 'the execution mode outcome')
		}
		// The bot arms, but the response is lost while the configuration cannot be reloaded either: the panel stays locked.
		page.loseExecutionResponse(true)
		page.setConfigurationRequestFailure(true)
		toggle.checked = true
		toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await submit('could not be reloaded')
		expect(page.executionRequests).toEqual([{ execute: true }])
		expect(status.textContent).toContain('could not be reloaded')
		expect(fieldset.disabled).toBe(true)
		await page.refresh()
		expect(fieldset.disabled).toBe(true)
		// Retrying the configuration load resolves the outcome: the switch shows the armed mode the bot actually holds.
		page.setConfigurationRequestFailure(false)
		const retry = page.window.document.querySelector('#configuration-status button')
		if (!(retry instanceof page.window.HTMLButtonElement)) throw new Error('Expected configuration retry')
		retry.click()
		await page.waitUntilComplete()
		await waitFor(() => !fieldset.disabled, 'the execution form to unlock')
		expect(toggle.checked).toBe(true)
		expect(fieldset.disabled).toBe(false)
		expect(Array.from(page.window.document.querySelectorAll('.settings-badges[data-form="execution-form"] .settings-badge'), badge => badge.textContent)).toEqual([])
		expect(page.window.document.getElementById('execution-mode-summary')?.textContent).toBe('Dry run · ready to go live')
		// A lost disarm response reloads immediately when the configuration is reachable.
		toggle.checked = false
		toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await submit('saved execution mode was reloaded')
		expect(page.executionRequests).toEqual([{ execute: true }, { execute: false }])
		expect(status.textContent).toContain('saved execution mode was reloaded')
		expect(toggle.checked).toBe(false)
		expect(fieldset.disabled).toBe(false)
		// A refused change still restores the previous mode without a reload.
		page.loseExecutionResponse(false)
		page.rejectExecution('Live execution requires an active signer')
		toggle.checked = true
		toggle.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await submit('Live execution requires an active signer')
		expect(toggle.checked).toBe(false)
		expect(status.textContent).toBe('Live execution requires an active signer')
	})

	test('saves transaction delivery settings from the Submission panel', async () => {
		const page = await dashboard()
		const form = page.window.document.getElementById('submission-form')
		const mode = page.window.document.getElementById('submission-mode')
		const relays = page.window.document.getElementById('relay-urls')
		const minimum = page.window.document.getElementById('minimum-bundle-relay-successes')
		if (!(form instanceof page.window.HTMLFormElement) || !(mode instanceof page.window.HTMLSelectElement) || !(relays instanceof page.window.HTMLTextAreaElement) || !(minimum instanceof page.window.HTMLInputElement)) throw new Error('Expected submission controls')
		expect(mode.value).toBe('public')
		expect(minimum.value).toBe('1')
		mode.value = 'private'
		relays.value = 'https://relay-one.example\nhttps://relay-two.example\n'
		minimum.value = '2'
		form.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('submission-status')?.textContent?.includes('saved') === true, 'the delivery settings to be saved')
		expect(page.submissionRequests).toEqual([{ minimumBundleRelaySuccesses: 2, mode: 'private', relayUrls: ['https://relay-one.example', 'https://relay-two.example'] }])
		expect(page.window.document.getElementById('submission-status')?.textContent).toContain('saved')
		expect(relays.value).toBe('https://relay-one.example\nhttps://relay-two.example')
		expect(readiness(page)).toContain('true:Delivery=Private · 2 relays')
	})
})
