import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { mock, spyOn } from 'bun:test'
import { useOnchainState, type UseOnchainStateDependencies } from '../../../app/hooks/useOnchainState.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '../../../lib/activeEnvironment.js'
import { appBlockWatcher } from '../../../lib/dataRefresh.js'
import type { DeploymentStatus, DeploymentStep } from '../../../types/contracts.js'
import type { ChainBackend, ReadClient } from '../../../wallet/chainBackend.js'
import { MAINNET_NETWORK_PROFILE, type NetworkProfile } from '../../../wallet/networkProfile.js'
import { installDomTestLifecycle } from '../../testUtils/domTestLifecycle.js'
import { renderHookWithProps } from '../../testUtils/renderHook.js'
import { testDouble } from '../../testUtils/testDouble.js'

const FAKE_WETH_ADDRESS = '0x0000000000000000000000000000000000000ee1' as const

export function getDeploymentSteps() {
	return [{ address: '0x00000000000000000000000000000000000000d1', dependencies: [], deploy: async () => '0x00000000000000000000000000000000000000000000000000000000000000d1', id: 'zoltar', label: 'Zoltar' }] as const satisfies ReadonlyArray<DeploymentStep>
}

function getWethAddress() {
	return FAKE_WETH_ADDRESS
}

export const deploymentStatuses: DeploymentStatus[] = getDeploymentSteps().map(step => ({ ...step, deployed: false }))

/** What the deployment status reader reports before and after every contract is deployed. */
export const undeployedSnapshot = { applicationDeploymentComplete: false, deploymentStatuses }
export const deployedSnapshot = { applicationDeploymentComplete: true, deploymentStatuses: deploymentStatuses.map(step => ({ ...step, deployed: true })) }

type UseOnchainStateOptions = Parameters<typeof useOnchainState>[0]

type UnsubCounter = {
	subscribe: number
	accounts: number
	chain: number
}

type BackendSubscriptionState = {
	stateHandler: (() => void) | undefined
	accountHandler: (() => void) | undefined
	chainHandler: (() => void) | undefined
	readTransportModes: ('provider' | 'rpc')[]
	unsub: UnsubCounter
}

export function createReadClient({ ethBalanceAttoEth = 0n, blockNumber = 10n, blockTimestamp = BigInt(Math.floor(Date.now() / 1000)) }: { ethBalanceAttoEth?: bigint; blockNumber?: bigint; blockTimestamp?: bigint } = {}) {
	return testDouble<ReadClient>({
		getBalance: async () => ethBalanceAttoEth,
		getBlock: async () => ({ number: blockNumber, timestamp: blockTimestamp }),
		getChainId: async () => 1,
		readContract: async () => 0n,
		getCode: async () => '0x',
	})
}

export function createBackend({
	accountAddress,
	isBootstrapped = true,
	hasWallet = true,
	requestAccounts,
	getAccounts,
	getChainId,
	waitUntilReady,
	profile = MAINNET_NETWORK_PROFILE,
	readClient = createReadClient(),
	bootstrapLabel = 'ready',
	bootstrapProgress = 100,
	isBootstrapping = false,
}: {
	accountAddress?: Address
	isBootstrapped?: boolean
	hasWallet?: boolean
	requestAccounts?: () => Promise<readonly Address[]>
	getAccounts?: () => Promise<readonly Address[]>
	getChainId?: () => Promise<string>
	waitUntilReady?: () => Promise<void>
	profile?: NetworkProfile
	readClient?: ReadClient
	bootstrapLabel?: string | undefined
	bootstrapProgress?: number | undefined
	isBootstrapping?: boolean
}) {
	const accounts = accountAddress === undefined ? [] : [accountAddress]
	const subscriptionState: BackendSubscriptionState = {
		stateHandler: undefined,
		accountHandler: undefined,
		chainHandler: undefined,
		readTransportModes: [],
		unsub: { subscribe: 0, accounts: 0, chain: 0 },
	}

	const backend: ChainBackend = {
		bootstrapError: undefined,
		bootstrapLabel,
		bootstrapProgress,
		createReadClient: () => readClient,
		createWriteClient: () => {
			throw new Error('write client is unavailable in this test')
		},
		getAccounts: getAccounts ?? (async () => accounts),
		getChainId: getChainId ?? (async () => profile.chainIdHex),
		getProvider: () => undefined,
		hasWallet: () => hasWallet,
		id: 'injected',
		isBootstrapped,
		isBootstrapping,
		profile,
		requestAccounts: requestAccounts ?? (async () => accounts),
		setReadTransportMode: mode => {
			subscriptionState.readTransportModes.push(mode)
		},
		subscribe: handler => {
			subscriptionState.stateHandler = handler
			return () => {
				subscriptionState.unsub.subscribe += 1
			}
		},
		subscribeAccountsChanged: handler => {
			subscriptionState.accountHandler = handler
			return () => {
				subscriptionState.unsub.accounts += 1
			}
		},
		subscribeChainChanged: handler => {
			subscriptionState.chainHandler = handler
			return () => {
				subscriptionState.unsub.chain += 1
			}
		},
	}

	if (waitUntilReady !== undefined) {
		backend.waitUntilReady = waitUntilReady
	}

	return { backend, subscriptionState }
}

type OnchainStateDependencyOverrides = Partial<Omit<UseOnchainStateDependencies, 'getWethAddress'>> & {
	/** Pass `undefined` for an application that does not use WETH. */
	getWethAddress?: UseOnchainStateDependencies['getWethAddress'] | undefined
}

function createOnchainStateDependencies(overrides: OnchainStateDependencyOverrides = {}): UseOnchainStateDependencies {
	const { getWethAddress: loadWethAddress, ...otherDependencies } = { getWethAddress, ...overrides }
	return {
		getDeploymentSteps,
		loadDeploymentStatusReaderSnapshot: mock(async () => undeployedSnapshot),
		loadErc20Balance: mock(async () => 0n),
		...otherDependencies,
		...(loadWethAddress === undefined ? {} : { getWethAddress: loadWethAddress }),
	}
}

/** Records the chain clock's block-watcher registrations without running its timers. */
export function trackBlockWatcherStarts() {
	const starts: number[] = []
	let stops = 0
	const spy = spyOn(appBlockWatcher, 'start').mockImplementation((_poll, intervalMilliseconds) => {
		starts.push(intervalMilliseconds)
		return () => {
			stops += 1
		}
	})
	return { restore: () => spy.mockRestore(), starts, stops: () => stops }
}

export function installOnchainStateLifecycle() {
	const { trackRendered } = installDomTestLifecycle({
		beforeTest: () => {
			mock.restore()
		},
		afterTest: () => {
			mock.restore()
			resetActiveEnvironmentForTesting()
		},
	})
	return {
		/**
		 * Makes `backend` the active environment and mounts the hook on it. By default no contract is deployed and the WETH
		 * balance is zero. To replace the environment later, install the new backend and raise `activeEnvironmentNonce`.
		 */
		async mountOnchainState(backend: ChainBackend, dependencyOverrides: OnchainStateDependencyOverrides = {}, options: UseOnchainStateOptions = {}) {
			installActiveEnvironmentForTesting(backend)
			const dependencies = createOnchainStateDependencies(dependencyOverrides)
			return trackRendered(await renderHookWithProps((currentOptions: UseOnchainStateOptions) => useOnchainState(currentOptions, dependencies), options))
		},
	}
}
