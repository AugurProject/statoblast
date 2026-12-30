import { quoteSinglePool } from './testSupport/singlePoolQuote.js'
/// <reference types="bun-types" />

import { afterEach, describe, expect, test } from 'bun:test'
import { createPublicClient, http } from '@zoltar/core-shared/evm/ethereum'
import { ETH_ADDRESS, quoteBestExactInputWithSource } from '@zoltar/ui-zoltar-shared/protocol/uniswapQuoter.js'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import type { ReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { MAINNET_NETWORK_PROFILE } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { createFakeBackend, createFakeSimulationProfile } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { createSimulationController } from '@zoltar/ui-core-shared/tests/simulation/fakeSimulationController.js'

afterEach(() => {
	resetActiveEnvironmentForTesting()
})

function createStubReadClient(): ReadClient {
	const readContract: ReadClient['readContract'] = async () => {
		throw new Error('readContract should not be used in this test')
	}
	const simulateContract: ReadClient['simulateContract'] = async () => {
		throw new Error('simulateContract should not be used in this test')
	}
	return {
		...createPublicClient({
			chain: MAINNET_NETWORK_PROFILE.chain,
			transport: http('http://127.0.0.1:8545'),
		}),
		readContract,
		simulateContract,
	}
}

describe('simulation Uniswap quotes', () => {
	test('rejects the unsupported ETH/USDC pair before attempting a contract read', async () => {
		const profile = createFakeSimulationProfile()
		const resetEnvironment = installActiveEnvironmentForTesting(createFakeBackend({ profile }))
		const client = createStubReadClient()
		let reads = 0
		client.readContract = async () => {
			reads += 1
			throw new Error('Unsupported pairs need no contract read')
		}
		await expect(quoteBestExactInputWithSource(client, ETH_ADDRESS, profile.usdcAddress, 1n)).rejects.toThrow('Simulation pricing supports REP paired with ETH, WETH, or USDC.')
		expect(reads).toBe(0)
		resetEnvironment()
	})

	test('returns simulation REP/ETH and REP/USDC mock quotes', async () => {
		const profile = createFakeSimulationProfile()
		const resetEnvironment = installActiveEnvironmentForTesting(createFakeBackend({ profile }), createSimulationController({ repPerEthPrice: 2n * 10n ** 18n, repPerUsdcPrice: 5n * 10n ** 6n }))
		const client = createStubReadClient()
		client.readContract = async () => 'REP' as never
		await expect(quoteSinglePool(client, ETH_ADDRESS, profile.genesisRepTokenAddress, 3n * 10n ** 18n)).resolves.toBe(6n * 10n ** 18n)
		await expect(quoteSinglePool(client, profile.genesisRepTokenAddress, ETH_ADDRESS, 6n * 10n ** 18n)).resolves.toBe(3n * 10n ** 18n)
		await expect(quoteSinglePool(client, profile.genesisRepTokenAddress, MAINNET_NETWORK_PROFILE.usdcAddress, 2n * 10n ** 18n)).resolves.toBe(10n * 10n ** 6n)
		await expect(quoteSinglePool(client, MAINNET_NETWORK_PROFILE.usdcAddress, profile.genesisRepTokenAddress, 10n * 10n ** 6n)).resolves.toBe(2n * 10n ** 18n)
		resetEnvironment()
	})
})
