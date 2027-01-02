import * as path from 'node:path'
import * as process from 'node:process'
import { getUiAppPaths } from '../../../../../tooling/ui/appPaths.mts'
import { createSimulationBackend } from '../../simulation/tevmBackend.js'
import { setRuntimeNetworkProfile } from '../../wallet/networkProfile.js'
import type { SimulationScenario } from '../../simulation/scenarios.js'
import { readSeededScenario, recordReseededTestFile, SEEDED_SCENARIO_CACHE_DIRECTORY, writeSeededScenario } from './seededScenarioCache.js'

export type SimulationBackend = Awaited<ReturnType<typeof createSimulationBackend>>

type SimulationTestAppId = Parameters<typeof getUiAppPaths>[0]

/** `waitFor` options for reads from the in-process simulation chain, which slow down sharply on a loaded machine. The limit only bounds how long a real failure takes to report. */
export const simulationWaitOptions = { timeout: 60_000 }

/** Limit for hooks that bootstrap a simulation chain. Setup is CPU-bound and takes about a minute on an idle machine; five minutes leaves room on a loaded one while a hung setup still fails well inside a CI job. */
export const simulationSetupTimeoutMs = 300_000

export function activateSimulationBackendProfile(backend: SimulationBackend) {
	setRuntimeNetworkProfile(backend.profile)
}

const workerKeys = new Map<SimulationTestAppId, Promise<string | undefined>>()

/** The key of the files the scenarios seed from, computed in its own process because the bundler pass behind it cannot run inside `bun test`. */
async function readWorkerKey(appId: SimulationTestAppId) {
	const child = Bun.spawn([process.execPath, path.join(getUiAppPaths(appId).repositoryRoot, 'tooling/ui/simulationSnapshots.mts'), appId, '--executed-key'], { stderr: 'ignore', stdout: 'pipe' })
	const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
	const key = output.trim()
	return exitCode === 0 && /^[0-9a-f]{64}$/.test(key) ? key : undefined
}

/** Where the scenario's seeded state is kept between tests, or `undefined` when it must be seeded live. Set `ZOLTAR_SIMULATION_SNAPSHOTS=0` to seed every scenario live. */
async function locateSeededScenario(appId: SimulationTestAppId, scenario: SimulationScenario) {
	if (process.env['ZOLTAR_SIMULATION_SNAPSHOTS'] === '0') return undefined
	const pending = workerKeys.get(appId) ?? readWorkerKey(appId)
	workerKeys.set(appId, pending)
	const key = await pending
	return key === undefined ? undefined : { directory: path.join(getUiAppPaths(appId).repositoryRoot, SEEDED_SCENARIO_CACHE_DIRECTORY, appId), key, scenario }
}

/**
 * Boots a scenario, restoring the state an earlier test seeded from the same files and saving it after a live seed.
 * Seeding replays every deployment and takes seconds to minutes; restoring takes about a second.
 */
export async function createBootstrappedSimulationBackendWithRetry(scenario: SimulationScenario, maxAttempts = 2, appId: SimulationTestAppId = 'zoltar') {
	const seeded = await locateSeededScenario(appId, scenario)
	const scenarioSnapshot = seeded === undefined ? undefined : await readSeededScenario(seeded)
	let lastError: unknown
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		const backend = await createSimulationBackend({ appId, scenario, ...(scenarioSnapshot === undefined ? {} : { scenarioSnapshot }) })
		activateSimulationBackendProfile(backend)
		try {
			await backend.bootstrap()
		} catch (error) {
			lastError = error
			await backend.dispose()
			continue
		}
		if (seeded !== undefined && scenarioSnapshot === undefined) {
			// Only for a missing state. If the key cannot be computed, every run is slow, and the speed check should show that.
			await recordReseededTestFile()
			const serialized = await backend.exportState(scenario)
			// The seeded chain is already usable, so a full disk or read-only checkout only costs the next test its head start.
			await writeSeededScenario(seeded, serialized).catch((error: unknown) => console.warn(`Could not save the seeded ${scenario} scenario: ${error instanceof Error ? error.message : String(error)}`))
		}
		return backend
	}
	throw lastError instanceof Error ? lastError : new Error(`Failed to bootstrap ${scenario} simulation backend`)
}

export async function resetSelectedAccountAndTransactionDelay(backend: SimulationBackend) {
	activateSimulationBackendProfile(backend)
	const primaryAccount = backend.accounts[0]
	if (primaryAccount !== undefined && backend.selectedAccount !== primaryAccount) await backend.selectAccount(primaryAccount)
	await backend.setTransactionDelayMilliseconds(0)
}
