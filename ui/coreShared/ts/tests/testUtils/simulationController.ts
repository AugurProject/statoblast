import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import type { SimulationController } from '../../simulation/controller.js'
import { serializeSavedSimulationStateEnvelope } from '../../simulation/savedStates.js'

const SIMULATION_ACCOUNT = getAddress('0x00000000000000000000000000000000000000a1')
const REP_PER_ETH = 10n ** 18n
const REP_PER_USDC = 10n ** 6n

type FakeSimulationState = Partial<Pick<SimulationController, 'currentTimestamp' | 'repPerEthPrice' | 'repPerUsdcPrice'>>

/** A serialized baseline-scenario state with no blocks, saved at 2026-06-02T12:34:56Z. */
export function serializeFakeSimulationState(name: string, { currentTimestamp = 1n, repPerEthPrice = REP_PER_ETH, repPerUsdcPrice = REP_PER_USDC }: FakeSimulationState = {}) {
	return serializeSavedSimulationStateEnvelope({
		baseScenario: 'baseline',
		genesisOutcome: 'yes',
		name,
		savedAt: '2026-06-02T12:34:56.000Z',
		state: {
			blocks: [],
			blockCountSinceReset: 0n,
			currentTimestamp,
			queryDelayMilliseconds: 0,
			repPerEthPrice,
			repPerUsdcPrice,
			selectedAccount: SIMULATION_ACCOUNT,
			snapshot: {},
			transactionCountSinceReset: 0n,
			transactionDelayMilliseconds: 0,
		},
		version: 1,
	})
}

/** A bootstrapped baseline-scenario controller whose actions do nothing. */
export function createSimulationController(overrides: Partial<SimulationController> = {}): SimulationController {
	return {
		accounts: [SIMULATION_ACCOUNT],
		advanceBlock: async () => undefined,
		advanceTime: async () => undefined,
		blockCountSinceReset: 0n,
		bootstrapError: undefined,
		bootstrapLabel: undefined,
		bootstrapProgress: undefined,
		bootstrapWarning: undefined,
		currentScenario: 'baseline',
		currentTimestamp: 1n,
		dispose: async () => undefined,
		exportState: async name => serializeFakeSimulationState(name, overrides),
		isActive: true,
		isBootstrapped: true,
		isBootstrapping: false,
		mintRep: async () => undefined,
		queryDelayMilliseconds: 0,
		repPerEthPrice: REP_PER_ETH,
		repPerUsdcPrice: REP_PER_USDC,
		reset: async () => undefined,
		selectAccount: async () => undefined,
		selectedAccount: SIMULATION_ACCOUNT,
		setQueryDelayMilliseconds: async () => undefined,
		setRepPerEthPrice: async () => undefined,
		setRepPerUsdcPrice: async () => undefined,
		setTransactionDelayMilliseconds: async () => undefined,
		setWalletMode: async () => undefined,
		simulationSource: { kind: 'scenario', scenario: 'baseline' },
		subscribe: () => () => undefined,
		transactionCountSinceReset: 0n,
		transactionDelayMilliseconds: 0,
		waitUntilReady: async () => undefined,
		walletMode: 'connected',
		...overrides,
	}
}
