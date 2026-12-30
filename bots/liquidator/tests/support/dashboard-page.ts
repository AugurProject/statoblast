import { parseSecurityPoolPolicy, serializeSecurityPoolPolicy } from '../../src/config/security-pool-policy.ts'
import type { MarketSourceRow } from '../../src/dashboard/api-validation.ts'
import { Browser } from 'happy-dom'
import { startDashboardServer } from '../../src/dashboard/dashboard-server.ts'
import example from '../../config/operator.example.json'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'

const servers: ReturnType<typeof startDashboardServer>[] = []
const browsers: Browser[] = []

export async function releaseDashboards() {
	for (const server of servers.splice(0)) server.stop(true)
	for (const browser of browsers.splice(0)) await browser.close()
}

export type PendingTransaction = {
	hash: string
	kind: string
	label: string
	maxBlockNumber: string
	mode: 'private' | 'public'
	nonce: string
	requiresMarketEvidence: boolean
	submissionBlock: string
}

export type DashboardUniverse = {
	approved: boolean
	forkedPoolCount: number
	forkQuestionId: string
	forkTime: string
	id: string
	migratableVaultCount: number
	operationalPoolCount: number
	outcomeIndex?: string
	parentId?: string
	poolCount: number
	repToken: string
	selectedPoolCount: number
}

export type DashboardConfiguration = {
	approvedUniverses: string[]
	centralizedMarkets: unknown
	childMarketConfigurations: unknown[]
	connectivity?: { publicRpcUrls: string[]; quorumRpcUrls: string[]; readRpcUrl: string; rpcQuorum: 1 | 2 }
	desiredPools: unknown[]
	network?: { chainId: number; explorerUrl: string; name: 'mainnet' | 'sepolia' }
	networkConfigured?: boolean
	runtime: { execute: boolean }
	selectedSecurityPools: { address: string; universeId: string }[]
	strategy: Record<string, string | number | boolean>
	securityPoolPolicy: ReturnType<typeof serializeSecurityPoolPolicy>
	submission: { minimumBundleRelaySuccesses: number; mode: 'private' | 'public'; relayUrls: string[] }
}

export function universe(id: string, parentId?: string, outcomeIndex?: string): DashboardUniverse {
	return {
		approved: true,
		forkedPoolCount: 0,
		forkQuestionId: '7',
		forkTime: '0',
		id,
		migratableVaultCount: 0,
		operationalPoolCount: 1,
		...(outcomeIndex === undefined ? {} : { outcomeIndex }),
		...(parentId === undefined ? {} : { parentId }),
		poolCount: 1,
		repToken: '0x3',
		selectedPoolCount: 1,
	}
}

export function configuration(approvedUniverses = ['1'], network?: DashboardConfiguration['network']): DashboardConfiguration {
	return {
		approvedUniverses,
		centralizedMarkets: {},
		childMarketConfigurations: [],
		desiredPools: [],
		network: network ?? { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' },
		networkConfigured: network !== undefined,
		runtime: { execute: false },
		selectedSecurityPools: [{ address: '0x1111111111111111111111111111111111111111', universeId: '0' }],
		strategy: { ...example.strategy },
		securityPoolPolicy: serializeSecurityPoolPolicy(parseSecurityPoolPolicy(undefined)),
		submission: { minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: [] },
	}
}

export function mainnetConfiguration(approvedUniverses = ['1']) {
	return configuration(approvedUniverses, { chainId: 1, explorerUrl: 'https://etherscan.io', name: 'mainnet' })
}

export function state(
	error?: string,
	alerts: { message: string; severity: 'error' | 'warning' }[] = [],
	options: {
		configurationRevision?: string
		deploymentCheckedBlock?: string
		deploymentMissingName?: string
		execute?: boolean
		lastScannedBlock?: string
		lastScannedTimestamp?: string
		marketSources?: MarketSourceRow[]
		network?: 'mainnet' | 'sepolia'
		paused?: boolean
		pendingTransactions?: PendingTransaction[]
		rpcEndpointHealth?: { consecutiveFailures: number; latencyMilliseconds?: number; status: string; target: string }[]
		universes?: DashboardUniverse[]
		wallet?: string
		walletRep?: Record<string, string>
	} = {},
) {
	const botVault: { address: string; capacityOwnershipEth: string; claimableFeesEth: string; healthBps?: string; openInterestDisplay: string; vaultRepBacking: string } = { address: '0x2', capacityOwnershipEth: '0', openInterestDisplay: '0', vaultRepBacking: '0', claimableFeesEth: '0' }
	return {
		activities: [],
		operatorCapable: true,
		alerts,
		configurationRevision: options.configurationRevision ?? 'fixture-revision',
		deploymentCheckedBlock: options.deploymentCheckedBlock,
		deploymentMissingName: options.deploymentMissingName,
		error,
		execute: options.execute ?? false,
		lastScannedBlock: options.lastScannedBlock,
		lastScannedTimestamp: options.lastScannedTimestamp,
		metrics: {
			approvedUniverseCount: 1,
			assumedOpenInterestEth: '0',
			candidateCount: 0,
			deployedRep: '0',
			eligiblePoolCount: 1,
			poolCount: 1,
			selectedPoolCount: 1,
			walletEth: '1',
		},
		walletRep: options.walletRep,
		network: options.network ?? 'mainnet',
		paused: options.paused ?? false,
		pendingTransactions: options.pendingTransactions ?? [],
		rpcEndpointHealth: options.rpcEndpointHealth ?? [],
		pools: [
			{
				knownVaultCount: '0',
				address: '0x1111111111111111111111111111111111111111',
				approvedUniverse: true,
				botVault,
				candidateCount: 0,
				settlementCollateralEth: '0',
				centralizedPriceAllowed: true,
				isPriceValid: true,
				lastPrice: '1',
				multiplierBps: '10000',
				questionId: '7',
				selected: true,
				systemState: '0',
				totalCapacityOwnershipEth: '0',
				totalPoolHeldRep: '0',
				universeId: '1',
			},
		],
		scanning: false,
		status: 'running',
		marketSources: options.marketSources ?? [],
		universes: options.universes ?? [universe('1')],
		wallet: options.wallet,
	}
}

export async function dashboard(initialConfiguration = mainnetConfiguration(), initialState = state('rpc secret at /api/internal'), initialStateRequestFailure = false, initialConfigurationRequestFailure = false, poolCatalog = false) {
	const server = startDashboardServer(0, {
		getConfiguration: () => ({}),
		getState: () => ({}),
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setApprovedUniverses: value => value,
		setPaused: value => value,
		setSelectedSecurityPools: value => value,
		setSigner: value => value,
		setStrategy: value => value,
	})
	servers.push(server)
	const browser = new Browser({
		settings: {
			enableJavaScriptEvaluation: true,
			suppressInsecureJavaScriptEnvironmentWarning: true,
		},
	})
	browsers.push(browser)
	const page = browser.newPage()
	page.url = server.url.href
	page.content = (await (await fetch(new URL(poolCatalog ? '/pools' : '/', server.url))).text()).replace('<script type="module" src="/dashboard.js"></script>', '')
	const window = page.mainFrame.window
	Reflect.set(window, 'Boolean', Boolean)
	Reflect.set(window, 'Date', Date)
	Reflect.set(window, 'AbortController', AbortController)
	Reflect.set(window, 'Map', Map)
	Reflect.set(window, 'Set', Set)
	Reflect.set(window, 'JSON', JSON)
	Reflect.set(window, 'Error', Error)
	Reflect.set(window, 'Math', Math)
	Reflect.set(window, 'Number', Number)
	Reflect.set(window, 'Object', Object)
	Reflect.set(window, 'Promise', Promise)
	Reflect.set(window, 'Reflect', Reflect)
	Reflect.set(window, 'String', String)
	Reflect.set(window, 'decodeURIComponent', decodeURIComponent)
	const refreshCallbacks: (() => unknown)[] = []
	window.setInterval = handler => {
		if (typeof handler === 'function') refreshCallbacks.push(() => handler())
		const timeout = window.setTimeout(() => undefined, 1)
		window.clearTimeout(timeout)
		return timeout
	}
	let selectionFailure = false
	const marketConfigurationRequests: unknown[] = []
	let snapshot = initialState
	let stateResponseOverride: unknown
	let currentConfiguration = initialConfiguration
	let pendingProfileConfiguration: DashboardConfiguration | undefined
	let staleProfilePolls = 0
	let configurationRequestFailure = initialConfigurationRequestFailure
	let hangNextConfigurationRequest = false
	let hangNextProfileResponse = false
	let rejectPause: boolean | string = false
	let rejectSigner: string | undefined
	let networkConnectivityFailureMessage: string | undefined
	const pauseRequests: unknown[] = []
	const executionRequests: unknown[] = []
	const submissionRequests: unknown[] = []
	let rejectExecution: string | undefined
	let loseExecutionResponse = false
	const approvedUniverseRequests: string[][] = []
	const selectedPoolRequests: string[][] = []
	const supportedPoolRequests: unknown[] = []
	const profileRequests: unknown[] = []
	const signerRequests: unknown[] = []
	const reconcileRequests: unknown[] = []
	const strategyRequests: unknown[] = []
	const networkConnectivityRequests: unknown[] = []
	let configurationRequestCount = 0
	let profileSwitchNeverApplies = false
	let releaseSignerRequest: (() => void) | undefined
	let releaseReconcileRequest: (() => void) | undefined
	let releaseNetworkConnectivityRequest: (() => void) | undefined
	let stateRequestCount = 0
	let stateRequestFailure = initialStateRequestFailure
	let hangNextStateRequest = false
	let releaseStateRequest: (() => void) | undefined
	let releasePauseRequest: (() => void) | undefined
	let releaseMarketSourceRequest: (() => void) | undefined
	let releaseApprovedUniverseRequest: (() => void) | undefined
	let releaseSelectedPoolRequest: (() => void) | undefined
	let releaseSubmissionRequest: (() => void) | undefined
	window.fetch = async (input, init) => {
		const inputUrl = typeof input === 'string' || input instanceof window.URL ? input.toString() : Reflect.get(input, 'url')
		if (typeof inputUrl !== 'string') throw new Error('Unexpected request URL')
		const url = new URL(inputUrl, server.url)
		if (url.pathname === '/api/supported-security-pool') {
			supportedPoolRequests.push(JSON.parse(String(init?.body)))
			if (releaseSelectedPoolRequest !== undefined) await new Promise<void>(resolve => (releaseSelectedPoolRequest = resolve))
			if (selectionFailure) return new window.Response('{}', { status: 400 })
			const value = JSON.parse(String(init?.body))
			const remaining = currentConfiguration.selectedSecurityPools.filter(item => item.address !== value.address || item.universeId !== value.universeId)
			currentConfiguration = { ...currentConfiguration, selectedSecurityPools: value.supported ? [...remaining, { address: value.address, universeId: value.universeId }] : remaining }
			return new window.Response(JSON.stringify(currentConfiguration))
		}
		if (url.pathname === '/api/configuration') {
			configurationRequestCount += 1
			if (hangNextConfigurationRequest) {
				hangNextConfigurationRequest = false
				return await new Promise<InstanceType<typeof window.Response>>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(new Error('fixture configuration request aborted')), { once: true })
				})
			}
			if (configurationRequestFailure) return new window.Response(JSON.stringify({ error: 'configuration fixture unavailable' }), { headers: { 'content-type': 'application/json' }, status: 503 })
			if (pendingProfileConfiguration !== undefined) {
				if (staleProfilePolls === 0) {
					currentConfiguration = pendingProfileConfiguration
					pendingProfileConfiguration = undefined
					snapshot = { ...snapshot, network: 'sepolia' }
				} else staleProfilePolls -= 1
			}
			return new window.Response(JSON.stringify(currentConfiguration), {
				headers: { 'content-type': 'application/json' },
			})
		}
		if (url.pathname === '/api/state') {
			stateRequestCount += 1
			const capturedSnapshot = stateResponseOverride ?? snapshot
			if (hangNextStateRequest) {
				hangNextStateRequest = false
				return await new Promise<InstanceType<typeof window.Response>>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(new Error('fixture state request aborted')), { once: true })
				})
			}
			if (releaseStateRequest !== undefined) await new Promise<void>(resolve => (releaseStateRequest = resolve))
			if (stateRequestFailure) return new window.Response(JSON.stringify({ error: 'state fixture unavailable' }), { headers: { 'content-type': 'application/json' }, status: 503 })
			return new window.Response(JSON.stringify(capturedSnapshot), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/test-market-sources') {
			if (releaseMarketSourceRequest !== undefined) await new Promise<void>(resolve => (releaseMarketSourceRequest = resolve))
			return new window.Response(JSON.stringify({ assets: [{ assetId: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sources: [{ id: 'uniswap-v2', kind: 'dex', market: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', status: 'observed' }] }], blockNumber: '42' }), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/market-configuration') {
			const request: unknown = JSON.parse(String(init?.body))
			marketConfigurationRequests.push(request)
			if (typeof request !== 'object' || request === null) throw new Error('Unexpected market configuration request')
			currentConfiguration = { ...currentConfiguration, centralizedMarkets: Reflect.get(request, 'root'), childMarketConfigurations: Reflect.get(request, 'children'), desiredPools: Reflect.get(request, 'desiredPools') }
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/signer') {
			signerRequests.push(JSON.parse(String(init?.body)))
			if (releaseSignerRequest !== undefined) await new Promise<void>(resolve => (releaseSignerRequest = resolve))
		}
		if (url.pathname === '/api/reconcile-transaction') {
			reconcileRequests.push(JSON.parse(String(init?.body)))
			if (releaseReconcileRequest !== undefined) await new Promise<void>(resolve => (releaseReconcileRequest = resolve))
		}
		if (url.pathname === '/api/strategy') {
			const request: unknown = JSON.parse(String(init?.body))
			strategyRequests.push(request)
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/signer' && rejectSigner !== undefined) return new window.Response(JSON.stringify({ error: rejectSigner }), { headers: { 'content-type': 'application/json' }, status: 400 })
		if (url.pathname === '/api/paused' && rejectPause) {
			return new window.Response(JSON.stringify({ error: typeof rejectPause === 'string' ? rejectPause : 'Fixture rejected /api/paused with secret' }), { headers: { 'content-type': 'application/json' }, status: 400 })
		}
		if (url.pathname === '/api/approved-universes') {
			const approved: unknown = JSON.parse(String(init?.body))
			if (!Array.isArray(approved)) throw new Error('Unexpected approved-universe request')
			const approvedValues: string[] = []
			for (const value of approved) {
				if (typeof value !== 'string') throw new Error('Unexpected approved-universe request')
				approvedValues.push(value)
			}
			approvedUniverseRequests.push(approvedValues)
			if (releaseApprovedUniverseRequest !== undefined) await new Promise<void>(resolve => (releaseApprovedUniverseRequest = resolve))
			currentConfiguration = { ...currentConfiguration, approvedUniverses: approvedValues }
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/selected-security-pools') {
			const selected: unknown = JSON.parse(String(init?.body))
			if (!Array.isArray(selected) || selected.some(value => typeof value !== 'string')) throw new Error('Unexpected selected-pool request')
			const selectedValues = selected.map(String)
			selectedPoolRequests.push(selectedValues)
			if (releaseSelectedPoolRequest !== undefined) await new Promise<void>(resolve => (releaseSelectedPoolRequest = resolve))
			currentConfiguration = { ...currentConfiguration, selectedSecurityPools: selectedValues.map(address => ({ address, universeId: '0' })) }
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/network-connectivity') {
			networkConnectivityRequests.push(JSON.parse(String(init?.body)))
			if (releaseNetworkConnectivityRequest !== undefined) await new Promise<void>(resolve => (releaseNetworkConnectivityRequest = resolve))
			if (networkConnectivityFailureMessage !== undefined) {
				return new window.Response(JSON.stringify({ error: networkConnectivityFailureMessage }), { headers: { 'content-type': 'application/json' }, status: 400 })
			}
			currentConfiguration = {
				...currentConfiguration,
				connectivity: { publicRpcUrls: [], quorumRpcUrls: [], readRpcUrl: 'https://sepolia.example', rpcQuorum: 1 },
				network: { chainId: 11_155_111, explorerUrl: 'https://sepolia.etherscan.io', name: 'sepolia' },
				networkConfigured: true,
			}
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/network-profile') {
			profileRequests.push(JSON.parse(String(init?.body)))
			// The bot never answers and never leaves the active profile, as when its preflight of the other profile fails late.
			if (profileSwitchNeverApplies) {
				return await new Promise<InstanceType<typeof window.Response>>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(new Error('fixture profile request aborted')), { once: true })
				})
			}
			snapshot = { ...snapshot, network: 'sepolia' }
			pendingProfileConfiguration = {
				...currentConfiguration,
				connectivity: { publicRpcUrls: [], quorumRpcUrls: [], readRpcUrl: '', rpcQuorum: 1 },
				network: { chainId: 11_155_111, explorerUrl: 'https://sepolia.etherscan.io', name: 'sepolia' },
				networkConfigured: false,
			}
			if (hangNextProfileResponse) {
				hangNextProfileResponse = false
				return await new Promise<InstanceType<typeof window.Response>>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(new Error('fixture profile request aborted')), { once: true })
				})
			}
			return new window.Response(JSON.stringify(pendingProfileConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/paused') {
			const request: unknown = JSON.parse(String(init?.body))
			pauseRequests.push(request)
			if (releasePauseRequest !== undefined) await new Promise<void>(resolve => (releasePauseRequest = resolve))
		}
		if (url.pathname === '/api/execution') {
			const request: unknown = JSON.parse(String(init?.body))
			executionRequests.push(request)
			if (rejectExecution !== undefined) return new window.Response(JSON.stringify({ error: rejectExecution }), { headers: { 'content-type': 'application/json' }, status: 400 })
			const execute = typeof request === 'object' && request !== null && Reflect.get(request, 'execute') === true
			currentConfiguration = { ...currentConfiguration, runtime: { ...currentConfiguration.runtime, execute } }
			if (execute) snapshot = { ...snapshot, paused: true }
			// The change committed, but the response never reaches the dashboard.
			if (loseExecutionResponse) throw new TypeError('fetch failed')
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		if (url.pathname === '/api/submission') {
			const request: unknown = JSON.parse(String(init?.body))
			submissionRequests.push(request)
			if (releaseSubmissionRequest !== undefined) await new Promise<void>(resolve => (releaseSubmissionRequest = resolve))
			if (typeof request !== 'object' || request === null) throw new Error('Unexpected submission request')
			currentConfiguration = { ...currentConfiguration, submission: { minimumBundleRelaySuccesses: Number(Reflect.get(request, 'minimumBundleRelaySuccesses')), mode: Reflect.get(request, 'mode') === 'private' ? 'private' : 'public', relayUrls: [...(Reflect.get(request, 'relayUrls') ?? [])].map(String) } }
			return new window.Response(JSON.stringify(currentConfiguration), { headers: { 'content-type': 'application/json' } })
		}
		return new window.Response('{}', { headers: { 'content-type': 'application/json' } })
	}
	page.evaluate(await (await fetch(new URL('/dashboard.js', server.url))).text())
	await page.waitUntilComplete()
	const refresh = refreshCallbacks[0]
	if (refresh === undefined) throw new Error('Dashboard did not register its refresh interval')
	const blockTick = refreshCallbacks[1]
	if (blockTick === undefined) throw new Error('Dashboard did not register its block-age interval')
	/** Waits for the shared confirmation dialog and returns it so a test can read the review. */
	const confirmationReview = async () => {
		await waitFor(() => window.document.querySelector('.operator-confirm-dialog') !== null, 'the operator confirmation dialog')
		return window.document.querySelector('.operator-confirm-dialog')
	}
	return {
		confirmationReview,
		openMonitoredPools: async () => {
			const link = window.document.querySelector('.section-nav a[href="/pools"]')
			if (!(link instanceof window.HTMLAnchorElement)) throw new Error('Missing pool navigation')
			link.click()
			await page.waitUntilComplete()
		},
		marketConfigurationRequests,
		setSelectionFailure: (failed: boolean) => {
			selectionFailure = failed
		},
		blockTick,
		refresh: async () => {
			await refresh()
			await page.waitUntilComplete()
		},
		rejectSigner: (message: string) => {
			rejectSigner = message
		},
		rejectPause: (reject: boolean | string) => {
			rejectPause = reject
		},
		setStateResponse: (value: unknown) => {
			stateResponseOverride = value
		},
		setSnapshot: (next: ReturnType<typeof state>) => {
			snapshot = next
		},
		approvedUniverseRequests,
		selectedPoolRequests,
		supportedPoolRequests,
		profileRequests,
		signerRequests,
		reconcileRequests,
		strategyRequests,
		networkConnectivityRequests,
		configurationRequestCount: () => configurationRequestCount,
		setProfileSwitchNeverApplies: (never: boolean) => {
			profileSwitchNeverApplies = never
		},
		suspendNextSignerRequest: () => {
			releaseSignerRequest = () => undefined
		},
		releaseSignerRequest: () => {
			const release = releaseSignerRequest
			releaseSignerRequest = undefined
			release?.()
		},
		suspendNextReconcileRequest: () => {
			releaseReconcileRequest = () => undefined
		},
		releaseReconcileRequest: () => {
			const release = releaseReconcileRequest
			releaseReconcileRequest = undefined
			release?.()
		},
		suspendNextNetworkConnectivityRequest: () => {
			releaseNetworkConnectivityRequest = () => undefined
		},
		releaseNetworkConnectivityRequest: () => {
			const release = releaseNetworkConnectivityRequest
			releaseNetworkConnectivityRequest = undefined
			release?.()
		},
		/** Waits for the shared confirmation dialog, types its phrase when one is required, and confirms it. */
		confirmOperatorAction: async (phrase?: string) => {
			await confirmationReview()
			const confirm = window.document.getElementById('operator-confirm-submit')
			if (!(confirm instanceof window.HTMLButtonElement)) throw new Error('Expected an operator confirmation dialog')
			if (phrase !== undefined) {
				const input = window.document.getElementById('operator-confirm-phrase')
				if (!(input instanceof window.HTMLInputElement)) throw new Error('Expected a confirmation phrase input')
				input.value = phrase
				input.dispatchEvent(new window.Event('input', { bubbles: true }))
				await waitFor(() => !confirm.disabled, 'the typed phrase to enable the confirmation')
			}
			confirm.click()
			await waitFor(() => window.document.querySelector('.operator-confirm-dialog') === null, 'the operator confirmation to close')
		},
		pauseRequests,
		executionRequests,
		submissionRequests,
		rejectExecution: (message: string | undefined) => {
			rejectExecution = message
		},
		loseExecutionResponse: (lose: boolean) => {
			loseExecutionResponse = lose
		},
		setConfiguration: (next: DashboardConfiguration) => {
			currentConfiguration = next
		},
		stateRequestCount: () => stateRequestCount,
		setStateRequestFailure: (failed: boolean) => {
			stateRequestFailure = failed
		},
		setConfigurationRequestFailure: (failed: boolean) => {
			configurationRequestFailure = failed
		},
		setNetworkConnectivityFailureMessage: (message: string | undefined) => {
			networkConnectivityFailureMessage = message
		},
		setStaleProfilePolls: (count: number) => {
			staleProfilePolls = count
		},
		hangNextConfigurationRequest: () => {
			hangNextConfigurationRequest = true
		},
		hangNextProfileResponse: () => {
			hangNextProfileResponse = true
		},
		hangNextStateRequest: () => {
			hangNextStateRequest = true
		},
		suspendNextStateRequest: () => {
			releaseStateRequest = () => undefined
		},
		releaseStateRequest: () => {
			const release = releaseStateRequest
			releaseStateRequest = undefined
			release?.()
		},
		suspendNextPauseRequest: () => {
			releasePauseRequest = () => undefined
		},
		releasePauseRequest: () => {
			const release = releasePauseRequest
			releasePauseRequest = undefined
			release?.()
		},
		suspendNextMarketSourceRequest: () => {
			releaseMarketSourceRequest = () => undefined
		},
		releaseMarketSourceRequest: () => {
			const release = releaseMarketSourceRequest
			releaseMarketSourceRequest = undefined
			release?.()
		},
		suspendNextApprovedUniverseRequest: () => {
			releaseApprovedUniverseRequest = () => undefined
		},
		releaseApprovedUniverseRequest: () => {
			const release = releaseApprovedUniverseRequest
			releaseApprovedUniverseRequest = undefined
			release?.()
		},
		suspendNextSubmissionRequest: () => {
			releaseSubmissionRequest = () => undefined
		},
		releaseSubmissionRequest: () => {
			const release = releaseSubmissionRequest
			releaseSubmissionRequest = undefined
			release?.()
		},
		suspendNextSelectedPoolRequest: () => {
			releaseSelectedPoolRequest = () => undefined
		},
		releaseSelectedPoolRequest: () => {
			const release = releaseSelectedPoolRequest
			releaseSelectedPoolRequest = undefined
			release?.()
		},
		window,
		waitUntilComplete: () => page.waitUntilComplete(),
	}
}

/** Summarises the go-live checklist as `ready[~]:label=detail` lines, where `~` marks advisory items. */
export const readiness = (page: Awaited<ReturnType<typeof dashboard>>) =>
	Array.from(page.window.document.querySelectorAll('#execution-checklist li'), item => `${item.getAttribute('data-ready') ?? ''}${item.getAttribute('data-advisory') === 'true' ? '~' : ''}:${item.querySelector('.readiness-label')?.textContent ?? ''}=${item.querySelector('strong')?.textContent ?? ''}`)

export function control<T>(page: Awaited<ReturnType<typeof dashboard>>, selector: string, elementConstructor: new (...parameters: never[]) => T) {
	const found = page.window.document.querySelector(selector)
	if (!(found instanceof elementConstructor)) throw new Error(`Expected dashboard control ${selector}`)
	return found
}
