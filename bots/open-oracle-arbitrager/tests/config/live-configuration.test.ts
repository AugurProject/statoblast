import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { privateKeyToAccount, type Hex } from '@zoltar/bot-shared/ethereum'
import { loadOperatorSettings, saveOperatorSettings } from '#config/settings-store'
import { objectField, putJson, waitForJson } from '../../../shared/tests/support/dashboard-http.ts'
import { releaseBotProcesses, serveRpc, settings, startBot, temporaryDirectory, unusedPort, waitForStateValue } from '../support/bot-process.ts'

afterEach(releaseBotProcesses)

const savedPrivateKey: Hex = `0x${'11'.repeat(32)}`
const wrongProfileFailure = { error: 'Select the chain profile before saving its RPC settings' }

/** A bot with a saved Mainnet configuration and two independent quorum readers whose chain ids a test can change. */
async function startMainnetBot() {
	const chains = { quorum: '0x1', rpc: '0x1' }
	const rpcUrl = serveRpc(method => ({
		result:
			new Map([
				['eth_blockNumber', '0x1'],
				['eth_chainId', chains.rpc],
			]).get(method) ?? '0x',
	}))
	const serveQuorumRpc = () => serveRpc(method => (method === 'eth_chainId' ? { result: chains.quorum } : { error: { code: -32602, message: 'invalid params' } }))
	const quorumUrls = [serveQuorumRpc(), serveQuorumRpc()] as const
	const dashboardPort = await unusedPort()
	const path = join(await temporaryDirectory(), 'operator.json')
	await saveOperatorSettings(path, settings(rpcUrl, dashboardPort, savedPrivateKey))
	const { origin, snapshot } = await startBot(path, dashboardPort, { PRIVATE_KEY: `0x${'22'.repeat(32)}` })
	return { chains, origin, path, quorumUrls, rpcUrl, snapshot }
}

async function save(origin: string, path: string, body: unknown) {
	const response = await putJson(origin, path, body)
	expect(response.status, await response.clone().text()).toBe(200)
	return response
}

/** Loads the current envelope and returns it with the configuration a test may edit before saving it. */
async function editableConfiguration(origin: string) {
	const envelope = await waitForJson(origin, '/api/configuration')
	return { configuration: objectField(envelope, 'configuration'), envelope }
}

describe('live configuration updates', () => {
	test('uses the saved signer instead of the environment and never returns its key', async () => {
		const { origin, snapshot } = await startMainnetBot()
		expect(snapshot['wallet']).toBe(privateKeyToAccount(savedPrivateKey).address)
		const { configuration, envelope } = await editableConfiguration(origin)
		expect(configuration['privateKey']).toBe('__PRESERVE_SAVED_PRIVATE_KEY__')
		expect(JSON.stringify(envelope)).not.toContain(savedPrivateKey)
		expect(objectField(configuration, 'runtime')['historyFile']).toBe('.state/history.jsonl')
	})

	test('persists a changed RPC agreement requirement', async () => {
		const { origin, path, rpcUrl } = await startMainnetBot()
		const connectivity = { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }
		const relaxed = await save(origin, '/api/connectivity', { connectivity, network: 'mainnet', rpcQuorum: 1 })
		expect(await relaxed.json()).toEqual({ connectivity, network: 'mainnet', quorumRpcUrls: [], rpcQuorum: 1 })
		expect((await loadOperatorSettings(path))?.connectivity.rpcQuorum).toBe(1)
		await save(origin, '/api/connectivity', { connectivity, network: 'mainnet', rpcQuorum: 2 })
		expect((await loadOperatorSettings(path))?.connectivity.rpcQuorum).toBe(2)
	})

	test('rejects a configuration that was loaded before another save', async () => {
		const { origin, path } = await startMainnetBot()
		const { configuration, envelope } = await editableConfiguration(origin)
		objectField(configuration, 'runtime')['logLookbackBlocks'] = 123
		await save(origin, '/api/paused', { paused: true })
		const stale = await putJson(origin, '/api/configuration', envelope)
		expect(stale.status, await stale.clone().text()).toBe(409)
		expect((await loadOperatorSettings(path))?.paused).toBe(true)
	})

	test('rejects unusable configurations without writing them', async () => {
		const { chains, origin, path, quorumUrls } = await startMainnetBot()
		const before = await Bun.file(path).text()
		const { envelope: current } = await editableConfiguration(origin)
		const enableLiveExecution = (configuration: Record<string, unknown>) => {
			objectField(configuration, 'runtime')['execute'] = true
			objectField(configuration, 'connectivity')['quorumRpcUrls'] = [...quorumUrls]
		}
		const cases: readonly { change: (configuration: Record<string, unknown>) => void; error: unknown; name: string; quorumChain: string }[] = [
			{ name: 'a state file at the settings path', quorumChain: '0x1', change: configuration => (objectField(configuration, 'runtime')['positionFile'] = path), error: 'Operator settings and runtime persistence files must use distinct paths' },
			{ name: 'a quorum reader of another chain', quorumChain: '0xaa36a7', change: configuration => (objectField(configuration, 'connectivity')['quorumRpcUrls'] = [quorumUrls[0]]), error: expect.stringContaining('returned chain 11155111; expected chain 1') },
			{ name: 'a relay of another chain', quorumChain: '0xaa36a7', change: configuration => (configuration['submission'] = { minimumBundleRelaySuccesses: 1, mode: 'private', relayUrls: [quorumUrls[0]] }), error: expect.any(String) },
			{
				name: 'a live switch to another chain',
				quorumChain: '0xaa36a7',
				change: configuration => {
					configuration['network'] = 'sepolia'
					objectField(configuration, 'centralizedMarkets')['assetChainId'] = 11_155_111
					enableLiveExecution(configuration)
				},
				error: 'Switch chain profiles with the Chain selector before editing that profile',
			},
			{
				name: 'live execution without a signer',
				quorumChain: '0x1',
				change: configuration => {
					enableLiveExecution(configuration)
					delete configuration['privateKey']
				},
				error: 'Configuration could not be saved. Review the submitted values and protected bot logs.',
			},
		]
		for (const { change, error, name, quorumChain } of cases) {
			chains.quorum = quorumChain
			const envelope = structuredClone(current)
			change(objectField(envelope, 'configuration'))
			const response = await putJson(origin, '/api/configuration', envelope)
			expect(response.status, name).toBe(400)
			expect(await response.json(), name).toEqual({ error })
			expect(await Bun.file(path).text(), name).toBe(before)
			expect((await waitForJson(origin, '/api/configuration'))['revision'], name).toBe(current['revision'])
		}
	})

	test('keeps a signer and the selected chain while live execution is saved', async () => {
		const { origin, path, quorumUrls } = await startMainnetBot()
		await save(origin, '/api/paused', { paused: true })
		const { configuration, envelope } = await editableConfiguration(origin)
		objectField(configuration, 'runtime')['execute'] = true
		objectField(configuration, 'connectivity')['quorumRpcUrls'] = [...quorumUrls]
		const live: unknown = await (await save(origin, '/api/configuration', envelope)).json()
		await save(origin, '/api/signer', { privateKey: `0x${'44'.repeat(32)}`, rememberSigner: false })
		const cleared = await putJson(origin, '/api/signer', { privateKey: null, rememberSigner: false })
		expect(cleared.status).toBe(400)
		expect(await cleared.json()).toEqual({ error: 'Live execution requires an active signer. Switch to dry run under Execution mode before removing it.' })
		const before = await Bun.file(path).text()
		const switched = await putJson(origin, '/api/connectivity', { connectivity: { publicRpcUrls: ['https://sepolia.example/'], readRpcUrl: 'https://sepolia.example/' }, network: 'sepolia', rpcQuorum: 2 })
		expect(switched.status).toBe(400)
		expect(await switched.json()).toEqual(wrongProfileFailure)
		expect(await Bun.file(path).text()).toBe(before)

		const liveConfiguration = objectField(live, 'configuration')
		objectField(liveConfiguration, 'runtime')['execute'] = false
		objectField(liveConfiguration, 'connectivity')['quorumRpcUrls'] = []
		await save(origin, '/api/configuration', live)
	})

	test('saves a replacement signer, strategy, and risk limit at once and applies them at the next scan boundary', async () => {
		const { origin, path } = await startMainnetBot()
		await save(origin, '/api/paused', { paused: true })
		const replacementPrivateKey: Hex = `0x${'33'.repeat(32)}`
		const { configuration, envelope } = await editableConfiguration(origin)
		const runtime = objectField(configuration, 'runtime')
		runtime['logLookbackBlocks'] = 123
		objectField(runtime, 'riskLimits')['maxConcurrentPositions'] = 2
		Object.assign(configuration, { paused: false, privateKey: replacementPrivateKey })
		const replacement: unknown = await (await save(origin, '/api/configuration', envelope)).json()
		await save(origin, '/api/settings', { ...objectField(objectField(replacement, 'configuration'), 'strategy'), minimumProfitBps: 101 })

		const saved = await loadOperatorSettings(path)
		expect(saved?.runtime.logLookbackBlocks).toBe(123n)
		expect(saved?.runtime.historyFile).toBe('.state/history.jsonl')
		expect(saved?.privateKey).toBe(replacementPrivateKey)
		expect(saved?.paused).toBe(false)
		expect(saved?.strategy.minimumProfitBps).toBe(101n)
		const queued = await waitForJson(origin, '/api/state')
		expect(queued['paused']).toBe(true)
		expect(objectField(objectField(queued, 'risk'), 'limits')['maxConcurrentPositions']).toBe(1)
		const applied = await waitForStateValue(origin, 'paused', false)
		expect(objectField(objectField(applied, 'risk'), 'limits')['maxConcurrentPositions']).toBe(2)
		expect(applied['savedWallet']).toBe(privateKeyToAccount(replacementPrivateKey).address)
	})

	test('refuses the RPC settings of another chain with private and with public submission', async () => {
		const { chains, origin, path, quorumUrls, rpcUrl } = await startMainnetBot()
		const sepolia = { connectivity: { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }, network: 'sepolia', rpcQuorum: 2 }
		for (const submission of [
			{ minimumBundleRelaySuccesses: 1, mode: 'private', relayUrls: [quorumUrls[0]] },
			{ minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: [] },
		]) {
			await save(origin, '/api/submission', submission)
			chains.rpc = '0xaa36a7'
			const before = await Bun.file(path).text()
			const response = await putJson(origin, '/api/connectivity', sepolia)
			expect(response.status, submission.mode).toBe(400)
			expect(await response.json(), submission.mode).toEqual(wrongProfileFailure)
			expect(await Bun.file(path).text(), submission.mode).toBe(before)
			chains.rpc = '0x1'
		}
	})

	test('activates a signer whose saved key was forgotten and saves neither it nor a memory-only signer', async () => {
		const { origin, path } = await startMainnetBot()
		const rememberedPrivateKey: Hex = `0x${'55'.repeat(32)}`
		await save(origin, '/api/signer', { privateKey: rememberedPrivateKey, rememberSigner: true })
		await save(origin, '/api/signer', { forgetSavedSigner: true })
		expect((await loadOperatorSettings(path))?.privateKey).toBeUndefined()
		await waitForStateValue(origin, 'wallet', privateKeyToAccount(rememberedPrivateKey).address)

		await save(origin, '/api/signer', { privateKey: `0x${'66'.repeat(32)}`, rememberSigner: false })
		expect((await loadOperatorSettings(path))?.privateKey).toBeUndefined()
		const { configuration, envelope } = await editableConfiguration(origin)
		delete configuration['privateKey']
		await save(origin, '/api/configuration', envelope)
		expect((await loadOperatorSettings(path))?.privateKey).toBeUndefined()
		expect((await waitForJson(origin, '/api/state'))['savedWallet']).toBeUndefined()
	})

	test('keeps executor deployment guarded while a newly saved quorum applies live', async () => {
		const rpcUrl = serveRpc(method => ({ result: method === 'eth_chainId' || method === 'eth_blockNumber' ? '0x1' : '0x' }))
		const directory = await temporaryDirectory()
		const dashboardPort = await unusedPort()
		const path = join(directory, 'operator.json')
		const configured = settings(rpcUrl, dashboardPort, savedPrivateKey)
		await saveOperatorSettings(path, {
			...configured,
			connectivity: { ...configured.connectivity, rpcQuorum: 1 },
			paused: true,
			runtime: { ...configured.runtime, historyFile: join(directory, 'history.jsonl'), pollMilliseconds: 60_000, positionFile: join(directory, 'positions.json'), priceHistoryFile: join(directory, 'prices.jsonl') },
		})
		const { origin } = await startBot(path, dashboardPort)
		await waitForStateValue(origin, 'consecutivePollFailures', 1)
		await save(origin, '/api/connectivity', { connectivity: { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }, network: 'mainnet', rpcQuorum: 2 })
		expect((await loadOperatorSettings(path))?.connectivity.rpcQuorum).toBe(2)
		const deployment = await putJson(origin, '/api/executor-deployment', {}, { method: 'POST' })
		expect(deployment.status).toBe(400)
		expect(await deployment.json()).toEqual({ error: 'Wait for the saved RPC agreement requirement to apply at the next scan boundary before deploying the executor' })
	})
})
