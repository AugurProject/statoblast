import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { appBlockWatcher } from '../../../lib/dataRefresh.js'
import type { ChainBackend, ReadClient } from '../../../wallet/chainBackend.js'
import { MAINNET_NETWORK_PROFILE } from '../../../wallet/networkProfile.js'
import { createDeferred } from '../../testUtils/deferred.js'
import { waitFor } from '../../testUtils/queries.js'
import { testDouble } from '../../testUtils/testDouble.js'
import { createBackend, createReadClient, deployedSnapshot, deploymentStatuses, installOnchainStateLifecycle, undeployedSnapshot } from './onchainStateFixture.js'

describe('useOnchainState wallet and balances', () => {
	const { mountOnchainState } = installOnchainStateLifecycle()

	test('loads wallet and deployment status data when connected', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a1')
		const { backend, subscriptionState } = createBackend({
			accountAddress: account,
			getChainId: async () => '0x01',
			readClient: createReadClient({ ethBalanceAttoEth: 123n, blockNumber: 100n, blockTimestamp: 200n }),
		})
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 555n)

		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await waitFor(() => {
			expect(hook.state().walletBootstrapComplete).toBe(true)

			expect(hook.state().accountState).toMatchObject({
				address: account,
				chainId: '0x01',
				ethBalanceAttoEth: 123n,
				wethBalanceAttoEth: 555n,
			})
			expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
			expect(hook.state().currentBlockNumber).toBe(100n)
			expect(hook.state().currentTimestamp).toBe(200n)
		})
		expect(subscriptionState.readTransportModes).toEqual(['provider'])
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
		expect(loadErc20Balance).toHaveBeenCalledTimes(1)
	})

	test('follows Sepolia wallet changes without following disabled mainnet', async () => {
		let walletChainId = MAINNET_NETWORK_PROFILE.chainIdHex
		const onSupportedNetworkChange = mock((_chainId: string) => undefined)
		const { backend, subscriptionState } = createBackend({
			getChainId: async () => walletChainId,
			profile: MAINNET_NETWORK_PROFILE,
		})
		const hook = await mountOnchainState(backend, {}, { onSupportedNetworkChange })
		await waitFor(() => expect(hook.state().walletBootstrapComplete).toBe(true))

		walletChainId = '0xaa36a7'
		await act(async () => {
			subscriptionState.chainHandler?.()
			await Promise.resolve()
		})

		expect(onSupportedNetworkChange).toHaveBeenCalledWith('0xaa36a7')
		walletChainId = MAINNET_NETWORK_PROFILE.chainIdHex
		await act(async () => {
			subscriptionState.chainHandler?.()
			await Promise.resolve()
		})
		expect(onSupportedNetworkChange).not.toHaveBeenCalledWith(MAINNET_NETWORK_PROFILE.chainIdHex)
	})

	test('follows a supported wallet chain discovered when an account connects without a chain event', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a6')
		let connected = false
		const onSupportedNetworkChange = mock((_chainId: string) => undefined)
		const { backend, subscriptionState } = createBackend({
			getAccounts: async () => (connected ? [account] : []),
			getChainId: async () => '0xaa36a7',
			profile: MAINNET_NETWORK_PROFILE,
		})
		const hook = await mountOnchainState(backend, {}, { onSupportedNetworkChange })
		await waitFor(() => expect(hook.state().walletBootstrapComplete).toBe(true))

		connected = true
		await act(async () => {
			subscriptionState.accountHandler?.()
			await Promise.resolve()
		})

		await waitFor(() => expect(onSupportedNetworkChange).toHaveBeenCalledWith('0xaa36a7'))
		expect(subscriptionState.chainHandler).toBeDefined()
	})

	test('invalidates trusted state when wallet account or chain discovery fails', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a2')
		let failureMode: 'accounts' | 'chain' | undefined
		const { backend } = createBackend({
			getAccounts: async () => {
				if (failureMode === 'accounts') throw new Error('account discovery failed')
				return [account]
			},
			getChainId: async () => {
				if (failureMode === 'chain') throw new Error('chain discovery failed')
				return MAINNET_NETWORK_PROFILE.chainIdHex
			},
			readClient: createReadClient({ ethBalanceAttoEth: 123n }),
		})
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => deployedSnapshot),
			loadErc20Balance: mock(async () => 456n),
		})

		const waitForTrustedState = async () => {
			await waitFor(() => expect(hook.state().accountState.wethBalanceAttoEth).toBe(456n))
			expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
			expect(hook.state().applicationDeploymentComplete).toBe(true)
		}
		const expectTrustedStateInvalidated = () => {
			expect(hook.state().accountState).toEqual({
				address: undefined,
				chainId: undefined,
				ethBalanceAttoEth: undefined,
				wethBalanceAttoEth: undefined,
			})
			expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
			expect(hook.state().applicationDeploymentComplete).toBeUndefined()
			expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)
		}

		await waitForTrustedState()
		failureMode = 'accounts'
		await act(async () => await hook.state().refreshState())
		expect(hook.state().errorMessage).toBe('Failed to refresh wallet state. Reason: account discovery failed.')
		expect(hook.state().deploymentStatusError).toBe('Deployment status could not be refreshed because wallet discovery failed.')
		expectTrustedStateInvalidated()

		await act(async () => await hook.state().refreshState({ loadWalletState: false }))
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(hook.state().deploymentStatusError).toBeUndefined()

		failureMode = undefined
		await act(async () => await hook.state().refreshState())
		await waitForTrustedState()

		failureMode = 'chain'
		await act(async () => await hook.state().refreshState())
		expect(hook.state().errorMessage).toBe('Failed to refresh wallet state. Reason: chain discovery failed.')
		expect(hook.state().deploymentStatusError).toBe('Deployment status could not be refreshed because wallet discovery failed.')
		expectTrustedStateInvalidated()
	})

	test('surfaces wallet refresh failures', async () => {
		const { backend } = createBackend({
			getAccounts: async () => {
				throw new Error('wallet connect failed')
			},
		})
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => ({
				applicationDeploymentComplete: true,
				deploymentStatuses,
			})),
		})

		await waitFor(() => expect(hook.state().errorMessage).toBe('Failed to refresh wallet state. Reason: wallet connect failed.'))
		expect(hook.state().walletBootstrapComplete).toBe(true)
	})

	test('notices a wallet that injects its provider after the page loaded and listens to it', async () => {
		const { backend, subscriptionState } = createBackend({ hasWallet: false })
		let walletInjected = false
		const lateWalletBackend: ChainBackend = { ...backend, hasWallet: () => walletInjected }
		const hook = await mountOnchainState(lateWalletBackend)
		expect(hook.state().hasInjectedWallet).toBe(false)
		const accountHandlerBeforeInjection = subscriptionState.accountHandler

		// MetaMask announces a late provider with `ethereum#initialized`.
		walletInjected = true
		await act(() => {
			window.dispatchEvent(new Event('ethereum#initialized'))
		})
		expect(hook.state().hasInjectedWallet).toBe(true)
		// The account and network subscriptions are made again, now that a provider exists to deliver them.
		expect(subscriptionState.unsub.accounts).toBe(1)
		expect(subscriptionState.accountHandler).not.toBe(accountHandlerBeforeInjection)
	})

	test('reports a missing wallet provider to the wallet controls instead of as a page error', async () => {
		const { backend } = createBackend({
			hasWallet: false,
		})
		const hook = await mountOnchainState(backend)

		await act(async () => void hook.state().connectWallet())

		expect(hook.state().hasInjectedWallet).toBe(false)
		expect(hook.state().walletActionMessage).toBe('No browser wallet found. Install or enable one to connect.')
		expect(hook.state().errorMessages).toEqual([])
		expect(hook.state().isConnectingWallet).toBe(false)
	})

	test('prevents concurrent connectWallet calls and reports connection failures beside the wallet controls until dismissed', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a3')
		const connectDeferred = createDeferred<readonly Address[]>()
		let requestAccountsCalls = 0
		const { backend } = createBackend({
			requestAccounts: async () => {
				requestAccountsCalls += 1
				return await connectDeferred.promise
			},
			getAccounts: async () => [account],
		})

		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 0n)
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await act(async () => void hook.state().connectWallet())
		await waitFor(() => expect(hook.state().isConnectingWallet).toBe(true))

		await act(async () => void hook.state().connectWallet())
		expect(requestAccountsCalls).toBe(1)

		connectDeferred.reject(new Error('wallet unavailable'))
		await waitFor(() => expect(hook.state().walletActionMessage).toBe('Wallet connection failed. Reason: wallet unavailable.'))
		expect(hook.state().errorMessages).toEqual([])
		expect(hook.state().isConnectingWallet).toBe(false)
		await act(() => hook.state().dismissWalletActionMessage())
		expect(hook.state().walletActionMessage).toBeUndefined()
	})

	test('treats a declined connect prompt as a choice instead of an application error', async () => {
		const { backend } = createBackend({
			requestAccounts: async () => {
				throw new Error('User denied account authorization')
			},
		})

		const hook = await mountOnchainState(backend)

		await act(async () => void hook.state().connectWallet())

		await waitFor(() => expect(hook.state().isConnectingWallet).toBe(false))
		expect(hook.state().errorMessage).toBeUndefined()
		expect(hook.state().errorMessages).toEqual([])
		expect(hook.state().walletActionMessage).toBeUndefined()
	})

	test('keeps simultaneous deployment, ETH, and WETH failures distinct', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a9')
		const readClient = testDouble<ReadClient>({
			getBalance: async () => {
				throw new Error('eth RPC failed')
			},
			getBlock: async () => ({ number: 1n, timestamp: 2n }),
			getChainId: async () => 1,
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({ accountAddress: account, readClient })
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: async () => {
				throw new Error('deployment RPC failed')
			},
			loadErc20Balance: async () => {
				throw new Error('weth RPC failed')
			},
		})

		await waitFor(() => expect(hook.state().errorMessages).toHaveLength(3))
		expect(hook.state().errorMessages).toEqual(['Failed to refresh deployment status. Reason: deployment RPC failed.', 'Failed to refresh ETH balance. Reason: eth RPC failed.', 'Failed to refresh WETH balance. Reason: weth RPC failed.'])
	})

	test('neither reads nor reports WETH for an application that does not use it', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a9')
		const readClient = testDouble<ReadClient>({
			getBalance: async () => 7n,
			getBlock: async () => ({ number: 1n, timestamp: 2n }),
			getChainId: async () => 1,
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({ accountAddress: account, readClient })
		const loadErc20Balance = mock(async () => {
			throw new Error('weth RPC failed')
		})
		const hook = await mountOnchainState(backend, { getWethAddress: undefined, loadErc20Balance })

		await waitFor(() => expect(hook.state().accountState.ethBalanceAttoEth).toBe(7n))
		expect(loadErc20Balance).not.toHaveBeenCalled()
		expect(hook.state().accountState.wethBalanceAttoEth).toBeUndefined()
		expect(hook.state().errorMessages).toEqual([])
	})

	test('revalidates wallet context without reloading wallet state', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a4')
		const getAccounts = mock(async () => [account])
		const { backend } = createBackend({
			accountAddress: account,
			isBootstrapped: true,
			getAccounts,
		})
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 0n)
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		const walletState = hook.state().accountState
		getAccounts.mockClear()
		loadErc20Balance.mockClear()

		await act(async () => void hook.state().refreshState({ loadWalletState: false }))

		expect(getAccounts).toHaveBeenCalledTimes(1)
		expect(loadErc20Balance).toHaveBeenCalledTimes(0)
		expect(hook.state().accountState).toBe(walletState)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
		expect(hook.state().isRefreshing).toBe(false)
		expect(hook.state().walletBootstrapComplete).toBe(true)
	})

	test('wallet-only refresh updates balances without rereading deployment status or chain clock', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a6')
		let ethBalanceAttoEth = 123n
		let wethBalanceAttoEth = 555n
		let blockNumber = 100n
		let blockTimestamp = 200n
		let getBlockCalls = 0
		const readClient = testDouble<ReadClient>({
			getBalance: async () => ethBalanceAttoEth,
			getBlock: async () => {
				getBlockCalls += 1
				return { number: blockNumber, timestamp: blockTimestamp }
			},
			getChainId: async () => 1,
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({
			accountAddress: account,
			readClient,
		})
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => wethBalanceAttoEth)
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await waitFor(() => {
			expect(hook.state().walletBootstrapComplete).toBe(true)
			expect(hook.state().accountState.ethBalanceAttoEth).toBe(123n)
			expect(hook.state().accountState.wethBalanceAttoEth).toBe(555n)
			expect(hook.state().currentBlockNumber).toBe(100n)
			expect(hook.state().currentTimestamp).toBe(200n)
		})
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
		expect(loadErc20Balance).toHaveBeenCalledTimes(1)
		const initialGetBlockCalls = getBlockCalls

		ethBalanceAttoEth = 999n
		wethBalanceAttoEth = 777n
		blockNumber = 999n
		blockTimestamp = 888n

		await act(async () => {
			await hook.state().refreshState({
				loadChainClock: false,
				loadDeploymentState: false,
			})
		})

		await waitFor(() => {
			expect(hook.state().accountState.ethBalanceAttoEth).toBe(999n)
			expect(hook.state().accountState.wethBalanceAttoEth).toBe(777n)
		})
		expect(hook.state().currentBlockNumber).toBe(100n)
		expect(hook.state().currentTimestamp).toBe(200n)
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
		expect(loadErc20Balance).toHaveBeenCalledTimes(2)
		expect(getBlockCalls).toBe(initialGetBlockCalls)
	})

	test('keeps wallet balances while they reload and re-reads them when the chain moves', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a7')
		let ethBalanceAttoEth = 123n
		let pendingBalance: Promise<bigint> | undefined
		const readClient = { ...createReadClient(), getBalance: async () => await (pendingBalance ?? Promise.resolve(ethBalanceAttoEth)) } as ReadClient
		const { backend } = createBackend({ accountAddress: account, readClient })
		const hook = await mountOnchainState(backend, { loadErc20Balance: mock(async () => 5n) })
		await waitFor(() => expect(hook.state().accountState.ethBalanceAttoEth).toBe(123n))

		const balance = createDeferred<bigint>()
		pendingBalance = balance.promise
		let refresh: Promise<void> | undefined
		await act(async () => {
			refresh = hook.state().refreshState({ loadChainClock: false, loadDeploymentState: false })
			await Promise.resolve()
		})
		// The reload does not blank the balance, so reasons computed from it never flip to loading.
		expect(hook.state().accountState.ethBalanceAttoEth).toBe(123n)
		await act(async () => {
			balance.resolve(456n)
			await refresh
		})
		await waitFor(() => expect(hook.state().accountState.ethBalanceAttoEth).toBe(456n))

		pendingBalance = undefined
		ethBalanceAttoEth = 789n
		await act(async () => {
			appBlockWatcher.invalidate()
			await Promise.resolve()
		})
		await waitFor(() => expect(hook.state().accountState.ethBalanceAttoEth).toBe(789n))
	})

	test('reports an unexpected block-driven balance failure as that balance error and keeps the last balance', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a8')
		let balanceFailure: Error | undefined
		const readClient = {
			...createReadClient(),
			getBalance: async () => {
				if (balanceFailure !== undefined) throw balanceFailure
				return 123n
			},
		} as ReadClient
		const { backend } = createBackend({ accountAddress: account, readClient })
		const unhandledRejections: unknown[] = []
		const recordUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason)
		process.on('unhandledRejection', recordUnhandledRejection)
		try {
			const hook = await mountOnchainState(backend, { loadErc20Balance: mock(async () => 5n) })
			await waitFor(() => expect(hook.state().accountState.ethBalanceAttoEth).toBe(123n))

			balanceFailure = new Error('boom')
			await act(async () => {
				appBlockWatcher.invalidate()
				await Promise.resolve()
			})
			await waitFor(() => expect(hook.state().errorMessages).toContain('Failed to refresh ETH balance. Reason: boom.'))
			expect(hook.state().accountState.ethBalanceAttoEth).toBe(123n)
			expect(hook.state().accountState.wethBalanceAttoEth).toBe(5n)

			// The next successful read clears the error.
			balanceFailure = undefined
			await act(async () => {
				appBlockWatcher.invalidate()
				await Promise.resolve()
			})
			await waitFor(() => expect(hook.state().errorMessages).toEqual([]))
			await new Promise(resolve => setTimeout(resolve, 0))
			expect(unhandledRejections).toEqual([])
		} finally {
			process.off('unhandledRejection', recordUnhandledRejection)
		}
	})
})
