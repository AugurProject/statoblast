import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { installActiveEnvironmentForTesting } from '../../../lib/activeEnvironment.js'
import type { ReadClient } from '../../../wallet/chainBackend.js'
import { createDeferred } from '../../testUtils/deferred.js'
import { waitFor } from '../../testUtils/queries.js'
import { testDouble } from '../../testUtils/testDouble.js'
import { createBackend, createReadClient, installOnchainStateLifecycle, trackBlockWatcherStarts, undeployedSnapshot } from './onchainStateFixture.js'

describe('useOnchainState chain clock', () => {
	const { mountOnchainState } = installOnchainStateLifecycle()

	test('replaces the chain-clock block poller when the active environment nonce changes', async () => {
		const watcher = trackBlockWatcherStarts()
		const accountA = getAddress('0x00000000000000000000000000000000000000a1')
		const accountB = getAddress('0x00000000000000000000000000000000000000b2')
		const { backend: backendA } = createBackend({
			accountAddress: accountA,
			readClient: createReadClient({ blockNumber: 100n, blockTimestamp: 200n }),
		})
		const { backend: backendB } = createBackend({
			accountAddress: accountB,
			readClient: createReadClient({ blockNumber: 300n, blockTimestamp: 400n }),
		})

		try {
			const hook = await mountOnchainState(backendA)
			await waitFor(() => {
				hook.state()
				expect(watcher.starts.length).toBe(1)
			})
			expect(watcher.starts.length).toBe(1)

			installActiveEnvironmentForTesting(backendB)
			await hook.setProps({ activeEnvironmentNonce: 1 })

			await waitFor(() => expect(watcher.starts.length).toBe(2))
			expect(watcher.stops()).toBe(1)
			expect(watcher.starts).toEqual([12_000, 12_000])
		} finally {
			watcher.restore()
		}
	})

	test('reports chain-clock read failures and clears block and timestamp data', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a4')
		const readClient = testDouble<ReadClient>({
			getBalance: async () => 123n,
			getBlock: async () => {
				const error = new Error('block RPC failed')
				error.name = 'ContractFunctionExecutionError'
				throw error
			},
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({
			accountAddress: account,
			readClient,
		})
		const hook = await mountOnchainState(backend, {
			loadErc20Balance: mock(async () => 222n),
		})

		await waitFor(() => expect(hook.state().walletBootstrapComplete).toBe(true))

		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
		expect(hook.state().chainClockError).toBe('Failed to refresh chain clock. Reason: block RPC failed.')
		await act(async () => {
			await hook.state().refreshState({
				loadChainClock: false,
				loadDeploymentState: false,
			})
		})
		expect(hook.state().chainClockError).toBe('Failed to refresh chain clock. Reason: block RPC failed.')
	})

	test('starts and stops the chain-clock block poller when backend is ready', async () => {
		const watcher = trackBlockWatcherStarts()

		const { backend } = createBackend({
			isBootstrapped: true,
		})
		const hook = await mountOnchainState(backend)

		await waitFor(() => expect(hook.state().environmentReady).toBe(true))
		await waitFor(() => expect(watcher.starts).toEqual([12_000]))
		await hook.cleanup()
		expect(watcher.stops()).toBe(1)
		watcher.restore()
	})

	test('coalesces overlapping chain clock polls until the active request finishes', async () => {
		const deferredBlock = createDeferred<{ number: bigint; timestamp: bigint }>()
		const initialTimestamp = BigInt(Math.floor(Date.now() / 1000))
		let useDeferredBlock = false
		let getBlockCalls = 0
		const readClient = {
			...createReadClient(),
			getBlock: async () => {
				getBlockCalls += 1
				if (useDeferredBlock) return await deferredBlock.promise
				return { number: 100n, timestamp: initialTimestamp }
			},
		} as ReadClient
		const { backend, subscriptionState } = createBackend({ readClient })
		const hook = await mountOnchainState(backend)

		await waitFor(() => expect(hook.state().currentTimestamp).toBe(initialTimestamp))
		await waitFor(() => expect(subscriptionState.stateHandler).toBeDefined())
		const callsBeforePolling = getBlockCalls
		useDeferredBlock = true
		await act(() => {
			subscriptionState.stateHandler?.()
			subscriptionState.stateHandler?.()
		})

		expect(getBlockCalls).toBe(callsBeforePolling + 1)
		deferredBlock.resolve({ number: 300n, timestamp: initialTimestamp + 1n })
		await waitFor(() => expect(hook.state().currentTimestamp).toBe(initialTimestamp + 1n))
	})

	test('can disable chain-clock polling while still loading deployment statuses and balances', async () => {
		const watcher = trackBlockWatcherStarts()
		const account = getAddress('0x00000000000000000000000000000000000000a7')
		let getBlockCalls = 0
		const readClient = testDouble<ReadClient>({
			getBalance: async () => 321n,
			getBlock: async () => {
				getBlockCalls += 1
				return { number: 44n, timestamp: 55n }
			},
			getChainId: async () => 1,
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({
			accountAddress: account,
			isBootstrapped: true,
			readClient,
		})
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 654n)
		const hook = await mountOnchainState(
			backend,
			{
				loadDeploymentStatusReaderSnapshot,
				loadErc20Balance,
			},
			{ enableChainClock: false },
		)

		await waitFor(() => {
			expect(hook.state().walletBootstrapComplete).toBe(true)
			expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
			expect(hook.state().accountState.ethBalanceAttoEth).toBe(321n)
			expect(hook.state().accountState.wethBalanceAttoEth).toBe(654n)
		})
		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)
		expect(loadErc20Balance).toHaveBeenCalledTimes(1)
		expect(getBlockCalls).toBe(0)
		expect(watcher.starts).toEqual([])
		watcher.restore()
	})

	test('invalidates an in-flight chain-clock read when clock loading is disabled', async () => {
		const block = createDeferred<{ number: bigint; timestamp: bigint }>()
		const account = getAddress('0x00000000000000000000000000000000000000a8')
		const readClient = testDouble<ReadClient>({
			getBalance: async () => 321n,
			getBlock: async () => await block.promise,
			getChainId: async () => 1,
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend } = createBackend({ accountAddress: account, readClient })
		const hook = await mountOnchainState(
			backend,
			{
				loadErc20Balance: mock(async () => 654n),
			},
			{ enableChainClock: true },
		)
		await waitFor(() => expect(hook.state().walletBootstrapComplete).toBe(true))

		await hook.setProps({ enableChainClock: false })
		await act(async () => {
			block.reject(new Error('late block failure'))
			await block.promise.catch(() => undefined)
		})

		expect(hook.state().currentBlockNumber).toBeUndefined()
		expect(hook.state().currentTimestamp).toBeUndefined()
		expect(hook.state().chainClockError).toBeUndefined()
	})
})
