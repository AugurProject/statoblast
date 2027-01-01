import { encodeDeployData } from '@zoltar/core-shared/evm/ethereum'
import { beforeEach, describe, test } from 'bun:test'
import { deployContract } from '../testSupport/deployContract'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import assert from '../testSupport/simulator/utils/assert'
import { createWriteClient, type WriteClient, writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { ReputationToken_ReputationToken, test_statoblast_FalseReturningERC20_FalseReturningERC20, test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness } from '../types/contractArtifact'

describe('Safe ERC20 Operations', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	const deployFalseReturningToken = async () =>
		await deployContract(
			client,
			encodeDeployData({
				abi: test_statoblast_FalseReturningERC20_FalseReturningERC20.abi,
				bytecode: `0x${test_statoblast_FalseReturningERC20_FalseReturningERC20.evm.bytecode.object}`,
			}),
		)

	const deployReputationToken = async () =>
		await deployContract(
			client,
			encodeDeployData({
				abi: ReputationToken_ReputationToken.abi,
				bytecode: `0x${ReputationToken_ReputationToken.evm.bytecode.object}`,
				args: [client.account.address],
			}),
		)

	const deployHarness = async () =>
		await deployContract(
			client,
			encodeDeployData({
				abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi,
				bytecode: `0x${test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.evm.bytecode.object}`,
			}),
		)

	beforeEach(async () => {
		mockWindow = getAnvilWindowEthereum()
		client = createWriteClient(mockWindow, TEST_ADDRESSES[0])
		await setupTestAccounts(mockWindow)
	})

	test('safe helper wrappers reject false-returning ERC20 calls', async () => {
		const falseToken = await deployFalseReturningToken()
		const harness = await deployHarness()
		const receiver = client.account.address
		if (receiver === null) throw new Error('receiver address missing')

		await assert.rejects(
			writeContractAndWait(client, () =>
				client.writeContract({
					abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi,
					address: harness,
					functionName: 'safeApproveToken',
					args: [falseToken, receiver, 1n],
				}),
			),
			/SafeERC20Ops token returned false from ERC20 call/,
		)
		await assert.rejects(
			writeContractAndWait(client, () =>
				client.writeContract({
					abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi,
					address: harness,
					functionName: 'safeTransferToken',
					args: [falseToken, receiver, 1n],
				}),
			),
			/SafeERC20Ops token returned false from ERC20 call/,
		)
		await assert.rejects(
			writeContractAndWait(client, () =>
				client.writeContract({
					abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi,
					address: harness,
					functionName: 'safeTransferFromToken',
					args: [falseToken, receiver, receiver, 1n],
				}),
			),
			/SafeERC20Ops token returned false from ERC20 call/,
		)
	})

	test('safe helper wrappers replace an underlying token revert with the canonical call failure', async () => {
		const harness = await deployHarness()
		const reputationToken = await deployReputationToken()

		await assert.rejects(
			writeContractAndWait(client, () =>
				client.writeContract({
					abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi,
					address: harness,
					functionName: 'safeTransferToken',
					args: [reputationToken, client.account.address, 1n],
				}),
			),
			/SafeERC20Ops token call reverted/,
		)
	})

	test('safe helper wrappers approve and move tokens held by, or approved to, the calling contract', async () => {
		const harness = { abi: test_statoblast_SafeERC20OpsHarness_SafeERC20OpsHarness.abi, address: await deployHarness() }
		const token = { abi: ReputationToken_ReputationToken.abi, address: await deployReputationToken() }
		const owner = client.account.address
		const receiver = createWriteClient(mockWindow, TEST_ADDRESSES[1]).account.address
		await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'initialize', args: [1n, 100n, 1n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'mint', args: [harness.address, 20n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'mint', args: [owner, 30n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...harness, functionName: 'safeApproveToken', args: [token.address, receiver, 7n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...harness, functionName: 'safeTransferToken', args: [token.address, receiver, 5n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...token, functionName: 'approve', args: [harness.address, 9n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...harness, functionName: 'safeTransferFromToken', args: [token.address, owner, receiver, 9n] }))

		const balance = (holder: `0x${string}`) => client.readContract({ ...token, functionName: 'balanceOf', args: [holder] })
		assert.strictEqual(await client.readContract({ ...token, functionName: 'allowance', args: [harness.address, receiver] }), 7n, 'the calling contract owns the allowance')
		assert.strictEqual(await balance(receiver), 14n, 'both transfers reach the receiver')
		assert.strictEqual(await balance(harness.address), 15n)
		assert.strictEqual(await balance(owner), 21n)
	})
})
