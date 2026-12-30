import { afterEach, expect, test } from 'bun:test'
import { acceptOperatorDialog, element, operatorDialogText } from '../support/dashboard-elements.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot, type MutableStrategy } from '#state/operator-state'
import example from '../../config/operator.example.json'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { address, releaseDashboards, operatorState, mountDashboard } from '../support/dashboard-page.ts'

afterEach(releaseDashboards)

function strategy(minimumProfitBps: bigint): MutableStrategy {
	return {
		maxSpotTwapTicks: 100n,
		minimumProfitAttoWeth: 10n ** 16n,
		minimumProfitBps,
		minimumRemainingBlocks: 3n,
		minimumRemainingSeconds: 36n,
		twapSeconds: 1_800,
	}
}

test('keeps all mutations locked and ignores deferred old-chain responses until matching state and configuration arrive', async () => {
	let network: 'mainnet' | 'sepolia' = 'mainnet'
	let networkConfigured = true
	let deploymentUnavailable = false
	let currentStrategy = strategy(111n)
	let stateGate: Promise<void> | undefined
	let configurationGate: Promise<void> | undefined
	let releaseState: (() => void) | undefined
	let releaseConfiguration: (() => void) | undefined
	let hangProfileResponse = true
	let capable = false
	let stateFailure = true
	const submission = validateSubmissionSettings({ mode: 'public', relayUrls: [] })
	const connectivity = { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/', rpcQuorum: 1 }
	const deployment = {
		coordinatorAddresses: [],
		executor: undefined,
		openOracle: address,
		rep: address,
		uniswapV2Enabled: false,
		uniswapV3Enabled: true,
		uniswapV4Enabled: false,
		uniswapFactory: address,
		uniswapQuoter: address,
		uniswapRouter: undefined,
		uniswapV2Router: undefined,
		uniswapV4PoolManager: undefined,
		uniswapV4Quoter: undefined,
		weth: address,
	}
	const configuration = () => ({
		centralizedMarkets: {},
		connectivity,
		deployment,
		network,
		networkConfigured,
		runtime: example.runtime,
		settlement: example.settlement,
		strategy: {
			maxSpotTwapTicks: currentStrategy.maxSpotTwapTicks.toString(),
			minimumProfitBps: Number(currentStrategy.minimumProfitBps),
			minimumProfitWeth: '0.01',
			minimumRemainingBlocks: currentStrategy.minimumRemainingBlocks.toString(),
			minimumRemainingSeconds: currentStrategy.minimumRemainingSeconds.toString(),
			twapSeconds: currentStrategy.twapSeconds,
		},
		submission,
		approvedUniverses: [],
		tokenAddresses: [],
	})
	const snapshot = () => {
		const state = operatorState()
		if (deploymentUnavailable) state.marketAvailability = { kind: 'missing-deployment', chainId: 11_155_111, contracts: [{ name: 'Uniswap V3 factory', address }] }
		if (capable) {
			state.paused = false
			state.status = 'running'
			state.lastPollAt = new Date().toISOString()
		}
		state.endpointChecks = [{ chainId: 1, checkedAt: new Date().toISOString(), error: undefined, kind: 'read-rpc', status: 'healthy', target: 'https://mainnet-rpc.example' }]
		state.rpcEndpointHealth = [{ consecutiveFailures: 0, error: undefined, lastFailureAt: undefined, lastSuccessAt: new Date().toISOString(), latencyMilliseconds: 1, nextRetryAt: undefined, status: 'healthy', target: 'https://mainnet-live.example' }]
		return operatorSnapshot(state, currentStrategy, submission, connectivity, {
			deployment,
			execute: false,
			executor: undefined,
			expectedChainId: network === 'mainnet' ? 1 : 11_155_111,
			explorerUrl: network === 'mainnet' ? 'https://etherscan.io' : 'https://sepolia.etherscan.io',
			network,
			networkConfigured,
			openOracle: address,
			queuedSigner: undefined,
			savedWallet: undefined,
			wallet: undefined,
		})
	}
	const server = startDashboardServer(0, {
		getConfiguration: async () => {
			const captured = { configuration: configuration(), effectiveRpcQuorum: connectivity.rpcQuorum, revision: `${network}-revision` }
			const gate = configurationGate
			if (gate !== undefined) await gate
			return captured
		},
		getSnapshot: async () => {
			if (stateFailure) throw new Error('State unavailable')
			const captured = snapshot()
			const gate = stateGate
			if (gate !== undefined) await gate
			return captured
		},
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		switchNetworkProfile: async value => {
			if (typeof value !== 'object' || value === null) throw new Error('Unexpected profile request')
			const requestedNetwork = Reflect.get(value, 'network')
			if (requestedNetwork !== 'mainnet' && requestedNetwork !== 'sepolia') throw new Error('Unexpected profile request')
			if (requestedNetwork === 'sepolia' && hangProfileResponse) {
				network = 'sepolia'
				currentStrategy = strategy(222n)
			}
			return { network: requestedNetwork }
		},
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	let completeConfigurationWrites = 0
	const { page, window, triggerRefresh } = await mountDashboard(server, '/', async (url, method, response) => {
		if (url.pathname === '/api/configuration' && method === 'PUT') completeConfigurationWrites += 1
		// Lose the response after the profile was committed, as when the connection closes during restart.
		if (url.pathname === '/api/network-profile' && response.ok && hangProfileResponse) {
			hangProfileResponse = false
			return await new Promise<never>(() => {})
		}
	})
	const nativeSetTimeout = window.setTimeout.bind(window)
	window.setTimeout = (handler, timeout, ...arguments_) => nativeSetTimeout(handler, timeout === 500 ? 0 : timeout, ...arguments_)
	await waitFor(() => element(window, 'settings-chain-scope', window.HTMLElement).textContent.includes('Ethereum mainnet'), 'the mainnet configuration to load', 10_000)
	const initialConfigurationStatus = element(window, 'configuration-status', window.HTMLElement).textContent
	if (!element(window, 'settings-chain-scope', window.HTMLElement).textContent.includes('Ethereum mainnet')) throw new Error(`Initial configuration did not load: ${initialConfigurationStatus}`)
	expect(element(window, 'settings-chain-scope', window.HTMLElement).textContent).toContain('Ethereum mainnet')
	const rawConfiguration = element(window, 'configuration-json', window.HTMLTextAreaElement)
	const rawConfigurationForm = element(window, 'configuration-form', window.HTMLFormElement)
	const editedConfiguration: unknown = JSON.parse(rawConfiguration.value)
	const runtime = typeof editedConfiguration === 'object' && editedConfiguration !== null ? Reflect.get(editedConfiguration, 'runtime') : undefined
	const riskLimits = typeof runtime === 'object' && runtime !== null ? Reflect.get(runtime, 'riskLimits') : undefined
	if (typeof riskLimits !== 'object' || riskLimits === null) throw new Error('Missing loaded risk limits')
	Reflect.set(riskLimits, 'maxTotalLockedWeth', '12')
	rawConfiguration.value = JSON.stringify(editedConfiguration)
	rawConfigurationForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await Bun.sleep(20)
	expect(completeConfigurationWrites).toBe(0)
	expect(rawConfiguration.readOnly).toBe(true)
	expect(rawConfigurationForm.querySelector('button[type="submit"]')).toBeNull()
	expect(element(window, 'launch-notice', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'capability-badge', window.HTMLElement).textContent).toBe('Capability unavailable')
	expect(element(window, 'attention-badge', window.HTMLElement).dataset['tone']).toBe('warning')
	stateFailure = false
	triggerRefresh()
	await page.waitUntilComplete()
	expect(element(window, 'capability-badge', window.HTMLElement).textContent).toBe('Operator blocked')
	expect(element(window, 'attention-badge', window.HTMLElement).textContent).toBe('1 action')

	capable = true
	triggerRefresh()
	await page.waitUntilComplete()
	expect(element(window, 'capability-badge', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'attention-badge', window.HTMLElement).dataset['tone']).toBe('ok')
	configurationGate = new Promise(resolve => (releaseConfiguration = resolve))
	element(window, 'reload-configuration-button', window.HTMLButtonElement).click()
	await Bun.sleep(10)
	stateFailure = true
	triggerRefresh()
	await waitFor(() => element(window, 'operator-health', window.HTMLElement).textContent.includes('Dashboard state is stale; retrying.'), 'the stale dashboard state notice')
	expect(element(window, 'launch-notice', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'capability-badge', window.HTMLElement).textContent).toBe('Capability unavailable')
	expect(element(window, 'attention-badge', window.HTMLElement).dataset['tone']).toBe('warning')
	expect(element(window, 'operator-health', window.HTMLElement).textContent).toContain('Dashboard state is stale; retrying.')
	releaseConfiguration?.()
	await waitFor(() => element(window, 'configuration-status', window.HTMLElement).textContent === '', 'the configuration reload to finish')
	expect(element(window, 'configuration-status', window.HTMLElement).textContent).toBe('')
	expect(element(window, 'operator-health', window.HTMLElement).textContent).toContain('Dashboard state is stale; retrying.')
	configurationGate = undefined
	stateFailure = false
	triggerRefresh()
	await page.waitUntilComplete()
	expect(element(window, 'capability-badge', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'attention-badge', window.HTMLElement).dataset['tone']).toBe('ok')
	expect(element(window, 'operator-health', window.HTMLElement).textContent).not.toContain('Dashboard state is stale; retrying.')

	capable = false
	triggerRefresh()
	await page.waitUntilComplete()

	stateGate = new Promise(resolve => (releaseState = resolve))
	configurationGate = new Promise(resolve => (releaseConfiguration = resolve))
	triggerRefresh()
	element(window, 'reload-configuration-button', window.HTMLButtonElement).click()
	await Bun.sleep(10)
	const networkSelect = element(window, 'network-name', window.HTMLSelectElement)
	networkSelect.value = 'sepolia'
	networkSelect.dispatchEvent(new window.Event('change'))
	// Nothing switches until the operator confirms; the selector already shows the saved chain again.
	const switchReview = await operatorDialogText(window)
	expect(networkSelect.value).toBe('mainnet')
	expect(element(window, 'network-target-status', window.HTMLElement).hidden).toBe(true)
	expect(switchReview).toContain('Ethereum mainnet→Sepolia')
	expect(switchReview).toContain('are not managed until you switch back')
	await acceptOperatorDialog(window)
	await waitFor(() => !element(window, 'network-target-status', window.HTMLElement).hidden, 'the profile switch to start')

	expect(networkSelect.value).toBe('mainnet')
	expect(element(window, 'network-target-status', window.HTMLElement).hidden).toBe(false)
	expect(element(window, 'network-target-status', window.HTMLElement).textContent).toBe('Switching from mainnet to sepolia. Existing chain settings remain visible until the new profile loads.')
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(true)
	expect(element(window, 'pause-button', window.HTMLButtonElement).disabled).toBe(true)
	releaseState?.()
	releaseConfiguration?.()
	stateGate = new Promise(resolve => (releaseState = resolve))
	configurationGate = new Promise(resolve => (releaseConfiguration = resolve))
	await Bun.sleep(20)
	expect(networkSelect.value).toBe('mainnet')
	expect(element(window, 'settings-chain-scope', window.HTMLElement).textContent).toContain('Ethereum mainnet')
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(true)

	releaseState?.()
	releaseConfiguration?.()
	stateGate = undefined
	configurationGate = undefined
	await waitFor(() => element(window, 'settings-chain-scope', window.HTMLElement).textContent.includes('Sepolia'), 'the Sepolia profile to load', 10_000)
	expect(element(window, 'settings-chain-scope', window.HTMLElement).textContent).toContain('Sepolia')
	expect(element(window, 'network-name', window.HTMLSelectElement).value).toBe('sepolia')
	expect(element(window, 'network-target-status', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(element(window, 'configuration-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(element(window, 'pause-button', window.HTMLButtonElement).disabled).toBe(false)
	expect(element(window, 'endpoint-checks', window.HTMLElement).textContent).not.toContain('Chain 1')
	expect(element(window, 'endpoint-checks', window.HTMLElement).textContent).not.toContain('mainnet')
	const loadedProfitInput = window.document.querySelector('[name="minimumProfitBps"]')
	if (!(loadedProfitInput instanceof window.HTMLInputElement)) throw new Error('Missing minimum profit input')
	expect(loadedProfitInput.value).toBe('222')

	const mainnetSelect = element(window, 'network-name', window.HTMLSelectElement)
	mainnetSelect.value = 'mainnet'
	mainnetSelect.dispatchEvent(new window.Event('change'))
	await acceptOperatorDialog(window)
	await waitFor(() => element(window, 'connectivity-status', window.HTMLElement).textContent.includes('did not reconnect in time'), 'the reconnect to time out', 10_000)
	expect(element(window, 'connectivity-status', window.HTMLElement).textContent).toBe('The dashboard did not reconnect in time. Retry to load the active chain profile and its saved settings.')
	const profileRetry = element(window, 'profile-switch-retry-button', window.HTMLButtonElement)
	expect(profileRetry.hidden).toBe(false)
	expect(profileRetry.disabled).toBe(false)
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(true)
	network = 'mainnet'
	currentStrategy = strategy(333n)
	profileRetry.click()
	await waitFor(() => element(window, 'settings-chain-scope', window.HTMLElement).textContent.includes('Ethereum mainnet'), 'the mainnet profile to load after the retry', 10_000)
	await waitFor(() => !element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled, 'the mainnet settings to unlock')
	expect(element(window, 'settings-chain-scope', window.HTMLElement).textContent).toContain('Ethereum mainnet')
	expect(element(window, 'network-name', window.HTMLSelectElement).value).toBe('mainnet')
	expect(element(window, 'network-target-status', window.HTMLElement).hidden).toBe(true)
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(element(window, 'configuration-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(element(window, 'pause-button', window.HTMLButtonElement).disabled).toBe(false)
	const profitInput = window.document.querySelector('[name="minimumProfitBps"]')
	if (!(profitInput instanceof window.HTMLInputElement)) throw new Error('Missing minimum profit input')
	expect(profitInput.value).toBe('333')

	// A switch that never took effect must also recover: state and configuration still report mainnet.
	networkSelect.value = 'sepolia'
	networkSelect.dispatchEvent(new window.Event('change'))
	await acceptOperatorDialog(window)
	await waitFor(() => !profileRetry.hidden, 'the retry button after a switch that never took effect', 10_000)
	expect(profileRetry.hidden).toBe(false)
	profileRetry.click()
	await waitFor(() => profileRetry.hidden, 'the active profile to load again', 10_000)
	expect(profileRetry.hidden).toBe(true)
	expect(networkSelect.value).toBe('mainnet')
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(profitInput.value).toBe('333')

	page.evaluate(await (await fetch(new URL('/header-notices.js', server.url))).text())
	networkConfigured = false
	window.history.replaceState({}, '', '/settings')
	window.dispatchEvent(new window.PopStateEvent('popstate'))
	triggerRefresh()
	await page.waitUntilComplete()
	const launchNotice = element(window, 'launch-notice', window.HTMLElement)
	expect(launchNotice.hidden).toBe(false)
	expect(launchNotice.closest('header')).not.toBeNull()
	expect(launchNotice.textContent).toContain('Network setup required')
	expect(launchNotice.textContent).toContain('in Settings')
	networkConfigured = true
	triggerRefresh()
	await page.waitUntilComplete()
	expect(launchNotice.hidden).toBe(true)
	capable = true
	deploymentUnavailable = true
	triggerRefresh()
	await page.waitUntilComplete()
	expect(element(window, 'header-notices-count', window.HTMLElement).textContent).toBe('1')
	expect(element(window, 'header-notices', window.HTMLDetailsElement).open).toBe(false)
	expect(element(window, 'notice-title', window.HTMLElement).textContent).toBe('Deployment unavailable')
	deploymentUnavailable = false
	triggerRefresh()
	await page.waitUntilComplete()
	expect(element(window, 'header-notices-count', window.HTMLElement).textContent).toBe('0')
})
