import { privateKeyToAccount, zeroHash, type Hex } from '@zoltar/bot-shared/ethereum'
import { createSignerOperationGate } from '@zoltar/bot-shared/execution/signer-operation-gate'
import example from '../../config/operator.example.json'
import { type DashboardControllerOptions, createChaosDashboardController } from '../../src/runtime/dashboard-controller.ts'
import { parseSettings, serializedSettings, type OperatorSettings } from '../../src/config/settings.ts'
import { bindRuntimeStateToSigner, type RuntimeState } from '../../src/state/operator-state.ts'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'

export function settings() {
	return parseSettings(example)
}

export const firstPrivateKey = `0x${'11'.repeat(32)}` as Hex
export const secondPrivateKey = `0x${'22'.repeat(32)}` as Hex

export function configuredSettings(paused: boolean, execute: boolean, privateKey = firstPrivateKey) {
	return parseSettings({
		...example,
		connectivity: {
			publicRpcUrls: ['https://public.example'],
			quorumRpcUrls: ['https://quorum-one.example', 'https://quorum-two.example'],
			readRpcUrl: 'https://read.example',
			rpcQuorum: 2,
		},

		networkConfigured: true,
		paused,
		privateKey,
		runtime: { ...example.runtime, execute },
	})
}

export function settingsUpdate(current: OperatorSettings, revision: string, execute: boolean, minimumDelaySeconds = current.scheduler.minimumDelaySeconds) {
	const serialized = serializedSettings(current)
	return {
		patch: {
			runtime: { execute },
			scheduler: {
				maximumDelaySeconds: serialized.scheduler.maximumDelaySeconds,
				minimumDelaySeconds,
			},
			strategy: serialized.strategy,
		},
		revision,
	}
}

export function runtimeState(current: OperatorSettings) {
	return initialRuntimeState(current.paused, undefined, current.network.chainId, initialDurableState(current.network.chainId, current.paused))
}

export const canonicalRepToken = '0x0000000000000000000000000000000000000002'

export function completeSignerScan(state: RuntimeState, current: OperatorSettings, balances: { eth?: bigint | undefined; rep?: bigint | undefined } = {}) {
	if (current.privateKey === undefined) throw new Error('A signer-scoped test scan requires a private key')
	const wallet = privateKeyToAccount(current.privateKey).address
	bindRuntimeStateToSigner(state, wallet)
	state.inventory = {
		eth: (balances.eth ?? current.strategy.minimumEthReserveAttoEth + current.strategy.maximumEthPerOperationAttoEth + current.strategy.maximumGasCostAttoEth).toString(),
		rep: [
			{
				balance: (balances.rep ?? current.strategy.minimumRepReserveAttoRep + current.strategy.maximumRepPerOperationAttoRep).toString(),
				symbol: 'REP',
				token: canonicalRepToken,
				universeId: 'root',
			},
		],
		weth: '0',
	}
	state.lastScanAt = new Date().toISOString()
	state.lastScannedBlock = 42n
	state.topology = {
		anchor: { blockNumber: 42n, timestamp: 1_777_075_200n },
		auctions: [],
		complete: true,
		pairs: [],
		pools: [],
		reports: [],
		universes: [{ forkQuestionId: zeroHash, forkTime: '0', id: 'root', knownChildOutcomeCount: 0, repToken: canonicalRepToken }],
	}
}

export type ControllerOverrides = Partial<Omit<DashboardControllerOptions, 'configuration' | 'locks' | 'state'>> & { locks?: Partial<DashboardControllerOptions['locks']> }

/** A controller that touches neither the disk nor a signer lock. Overrides replace only the collaborators a test observes. */
export function noopController(current: OperatorSettings, state: RuntimeState, { locks, ...overrides }: ControllerOverrides = {}) {
	const configuration = { path: '/tmp/unused-chaos-config.json', rememberSigner: current.privateKey !== undefined, revision: 'revision', settings: current }
	let revision = 0
	return {
		configuration,
		controller: createChaosDashboardController({
			configuration,
			gate: createSignerOperationGate(),
			hostname: '127.0.0.1',
			locks: {
				acquireSigner: async () => undefined,
				commitSigner: async () => undefined,
				discardSigner: async () => undefined,
				release: async () => undefined,
				...locks,
			},
			saveConfiguration: async () => {
				revision += 1
				return `revision:${revision.toString()}`
			},
			saveState: async () => undefined,
			...overrides,
			state,
		}),
	}
}

export async function captureFailure(operation: () => unknown | Promise<unknown>): Promise<unknown> {
	try {
		await operation()
	} catch (error) {
		return error
	}
	throw new Error('Expected dashboard operation to fail')
}
