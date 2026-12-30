import { encodeAbiParameters, encodeDeployData, encodeFunctionData, getAddress, keccak256, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { beforeEach, describe, test } from 'bun:test'
import { deployContract } from '../testSupport/deployContract'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import assert from '../testSupport/simulator/utils/assert'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { ensureDefined } from '../testSupport/simulator/utils/testUtils'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { ReputationToken_ReputationToken, trading_test_TradingProtocolMocks_TradingMockWeth } from '../types/contractArtifact'

const abi = trading_test_TradingProtocolMocks_TradingMockWeth.abi
const ZERO_ADDRESS = getAddress('0x0000000000000000000000000000000000000000')
// ERC20 storage layout: slot 0 `_balances`, slot 1 `_allowances`.
const ALLOWANCES_SLOT = 1n

const allowanceSlot = (owner: Address, spender: Address) => {
	const ownerSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, ALLOWANCES_SLOT]))
	return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [spender, ownerSlot]))
}

describe('ERC20 guards', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient
	let spender: WriteClient

	const transact = async (to: Address, data: Hex) => await writeContractAndWait(client, () => client.sendTransaction({ to, data }))

	beforeEach(async () => {
		mockWindow = getAnvilWindowEthereum()
		await setupTestAccounts(mockWindow)
		client = createWriteClient(mockWindow, ensureDefined(TEST_ADDRESSES[0], 'missing test account 0'))
		spender = createWriteClient(mockWindow, ensureDefined(TEST_ADDRESSES[1], 'missing test account 1'))
	})

	test('transferFrom rejects the zero address as sender even when an infinite allowance bypasses the approval guard', async () => {
		const token = await deployContract(client, encodeDeployData({ abi, bytecode: `0x${trading_test_TradingProtocolMocks_TradingMockWeth.evm.bytecode.object}` }))
		const transferFromZero = async () => await writeContractAndWait(spender, () => spender.writeContract({ abi, address: token, functionName: 'transferFrom', args: [ZERO_ADDRESS, client.account.address, 0n] }))

		await assert.rejects(transferFromZero(), /ERC20 approval owner must not be the zero address/)

		// No public path can grant an allowance owned by the zero address, so inject one to reach the defensive _transfer guard.
		await mockWindow.addStateOverrides({ [token]: { stateDiff: { [allowanceSlot(ZERO_ADDRESS, spender.account.address)]: MAX_UINT256 } } })
		assert.strictEqual(await client.readContract({ abi, address: token, functionName: 'allowance', args: [ZERO_ADDRESS, spender.account.address] }), MAX_UINT256, 'the injected zero-address allowance must be visible')

		await assert.rejects(transferFromZero(), /ERC20 transfer sender must not be the zero address/)
		assert.strictEqual(await client.readContract({ abi, address: token, functionName: 'balanceOf', args: [client.account.address] }), 0n, 'a rejected transfer must not credit the receiver')
	})

	test('reachable ERC20 guards expose their specific revert reasons', async () => {
		const reputationTokenAddress = await deployContract(client, encodeDeployData({ abi: ReputationToken_ReputationToken.abi, bytecode: `0x${ReputationToken_ReputationToken.evm.bytecode.object}`, args: [client.account.address] }))
		await transact(
			reputationTokenAddress,
			encodeFunctionData({
				abi: ReputationToken_ReputationToken.abi,
				functionName: 'initialize',
				args: [1n, 100n, 1n],
			}),
		)
		await transact(
			reputationTokenAddress,
			encodeFunctionData({
				abi: ReputationToken_ReputationToken.abi,
				functionName: 'mint',
				args: [client.account.address, 10n],
			}),
		)

		const clientCalls = [
			{
				data: encodeFunctionData({
					abi: ReputationToken_ReputationToken.abi,
					functionName: 'transfer',
					args: [ZERO_ADDRESS, 1n],
				}),
				expected: /ERC20 transfer receiver must not be the zero address/,
			},
			{
				data: encodeFunctionData({
					abi: ReputationToken_ReputationToken.abi,
					functionName: 'mint',
					args: [ZERO_ADDRESS, 1n],
				}),
				expected: /ERC20 mint receiver must not be the zero address/,
			},
			{
				data: encodeFunctionData({
					abi: ReputationToken_ReputationToken.abi,
					functionName: 'burn',
					args: [ZERO_ADDRESS, 0n],
				}),
				expected: /ERC20 burn account must not be the zero address/,
			},
			{
				data: encodeFunctionData({
					abi: ReputationToken_ReputationToken.abi,
					functionName: 'approve',
					args: [ZERO_ADDRESS, 1n],
				}),
				expected: /ERC20 approval spender must not be the zero address/,
			},
		]
		for (const { data, expected } of clientCalls) {
			await assert.rejects(transact(reputationTokenAddress, data), expected)
		}

		await assert.rejects(
			writeContractAndWait(spender, () =>
				spender.writeContract({
					abi: ReputationToken_ReputationToken.abi,
					address: reputationTokenAddress,
					functionName: 'transfer',
					args: [client.account.address, 1n],
				}),
			),
			/ERC20 transfer amount exceeds sender balance/,
		)
		await assert.rejects(
			writeContractAndWait(spender, () =>
				spender.writeContract({
					abi: ReputationToken_ReputationToken.abi,
					address: reputationTokenAddress,
					functionName: 'transferFrom',
					args: [client.account.address, spender.account.address, 1n],
				}),
			),
			/ERC20 transfer amount exceeds spender allowance/,
		)
		await assert.rejects(
			writeContractAndWait(spender, () =>
				spender.writeContract({
					abi: ReputationToken_ReputationToken.abi,
					address: reputationTokenAddress,
					functionName: 'transferFrom',
					args: [ZERO_ADDRESS, client.account.address, 0n],
				}),
			),
			/ERC20 approval owner must not be the zero address/,
		)
		assert.strictEqual(
			await client.readContract({
				abi: ReputationToken_ReputationToken.abi,
				address: reputationTokenAddress,
				functionName: 'totalSupply',
				args: [],
			}),
			10n,
			'rejected zero-owner allowance update must not change supply',
		)
	})
})
