import { encodeDeployData, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { beforeEach, describe, test } from 'bun:test'
import { deployContract } from '../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import assert from '../testSupport/simulator/utils/assert'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { getSharedPoolPriceFeedImplementationByteCode } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { statoblast_factories_SecurityPoolFactory_SecurityPoolFactory } from '../types/contractArtifact'

describe('security pool factory guards', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let client: WriteClient

	beforeEach(async () => {
		client = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		await setupTestAccounts(getAnvilWindowEthereum())
	})

	test('constructor, range, and child authorization guards expose exact reasons', async () => {
		const factoryArtifact = statoblast_factories_SecurityPoolFactory_SecurityPoolFactory
		// The module implementations may be deployed after the factory, so the constructor does not check them.
		const securityPoolModules = Array.from({ length: 9 }, () => zeroAddress)
		await assert.rejects(
			client.sendTransaction({
				data: encodeDeployData({
					abi: factoryArtifact.abi,
					bytecode: `0x${factoryArtifact.evm.bytecode.object}`,
					args: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress, securityPoolModules],
				}),
			}),
			/Shared price feed implementation invalid/,
		)
		// The implementation's oracle is the zero address, matching the zero oracle passed to the factory below.
		const sharedPriceFeedImplementation = await deployContract(client, getSharedPoolPriceFeedImplementationByteCode(zeroAddress, zeroAddress))
		await assert.rejects(
			client.sendTransaction({
				data: encodeDeployData({
					abi: factoryArtifact.abi,
					bytecode: `0x${factoryArtifact.evm.bytecode.object}`,
					args: [zeroAddress, zeroAddress, zeroAddress, client.account.address, zeroAddress, zeroAddress, sharedPriceFeedImplementation, securityPoolModules],
				}),
			}),
			/Shared price feed implementation invalid/,
		)
		const factoryAddress = await deployContract(
			client,
			encodeDeployData({
				abi: factoryArtifact.abi,
				bytecode: `0x${factoryArtifact.evm.bytecode.object}`,
				args: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress, sharedPriceFeedImplementation, securityPoolModules],
			}),
		)
		await assert.rejects(
			client.readContract({
				abi: factoryArtifact.abi,
				address: factoryAddress,
				functionName: 'questionLedgerDeploymentsRange',
				args: [1n, 0n],
			}),
			/Pool range start out of bounds/,
		)
		await assert.rejects(
			client.readContract({
				abi: factoryArtifact.abi,
				address: factoryAddress,
				functionName: 'questionLedgerDeploymentsRange',
				args: [0n, 1n],
			}),
			/Pool range count too large/,
		)
		assert.strictEqual(await client.readContract({ abi: factoryArtifact.abi, address: factoryAddress, functionName: 'securityPoolCount' }), 0n)
		await assert.rejects(client.readContract({ abi: factoryArtifact.abi, address: factoryAddress, functionName: 'securityPoolsRange', args: [1n, 0n] }), /Security pool range start out of bounds/)
		await assert.rejects(client.readContract({ abi: factoryArtifact.abi, address: factoryAddress, functionName: 'securityPoolsRange', args: [0n, 1n] }), /Security pool range count too large/)
		await assert.rejects(
			client.writeContract({
				abi: factoryArtifact.abi,
				address: factoryAddress,
				functionName: 'deployChildQuestionLedger',
				args: [zeroAddress, 0n],
			}),
			/Only question forker/,
		)
	})
})
