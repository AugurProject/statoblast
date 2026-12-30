import { expect } from 'bun:test'
import { Browser, type BrowserWindow } from 'happy-dom'
import { element } from './dashboard-elements.ts'
import { join } from 'node:path'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { getAddress, type Address } from '@zoltar/bot-shared/ethereum'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot, type OperatorState } from '#state/operator-state'
import example from '../../config/operator.example.json'
import { parseOperatorSettings, serializeOperatorSettings } from '#config/settings-store'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { operatorStateFixture } from './operator-state.ts'

const servers: ReturnType<typeof startDashboardServer>[] = []
const browsers: Browser[] = []
export const address = '0x0000000000000000000000000000000000000001' as Address

export async function releaseDashboards() {
	for (const server of servers.splice(0)) server.stop(true)
	for (const browser of browsers.splice(0)) await browser.close()
}

export function operatorState(): OperatorState {
	return operatorStateFixture({ blockNumber: '100', blockTimestamp: '1000', paused: true, status: 'paused' })
}

/** Replaces the dashboard's polling intervals with a manual trigger so each test decides when a refresh happens. */
function stubIntervals(window: BrowserWindow) {
	const intervalCallbacks: (() => unknown)[] = []
	window.setInterval = handler => {
		if (typeof handler === 'function') intervalCallbacks.push(() => void handler())
		const timeout = window.setTimeout(() => undefined, 1)
		window.clearTimeout(timeout)
		return timeout
	}
	return () => {
		const refresh = intervalCallbacks[0]
		if (refresh === undefined) throw new Error('Dashboard did not register its refresh interval')
		refresh()
	}
}

/** Opens the dashboard in a browser window with its polling stubbed. Both are released by `releaseDashboards`. */
export async function mountDashboard(server: ReturnType<typeof startDashboardServer>, path: string, afterResponse?: (url: URL, method: string, response: Response) => Promise<void>) {
	servers.push(server)
	const browser = new Browser({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } })
	browsers.push(browser)
	const page = browser.newPage()
	page.url = new URL(path, server.url).href
	page.content = (await (await fetch(server.url)).text()).replace('<script type="module" src="/dashboard.js"></script>', '').replace('<script type="module" src="/header-notices.js"></script>', '')
	const window = page.mainFrame.window
	for (const [name, value] of Object.entries({ AbortController, Array, Boolean, Date, Error, Intl, JSON, Map, Math, Number, Object, Promise, Reflect, Set, String, SyntaxError, decodeURIComponent })) Reflect.set(window, name, value)
	const triggerRefresh = stubIntervals(window)
	window.fetch = async (input, init) => {
		const inputUrl = typeof input === 'string' || input instanceof window.URL ? input.toString() : Reflect.get(input, 'url')
		if (typeof inputUrl !== 'string') throw new Error('Unexpected request URL')
		const url = new URL(inputUrl, server.url)
		const response = init?.method === undefined || init.method === 'GET' ? await fetch(url) : await fetch(url, { body: String(init.body), headers: { ...Object.fromEntries(new window.Headers(init.headers)), origin: server.url.origin }, method: init.method })
		await afterResponse?.(url, init?.method ?? 'GET', response)
		return new window.Response(await response.text(), { headers: Object.fromEntries(response.headers), status: response.status })
	}
	const build = await Bun.build({ entrypoints: [join(import.meta.dir, '..', '..', 'src', 'dashboard', 'dashboard.ts')], target: 'browser' })
	const output = build.outputs[0]
	if (!build.success || output === undefined) throw new Error('Could not build dashboard fixture')
	page.evaluate(await output.text())
	await page.waitUntilComplete()
	return { page, triggerRefresh, window }
}

export function sepoliaSnapshot(state: OperatorState, settings: ReturnType<typeof parseOperatorSettings>) {
	return operatorSnapshot(state, settings.strategy, settings.submission, settings.connectivity, {
		deployment: settings.deployment,
		execute: false,
		executor: undefined,
		expectedChainId: 11_155_111,
		explorerUrl: 'https://sepolia.etherscan.io',
		network: 'sepolia',
		networkConfigured: true,
		openOracle: settings.deployment.openOracle,
		queuedSigner: undefined,
		savedWallet: undefined,
		wallet: undefined,
	})
}

/** A configured Sepolia operator whose saves are recorded, for the tests of reviews, reloads, and the resume readiness check. */
export function reviewFixture() {
	let settings = parseOperatorSettings({ ...example, network: 'sepolia', networkConfigured: true, connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' } })
	const state = operatorState()
	const root = { forkQuestionId: 0n, forkTime: 0n, id: 0n, outcomeIndex: undefined, parentId: undefined, repToken: address }
	const child = (id: bigint) => ({ forkQuestionId: 0n, forkTime: 0n, id, outcomeIndex: id, parentId: 0n, repToken: getAddress(`0x${id.toString(16).padStart(40, '0')}`) })
	state.universes = [root, child(11n), child(12n)]
	const fixed: { execute: boolean; queuedSigner: { kind: 'apply'; address: Address } | undefined; wallet: Address | undefined } = { execute: false, queuedSigner: undefined, wallet: undefined }
	const requests: { paused: boolean[]; strategy: unknown[]; submission: unknown[]; universes: unknown[] } = { paused: [], strategy: [], submission: [], universes: [] }
	const failures: { paused: Error | undefined; state: boolean } = { paused: undefined, state: false }
	const snapshot = () => {
		if (failures.state) throw new Error('State unavailable')
		return operatorSnapshot(state, settings.strategy, settings.submission, settings.connectivity, {
			deployment: settings.deployment,
			execute: fixed.execute,
			executor: undefined,
			expectedChainId: 11_155_111,
			explorerUrl: 'https://sepolia.etherscan.io',
			network: 'sepolia',
			networkConfigured: true,
			openOracle: settings.deployment.openOracle,
			queuedSigner: fixed.queuedSigner,
			savedWallet: undefined,
			wallet: fixed.wallet,
		})
	}
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: settings.connectivity.rpcQuorum, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setApprovedUniverses: value => {
			requests.universes.push(value)
			if (!Array.isArray(value)) throw new Error('Unexpected universe request')
			const approvedUniverses = value.map(id => BigInt(String(id)))
			settings = { ...settings, approvedUniverses }
			return approvedUniverses.map(id => id.toString())
		},
		setPaused: paused => {
			requests.paused.push(paused)
			if (failures.paused !== undefined) throw failures.paused
		},
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: value => {
			requests.strategy.push(value)
			return snapshot().settings
		},
		updateSubmission: value => {
			requests.submission.push(value)
			const submission = validateSubmissionSettings(value)
			settings = { ...settings, submission }
			return submission
		},
	})
	return { failures, fixed, requests, server, state }
}

export async function settingsLoaded(window: BrowserWindow) {
	await waitFor(() => !element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled, 'the settings to unlock')
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
}

export function panelBadges(window: BrowserWindow, formId: string) {
	return Array.from(window.document.querySelectorAll(`.settings-badges[data-form="${formId}"] .settings-badge`), badge => badge.textContent)
}

export function saveButton(window: BrowserWindow, formId: string) {
	const found = element(window, formId, window.HTMLFormElement).querySelector('button[type="submit"]')
	if (!(found instanceof window.HTMLButtonElement)) throw new Error(`Missing save button for ${formId}`)
	return found
}
