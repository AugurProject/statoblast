import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import type { ReadClient } from '../../../wallet/chainBackend.js'
import { waitFor } from '../../testUtils/queries.js'
import { createBackend, createReadClient, deployedSnapshot, deploymentStatuses, installOnchainStateLifecycle } from './onchainStateFixture.js'

describe('useOnchainState deployment status', () => {
	const { mountOnchainState } = installOnchainStateLifecycle()

	test('surfaces deployment status refresh failures', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a2')
		const { backend } = createBackend({
			accountAddress: account,
			readClient: createReadClient(),
		})
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => {
				throw new Error('deployment status RPC failed')
			}),
			loadErc20Balance: mock(async () => 111n),
		})

		await waitFor(() => expect(hook.state().errorMessages).toContain('Failed to refresh deployment status. Reason: deployment status RPC failed.'))
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
	})

	test('invalidates previously loaded deployment and balance state when a refresh fails', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a2')
		let failRefresh = false
		const readClient = {
			...createReadClient(),
			getBalance: async () => {
				if (failRefresh) throw new Error('ETH balance refresh failed')
				return 123n
			},
		} as ReadClient
		const { backend } = createBackend({ accountAddress: account, readClient })
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot: mock(async () => {
				if (failRefresh) throw new Error('deployment refresh failed')
				return {
					applicationDeploymentComplete: true,
					deploymentStatuses: deploymentStatuses.map(step => ({ ...step, deployed: true })),
				}
			}),
			loadErc20Balance: mock(async () => {
				if (failRefresh) throw new Error('WETH balance refresh failed')
				return 456n
			}),
		})

		await waitFor(() => expect(hook.state().accountState.wethBalanceAttoEth).toBe(456n))
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
		expect(hook.state().applicationDeploymentComplete).toBe(true)

		failRefresh = true
		await act(async () => await hook.state().refreshState())
		await waitFor(() => expect(hook.state().errorMessages).toHaveLength(3))

		expect(hook.state().accountState.ethBalanceAttoEth).toBeUndefined()
		expect(hook.state().accountState.wethBalanceAttoEth).toBeUndefined()
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
		expect(hook.state().applicationDeploymentComplete).toBeUndefined()
		expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)
	})

	test('invalidates deployment truth and skips its read when read-RPC validation fails', async () => {
		let validationFails = false
		const readClient = {
			...createReadClient(),
			getChainId: async () => {
				if (validationFails) throw new Error('read RPC unavailable')
				return 1
			},
		} as ReadClient
		const { backend } = createBackend({ hasWallet: false, readClient })
		const loadDeploymentStatusReaderSnapshot = mock(async () => deployedSnapshot)
		const hook = await mountOnchainState(backend, {
			loadDeploymentStatusReaderSnapshot,
		})
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)

		validationFails = true
		await act(async () => await hook.state().refreshState())

		expect(hook.state().readBackendValidated).toBe(false)
		// The unreachable RPC blocks content through the read-backend notice, with the reason stated once.
		expect(hook.state().readBackendMessage).toBe('Failed to validate the configured read RPC. Reason: read RPC unavailable.')
		expect(hook.state().readBackendStatus.issue).toBe('unreachable')
		expect(hook.state().errorMessage).toBeUndefined()
		expect(hook.state().deploymentStatusError).toBe('Deployment status could not be refreshed because read RPC validation failed.')
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(false)
		expect(hook.state().deploymentStatuses.every(step => !step.deployed)).toBe(true)
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(1)

		// Once the RPC responds again, a retry restores the content without a reload.
		validationFails = false
		await act(async () => await hook.state().retryReadBackend())
		expect(hook.state().readBackendMessage).toBeUndefined()
		expect(hook.state().readBackendStatus.issue).toBeUndefined()
		await waitFor(() => expect(hook.state().hasLoadedDeploymentStatuses).toBe(true))
	})

	test('deployment-only retry revalidates the wallet provider when the fallback RPC is unavailable', async () => {
		const account = getAddress('0x00000000000000000000000000000000000000a4')
		const getAccounts = mock(async () => [account])
		const providerReadClient = createReadClient({ ethBalanceAttoEth: 123n })
		const fallbackChainId = mock(async () => {
			throw new Error('fallback RPC unavailable')
		})
		const fallbackReadClient = { ...createReadClient(), getChainId: fallbackChainId }
		const { backend, subscriptionState } = createBackend({ accountAddress: account, getAccounts, readClient: providerReadClient })
		backend.createReadClient = () => (subscriptionState.readTransportModes.at(-1) === 'rpc' ? fallbackReadClient : providerReadClient)
		let snapshotLoads = 0
		const loadDeploymentStatusReaderSnapshot = mock(async (readClient: ReadClient) => {
			snapshotLoads += 1
			if (snapshotLoads === 1) throw new Error('temporary provider deployment read failure')
			await readClient.getBlock()
			return { applicationDeploymentComplete: true, deploymentStatuses: deploymentStatuses.map(step => ({ ...step, deployed: true })) }
		})
		const loadErc20Balance = mock(async () => 555n)
		const hook = await mountOnchainState(backend, { loadDeploymentStatusReaderSnapshot, loadErc20Balance })
		await waitFor(() => {
			expect(hook.state().accountState.wethBalanceAttoEth).toBe(555n)
			expect(hook.state().deploymentStatusError).toContain('temporary provider deployment read failure')
		})
		const walletState = hook.state().accountState

		await act(async () => await hook.state().refreshState({ loadChainClock: false, loadWalletState: false }))

		expect(hook.state().readBackendValidated).toBe(true)
		expect(hook.state().deploymentStatusError).toBeUndefined()
		expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
		expect(hook.state().applicationDeploymentComplete).toBe(true)
		expect(hook.state().accountState).toBe(walletState)
		expect(getAccounts).toHaveBeenCalledTimes(2)
		expect(loadErc20Balance).toHaveBeenCalledTimes(1)
		expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(2)
		expect(fallbackChainId).not.toHaveBeenCalled()
		expect(subscriptionState.readTransportModes).toEqual(['provider', 'provider'])
	})

	for (const change of ['disconnect', 'network', 'account', 'accounts-unavailable', 'chain-unavailable'] as const)
		test(`deployment-only refresh rechecks a live wallet ${change} without changing wallet state`, async () => {
			const account = getAddress('0x00000000000000000000000000000000000000a4')
			const replacementAccount = getAddress('0x00000000000000000000000000000000000000b4')
			let walletChanged = false
			const getAccounts = mock(async () => {
				if (walletChanged && change === 'accounts-unavailable') throw new Error('account discovery unavailable')
				if (walletChanged && change === 'disconnect') return []
				return [walletChanged && change === 'account' ? replacementAccount : account]
			})
			const getChainId = mock(async () => {
				if (walletChanged && change === 'chain-unavailable') throw new Error('chain discovery unavailable')
				return walletChanged && change === 'network' ? '0x2' : '0x1'
			})
			const fallbackChainId = mock(async () => 1)
			const fallbackReadClient = { ...createReadClient(), getChainId: fallbackChainId }
			const providerReadClient = createReadClient({ ethBalanceAttoEth: 123n })
			const { backend, subscriptionState } = createBackend({ getAccounts, getChainId, readClient: providerReadClient })
			backend.createReadClient = () => (subscriptionState.readTransportModes.at(-1) === 'rpc' ? fallbackReadClient : providerReadClient)
			const loadDeploymentStatusReaderSnapshot = mock(async () => deployedSnapshot)
			const loadErc20Balance = mock(async () => 555n)
			const hook = await mountOnchainState(backend, { loadDeploymentStatusReaderSnapshot, loadErc20Balance }, { enableChainClock: false })
			await waitFor(() => expect(hook.state().accountState.wethBalanceAttoEth).toBe(555n))
			const walletState = hook.state().accountState
			walletChanged = true

			await act(async () => await hook.state().refreshState({ loadChainClock: false, loadWalletState: false }))

			expect(hook.state().readBackendValidated).toBe(true)
			expect(hook.state().deploymentStatusError).toBeUndefined()
			expect(hook.state().hasLoadedDeploymentStatuses).toBe(true)
			expect(hook.state().accountState).toBe(walletState)
			expect(getAccounts).toHaveBeenCalledTimes(2)
			expect(getChainId).toHaveBeenCalledTimes(change === 'disconnect' || change === 'accounts-unavailable' ? 1 : 2)
			expect(loadErc20Balance).toHaveBeenCalledTimes(1)
			expect(loadDeploymentStatusReaderSnapshot).toHaveBeenCalledTimes(2)
			expect(fallbackChainId).toHaveBeenCalledTimes(change === 'account' ? 0 : 1)
			expect(subscriptionState.readTransportModes).toEqual(['provider', change === 'account' ? 'provider' : 'rpc'])
		})

	test('updates Statoblast deployment state when all deployment statuses are marked deployed', async () => {
		const { backend } = createBackend({
			readClient: createReadClient({ ethBalanceAttoEth: 4n }),
		})
		const hook = await mountOnchainState(backend, {
			getDeploymentSteps: () => deploymentStatuses,
		})

		await waitFor(() => expect(hook.state().applicationDeploymentComplete).toBe(false))
		await act(async () => hook.state().setDeploymentStatuses(current => current.map(step => ({ ...step, deployed: true }))))

		await waitFor(() => expect(hook.state().applicationDeploymentComplete).toBe(true))
		expect(hook.state().environmentReady).toBe(true)
	})
})
