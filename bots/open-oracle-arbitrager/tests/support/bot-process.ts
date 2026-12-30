import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Hex } from '@zoltar/bot-shared/ethereum'
import type { PersistedOperatorSettings } from '#config/settings-store'
import { parseSettlementSettings } from '#state/settlement-store'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { objectField, waitForJson } from '../../../shared/tests/support/dashboard-http.ts'

export const executable = process.execPath
export const runSource = join(import.meta.dir, '..', '..', 'src', 'cli', 'run.ts')
const temporaryDirectories: string[] = []
const children: Bun.Subprocess[] = []
const servers: Bun.Server<unknown>[] = []

/** Stops every mock server and bot process and removes their files. Register it with `afterEach`. */
export async function releaseBotProcesses() {
	for (const server of servers.splice(0)) server.stop(true)
	for (const child of children.splice(0)) {
		child.kill()
		await child.exited
	}
	await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
}

export async function temporaryDirectory() {
	const directory = await mkdtemp(join(tmpdir(), 'zoltar-arbitrager-configuration-'))
	temporaryDirectories.push(directory)
	return directory
}

export function settings(rpcUrl: string, uiPort: number, privateKey?: Hex): PersistedOperatorSettings {
	const address = '0x0000000000000000000000000000000000000001'
	return {
		approvedUniverses: [],
		collateralTokens: [],
		centralizedMarkets: {
			assetAddress: address,
			assetChainId: 1,
			assetSymbol: 'REP',
			depthBps: 500n,
			maximumDexDeviationBps: 1_000n,
			maximumObservationAgeMilliseconds: 30_000,
			maximumVenueDispersionBps: 500n,
			minimumAskDepthAttoEth: 0n,
			minimumBidDepthAttoEth: 0n,
			minimumSourceCount: 1,
			orderBookLimit: 20,
			requestTimeoutMilliseconds: 5_000,
			requiredForExecution: false,
			sources: [],
		},
		connectivity: { publicRpcUrls: [rpcUrl], quorumRpcUrls: [], readRpcUrl: rpcUrl, rpcQuorum: 2 },
		deployment: {
			coordinatorAddresses: [],
			executor: undefined,
			openOracle: '0x0000000000000000000000000000000000000000',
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
		},
		network: 'mainnet',
		networkConfigured: true,
		paused: false,
		privateKey,
		runtime: {
			execute: false,
			historyFile: '.state/history.jsonl',
			logLookbackBlocks: 0n,
			maxHedgeSlippageBps: 50n,
			once: false,
			pollMilliseconds: 1_000,
			positionFile: '.state/positions.json',
			priceHistoryFile: '.state/prices.jsonl',
			riskLimits: {
				lifecycleGasReserveAttoWeth: 10n ** 16n,
				maxConcurrentPositions: 1,
				maxDailyGasSpendAttoWeth: 5n * 10n ** 16n,
				maxPositionNotionalAttoWeth: 5n * 10n ** 18n,
				maxTotalLockedAttoWeth: 10n * 10n ** 18n,
			},
			ui: true,
			uiHost: '127.0.0.1',
			uiPort,
		},
		settlement: parseSettlementSettings(undefined),
		strategy: {
			maxSpotTwapTicks: 100n,
			minimumProfitBps: 100n,
			minimumProfitAttoWeth: 10n ** 16n,
			minimumRemainingBlocks: 3n,
			minimumRemainingSeconds: 36n,
			twapSeconds: 1_800,
		},
		submission: { minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: [] },
		tokenAddresses: [],
	}
}

/**
 * Reserves a free port for a child process to bind later. The OS can hand a released port to the next `port: 0` server,
 * so reserve it after every mock server of the test is listening, and skip ports those servers or earlier reservations hold.
 */
export async function unusedPort(exclude: readonly number[] = []) {
	const taken = new Set([...exclude, ...servers.flatMap(server => (server.port === undefined ? [] : [server.port]))])
	for (let attempt = 0; attempt < 20; attempt++) {
		const server = Bun.serve({ fetch: () => new Response('reserved'), hostname: '127.0.0.1', port: 0 })
		const port = server.port
		await server.stop(true)
		if (port === undefined) throw new Error('Temporary server did not expose a port')
		if (!taken.has(port)) return port
	}
	throw new Error('Could not reserve a port distinct from the mock servers')
}

export async function waitForStateValue(origin: string, key: string, expected: unknown) {
	for (let attempt = 0; attempt < 1_000; attempt++) {
		const state = await waitForJson(origin, '/api/state')
		if (state[key] === expected) return state
		await Bun.sleep(20)
	}
	throw new Error(`Dashboard state ${key} did not become ${String(expected)} at a scan boundary`)
}

/** Serves a mock JSON-RPC endpoint and returns its URL. */
export function serveRpc(respond: (method: string) => { error: { code: number; message: string } } | { result: string }) {
	return trackedServerUrl(
		Bun.serve({
			hostname: '127.0.0.1',
			port: 0,
			async fetch(request) {
				const body: unknown = await request.json()
				if (!isPlainRecord(body) || typeof body['method'] !== 'string') throw new Error('Expected a JSON-RPC request')
				return Response.json({ id: body['id'], jsonrpc: '2.0', ...respond(body['method']) })
			},
		}),
	)
}

export function trackedServerUrl(server: Bun.Server<unknown>) {
	servers.push(server)
	if (server.port === undefined) throw new Error('Mock RPC did not expose a port')
	return `http://127.0.0.1:${server.port.toString()}/`
}

/** Runs the bot from the directory of its settings file, so relative state paths stay in the test, until its dashboard answers. */
export async function startBot(configurationPath: string, dashboardPort: number, environment: Record<string, string> = {}) {
	const child = Bun.spawn([executable, runSource], { cwd: dirname(configurationPath), env: { ...process.env, ...environment, OPEN_ORACLE_ARBITRAGER_CONFIG: configurationPath }, stderr: 'pipe', stdout: 'pipe' })
	children.push(child)
	const origin = `http://127.0.0.1:${dashboardPort.toString()}`
	return { child, origin, snapshot: await waitForJson(origin, '/api/state', child) }
}

/** Runs the bot from the shipped example, which has no chain configured, with its state files in a temporary directory. Start mock servers first. */
export async function startExampleBot(environment: Record<string, string> = {}) {
	const directory = await temporaryDirectory()
	const dashboardPort = await unusedPort()
	const configuration: unknown = await Bun.file(new URL('../../config/operator.example.json', import.meta.url)).json()
	const stateFiles = { historyFile: join(directory, 'history.jsonl'), positionFile: join(directory, 'positions.json'), priceHistoryFile: join(directory, 'prices.jsonl') }
	Object.assign(objectField(configuration, 'runtime'), { ...stateFiles, pollMilliseconds: 1_000, uiPort: dashboardPort })
	Object.assign(objectField({ configuration }, 'configuration'), { submission: { minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: [] } })
	const path = join(directory, 'operator.json')
	await writeFile(path, JSON.stringify(configuration), { encoding: 'utf8', mode: 0o600 })
	return { ...(await startBot(path, dashboardPort, environment)), dashboardPort, path, stateFiles }
}
