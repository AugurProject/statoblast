import { validateDeploymentSettings } from '#config/deployment-settings'
import { afterEach, expect, test } from 'bun:test'
import type { Address, Hex } from '@zoltar/bot-shared/ethereum'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot, queuedSignerChange, type MutableStrategy, type QueuedSigner } from '#state/operator-state'
import { updateStrategyFromRequest } from '#state/strategy-request'
import { validateSubmissionSettings, type SubmissionSettings } from '#execution/transaction-submission'
import { EndpointCheckFailure, type ConnectivitySettings } from '@zoltar/bot-shared/monitoring/connectivity'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { putJson, sendJson } from '../../../shared/tests/support/dashboard-http.ts'
import { operatorStateFixture } from '../support/operator-state.ts'
import { openPositionFixture } from '../support/position-record.ts'

const servers: ReturnType<typeof startDashboardServer>[] = []
const address = '0x0000000000000000000000000000000000000001' as Address

afterEach(() => {
	for (const server of servers.splice(0)) server.stop(true)
})

function strategyFixture(): MutableStrategy {
	return {
		maxSpotTwapTicks: 100n,
		minimumProfitBps: 100n,
		minimumProfitAttoWeth: 10n ** 16n,
		minimumRemainingBlocks: 3n,
		minimumRemainingSeconds: 36n,
		twapSeconds: 1_800,
	}
}

type DashboardControls = Parameters<typeof startDashboardServer>[1]

/** Controls for a configured network where every required handler is unexpected unless the test overrides it. */
function dashboardControls(overrides: Partial<DashboardControls> = {}): DashboardControls {
	const notNeeded = () => {
		throw new Error('Not needed')
	}
	return {
		getSnapshot: notNeeded,
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		updateConnectivity: notNeeded,
		updateSigner: notNeeded,
		updateSubmission: notNeeded,
		updateStrategy: notNeeded,
		...overrides,
	}
}

function startServer(controls: DashboardControls) {
	const server = startDashboardServer(0, controls)
	servers.push(server)
	return { origin: `http://${server.hostname}:${server.port}`, server }
}

/** A dashboard over real operator state whose controls apply each request the way the running operator does. */
function startOperatorDashboard(overrides: Partial<DashboardControls> = {}) {
	const operator: { connectivity: ConnectivitySettings; queuedSigner: QueuedSigner | undefined; savedWallet: Address | undefined; submission: SubmissionSettings } = {
		connectivity: { publicRpcUrls: ['https://rpc.example/'], readRpcUrl: 'https://rpc.example/' },
		queuedSigner: undefined,
		savedWallet: undefined,
		submission: validateSubmissionSettings({ mode: 'public', relayUrls: ['https://relay.flashbots.net'] }),
	}
	const strategy = strategyFixture()
	const state = operatorStateFixture({ blockNumber: '100', blockTimestamp: '1000', status: 'running' })
	const deployment = validateDeploymentSettings({ uniswapV2Enabled: false, uniswapV3Enabled: false, uniswapV4Enabled: false })
	const { origin } = startServer(
		dashboardControls({
			getSnapshot: () =>
				operatorSnapshot(state, strategy, operator.submission, operator.connectivity, {
					deployment,
					networkConfigured: true,
					execute: false,
					executor: undefined,
					expectedChainId: 1,
					explorerUrl: 'https://etherscan.io',
					network: 'mainnet',
					openOracle: address,
					queuedSigner: operator.queuedSigner,
					savedWallet: operator.savedWallet,
					wallet: undefined,
				}),
			setPaused: paused => {
				state.paused = paused
			},
			updateSigner: value => {
				if (isPlainRecord(value) && 'forgetSavedSigner' in value) {
					operator.savedWallet = undefined
					return { wallet: address }
				}
				const wallet = isPlainRecord(value) && value['privateKey'] === null ? undefined : address
				operator.queuedSigner = queuedSignerChange(wallet)
				operator.savedWallet = wallet
				return { wallet }
			},
			updateStrategy: value => updateStrategyFromRequest(strategy, value),
			updateSubmission: value => {
				operator.submission = validateSubmissionSettings(value)
				return operator.submission
			},
			...overrides,
		}),
	)
	const publicState = async () => {
		const value: unknown = await (await fetch(`${origin}/api/state`)).json()
		if (!isPlainRecord(value)) throw new Error('Expected public dashboard state')
		return value
	}
	return { operator, origin, publicState, state, strategy }
}

test('serves every dashboard page with security headers and its assets', async () => {
	const { origin } = startOperatorDashboard()
	const health = await fetch(`${origin}/healthz`)
	expect(health.status).toBe(200)
	expect(await health.text()).toBe('ok')
	const page = await fetch(origin)
	expect(page.status).toBe(200)
	expect(page.headers.get('content-security-policy')).toContain("object-src 'none'")
	expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
	expect(page.headers.get('cross-origin-resource-policy')).toBe('same-origin')
	expect(page.headers.get('permissions-policy')).toContain('camera=()')
	expect(page.headers.get('x-frame-options')).toBe('DENY')
	expect(await page.text()).toContain('OpenOracle Arbitrager')
	for (const route of ['overview', 'operations', 'games', 'markets', 'settings']) {
		const routedPage = await fetch(`${origin}/${route}`)
		expect(routedPage.status).toBe(200)
		expect(await routedPage.text()).toContain(`<body data-page="${route}">`)
	}
	const svgFavicon = await fetch(`${origin}/favicon.svg`)
	expect(svgFavicon.status).toBe(200)
	expect(svgFavicon.headers.get('content-type')).toBe('image/svg+xml')
	expect(await svgFavicon.text()).toBe(await Bun.file(new URL('../../src/dashboard/favicon.svg', import.meta.url)).text())
	const favicon = await fetch(`${origin}/favicon.ico`)
	expect(favicon.status).toBe(204)
	expect(favicon.headers.get('content-type')).toBe('image/x-icon')
	for (const script of ['/header-notices.js', '/dashboard.js', '/dashboard-format.js']) {
		const response = await fetch(`${origin}${script}`)
		expect(response.status, script).toBe(200)
		expect(response.headers.get('content-type'), script).toContain('text/javascript')
	}
})

test('renders unknown state and locked controls until the browser loads the operator state', async () => {
	const { origin } = startOperatorDashboard()
	const pageSource = await (await fetch(origin)).text()
	expect(pageSource).toContain('id="mode-badge" class="badge loading">Mode —</span>')
	expect(pageSource).toContain('id="run-status-badge" class="badge loading">Run —</span>')
	expect(pageSource).toContain('id="retry-status-badge" class="badge warning" hidden>Retry —</span>')
	expect(pageSource).toContain('id="status-value">—</strong>')
	expect(pageSource).toContain('id="pause-button" class="button" type="button" disabled')
	for (const fieldset of ['strategy', 'submission', 'connectivity', 'signer', 'deployment', 'create2']) expect(pageSource).toContain(`id="${fieldset}-fieldset" disabled`)
	expect(pageSource).toContain('id="settings-load-status" role="status" aria-live="polite">Loading operator configuration…</span>')
	expect(pageSource).toContain('id="signer-status" class="action-status muted" role="status" aria-live="polite"')
	expect(pageSource).toContain('id="centralized-market-status" class="muted" role="status" aria-live="polite"')
	expect(pageSource).not.toContain('id="centralized-market-summary" class="metric-grid" aria-live')
	// The chain and its endpoints come before the settings that depend on them.
	expect(pageSource.indexOf('id="network-connectivity"')).toBeLessThan(pageSource.indexOf('id="strategy-form"'))
	expect(pageSource.indexOf('id="settings-go-live"')).toBeLessThan(pageSource.indexOf('id="settings-advanced"'))
})

test('serves the operator documentation with links that resolve on the dashboard', async () => {
	const { origin } = startOperatorDashboard()
	expect(await (await fetch(origin)).text()).toContain('<a href="/documentation">Operator guide</a>')
	const trailingSlash = await fetch(`${origin}/documentation/`, { redirect: 'manual' })
	expect(trailingSlash.status).toBe(308)
	expect(trailingSlash.headers.get('location')).toBe('/documentation')
	const documentation = await fetch(`${origin}/documentation`)
	expect(documentation.status).toBe(200)
	expect(documentation.headers.get('content-security-policy')).toContain("default-src 'self'")
	expect(await documentation.text()).toContain('href="/market-fixture.html"')
	const reference = await fetch(`${origin}/documentation/reference`)
	expect(reference.status).toBe(200)
	expect(reference.headers.get('content-type')).toContain('text/html')
	const referenceSource = await reference.text()
	expect(referenceSource.match(/<h1/g)?.length).toBe(1)
	expect(referenceSource).toContain('id="recovery-required-runbook"')
	expect(referenceSource).toContain('href="#recovery-required-runbook"')
	expect(referenceSource).toContain('href="/documentation#math"')
	expect(referenceSource).not.toMatch(/href="\.\.?\/[^"]*\.md/)
	expect(referenceSource).toContain('href="https://github.com/AugurProject/statoblast/blob/main/bots/README.md#rpc-agreement-requirement" target="_blank" rel="noreferrer"')
	const marketFixture = await fetch(`${origin}/market-fixture.html`)
	expect(marketFixture.status).toBe(200)
	expect(await marketFixture.text()).toContain('href="/scripts/check-market-fixture.mts"')
	for (const asset of ['/README.md', '/operator-guide.css', '/shared.css', '/operator-console.css', '/chart-runtime.js', '/assets/dashboard-overview.png', '/assets/dashboard-markets.png', '/scripts/check-market-fixture.mts', '/src/core/strategy.ts']) {
		const response = await fetch(`${origin}${asset}`)
		expect(response.status, asset).toBe(200)
	}
})

test('rejects cross-origin and rebound-host mutations without changing the run state', async () => {
	const { origin, state } = startOperatorDashboard()
	const pausedBefore = state.paused
	for (const headers of [{ origin: 'https://attacker.example' }, { host: 'attacker.example', origin: 'http://attacker.example' }]) {
		const response = await sendJson(origin, '/api/paused', { paused: !pausedBefore }, { headers })
		expect(response.status).toBe(403)
	}
	expect(state.paused).toBe(pausedBefore)
})

test('applies run-state, strategy, and submission changes to the operator', async () => {
	const { operator, origin, state, strategy } = startOperatorDashboard()
	expect((await putJson(origin, '/api/paused', { paused: true })).status).toBe(200)
	expect(state.paused).toBe(true)
	const settings = await putJson(origin, '/api/settings', { maxSpotTwapTicks: '75', minimumProfitBps: 200, minimumProfitWeth: '0.025', minimumRemainingBlocks: '4', minimumRemainingSeconds: '48', twapSeconds: 2_400 })
	expect(settings.status).toBe(200)
	expect(strategy.minimumProfitAttoWeth).toBe(25n * 10n ** 15n)
	const submission = await putJson(origin, '/api/submission', { mode: 'private', relayUrls: ['https://relay.flashbots.net', 'https://relay.example'] })
	expect(submission.status).toBe(200)
	expect(operator.submission.mode).toBe('private')
	expect(operator.submission.relayUrls).toHaveLength(2)
})

test('forwards connectivity, universe, token, and deployment changes and answers with the applied value', async () => {
	const received: Record<string, unknown> = {}
	const applied = { connectivity: { publicRpcUrls: ['https://submit.example'], readRpcUrl: 'https://read.example' }, network: 'mainnet' as const }
	const salt = `0x${'00'.repeat(32)}` as const
	const { origin } = startOperatorDashboard({
		deployExecutor: value => {
			received['executor-deployment'] = value
			return { address, alreadyDeployed: false, transactionHash: `0x${'11'.repeat(32)}` }
		},
		predictExecutor: value => {
			received['executor-prediction'] = value
			return { address, salt }
		},
		setApprovedUniverses: value => {
			received['approved-universes'] = value
			return ['0']
		},
		updateConnectivity: value => {
			received['connectivity'] = value
			return applied
		},
		updateDeployment: value => {
			received['deployment'] = value
			return validateDeploymentSettings({ executor: address, uniswapV2Enabled: false, uniswapV3Enabled: false, uniswapV4Enabled: false })
		},
		updateTokens: value => {
			received['tokens'] = value
			return [address]
		},
	})
	for (const [endpoint, method, body, answer] of [
		['connectivity', 'PUT', applied, applied],
		['approved-universes', 'PUT', ['0'], { approvedUniverses: ['0'] }],
		['tokens', 'PUT', [address], { tokenAddresses: [address] }],
		['deployment', 'PUT', { executor: address }, {}],
		['executor-deployment', 'POST', { salt }, { address, alreadyDeployed: false }],
		['executor-prediction', 'POST', { salt }, { address }],
	] as const) {
		const response = await putJson(origin, `/api/${endpoint}`, body, { method })
		expect(response.status, endpoint).toBe(200)
		expect(await response.json(), endpoint).toMatchObject(answer)
		expect(received[endpoint], endpoint).toEqual(body)
	}
})

test('publishes a queued signer, keeps it when only the saved key is forgotten, and then queues its removal', async () => {
	const { origin, publicState } = startOperatorDashboard()
	const applied = await putJson(origin, '/api/signer', { privateKey: 'not returned by test controller', rememberSigner: true })
	expect(applied.status).toBe(200)
	expect(await applied.json()).toEqual({ wallet: address })
	expect(await publicState()).toMatchObject({ queuedSigner: { address, kind: 'apply' }, savedWallet: address })
	expect((await putJson(origin, '/api/signer', { forgetSavedSigner: true })).status).toBe(200)
	const forgotten = await publicState()
	expect(forgotten).toMatchObject({ queuedSigner: { address, kind: 'apply' } })
	expect(forgotten['savedWallet']).toBeUndefined()
	expect((await putJson(origin, '/api/signer', { privateKey: null, rememberSigner: false })).status).toBe(200)
	expect(await publicState()).toMatchObject({ queuedSigner: { kind: 'clear' } })
})

test('names connectivity validation failures and redacts credential-bearing endpoint failures', async () => {
	const secret = 'mutation-operator-secret'
	const endpointFailure = `RPC https://rpc.example failed while calling eth_chainId: connection refused; project id ${secret}`
	let failure = new Error('connectivity.quorumRpcUrls must contain only RPC URLs')
	const { origin } = startOperatorDashboard({
		updateConnectivity: () => {
			throw failure
		},
	})
	const save = async () => {
		const response = await putJson(origin, '/api/connectivity', { connectivity: { publicRpcUrls: ['https://submit.example'], readRpcUrl: 'https://read.example' }, network: 'mainnet' })
		expect(response.status).toBe(400)
		return await response.text()
	}
	expect(JSON.parse(await save())).toEqual({ error: 'connectivity.quorumRpcUrls must contain only RPC URLs' })

	failure = new EndpointCheckFailure(endpointFailure, [{ chainId: undefined, checkedAt: '2026-09-01T00:00:00.000Z', error: endpointFailure, kind: 'read-rpc', status: 'failed', target: 'https://rpc.example' }])
	const redacted = await save()
	expect(redacted).not.toContain(secret)
	expect(JSON.parse(redacted)).toEqual({ error: 'RPC https://rpc.example failed while calling eth_chainId. Review the endpoint and protected bot logs.' })
})

test('reduces a failed private relay to its origin when a submission update is refused', async () => {
	const secret = 'private-relay-secret'
	const target = `https://operator:${secret}@relay.example/private?key=${secret}`
	const { origin } = startOperatorDashboard({
		updateSubmission: () => {
			throw new EndpointCheckFailure('private relay unavailable', [{ chainId: undefined, checkedAt: '2026-09-01T00:00:00.000Z', error: `RPC ${target} failed while calling eth_sendPrivateTransaction: getaddrinfo ENOTFOUND relay.example`, kind: 'private-relay', status: 'failed', target }])
		},
	})
	const response = await putJson(origin, '/api/submission', { mode: 'private', relayUrls: ['https://relay.example'] })
	const body = await response.text()
	expect(response.status).toBe(400)
	expect(body).not.toContain(secret)
	expect(JSON.parse(body)).toEqual({ error: 'RPC https://relay.example failed while calling eth_sendPrivateTransaction: getaddrinfo ENOTFOUND relay.example' })
})

test('publishes positions, endpoints, and activity without credentials, calldata, or protected paths', async () => {
	const { operator, publicState, state } = startOperatorDashboard()
	const credentialMarker = 'operator-secret'
	const endpointCredentialMarker = 'provider-secret'
	const endpointPathMarker = 'tenant-private-path'
	const entryCalldataMarker = '0xdeadbeef'
	const lifecycleCalldataMarker = '0xcafebabe'
	const credentialEndpoint = `https://operator:${endpointCredentialMarker}@rpc.example/${endpointPathMarker}?token=${endpointCredentialMarker}`
	const rawRpcFailure = `Read RPC https://operator:${credentialMarker}@rpc.example failed at block 100`
	const rawRelayFailure = `Private relay https://operator:${credentialMarker}@relay.example rejected the transaction`
	const protectedSettingsFile = '/var/lib/zoltar/operator/mainnet/operator.json'
	const transactionHash: Hex = `0x${'12'.repeat(32)}`
	state.positions = [
		openPositionFixture({
			account: address,
			capitalAtRiskWeth: '1',
			direction: 'buy-rep',
			entryTransactionHash: transactionHash,
			entryTransactionIntent: { data: entryCalldataMarker, to: address, value: '0' },
			gasExpenditures: [],
			hedgeAmountToken: '1',
			hedgedProfitBeforeGasEth: '0.02',
			lifecycleGasCostEth: '0.0005',
			lifecycleReceiptRecovered: true,
			lifecycleSettlerRewardEth: '0.0001',
			lifecycleTargetBlockNumber: '110',
			lifecycleTokenDecimals: '18',
			lifecycleTransactionHashes: [transactionHash],
			lifecycleTransactionIntent: { data: lifecycleCalldataMarker, to: address, value: '0' },
			lifecycleUpdatedAt: new Date(0).toISOString(),
			lockedToken: '1',
			openedAt: new Date(0).toISOString(),
			reportId: '1',
			token: address,
		}),
	]
	operator.connectivity = { publicRpcUrls: [credentialEndpoint], readRpcUrl: credentialEndpoint }
	operator.submission = { minimumBundleRelaySuccesses: 1, mode: 'private', relayUrls: [credentialEndpoint] }
	state.lastError = rawRpcFailure
	state.lastPollFailureAt = new Date(1_000).toISOString()
	state.lastRetryAt = new Date(2_000).toISOString()
	state.nextRetryAt = new Date(3_000).toISOString()
	state.retryInProgress = false
	state.endpointChecks = [{ chainId: undefined, checkedAt: new Date(0).toISOString(), error: rawRpcFailure, kind: 'read-rpc', status: 'failed', target: credentialEndpoint }]
	state.rpcEndpointHealth = [{ consecutiveFailures: 2, error: rawRpcFailure, lastFailureAt: new Date(0).toISOString(), lastSuccessAt: undefined, latencyMilliseconds: undefined, nextRetryAt: new Date(1_000).toISOString(), status: 'offline', target: credentialEndpoint }]
	state.operationLog = [
		{ category: 'configuration', details: protectedSettingsFile, level: 'info', message: 'Complete operator configuration saved', reason: 'Live settings apply automatically at scan boundaries', reportId: undefined, timestamp: new Date(0).toISOString() },
		{ category: 'decision', details: 'net 0.0158 ETH · 992 bps', level: 'info', message: 'Selected profitable sell-REP dispute', reason: 'quote, TWAP, inventory, and risk checks passed', reportId: '1', timestamp: new Date(0).toISOString() },
		{ category: 'transaction', details: rawRelayFailure, level: 'error', message: 'Transaction submission failed', reason: rawRpcFailure, reportId: '1', timestamp: new Date(0).toISOString() },
	]
	state.transactionActivity = [
		{
			acceptedTargets: [credentialEndpoint],
			actualGasCostEth: undefined,
			estimatedNetProfitEth: undefined,
			failedTargets: [{ error: rawRelayFailure, target: credentialEndpoint }],
			hash: transactionHash,
			kind: 'dispute',
			mode: 'private',
			originalHash: transactionHash,
			reportId: '1',
			status: 'submission-failed',
			submittedAt: new Date(0).toISOString(),
			token: undefined,
			tokenSymbol: undefined,
			trackedNetProfitEth: undefined,
			updatedAt: new Date(0).toISOString(),
		},
	]
	const published = await publicState()
	const serializedState = JSON.stringify(published)
	for (const protectedMarker of [credentialMarker, endpointCredentialMarker, endpointPathMarker, entryCalldataMarker, lifecycleCalldataMarker, protectedSettingsFile]) expect(serializedState).not.toContain(protectedMarker)
	for (const configurationField of ['connectivity', 'deployment', 'settings']) expect(configurationField in published).toBe(false)
	const readFailure = 'The bot tried to read blockchain data through an RPC endpoint, but it failed: Read RPC https://rpc.example failed at block 100. Automatic retry remains active.'
	const relayFailure = 'The bot tried to submit or confirm a transaction, but it failed: Private relay https://relay.example rejected the transaction. Review transaction activity while automatic retry remains active.'
	expect(published).toMatchObject({
		endpointChecks: [{ error: readFailure }],
		lastError: readFailure,
		lastPollFailureAt: new Date(1_000).toISOString(),
		lastRetryAt: new Date(2_000).toISOString(),
		nextRetryAt: new Date(3_000).toISOString(),
		positions: [
			{
				actualEntryGasCostEth: '0.001',
				direction: 'buy-rep',
				entryTransactionHash: transactionHash,
				hedgedProfitBeforeGasEth: '0.02',
				lifecycleGasCostEth: '0.0005',
				lifecycleReceiptRecovered: true,
				lifecycleSettlerRewardEth: '0.0001',
				hasLifecycleTransactions: true,
				manuallyReconciled: false,
				openedAt: new Date(0).toISOString(),
				reportId: '1',
				status: 'open',
				tokenSymbol: 'REP',
				withdrawnToken: '0',
				withdrawnWeth: '0',
			},
		],
		retryInProgress: false,
		rpcEndpointHealth: [{ consecutiveFailures: 2, status: 'offline', target: 'https://rpc.example' }],
		submission: { minimumBundleRelaySuccesses: 1, mode: 'private' },
		transactionActivity: [{ failedTargets: [{ error: relayFailure }] }],
	})
	const operations = published['operationLog']
	if (!Array.isArray(operations)) throw new Error('Expected public operation log')
	expect(operations[0]).toMatchObject({ message: 'Complete operator configuration saved' })
	expect(operations[0]).not.toHaveProperty('details')
	expect(operations[1]).toMatchObject({ details: 'net 0.0158 ETH · 992 bps', reason: 'quote, TWAP, inventory, and risk checks passed' })
	expect(operations[2]).toMatchObject({ details: relayFailure, reason: readFailure })
})

test('redacts credentials and file paths from the published scan error', async () => {
	const { publicState, state } = startOperatorDashboard()
	const settingsFile = '/var/lib/zoltar/operator/mainnet/operator.json'
	for (const [lastError, published] of [
		[`RPC Authorization: Basic operator-secret failed while opening '${settingsFile}'`, "RPC Authorization: [redacted] failed while opening '[protected path]'"],
		[`RPC credentials=operator-secret failed while opening path='${settingsFile} state.json'`, "RPC credentials=[redacted] failed while opening path='[protected path]'"],
		["RPC request failed while opening '.state/operator-relative-secret secrets.json'", "RPC request failed while opening '[protected path]'"],
		['RPC request failed while reading state/operator-relative-secret.json', 'RPC request failed while reading [protected path]'],
		['RPC request failed while reading state/operator-relative-secret.sqlite', 'RPC request failed while reading [protected path]'],
		['RPC wss://operator:operator-secret@rpc.example/private failed while reading (detail)state/operator-relative-secret', 'RPC [redacted URL] failed while reading [protected path]'],
		["RPC api key=operator-secret failed with auth='Basic provider-secret value'", 'RPC api key=[redacted] failed with auth=[redacted]'],
		['RPC provider returned {"password":"operator-secret\'tail value","secret":"provider-secret\\"tail value"}', 'RPC provider returned {"password":"[redacted]","secret":"[redacted]"}'],
	] as const) {
		state.lastError = lastError
		const snapshot = await publicState()
		expect(snapshot['lastError']).toBe(`The bot tried to read blockchain data through an RPC endpoint, but it failed: ${published}. Automatic retry remains active.`)
		expect(JSON.stringify(snapshot)).not.toMatch(/-secret|\/var\/lib/)
	}
	state.lastError = 'RPC ws:operator:operator-secret@rpc.example failed'
	expect(JSON.stringify(await publicState())).not.toContain('operator-secret')
})

test('returns a structured unavailable response when the initial state read fails', async () => {
	const { origin } = startServer(
		dashboardControls({
			getSnapshot: () => {
				throw new Error('RPC unavailable')
			},
		}),
	)
	const response = await fetch(`${origin}/api/state`)
	expect(response.status).toBe(503)
	expect(await response.json()).toEqual({ error: 'The bot tried to load the latest operator state for the dashboard, but it failed: RPC unavailable. Automatic retry remains active.' })
})

test('forwards operator-actionable pause and executor deployment refusals and hides everything else', async () => {
	let pauseFailure: Error | undefined
	let deploymentFailure: Error | undefined
	const { origin } = startServer(
		dashboardControls({
			setPaused: () => {
				if (pauseFailure !== undefined) throw pauseFailure
			},
			deployExecutor: () => {
				if (deploymentFailure !== undefined) throw deploymentFailure
				return { address, alreadyDeployed: true, transactionHash: undefined }
			},
		}),
	)
	const request = async (pathname: string, method: 'POST' | 'PUT', body: unknown) => {
		const response = await putJson(origin, pathname, body, { method })
		return { body: await response.json(), status: response.status }
	}
	pauseFailure = new Error('Recover the pending executor deployment before resuming execution')
	expect(await request('/api/paused', 'PUT', { paused: false })).toEqual({ body: { error: 'Recover the pending executor deployment before resuming execution' }, status: 400 })
	pauseFailure = new Error('ENOENT: /var/lib/zoltar/operator.json')
	expect(await request('/api/paused', 'PUT', { paused: false })).toEqual({ body: { error: 'The bot run state could not be changed. Wait for the next state update and check protected bot logs.' }, status: 400 })
	pauseFailure = undefined
	expect((await request('/api/paused', 'PUT', { paused: false })).status).toBe(200)

	deploymentFailure = new Error('Pending executor deployment intent does not match the active signer, chain, address, and salt')
	expect(await request('/api/executor-deployment', 'POST', {})).toEqual({ body: { error: 'Pending executor deployment intent does not match the active signer, chain, address, and salt' }, status: 400 })
	deploymentFailure = new Error('Stored executor deployment transaction has no quorum-visible receipt; recovery remains pending')
	expect(await request('/api/executor-deployment', 'POST', {})).toEqual({ body: { error: 'Stored executor deployment transaction has no quorum-visible receipt; recovery remains pending' }, status: 400 })
	deploymentFailure = new Error('https://user:secret@rpc.example/ returned HTTP 502')
	expect(await request('/api/executor-deployment', 'POST', {})).toEqual({ body: { error: 'Executor deployment could not be completed. Review chain state and protected bot logs.' }, status: 400 })
	deploymentFailure = undefined
	expect(await request('/api/executor-deployment', 'POST', {})).toEqual({ body: { address, alreadyDeployed: true }, status: 200 })
})

test('forwards field-level strategy, signer, submission, and chain switch refusals and hides everything else', async () => {
	let failure = new Error('unset')
	const fail = () => {
		throw failure
	}
	const { origin } = startServer(dashboardControls({ switchNetworkProfile: fail, updateSigner: fail, updateStrategy: fail, updateSubmission: fail }))
	const refusal = async (pathname: string, body: unknown, message: string) => {
		failure = new Error(message)
		const response = await putJson(origin, pathname, body)
		const value: unknown = await response.json()
		expect(response.status).toBe(400)
		return typeof value === 'object' && value !== null ? Reflect.get(value, 'error') : undefined
	}
	const hidden = 'ENOENT: /var/lib/zoltar/operator.json at https://user:secret@rpc.example/'

	expect(await refusal('/api/settings', {}, 'Minimum remaining blocks must be a non-negative integer')).toBe('Minimum remaining blocks must be a non-negative integer')
	expect(await refusal('/api/settings', {}, 'Minimum profit must not exceed 1000 WETH')).toBe('Minimum profit must not exceed 1000 WETH')
	expect(await refusal('/api/settings', {}, `Minimum profit must be ${hidden}`)).toBe('Strategy settings could not be saved. Review the submitted values and protected bot logs.')
	expect(await refusal('/api/settings', {}, hidden)).toBe('Strategy settings could not be saved. Review the submitted values and protected bot logs.')

	expect(await refusal('/api/signer', {}, 'Private key must be null or a 32-byte 0x-prefixed value')).toBe('Private key must be null or a 32-byte 0x-prefixed value')
	expect(await refusal('/api/signer', {}, 'Execution requires an active signer')).toBe('Live execution requires an active signer. Switch to dry run under Execution mode before removing it.')
	expect(await refusal('/api/signer', {}, hidden)).toBe('Signer settings could not be changed. Review the submitted action and protected bot logs.')

	expect(await refusal('/api/submission', {}, 'Private submission requires at least one relay URL')).toBe('Private submission requires at least one relay URL')
	expect(await refusal('/api/submission', {}, 'Minimum bundle relay successes must be an integer between 1 and the configured private relay count')).toBe('Minimum bundle relay successes must be an integer between 1 and the configured private relay count')
	expect(await refusal('/api/submission', {}, hidden)).toBe('Submission settings could not be saved. Review the submitted values and protected bot logs.')

	expect(await refusal('/api/network-profile', {}, 'Recover the pending executor deployment before resuming execution')).toBe('Recover the pending executor deployment under Settings › Venues and executor before switching chains.')
	expect(await refusal('/api/network-profile', {}, 'Chain profile switching is in progress; retry after the dashboard reconnects')).toBe('Chain profile switching is in progress; retry after the dashboard reconnects')
	expect(await refusal('/api/network-profile', {}, hidden)).toBe('The chain profile could not be activated. Review protected bot logs.')
})

test('rejects every chain-specific mutation until network connectivity is configured', async () => {
	let configured = false
	let chainSpecificMutations = 0
	let pauseMutations = 0
	const strategy = strategyFixture()
	const { origin } = startServer({
		getSnapshot: () => {
			throw new Error('Not needed')
		},
		isNetworkConfigured: () => configured,
		setPaused: () => {
			pauseMutations += 1
		},
		updateConfiguration: () => {
			chainSpecificMutations += 1
			return {}
		},
		updateConnectivity: () => {
			configured = true
			return {}
		},
		updateDeployment: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected deployment update')
		},
		deployExecutor: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected executor deployment')
		},
		predictExecutor: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected executor prediction')
		},
		updateSigner: () => {
			chainSpecificMutations += 1
			return { wallet: undefined }
		},
		updateSubmission: () => {
			chainSpecificMutations += 1
			return validateSubmissionSettings({ mode: 'public', relayUrls: [] })
		},
		updateStrategy: () => {
			chainSpecificMutations += 1
			return {
				maxSpotTwapTicks: strategy.maxSpotTwapTicks.toString(),
				minimumProfitBps: Number(strategy.minimumProfitBps),
				minimumProfitWeth: '0.01',
				minimumRemainingBlocks: strategy.minimumRemainingBlocks.toString(),
				minimumRemainingSeconds: strategy.minimumRemainingSeconds.toString(),
				twapSeconds: strategy.twapSeconds,
			}
		},
		updateTokens: () => {
			chainSpecificMutations += 1
			return []
		},
		updateSettlement: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected settlement update')
		},
		updateRuntimeLimits: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected runtime limit update')
		},
		updateCentralizedMarkets: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected market update')
		},
		updateExecution: () => {
			chainSpecificMutations += 1
			throw new Error('Unexpected execution update')
		},
	})
	const request = (pathname: string, method: 'POST' | 'PUT' = 'PUT', body: unknown = {}) => putJson(origin, pathname, body, { method })
	for (const [pathname, method, body] of [
		['/api/configuration', 'PUT', {}],
		['/api/settings', 'PUT', {}],
		['/api/settlement', 'PUT', {}],
		['/api/runtime-limits', 'PUT', {}],
		['/api/centralized-markets', 'PUT', {}],
		['/api/execution', 'PUT', { execute: true }],
		['/api/submission', 'PUT', {}],
		['/api/deployment', 'PUT', {}],
		['/api/executor-deployment', 'POST', {}],
		['/api/executor-prediction', 'POST', {}],
		['/api/approved-universes', 'PUT', []],
		['/api/tokens', 'PUT', []],
		['/api/signer', 'PUT', {}],
		['/api/paused', 'PUT', { paused: false }],
	] as const) {
		expect((await request(pathname, method, body)).status).toBe(400)
	}
	expect(chainSpecificMutations).toBe(0)
	expect(pauseMutations).toBe(0)
	// The resume refusal names the missing chain configuration instead of the generic fallback.
	expect(await (await request('/api/paused', 'PUT', { paused: false })).json()).toEqual({ error: 'Select and save the chain and RPC endpoints before changing chain-specific settings' })
	expect((await request('/api/paused', 'PUT', { paused: true })).status).toBe(200)
	expect(pauseMutations).toBe(1)
	expect((await request('/api/connectivity')).status).toBe(200)
	expect(configured).toBe(true)
	expect((await request('/api/tokens', 'PUT', [])).status).toBe(200)
	expect(chainSpecificMutations).toBe(1)
})

test('requires the operator password and accepts the public authority on a container bind', async () => {
	const password = 'correct horse battery staple'
	const publicAuthority = 'dashboard.example'
	expect(() => startDashboardServer(0, dashboardControls({ hostname: '0.0.0.0' }))).toThrow('ZOLTAR_BOT_DASHBOARD_PASSWORD')
	const { server } = startServer(dashboardControls({ hostname: '0.0.0.0', password, publicAuthority }))
	expect(server.hostname).toBe('0.0.0.0')
	const origin = `http://127.0.0.1:${server.port}`
	expect((await fetch(origin)).status).toBe(401)
	const authorization = `Basic ${Buffer.from(`operator:${password}`).toString('base64')}`
	expect((await fetch(origin, { headers: { authorization, host: publicAuthority } })).status).toBe(200)
})

test('#1480: explicit universe lookup is bounded and read-only', async () => {
	const lookups: unknown[] = []
	const universes = [{ id: '0' }, { id: '123', parentId: '0', outcomeIndex: '7' }]
	const { origin } = startServer(
		dashboardControls({
			lookupUniverse: value => {
				lookups.push(value)
				return universes
			},
		}),
	)
	const response = await putJson(origin, '/api/universe-lookup', { universeId: '123' }, { method: 'POST' })
	expect(response.status).toBe(200)
	expect(await response.json()).toEqual({ universes })
	expect(lookups).toEqual([{ universeId: '123' }])
})

test('emergency pause supersedes a resume awaiting the network check', async () => {
	const checking = Promise.withResolvers<void>()
	const configured = Promise.withResolvers<boolean>()
	const changes: boolean[] = []
	const { origin } = startServer(
		dashboardControls({
			isNetworkConfigured: () => {
				checking.resolve()
				return configured.promise
			},
			setPaused: paused => {
				changes.push(paused)
			},
		}),
	)
	const resume = putJson(origin, '/api/paused', { paused: false })
	await checking.promise
	expect((await putJson(origin, '/api/paused', { paused: true })).status).toBe(200)
	configured.resolve(true)
	expect((await resume).status).toBe(409)
	expect(changes).toEqual([true])
})
