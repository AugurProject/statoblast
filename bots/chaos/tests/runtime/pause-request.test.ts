import { expect, test } from 'bun:test'
import { createSignerOperationGate } from '@zoltar/bot-shared/execution/signer-operation-gate'
import example from '../../config/operator.example.json'
import { chaosConfigurationRevisionConflict, parseSettings } from '../../src/config/settings.ts'
import { startDashboardServer } from '../../src/dashboard/dashboard-server.ts'
import { createChaosDashboardController } from '../../src/runtime/dashboard-controller.ts'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'

const connectivity = { publicRpcUrls: ['https://public.example'], quorumRpcUrls: [], readRpcUrl: 'https://read.example', rpcQuorum: 1 }

function runningDashboard(checkConnectivity: () => Promise<void> = async () => undefined) {
	const settings = parseSettings({ ...example, connectivity, networkConfigured: true, paused: false })
	const state = initialRuntimeState(false, undefined, settings.network.chainId, initialDurableState(settings.network.chainId, false))
	const configuration = { path: '/tmp/unused-chaos-config.json', rememberSigner: true, revision: 'revision:0', settings }
	let saves = 0
	const controller = createChaosDashboardController({
		checkConnectivityUpdate: async () => {
			await checkConnectivity()
			return []
		},
		configuration,
		gate: createSignerOperationGate(),
		hostname: '127.0.0.1',
		locks: { acquireSigner: async () => undefined, commitSigner: async () => undefined, discardSigner: async () => undefined, release: async () => undefined },
		saveConfiguration: async (_path, _settings, expectedRevision) => {
			if (expectedRevision !== `revision:${saves.toString()}`) throw chaosConfigurationRevisionConflict()
			saves += 1
			return `revision:${saves.toString()}`
		},
		saveState: async () => undefined,
		state,
	})
	return { configuration, controller, state }
}

test('a pause pressed during an RPC settings save applies to the settings that save leaves behind', async () => {
	const checking = Promise.withResolvers<void>()
	const checked = Promise.withResolvers<void>()
	const { configuration, controller, state } = runningDashboard(async () => {
		checking.resolve()
		await checked.promise
	})
	const server = startDashboardServer(0, controller)
	const put = (resource: string, body: unknown) => fetch(new URL(resource, server.url), { body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: server.url.origin }, method: 'PUT' })
	try {
		const save = put('/api/connectivity', { connectivity: { ...connectivity, readRpcUrl: 'https://replacement.example' }, revision: 'revision:0' })
		await checking.promise
		const pause = put('/api/paused', { paused: true, revision: 'revision:0' })
		await Bun.sleep(50)
		checked.resolve()
		expect((await save).status).toBe(200)
		const paused = await pause
		expect(paused.status, await paused.clone().text()).toBe(200)
		expect(state.paused).toBeTrue()
		expect(configuration.settings.paused).toBeTrue()
		expect(configuration.settings.connectivity?.readRpcUrl).toBe('https://replacement.example/')
	} finally {
		await server.stop(true)
	}
})

test('a pause needs no settings revision, while a resume still requires the current one', async () => {
	const { configuration, controller, state } = runningDashboard()
	await controller.setPaused({ paused: true })
	expect(state.paused).toBeTrue()
	expect(configuration.settings.paused).toBeTrue()
	await expect(async () => await controller.setPaused({ paused: false })).toThrow('missing revision')
	await expect(controller.setPaused({ paused: false, revision: 'revision:0' })).rejects.toThrow('changed')
	expect(state.paused).toBeTrue()
	await controller.setPaused({ paused: false, revision: 'revision:1' })
	expect(state.paused).toBeFalse()
})
