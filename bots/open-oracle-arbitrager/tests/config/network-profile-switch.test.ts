import { afterEach, describe, expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { keccak256, privateKeyToAccount, type Hex } from '@zoltar/bot-shared/ethereum'
import { networkProfilePath } from '@zoltar/bot-shared/config/profiles'
import { loadOperatorSettings } from '#config/settings-store'
import { deterministicDeploymentProxy, executorDeploymentPlan } from '#execution/executor-deployment-primitives'
import { clearExecutorDeploymentIntent, executorDeploymentIntentPath, saveExecutorDeploymentIntent } from '#execution/executor-deployment-store'
import { acquirePositionJournalLock } from '#state/position-store'
import { objectField, putJson, sendJson, waitForJson } from '../../../shared/tests/support/dashboard-http.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { releaseBotProcesses, startExampleBot, trackedServerUrl, waitForStateValue } from '../support/bot-process.ts'
import { savePositionJournal } from '../support/position-journal.ts'
import { serveSepoliaChainIdRpc } from '../support/sepolia-rpc.ts'

afterEach(releaseBotProcesses)

const profileSwitchTimeoutMilliseconds = 20_000

async function expectStatus(request: Promise<Response>, status: number) {
	const response = await request
	expect(response.status, await response.clone().text()).toBe(status)
	return response
}

/** Selects a chain profile and waits until the restarted bot serves it. */
async function switchProfile(origin: string, network: 'mainnet' | 'sepolia') {
	await expectStatus(putJson(origin, '/api/network-profile', { network }), 200)
	return await waitForProfile(origin, network)
}

async function waitForProfile(origin: string, network: 'mainnet' | 'sepolia') {
	let configuration: Record<string, unknown> = {}
	await waitFor(
		async () => {
			configuration = objectField(await waitForJson(origin, '/api/configuration'), 'configuration')
			return configuration['network'] === network
		},
		`the ${network} profile`,
		profileSwitchTimeoutMilliseconds,
	)
	await waitForStateValue(origin, 'network', network)
	return configuration
}

/** Brings the example bot to a resumed Sepolia profile whose strategy differs from the untouched Mainnet profile. */
async function startResumedSepoliaBot() {
	const rpcUrl = trackedServerUrl(serveSepoliaChainIdRpc())
	const bot = await startExampleBot()
	const { origin } = bot
	const sepolia = await switchProfile(origin, 'sepolia')
	expect(sepolia['networkConfigured']).toBe(false)
	expect(bot.child.exitCode).toBeNull()
	const connectivity = await expectStatus(putJson(origin, '/api/connectivity', { connectivity: { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }, network: 'sepolia', rpcQuorum: 1 }), 200)
	expect(await connectivity.json()).toMatchObject({ network: 'sepolia', rpcQuorum: 1 })
	await waitForStateValue(origin, 'networkConfigured', true)
	const strategy = { ...objectField(objectField(await waitForJson(origin, '/api/configuration'), 'configuration'), 'strategy'), minimumProfitBps: 901 }
	await expectStatus(putJson(origin, '/api/settings', strategy), 200)
	const resume = await expectStatus(putJson(origin, '/api/paused', { paused: false }), 200)
	expect(await resume.json()).toEqual({ paused: false })
	await waitForStateValue(origin, 'paused', false)
	return { ...bot, rpcUrl, strategy }
}

const deploymentAccount = privateKeyToAccount(`0x${'33'.repeat(32)}`)
const deploymentSalt: Hex = `0x${'44'.repeat(32)}`

/** An executor deployment the operator signed but has not seen confirmed. */
async function pendingDeploymentIntent(chainId: number, value?: bigint) {
	const plan = executorDeploymentPlan(deploymentSalt)
	const serializedTransaction = await deploymentAccount.signTransaction({ chainId, data: plan.calldata, gas: 3_000_000n, gasPrice: 1n, nonce: 0, to: deterministicDeploymentProxy, ...(value === undefined ? {} : { value }) })
	return { account: deploymentAccount.address, address: plan.address, chainId, salt: deploymentSalt, serializedTransaction, transactionHash: keccak256(serializedTransaction), version: 1 as const }
}

describe('chain profile selection', () => {
	test('keeps the dashboard available and chain-specific settings locked until a chain is configured', async () => {
		const { child, origin } = await startExampleBot({ ZOLTAR_BOT_RPC_QUORUM: '2' })
		const initial = await waitForJson(origin, '/api/configuration')
		expect(initial['configuration']).toMatchObject({ deployment: { uniswapV2Enabled: true, uniswapV3Enabled: true, uniswapV4Enabled: false }, network: 'mainnet', networkConfigured: false })
		// The unconfigured file stores no connectivity, so the dashboard learns the environment-derived requirement from the envelope.
		expect(initial['configuration']).not.toHaveProperty('connectivity')
		expect(initial['effectiveRpcQuorum']).toBe(2)
		expect((await waitForJson(origin, '/api/state'))['status']).toBe('paused')
		for (const [endpoint, body] of [
			['/api/signer', { privateKey: '', rememberSigner: false }],
			['/api/settings', {}],
			['/api/deployment', {}],
			['/api/paused', { paused: false }],
		] as const)
			await expectStatus(putJson(origin, endpoint, body), 400)
		expect(child.exitCode).toBeNull()
	})

	test('refuses to leave a chain with a pending executor deployment', async () => {
		const { child, origin, path } = await startExampleBot()
		const intent = await pendingDeploymentIntent(1)
		await saveExecutorDeploymentIntent(executorDeploymentIntentPath(path, 'mainnet'), intent)
		const before = await Bun.file(path).text()
		await expectStatus(putJson(origin, '/api/network-profile', { network: 'sepolia' }), 400)
		expect(await Bun.file(path).text()).toBe(before)
		for (const network of ['mainnet', 'sepolia'] as const) expect(await Bun.file(networkProfilePath(path, network)).exists()).toBe(false)
		await clearExecutorDeploymentIntent(executorDeploymentIntentPath(path, 'mainnet'))

		// An intent of a chain that is not active does not disturb the running bot.
		await saveExecutorDeploymentIntent(executorDeploymentIntentPath(path, 'sepolia'), intent)
		expect((await waitForJson(origin, '/api/state'))['status']).toBe('paused')
		expect(child.exitCode).toBeNull()
	})

	test('selects a chain, saves its RPC settings, and resumes', async () => {
		const { child, origin, path, rpcUrl } = await startResumedSepoliaBot()
		expect(await loadOperatorSettings(path)).toMatchObject({ connectivity: { rpcQuorum: 1 }, networkConfigured: true })
		expect(await waitForJson(origin, '/api/state')).toMatchObject({ expectedChainId: 11_155_111, network: 'sepolia', networkConfigured: true })
		const rpcOrigin = new URL(rpcUrl).origin
		await waitFor(async () => (JSON.stringify((await waitForJson(origin, '/api/state'))['rpcEndpointHealth']) ?? '').includes(rpcOrigin), 'health of the saved RPC endpoint', profileSwitchTimeoutMilliseconds)
		await expectStatus(putJson(origin, '/api/configuration', await waitForJson(origin, '/api/configuration')), 200)
		const resumed = await waitForStateValue(origin, 'paused', false)
		expect(resumed['operationLog']).toEqual(expect.arrayContaining([expect.objectContaining({ message: 'Operator resume queued', reason: 'Saved and queued for the next scan boundary' })]))
		expect(child.exitCode).toBeNull()
	})

	test('stays on the running chain when the other profile or its state files cannot be used', async () => {
		const { child, dashboardPort, origin, path, stateFiles, strategy } = await startResumedSepoliaBot()
		const activeContents = await Bun.file(path).text()
		const mainnetProfilePath = networkProfilePath(path, 'mainnet')
		const mainnetIntentPath = executorDeploymentIntentPath(path, 'mainnet')
		const usableProfile = await Bun.file(mainnetProfilePath).text()
		const writeProfile = async (change: (profile: Record<string, unknown>) => void) => {
			const profile = objectField({ profile: JSON.parse(usableProfile) }, 'profile')
			change(profile)
			await writeFile(mainnetProfilePath, JSON.stringify(profile), { encoding: 'utf8', mode: 0o600 })
		}
		const noCleanup = async () => undefined
		const obstacles: Record<string, () => Promise<() => Promise<unknown>>> = {
			'a different dashboard port': async () => {
				await writeProfile(profile => Object.assign(objectField(profile, 'runtime'), { uiPort: dashboardPort + 1 }))
				return noCleanup
			},
			'a position journal of the active chain': async () => {
				await savePositionJournal(stateFiles.positionFile, [], 11_155_111)
				return async () => await savePositionJournal(stateFiles.positionFile, [], 1)
			},
			'a position journal another process holds': async () => {
				const lock = await acquirePositionJournalLock(stateFiles.positionFile)
				return async () => await lock.release()
			},
			'live execution without an enabled venue': async () => {
				await writeProfile(profile => {
					profile['privateKey'] = `0x${'11'.repeat(32)}`
					Object.assign(objectField(profile, 'runtime'), { execute: true })
					Object.assign(objectField(profile, 'deployment'), { uniswapV2Enabled: false, uniswapV3Enabled: false, uniswapV4Enabled: false })
				})
				return noCleanup
			},
			'a malformed executor deployment intent': async () => {
				await writeFile(mainnetIntentPath, '{', { encoding: 'utf8', mode: 0o600 })
				return noCleanup
			},
			'an executor deployment intent of another chain': async () => {
				await saveExecutorDeploymentIntent(mainnetIntentPath, await pendingDeploymentIntent(11_155_111))
				return noCleanup
			},
			'an altered executor deployment intent': async () => {
				await saveExecutorDeploymentIntent(mainnetIntentPath, await pendingDeploymentIntent(1, 1n))
				return async () => await clearExecutorDeploymentIntent(mainnetIntentPath)
			},
		}
		for (const [obstacle, install] of Object.entries(obstacles)) {
			await writeFile(mainnetProfilePath, usableProfile, { encoding: 'utf8', mode: 0o600 })
			const remove = await install()
			try {
				const profileContents = await Bun.file(mainnetProfilePath).text()
				const response = await putJson(origin, '/api/network-profile', { network: 'mainnet' })
				expect(response.status, `${obstacle}: ${await response.clone().text()}`).toBe(400)
				// Give a wrongly accepted switch time to stop the running bot.
				await Bun.sleep(50)
				expect(await Bun.file(path).text(), obstacle).toBe(activeContents)
				expect(await Bun.file(mainnetProfilePath).text(), obstacle).toBe(profileContents)
				expect((await waitForJson(origin, '/api/state'))['paused'], obstacle).toBe(false)
				expect(child.exitCode, obstacle).toBeNull()
				await expectStatus(putJson(origin, '/api/settings', strategy), 200)
			} finally {
				await remove()
			}
		}
	})

	test('refuses to change or remove the active chain through a connectivity or configuration save', async () => {
		const { origin, path, rpcUrl } = await startResumedSepoliaBot()
		const activeContents = await Bun.file(path).text()
		await expectStatus(putJson(origin, '/api/connectivity', { connectivity: { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }, network: 'mainnet', rpcQuorum: 2 }), 400)
		expect(await Bun.file(path).text()).toBe(activeContents)
		const envelope = await waitForJson(origin, '/api/configuration')
		const { connectivity: _connectivity, network: _network, ...withoutChain } = objectField(envelope, 'configuration')
		await expectStatus(putJson(origin, '/api/configuration', { ...envelope, configuration: withoutChain }), 400)
		expect(await Bun.file(path).text()).toBe(activeContents)
	})

	test('lets one switch win over racing edits and restores the untouched profile of the other chain', async () => {
		const example: unknown = await Bun.file(new URL('../../config/operator.example.json', import.meta.url)).json()
		const { child, origin, stateFiles, strategy } = await startResumedSepoliaBot()
		const reviewed = { headers: { 'x-operator-revision': (await fetch(`${origin}/api/state`)).headers.get('x-operator-revision') ?? '' } }
		const winner = sendJson(origin, '/api/network-profile', { network: 'mainnet' }, reviewed)
		await Bun.sleep(5)
		const losers = [sendJson(origin, '/api/settings', strategy, reviewed), sendJson(origin, '/api/network-profile', { network: 'sepolia' }, reviewed)]
		const [won, ...lost] = await Promise.allSettled([winner, ...losers])
		if (won?.status !== 'fulfilled') throw won?.reason
		expect(won.value.status, await won.value.clone().text()).toBe(200)
		// A losing request either sees the newer revision or loses its connection to the restarting server.
		for (const result of lost) {
			if (result.status === 'fulfilled') expect(result.value.status, await result.value.clone().text()).toBe(409)
			else expect(result.reason).toBeInstanceOf(Error)
		}
		expect(await waitForProfile(origin, 'mainnet')).toMatchObject({ network: 'mainnet', networkConfigured: false, runtime: stateFiles, strategy: { minimumProfitBps: objectField(example, 'strategy')['minimumProfitBps'] } })
		expect(child.exitCode).toBeNull()
	})

	test('rejects RPC settings for a chain other than the selected profile', async () => {
		const rpcUrl = trackedServerUrl(serveSepoliaChainIdRpc())
		const { origin, path, snapshot } = await startExampleBot()
		expect(snapshot).toMatchObject({ expectedChainId: 1, network: 'mainnet', networkConfigured: false })
		const response = await expectStatus(putJson(origin, '/api/connectivity', { connectivity: { publicRpcUrls: [rpcUrl], readRpcUrl: rpcUrl }, network: 'sepolia', rpcQuorum: 1 }), 400)
		expect(await response.json()).toEqual({ error: 'Select the chain profile before saving its RPC settings' })
		expect(await loadOperatorSettings(path)).toMatchObject({ network: 'mainnet', networkConfigured: false })
		expect(await waitForJson(origin, '/api/state')).toMatchObject({ expectedChainId: 1, network: 'mainnet', networkConfigured: false })
	})
})
