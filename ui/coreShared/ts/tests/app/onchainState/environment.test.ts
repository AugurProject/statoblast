import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { installActiveEnvironmentForTesting } from '../../../lib/activeEnvironment.js'
import type { ReadClient } from '../../../wallet/chainBackend.js'
import { createDeferred } from '../../testUtils/deferred.js'
import { waitFor } from '../../testUtils/queries.js'
import { testDouble } from '../../testUtils/testDouble.js'
import { createBackend, createReadClient, deployedSnapshot, deploymentStatuses, installOnchainStateLifecycle, undeployedSnapshot } from './onchainStateFixture.js'

describe('useOnchainState environment changes and bootstrap', () => {
	const { mountOnchainState } = installOnchainStateLifecycle()

	test('resubscribes and refreshes against a replacement active environment when the nonce changes', async () => {
		const accountA = getAddress('0x00000000000000000000000000000000000000a1')
		const accountB = getAddress('0x00000000000000000000000000000000000000b2')
		const { backend: backendA, subscriptionState: subscriptionsA } = createBackend({
			accountAddress: accountA,
			readClient: createReadClient({ blockNumber: 100n, blockTimestamp: 200n }),
		})
		const { backend: backendB, subscriptionState: subscriptionsB } = createBackend({
			accountAddress: accountB,
			readClient: createReadClient({ blockNumber: 300n, blockTimestamp: 400n }),
		})
		const loadDeploymentStatusReaderSnapshot = mock(async () => undeployedSnapshot)
		const loadErc20Balance = mock(async () => 0n)

		const hook = await mountOnchainState(backendA, {
			loadDeploymentStatusReaderSnapshot,
			loadErc20Balance,
		})

		await waitFor(() => expect(hook.state().accountState.address).toBe(accountA))
		expect(hook.state().currentBlockNumber).toBe(100n)
		expect(subscriptionsA.stateHandler).not.toBeUndefined()
		expect(subscriptionsA.accountHandler).not.toBeUndefined()
		expect(subscriptionsA.chainHandler).not.toBeUndefined()

		installActiveEnvironmentForTesting(backendB)
		await hook.setProps({ activeEnvironmentNonce: 1 })

		await waitFor(() => expect(hook.state().accountState.address).toBe(accountB))
		expect(hook.state().currentBlockNumber).toBe(300n)
		expect(subscriptionsA.unsub).toEqual({ accounts: 1, chain: 1, subscribe: 1 })
		expect(subscriptionsB.stateHandler).not.toBeUndefined()
		expect(subscriptionsB.accountHandler).not.toBeUndefined()
		expect(subscriptionsB.chainHandler).not.toBeUndefined()
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(2)
	})

	test('ignores a pending wallet connection failure after the environment changes', async () => {
		const connection = createDeferred<readonly Address[]>()
		const { backend: backendA } = createBackend({
			requestAccounts: async () => await connection.promise,
		})
		const { backend: backendB } = createBackend({})
		const hook = await mountOnchainState(backendA)

		void hook.state().connectWallet()
		await waitFor(() => expect(hook.state().isConnectingWallet).toBe(true))
		installActiveEnvironmentForTesting(backendB)
		await hook.setProps({ activeEnvironmentNonce: 1 })
		expect(hook.state().isConnectingWallet).toBe(false)

		await act(async () => {
			connection.reject(new Error('old connection failure'))
			await connection.promise.catch(() => undefined)
		})
		expect(hook.state().errorMessages).toEqual([])
		expect(hook.state().walletActionMessage).toBeUndefined()
	})

	test('ignores a pending wallet management failure after the environment changes', async () => {
		const accountSelection = createDeferred<readonly Address[]>()
		const { backend: backendA } = createBackend({})
		backendA.requestAccountSelection = async () => await accountSelection.promise
		const { backend: backendB } = createBackend({})
		const hook = await mountOnchainState(backendA)

		void hook.state().changeWallet()
		await waitFor(() => expect(hook.state().isManagingWallet).toBe(true))
		installActiveEnvironmentForTesting(backendB)
		await hook.setProps({ activeEnvironmentNonce: 1 })
		expect(hook.state().isManagingWallet).toBe(false)

		await act(async () => {
			accountSelection.reject(new Error('old management failure'))
			await accountSelection.promise.catch(() => undefined)
		})
		expect(hook.state().errorMessages).toEqual([])
		expect(hook.state().walletActionMessage).toBeUndefined()
	})

	test('becomes ready with the final bootstrap label once the bootstrap finishes', async () => {
		const readySignal = createDeferred<void>()
		const { backend } = createBackend({
			isBootstrapped: false,
			bootstrapLabel: 'warming up',
			bootstrapProgress: 2,
			waitUntilReady: async () => await readySignal.promise,
			readClient: createReadClient({ ethBalanceAttoEth: 0n, blockNumber: 1n, blockTimestamp: 2n }),
		})
		const hook = await mountOnchainState(backend)

		expect(hook.state().environmentReady).toBe(false)
		backend.isBootstrapped = true
		backend.bootstrapLabel = 'ready'
		backend.bootstrapProgress = 100
		readySignal.resolve()

		await waitFor(() => expect(hook.state().environmentReady).toBe(true))
		expect(hook.state().environmentBootstrapLabel).toBe('ready')
	})

	test('reports why the bootstrap failed', async () => {
		const failureSignal = createDeferred<void>()
		const { backend } = createBackend({ isBootstrapped: false, waitUntilReady: async () => await failureSignal.promise })
		const hook = await mountOnchainState(backend)

		failureSignal.reject(new Error('bootstrap unavailable'))
		await waitFor(() => expect(hook.state().environmentBootstrapError).toBe('Could not start the simulation. Reason: bootstrap unavailable.'))
	})

	test('updates bootstrap state and chain clock from backend subscription events', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a5')
		let currentBlockNumber = 10n
		let currentTimestamp = 20n
		const readClient = testDouble<ReadClient>({
			getBalance: async () => 123n,
			getBlock: async () => ({ number: currentBlockNumber, timestamp: currentTimestamp }),
			readContract: async () => 0n,
			getCode: async () => '0x',
		})
		const { backend, subscriptionState } = createBackend({
			accountAddress: account,
			readClient,
		})
		const hook = await mountOnchainState(backend, {
			loadErc20Balance: mock(async () => 333n),
		})

		await waitFor(() => expect(hook.state().currentBlockNumber).toBe(10n))

		backend.bootstrapError = 'bootstrap failed'
		backend.bootstrapLabel = 'retrying'
		backend.bootstrapProgress = 45
		backend.isBootstrapped = true
		currentBlockNumber = 99n
		currentTimestamp = 1234n

		await act(async () => {
			subscriptionState.stateHandler?.()
			await Promise.resolve()
		})

		await waitFor(() => expect(hook.state().currentBlockNumber).toBe(99n))
		expect(hook.state().currentTimestamp).toBe(1234n)
		expect(hook.state().environmentBootstrapError).toBe('bootstrap failed')
		expect(hook.state().environmentBootstrapLabel).toBe('retrying')
		expect(hook.state().environmentBootstrapProgress).toBe(45)
		expect(hook.state().environmentReady).toBe(true)
	})

	test('invalidates deployment state when the replacement environment is still bootstrapping', async () => {
		const readySignal = createDeferred<void>()
		const { backend: readyBackend } = createBackend({})
		const { backend: bootstrappingBackend } = createBackend({
			isBootstrapped: false,
			waitUntilReady: async () => {
				await readySignal.promise
			},
		})
		const hook = await mountOnchainState(readyBackend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => deployedSnapshot),
		})

		await waitFor(() => expect(hook.state().deploymentStatuses.every(step => step.deployed)).toBe(true))
		installActiveEnvironmentForTesting(bootstrappingBackend)
		await hook.setProps({ activeEnvironmentNonce: 1 })

		await waitFor(() => expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true))
		expect(hook.state().environmentReady).toBe(false)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)

		readySignal.reject(new Error('replacement bootstrap failed'))
		await waitFor(() => expect(hook.state().environmentBootstrapError).toBe('Could not start the simulation. Reason: replacement bootstrap failed.'))
		expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)
	})

	test('invalidates trusted state while an already-ready replacement environment loads', async () => {
		const firstAccount = getAddress('0x00000000000000000000000000000000000000b1')
		const replacementAccount = getAddress('0x00000000000000000000000000000000000000b2')
		const replacementAccounts = createDeferred<readonly Address[]>()
		const replacementSnapshot = createDeferred<{
			applicationDeploymentComplete: boolean
			deploymentStatuses: typeof deploymentStatuses
		}>()
		const { backend: firstBackend } = createBackend({
			accountAddress: firstAccount,
			readClient: createReadClient({ ethBalanceAttoEth: 11n }),
		})
		const { backend: replacementBackend } = createBackend({
			getAccounts: async () => await replacementAccounts.promise,
			readClient: createReadClient({ ethBalanceAttoEth: 22n }),
		})
		let snapshotLoadCount = 0
		const hook = await mountOnchainState(firstBackend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => {
				snapshotLoadCount += 1
				if (snapshotLoadCount === 1)
					return {
						applicationDeploymentComplete: true,
						deploymentStatuses: deploymentStatuses.map(step => ({ ...step, deployed: true })),
					}
				return await replacementSnapshot.promise
			}),
			loadErc20Balance: mock(async () => 33n),
		})

		await waitFor(() => expect(hook.state().accountState.address).toBe(firstAccount))
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(hook.state().deploymentStatuses.every(step => step.deployed)).toBe(true)

		installActiveEnvironmentForTesting(replacementBackend)
		await hook.setProps({ activeEnvironmentNonce: 1 })

		expect(hook.state().accountState).toEqual({
			address: undefined,
			chainId: undefined,
			ethBalanceAttoEth: undefined,
			wethBalanceAttoEth: undefined,
		})
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
		expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)

		replacementAccounts.resolve([replacementAccount])
		await act(async () => {
			await replacementAccounts.promise
		})
		await waitFor(() => expect(hook.state().accountState.address).toBe(replacementAccount))
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)

		replacementSnapshot.resolve({
			applicationDeploymentComplete: false,
			deploymentStatuses,
		})
		await act(async () => {
			await replacementSnapshot.promise
		})
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
	})

	test('does not let an old deployment load hide a replacement environment failure', async () => {
		const staleSnapshot = createDeferred<{
			applicationDeploymentComplete: boolean
			deploymentStatuses: typeof deploymentStatuses
		}>()
		const { backend: firstBackend } = createBackend({})
		const { backend: replacementBackend } = createBackend({})
		let snapshotLoadCount = 0
		const hook = await mountOnchainState(firstBackend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => {
				snapshotLoadCount += 1
				if (snapshotLoadCount === 1) return await staleSnapshot.promise
				throw new Error('replacement deployment RPC failed')
			}),
		})
		await waitFor(() => expect(hook.state().isLoadingDeploymentStatuses).toBe(true))

		installActiveEnvironmentForTesting(replacementBackend)
		await hook.setProps({ activeEnvironmentNonce: 1 })

		await waitFor(() => expect(hook.state().deploymentStatusError).toContain('replacement deployment RPC failed'))
		expect(hook.state().isLoadingDeploymentStatuses).toBe(false)
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)

		staleSnapshot.resolve({
			applicationDeploymentComplete: true,
			deploymentStatuses: deploymentStatuses.map(step => ({ ...step, deployed: true })),
		})
		await act(async () => {
			await staleSnapshot.promise
		})
		expect(hook.state().deploymentStatusError).toContain('replacement deployment RPC failed')
		expect(hook.state().isLoadingDeploymentStatuses).toBe(false)
	})

	test('executes backend subscriptions and unsubscribes on cleanup', async () => {
		const { backend, subscriptionState } = createBackend({
			readClient: createReadClient({ ethBalanceAttoEth: 3n }),
		})
		const hook = await mountOnchainState(backend)

		await waitFor(() => expect(subscriptionState.stateHandler).toBeDefined())
		backend.bootstrapError = 'warn'
		backend.bootstrapLabel = 'from callback'
		backend.bootstrapProgress = 11
		subscriptionState.stateHandler?.()

		await waitFor(() => expect(hook.state().environmentBootstrapLabel).toBe('from callback'))
		await hook.cleanup()
		expect(subscriptionState.unsub.subscribe).toBe(1)
		expect(subscriptionState.unsub.accounts).toBe(1)
		expect(subscriptionState.unsub.chain).toBe(1)
	})
})
