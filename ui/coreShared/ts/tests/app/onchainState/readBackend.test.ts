import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { formatTimestampWithRelative } from '../../../lib/formatters.js'
import type { ReadClient } from '../../../wallet/chainBackend.js'
import { MAINNET_NETWORK_PROFILE, createSimulationProfile } from '../../../wallet/networkProfile.js'
import { createDeferred } from '../../testUtils/deferred.js'
import { waitFor } from '../../testUtils/queries.js'
import { createBackend, createReadClient, deployedSnapshot, installOnchainStateLifecycle, undeployedSnapshot } from './onchainStateFixture.js'

describe('useOnchainState read backend validation', () => {
	const { mountOnchainState } = installOnchainStateLifecycle()

	test('surfaces a blocking error when the configured read RPC is on the wrong chain', async () => {
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const wrongChainReadClient = {
			...createReadClient(),
			getBlock: async () => ({ number: 999n, timestamp: 1234n }),
			getChainId: async () => 11155111,
		} as ReadClient
		const { backend, subscriptionState } = createBackend({ hasWallet: false, readClient: wrongChainReadClient })
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
		})

		await waitFor(() => expect(hook.state().readBackendMessage).toBe('Configured read RPC reports chain 11155111, but this app requires Ethereum mainnet (1).'))
		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
		expect(subscriptionState.readTransportModes).toEqual(['rpc'])
		await act(async () => {
			subscriptionState.stateHandler?.()
			await Promise.resolve()
		})
		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
		expect(loadDeploymentStatusReaderSnapshot).not.toHaveBeenCalled()
	})

	test('formats stale read RPC timestamps with absolute and relative time', async () => {
		const currentUnixSeconds = BigInt(Math.floor(Date.now() / 1000))
		const staleBlockTimestamp = currentUnixSeconds - 601n
		const staleReadClient = createReadClient({ blockTimestamp: staleBlockTimestamp })
		const { backend } = createBackend({ hasWallet: false, readClient: staleReadClient })
		const hook = await mountOnchainState(backend)

		await waitFor(() => expect(hook.state().readBackendMessage).toBe(`Configured read RPC is out of date. Its latest block is from ${formatTimestampWithRelative(staleBlockTimestamp, currentUnixSeconds)}, more than 10 minutes behind local time.`))
		expect(hook.state().readBackendStatus.issue).toBe('stale')
		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
	})

	test('invalidates a loaded deployment snapshot when read-RPC validation becomes blocking', async () => {
		let readChainId = 1
		const readClient = {
			...createReadClient(),
			getChainId: async () => readChainId,
		} as ReadClient
		const { backend } = createBackend({ hasWallet: false, readClient })
		const loadDeploymentStatusReaderSnapshot = mock(async () => deployedSnapshot)
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
		})

		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(hook.state().applicationDeploymentComplete).toBe(true)
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)

		readChainId = 11155111
		await act(async () => await hook.state().refreshState())

		expect(hook.state().readBackendMessage).toBe('Configured read RPC reports chain 11155111, but this app requires Ethereum mainnet (1).')
		expect(hook.state().deploymentStatusError).toBe('Deployment status could not be refreshed because read RPC validation failed.')
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
		expect(hook.state().applicationDeploymentComplete).toBeUndefined()
		expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
	})

	test('keeps RPC-backed reads active when a connected wallet is on the wrong chain', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a3')
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 777n)
		const rpcBlockTimestamp = BigInt(Math.floor(Date.now() / 1000))
		const rpcReadClient = {
			...createReadClient({ blockNumber: 321n, blockTimestamp: rpcBlockTimestamp, ethBalanceAttoEth: 123n }),
			getChainId: async () => 1,
		} as ReadClient
		const { backend, subscriptionState } = createBackend({
			accountAddress: account,
			profile: MAINNET_NETWORK_PROFILE,
			readClient: rpcReadClient,
		})
		backend.getChainId = async () => '0xaa36a7'
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await waitFor(() => expect(hook.state().walletBootstrapComplete).toBe(true))

		expect(hook.state().accountState).toMatchObject({
			address: account,
			chainId: '0xaa36a7',
			ethBalanceAttoEth: undefined,
			wethBalanceAttoEth: undefined,
		})
		expect(hook.state().readBackendMessage).toBeUndefined()
		expect(hook.state().currentBlockNumber).toBe(321n)
		expect(hook.state().currentTimestamp).toBe(rpcBlockTimestamp)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
		expect(subscriptionState.readTransportModes).toEqual(['rpc'])
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
	})

	test('uses the active backend label when surfacing a read-RPC chain mismatch', async () => {
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const wrongChainReadClient = {
			...createReadClient(),
			getChainId: async () => 11155111,
		} as ReadClient
		const profile = createSimulationProfile({
			genesisOutcome: 'yes',
			genesisRepTokenAddress: getAddress('0x00000000000000000000000000000000000000f1'),
			wethAddress: getAddress('0x00000000000000000000000000000000000000f2'),
		})
		const { backend } = createBackend({ hasWallet: false, profile, readClient: wrongChainReadClient })
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
		})

		await waitFor(() => expect(hook.state().readBackendMessage).toBe('Configured read RPC reports chain 11155111, but this app requires Browser simulation (1337).'))
		expect(loadDeploymentStatusReaderSnapshot).not.toHaveBeenCalled()
	})

	test('preserves validated read readiness while a wallet-only refresh is pending', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a9')
		const pendingAccounts = createDeferred<readonly Address[]>()
		const walletRefreshStarted = createDeferred<void>()
		let getAccountsCalls = 0
		const { backend } = createBackend({
			getAccounts: async () => {
				getAccountsCalls += 1
				if (getAccountsCalls === 1) return [account]
				walletRefreshStarted.resolve()
				return await pendingAccounts.promise
			},
		})
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => deployedSnapshot),
		})
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(hook.state().readBackendValidated).toBe(true)

		let walletRefresh: Promise<void> | undefined
		await act(async () => {
			walletRefresh = hook.state().refreshState({
				loadChainClock: false,
				loadDeploymentState: false,
			})
			await walletRefreshStarted.promise
		})

		expect(hook.state().readBackendValidated).toBe(true)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)

		pendingAccounts.resolve([account])
		if (walletRefresh === undefined) throw new Error('Wallet refresh did not start')
		await act(async () => await walletRefresh)
		expect(hook.state().readBackendValidated).toBe(true)
	})

	test('closes read readiness while a full refresh discovers a failing read backend', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000aa')
		const pendingAccounts = createDeferred<readonly Address[]>()
		const fullRefreshStarted = createDeferred<void>()
		let getAccountsCalls = 0
		let getChainIdCalls = 0
		const { backend } = createBackend({
			getAccounts: async () => {
				getAccountsCalls += 1
				if (getAccountsCalls === 1) return [account]
				fullRefreshStarted.resolve()
				return await pendingAccounts.promise
			},
			getChainId: async () => {
				getChainIdCalls += 1
				return getChainIdCalls === 1 ? MAINNET_NETWORK_PROFILE.chainIdHex : '0x2'
			},
			readClient: {
				...createReadClient(),
				getChainId: async () => {
					throw new Error('read RPC unavailable')
				},
			} as ReadClient,
		})
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => deployedSnapshot),
		})
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(hook.state().readBackendValidated).toBe(true)

		let fullRefresh: Promise<void> | undefined
		await act(async () => {
			fullRefresh = hook.state().refreshState()
			await fullRefreshStarted.promise
		})
		expect(hook.state().readBackendValidated).toBe(false)

		pendingAccounts.resolve([account])
		if (fullRefresh === undefined) throw new Error('Full refresh did not start')
		await act(async () => await fullRefresh)
		expect(hook.state().readBackendValidated).toBe(false)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
		expect(hook.state().deploymentStatusError).toBe('Deployment status could not be refreshed because read RPC validation failed.')
	})
})
