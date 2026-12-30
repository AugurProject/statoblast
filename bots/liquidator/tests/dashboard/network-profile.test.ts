import { controlReconnectTimers } from '../support/reconnect-test-clock.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { configuration, control, dashboard, mainnetConfiguration, releaseDashboards, state } from '../support/dashboard-page.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

afterEach(releaseDashboards)

describe('liquidator network settings and chain profiles', () => {
	test('keeps network identity visible and updates it after configuration', async () => {
		const unconfigured = await dashboard(configuration(), { ...state(), operatorCapable: false })
		expect(unconfigured.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · RPC setup required')
		expect(unconfigured.window.document.getElementById('settings-chain-scope')?.textContent).toContain('Editing the Ethereum mainnet profile')
		expect(unconfigured.window.document.getElementById('network-scope-summary')?.textContent).toContain('Ethereum mainnet profile')
		expect(unconfigured.window.document.getElementById('network-fields')?.hasAttribute('disabled')).toBe(false)
		for (const id of ['market-configuration-fields', 'strategy-fields']) expect(unconfigured.window.document.getElementById(id)?.hasAttribute('disabled')).toBe(true)
		const signerInput = unconfigured.window.document.querySelector('#signer-form input[name="privateKey"]')
		const poolInput = unconfigured.window.document.querySelector('#security-pool-selection-form input[name="address"]')
		const universeInput = unconfigured.window.document.querySelector('#universe-rows input')
		if (!(signerInput instanceof unconfigured.window.HTMLInputElement) || !(poolInput instanceof unconfigured.window.HTMLInputElement) || !(universeInput instanceof unconfigured.window.HTMLInputElement)) throw new Error('Expected chain-specific settings controls')
		expect(signerInput.disabled).toBe(true)
		expect(poolInput.closest('fieldset')?.hasAttribute('disabled')).toBe(true)
		expect(universeInput.disabled).toBe(true)
		const attention = unconfigured.window.document.getElementById('attention-badge')
		expect(attention?.textContent).toBe('1 action')
		expect(attention?.getAttribute('href')).toBe('/settings#network-connectivity')
		if (!(attention instanceof unconfigured.window.HTMLAnchorElement)) throw new Error('Expected network-setup attention action')
		const networkForm = unconfigured.window.document.getElementById('network-form')
		const networkName = unconfigured.window.document.getElementById('network-name')
		const readRpcUrl = unconfigured.window.document.getElementById('read-rpc-url')
		const publicRpcUrls = unconfigured.window.document.getElementById('public-rpc-urls')
		if (!(networkForm instanceof unconfigured.window.HTMLFormElement) || !(networkName instanceof unconfigured.window.HTMLSelectElement) || !(readRpcUrl instanceof unconfigured.window.HTMLInputElement) || !(publicRpcUrls instanceof unconfigured.window.HTMLTextAreaElement)) {
			throw new Error('Expected network configuration controls')
		}
		networkName.value = 'sepolia'
		readRpcUrl.value = 'https://sepolia.example'
		publicRpcUrls.value = 'https://sepolia.example'
		unconfigured.setSnapshot({ ...state(), operatorCapable: true })
		networkForm.dispatchEvent(new unconfigured.window.Event('submit', { bubbles: true, cancelable: true }))
		await unconfigured.waitUntilComplete()
		await unconfigured.refresh()
		await waitFor(() => unconfigured.window.document.getElementById('network-status')?.textContent?.startsWith('Chain and RPCs passed validation') === true, 'the saved network status')
		expect({
			attention: unconfigured.window.document.getElementById('attention-badge')?.hasAttribute('hidden'),
			badge: unconfigured.window.document.getElementById('network-badge')?.textContent,
			status: unconfigured.window.document.getElementById('network-status')?.textContent,
		}).toEqual({ attention: true, badge: 'Sepolia · chain 11155111', status: 'Chain and RPCs passed validation, were saved, and apply to the next scan.' })
		expect(unconfigured.window.document.getElementById('settings-chain-scope')?.textContent).toContain('Editing the Sepolia profile')
		expect(unconfigured.window.document.getElementById('network-scope-summary')?.textContent).toBe('Sepolia profile · switchable')
		expect(networkName.disabled).toBe(false)
		for (const id of ['market-configuration-fields', 'strategy-fields']) expect(unconfigured.window.document.getElementById(id)?.hasAttribute('disabled')).toBe(false)
		expect(signerInput.disabled).toBe(false)

		const mainnet = await dashboard(configuration(['1'], { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' }), state())
		expect(mainnet.window.document.getElementById('network-badge')?.textContent).toBe('Mainnet · chain 1')
	})

	test('keeps the active chain visible and locked while a requested profile loads', async () => {
		const page = await dashboard(
			{ ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://mainnet-public.example'], quorumRpcUrls: ['https://mainnet-quorum-a.example', 'https://mainnet-quorum-b.example'], readRpcUrl: 'https://mainnet-read.example', rpcQuorum: 2 } },
			state(undefined, [], { rpcEndpointHealth: [{ consecutiveFailures: 0, latencyMilliseconds: 84, status: 'healthy', target: 'https://mainnet.example' }] }),
		)
		const advanceUntil = controlReconnectTimers(page.window)
		page.setStaleProfilePolls(3)
		page.hangNextProfileResponse()
		page.hangNextConfigurationRequest()
		const networkName = page.window.document.getElementById('network-name')
		const networkFields = page.window.document.getElementById('network-fields')
		const strategyFields = page.window.document.getElementById('strategy-fields')
		const rpcQuorum = page.window.document.getElementById('rpc-quorum')
		const readRpcUrl = page.window.document.getElementById('read-rpc-url')
		if (!(networkName instanceof page.window.HTMLSelectElement) || !(networkFields instanceof page.window.HTMLFieldSetElement) || !(strategyFields instanceof page.window.HTMLFieldSetElement) || !(rpcQuorum instanceof page.window.HTMLSelectElement) || !(readRpcUrl instanceof page.window.HTMLInputElement))
			throw new Error('Expected chain-profile controls')
		expect(rpcQuorum.value).toBe('2')
		expect(page.window.document.getElementById('rpc-endpoint-health')?.children).toHaveLength(1)
		const testSources = page.window.document.getElementById('test-market-sources')
		if (!(testSources instanceof page.window.HTMLButtonElement)) throw new Error('Expected source test control')
		page.suspendNextMarketSourceRequest()
		testSources.click()
		await new Promise<void>(resolve => setImmediate(resolve))
		page.suspendNextStateRequest()
		const staleStateRefresh = page.refresh()
		await new Promise<void>(resolve => setImmediate(resolve))
		networkName.value = 'sepolia'
		networkName.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		// The select returns to the active profile and nothing is sent until the operator confirms the switch.
		expect(networkName.value).toBe('mainnet')
		expect(page.profileRequests).toHaveLength(0)
		await page.confirmOperatorAction()
		await new Promise<void>(resolve => setImmediate(resolve))
		expect(page.profileRequests).toEqual([{ network: 'sepolia' }])
		expect(networkName.value).toBe('mainnet')
		expect(networkFields.disabled).toBe(true)
		expect(strategyFields.disabled).toBe(true)
		expect(page.window.document.getElementById('network-status')?.textContent).toBe('Switching to the Sepolia profile…')
		expect(page.window.document.getElementById('settings-chain-scope')?.textContent).toContain('Editing the Ethereum mainnet profile')
		expect(page.window.document.getElementById('network-scope-summary')?.textContent).toBe('Ethereum mainnet profile · switching to Sepolia')
		expect(readRpcUrl.value).toBe('https://mainnet-read.example')
		expect(rpcQuorum.value).toBe('2')
		expect(page.window.document.getElementById('market-source-rows')?.textContent).not.toContain('Observed')
		expect(page.window.document.getElementById('market-source-caption')?.textContent).toBe('Configured source admission')
		expect(page.window.document.getElementById('show-active-admission')?.classList.contains('hidden')).toBe(true)
		page.releaseMarketSourceRequest()
		await new Promise<void>(resolve => setImmediate(resolve))
		expect(page.window.document.getElementById('market-source-rows')?.textContent).not.toContain('Observed')
		expect(page.window.document.getElementById('market-source-caption')?.textContent).toBe('Configured source admission')
		expect(page.window.document.getElementById('show-active-admission')?.classList.contains('hidden')).toBe(true)
		page.releaseStateRequest()
		await new Promise<void>(resolve => setImmediate(resolve))
		expect(networkName.value).toBe('mainnet')
		await staleStateRefresh
		await advanceUntil(() => networkName.value === 'sepolia' && !networkFields.disabled)
		expect(networkName.value).toBe('sepolia')
		expect(networkFields.disabled).toBe(false)
		expect(strategyFields.disabled).toBe(true)
		expect(page.window.document.getElementById('settings-chain-scope')?.textContent).toContain('Editing the Sepolia profile')
		expect(page.window.document.getElementById('network-scope-summary')?.textContent).toBe('Sepolia profile · switchable')
		expect(page.window.document.getElementById('network-badge')?.textContent).toBe('Sepolia · RPC setup required')
		expect(page.window.document.getElementById('network-status')?.textContent).toBe('Sepolia profile loaded; RPC setup required.')
		expect(rpcQuorum.value).toBe('1')
		expect(page.window.document.getElementById('rpc-endpoint-health')?.children).toHaveLength(0)
	})

	test('shows the returned connectivity failure when saving RPC settings fails', async () => {
		const page = await dashboard(configuration(), state())
		page.setNetworkConnectivityFailureMessage('RPC http://reth:8545 failed while calling eth_chainId: The operation timed out. The hostname reth must resolve from the bot process; Docker service names like reth only work when the bot shares that container network.')
		const networkForm = page.window.document.getElementById('network-form')
		const readRpcUrl = page.window.document.getElementById('read-rpc-url')
		const publicRpcUrls = page.window.document.getElementById('public-rpc-urls')
		if (!(networkForm instanceof page.window.HTMLFormElement) || !(readRpcUrl instanceof page.window.HTMLInputElement) || !(publicRpcUrls instanceof page.window.HTMLTextAreaElement)) {
			throw new Error('Expected network configuration controls')
		}

		readRpcUrl.value = 'http://reth:8545'
		publicRpcUrls.value = 'http://reth:8545'
		networkForm.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await page.waitUntilComplete()
		await waitFor(() => page.window.document.getElementById('network-status')?.classList.contains('error') === true, 'the connectivity failure')

		const networkStatus = page.window.document.getElementById('network-status')
		expect(networkStatus?.textContent).toBe('RPC http://reth:8545 failed while calling eth_chainId: The operation timed out. The hostname reth must resolve from the bot process; Docker service names like reth only work when the bot shares that container network.')
		expect(networkStatus?.classList.contains('error')).toBe(true)
	})

	test('keeps resume locked when configuration and network identity are unavailable', async () => {
		const page = await dashboard(configuration(), state(undefined, [], { execute: true, paused: true }), false, true)
		const pauseButton = page.window.document.getElementById('pause-button')
		const confirmResume = page.window.document.getElementById('confirm-resume')
		if (!(pauseButton instanceof page.window.HTMLButtonElement) || !(confirmResume instanceof page.window.HTMLButtonElement)) throw new Error('Expected resume controls')

		expect(page.window.document.getElementById('network-badge')?.textContent).toBe('Network unavailable')
		expect(pauseButton.textContent).toBe('Resume')
		expect(pauseButton.disabled).toBe(true)
		expect(confirmResume.disabled).toBe(true)
		pauseButton.click()
		expect(page.pauseRequests).toHaveLength(0)
	})

	test('asks before switching chain profiles and requires a typed phrase while live', async () => {
		const page = await dashboard(mainnetConfiguration(), state(undefined, [], { execute: true }))
		const networkName = control(page, '#network-name', page.window.HTMLSelectElement)
		networkName.value = 'sepolia'
		networkName.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await page.confirmationReview()
		const dialog = page.window.document.querySelector('.operator-confirm-dialog')
		expect(dialog?.textContent).toContain('pauses the bot')
		expect(control(page, '#operator-confirm-submit', page.window.HTMLButtonElement).disabled).toBe(true)
		expect(networkName.value).toBe('mainnet')
		const cancel = dialog?.querySelector('button[type="button"]')
		if (!(cancel instanceof page.window.HTMLButtonElement)) throw new Error('Expected a cancel button')
		cancel.click()
		await Bun.sleep(10)
		expect(page.profileRequests).toHaveLength(0)
		expect(control(page, '#network-fields', page.window.HTMLFieldSetElement).disabled).toBe(false)

		networkName.value = 'sepolia'
		networkName.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await page.confirmOperatorAction('SWITCH CHAIN')
		expect(page.profileRequests).toEqual([{ network: 'sepolia' }])
	})

	test('unlocks on the active profile when a switch request times out and never takes effect', async () => {
		const page = await dashboard(mainnetConfiguration(), state())
		page.setProfileSwitchNeverApplies(true)
		// The reconnect wait polls every half second; the test shortens only that delay.
		const originalSetTimeout = page.window.setTimeout.bind(page.window)
		page.window.setTimeout = (handler, delay, ...rest) => originalSetTimeout(handler, delay === 500 ? 5 : delay, ...rest)
		const networkName = control(page, '#network-name', page.window.HTMLSelectElement)
		const networkFields = control(page, '#network-fields', page.window.HTMLFieldSetElement)
		networkName.value = 'sepolia'
		networkName.dispatchEvent(new page.window.Event('change', { bubbles: true }))
		await page.confirmOperatorAction()
		expect(networkFields.disabled).toBe(true)
		const status = page.window.document.getElementById('network-status')
		await waitFor(() => status?.textContent?.includes('did not take effect') === true, 'the abandoned profile switch', 15_000)
		expect(status?.textContent).toBe('The switch to the Sepolia profile did not take effect; the bot still runs the Ethereum mainnet profile. Check the bot logs before retrying.')
		expect(status?.textContent).not.toContain('was saved')
		await page.refresh()
		expect(networkFields.disabled).toBe(false)
		expect(networkName.value).toBe('mainnet')
		expect(page.window.document.getElementById('network-scope-summary')?.textContent).toBe('Ethereum mainnet profile · switchable')
		// State keeps rendering instead of being dropped as belonging to the wrong chain.
		page.setSnapshot(state(undefined, [], { lastScannedBlock: '777' }))
		await page.refresh()
		expect(page.window.document.getElementById('block-status')?.textContent).toContain('Block 777')
	}, 30_000)

	test('keeps in-flight network saves and source probes locked across polls', async () => {
		const page = await dashboard({ ...mainnetConfiguration(), connectivity: { publicRpcUrls: ['https://public.example'], quorumRpcUrls: [], readRpcUrl: 'https://read.example', rpcQuorum: 1 } }, state())
		const networkForm = control(page, '#network-form', page.window.HTMLFormElement)
		const networkFields = control(page, '#network-fields', page.window.HTMLFieldSetElement)
		const readRpcUrl = control(page, '#read-rpc-url', page.window.HTMLInputElement)
		readRpcUrl.value = 'https://next.example'
		readRpcUrl.dispatchEvent(new page.window.Event('input', { bubbles: true }))
		page.suspendNextNetworkConnectivityRequest()
		networkForm.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await waitFor(() => page.networkConnectivityRequests.length === 1, 'the connectivity request')
		const testSources = control(page, '#test-market-sources', page.window.HTMLButtonElement)
		page.suspendNextMarketSourceRequest()
		testSources.click()
		await waitFor(() => testSources.disabled, 'the source test to start')
		await page.refresh()
		expect(networkFields.disabled).toBe(true)
		expect(testSources.disabled).toBe(true)
		networkForm.dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }))
		await Bun.sleep(10)
		expect(page.networkConnectivityRequests).toHaveLength(1)
		page.releaseNetworkConnectivityRequest()
		page.releaseMarketSourceRequest()
		await page.waitUntilComplete()
		await waitFor(() => !networkFields.disabled && !testSources.disabled, 'the network form and the source test to unlock')
		expect(networkFields.disabled).toBe(false)
		expect(testSources.disabled).toBe(false)
	})
})
