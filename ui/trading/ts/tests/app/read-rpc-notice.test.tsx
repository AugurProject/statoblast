import { beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import * as sharedAppCopy from '@zoltar/ui-core-shared/copy/app.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { createFakeBackend, createFakeSimulationProfile } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { SEPOLIA_NETWORK_PROFILE } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { App } from '../../app/App.js'
import { initializeTradingActiveEnvironment } from '../../app/activeEnvironment.js'
import type { TradingDeploymentSetupServices } from '../../features/deploymentSetupServices.js'
import { installTradingRouting } from '../../lib/routing.js'
import { tradingDeploymentMissingError } from '../../protocol/deployment.js'

const linkRpcUrl = 'http://127.0.0.1:8545/'
const otherLinkRpcUrl = 'http://127.0.0.1:8546/'
const linkQuery = `?rpcUrl=${encodeURIComponent(linkRpcUrl)}`
const rejectedQuery = `?rpcUrl=${encodeURIComponent('http://rpc.example/')}`
const account = `0x${'a1'.repeat(20)}`

// The deployment list stays pending, so the deployment page issues no chain reads; the notice must not wait for them.
const idleDeploymentServices: TradingDeploymentSetupServices = {
	createPublicClient: () => {
		throw new Error('The deployment page must not read the chain in this test')
	},
	loadCoreDeployments: () => new Promise(() => undefined),
}

function injectWallet(accounts: readonly string[]) {
	Object.assign(window, {
		ethereum: {
			request: async ({ method }: { method: string }) => {
				if (method === 'eth_chainId') return SEPOLIA_NETWORK_PROFILE.chainIdHex
				if (method === 'eth_accounts' || method === 'eth_requestAccounts') return accounts
				throw new Error(`Unexpected wallet method ${method}`)
			},
		},
	})
}

beforeEach(() => installTradingRouting())

describe('Trading read RPC notice', () => {
	let cleanupRendered: (() => Promise<void>) | undefined

	installDomTestLifecycle({
		afterTest: async () => {
			await cleanupRendered?.()
			cleanupRendered = undefined
			resetActiveEnvironmentForTesting()
		},
		url: 'http://localhost/#/market',
	})

	/** Opens Trading like the entry point does. The deployment check stays pending unless a test replaces it. */
	async function openTrading(hash: string, loadLiveDeployment: () => Promise<never> = () => new Promise(() => undefined)) {
		window.history.replaceState(undefined, '', `/${hash}`)
		await initializeTradingActiveEnvironment(window.location)
		return await renderTrading(loadLiveDeployment)
	}

	async function renderTrading(loadLiveDeployment: () => Promise<never>) {
		const rendered = await renderIntoDocument(<App deploymentSetupServices={idleDeploymentServices} initializeEnvironment={initializeTradingActiveEnvironment} loadLiveDeployment={loadLiveDeployment} />)
		cleanupRendered = rendered.cleanup
		return rendered.container
	}

	async function followLink(hash: string) {
		await act(async () => {
			window.history.pushState(undefined, '', hash)
			window.dispatchEvent(new Event('popstate'))
			await Bun.sleep(0)
		})
	}

	const noticeText = (container: HTMLElement) => container.querySelector('.page-notices')?.textContent ?? ''

	const visitors = [
		{ name: 'without a wallet', accounts: undefined, marketRpcLabel: sharedAppCopy.activeReadRpc },
		{ name: 'with a wallet that is not connected', accounts: [], marketRpcLabel: sharedAppCopy.configuredFallbackReadRpc },
		{ name: 'with a connected wallet', accounts: [account], marketRpcLabel: sharedAppCopy.configuredFallbackReadRpc },
	]
	for (const { accounts, marketRpcLabel, name } of visitors) {
		// A wallet answers the market pages itself and the link's RPC is only its fallback; the deployment page always reads the RPC.
		for (const [route, rpcLabel] of [
			['#/market', marketRpcLabel],
			['#/deploy', sharedAppCopy.activeReadRpc],
		] as const) {
			test(`warns on ${route} ${name} that the link chose the RPC`, async () => {
				if (accounts !== undefined) injectWallet(accounts)
				const container = await openTrading(`${route}${linkQuery}`)
				const notice = noticeText(container)
				expect(notice).toContain(sharedAppCopy.urlProvidedReadRpc)
				expect(notice).toContain(sharedAppCopy.customReadRpcWarningDetail)
				expect(notice).toContain(sharedAppCopy.formatReadRpcOverrideFromUrlDetail(rpcLabel, linkRpcUrl))
			})

			test(`reports on ${route} ${name} that a custom RPC was ignored`, async () => {
				if (accounts !== undefined) injectWallet(accounts)
				const notice = noticeText(await openTrading(`${route}${rejectedQuery}`))
				expect(notice).toContain(sharedAppCopy.readRpcOverrideIgnored)
				expect(notice).toContain(sharedAppCopy.readRpcOverrideIgnoredDetail)
				expect(notice).toContain('http://rpc.example')
				expect(notice).not.toContain(sharedAppCopy.urlProvidedReadRpc)
			})
		}
	}

	test('names the RPC as the active one when missing contracts open the deployment page on a market route', async () => {
		injectWallet([])
		const container = await openTrading(`#/market${linkQuery}`, async () => {
			throw tradingDeploymentMissingError('Trading is not deployed.')
		})
		await waitFor(() => expect(container.querySelector('.deployment-setup')).not.toBeNull())
		expect(noticeText(container)).toContain(sharedAppCopy.formatReadRpcOverrideFromUrlDetail(sharedAppCopy.activeReadRpc, linkRpcUrl))
	})

	test('follows an RPC that only the hash changes', async () => {
		const container = await openTrading('#/market?network=sepolia')
		expect(container.querySelector('.page-notices')).toBeNull()

		await followLink(`#/deploy?network=sepolia&rpcUrl=${encodeURIComponent(linkRpcUrl)}`)
		await waitFor(() => expect(noticeText(container)).toContain(linkRpcUrl))

		await followLink(`#/deploy?network=sepolia&rpcUrl=${encodeURIComponent(otherLinkRpcUrl)}`)
		await waitFor(() => expect(noticeText(container)).toContain(otherLinkRpcUrl))
		expect(noticeText(container)).not.toContain(linkRpcUrl)

		await followLink('#/market?network=sepolia')
		await waitFor(() => expect(container.querySelector('.page-notices')).toBeNull())
	})

	test('leaves an unreachable RPC to the route and a failed simulation to its own reports instead of repeating them', async () => {
		const container = await openTrading(`#/market${linkQuery}`, async () => {
			throw new Error('Trading RPC chain verification timed out.')
		})
		await waitFor(() => expect(container.querySelector('.trading-connection-error')).not.toBeNull())
		expect(container.querySelectorAll('.page-notices > *')).toHaveLength(1)
		expect(noticeText(container)).not.toContain('timed out')

		await cleanupRendered?.()
		installActiveEnvironmentForTesting({ ...createFakeBackend({ profile: createFakeSimulationProfile() }), bootstrapError: 'Simulation scenario bootstrap failed' })
		const simulated = await renderTrading(async () => {
			throw new Error('Simulation scenario bootstrap failed')
		})
		await waitFor(() => expect(simulated.querySelector('.trading-connection-error')?.textContent).toContain('Simulation scenario bootstrap failed'))
		expect(simulated.querySelector('.page-notices')).toBeNull()
	})
})
