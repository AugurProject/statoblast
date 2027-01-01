import { beforeEach, describe, test, expect } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
import { deployContract } from '../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { createWriteClient, type WriteClient, writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { ReputationToken_ReputationToken } from '../types/contractArtifact'

const abi = ReputationToken_ReputationToken.abi

describe('child REP token', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	const owner = addressString(TEST_ADDRESSES[1])
	const other = addressString(TEST_ADDRESSES[2])
	// The deployer stands in for Zoltar, the only account that may initialize, mint and burn.
	let zoltar: WriteClient
	let token: Address

	beforeEach(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		zoltar = createWriteClient(ethereum, TEST_ADDRESSES[0])
		token = await deployContract(zoltar, encodeDeployData({ abi, bytecode: `0x${ReputationToken_ReputationToken.evm.bytecode.object}`, args: [zoltar.account.address] }))
	})

	const initialize = async (theoreticalSupply: bigint) => await writeContractAndWait(zoltar, () => zoltar.writeContract({ abi, address: token, functionName: 'initialize', args: [1n, theoreticalSupply, 1n] }))
	const mint = async (account: Address, amount: bigint) => await writeContractAndWait(zoltar, () => zoltar.writeContract({ abi, address: token, functionName: 'mint', args: [account, amount] }))

	test('a spender uses up an exact allowance and keeps an unlimited one', async () => {
		await initialize(1_000n)
		await mint(owner, 1_000n)
		const holder = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1])
		const spender = zoltar
		const approve = async (value: bigint) => await writeContractAndWait(holder, () => holder.writeContract({ abi, address: token, functionName: 'approve', args: [spender.account.address, value] }))
		const pull = async (value: bigint) => await writeContractAndWait(spender, () => spender.writeContract({ abi, address: token, functionName: 'transferFrom', args: [owner, other, value] }))
		const allowance = async () => await spender.readContract({ abi, address: token, functionName: 'allowance', args: [owner, spender.account.address] })

		await approve(25n)
		await expect(pull(26n)).rejects.toThrow()
		await pull(25n)
		expect(await allowance()).toBe(0n)
		await expect(pull(1n)).rejects.toThrow()

		await approve(MAX_UINT256)
		await pull(7n)
		expect(await allowance()).toBe(MAX_UINT256)
		expect(await spender.readContract({ abi, address: token, functionName: 'balanceOf', args: [other] })).toBe(32n)
	})

	test('burns and transfers preserve unused child mint capacity', async () => {
		const minted = 1000n
		const surplus = 300n
		const target = { abi, address: token }
		const headroom = async () => (await zoltar.readContract({ ...target, functionName: 'getTotalTheoreticalSupply' })) - (await zoltar.readContract({ ...target, functionName: 'totalSupply' }))
		await initialize(minted + surplus)
		await mint(zoltar.account.address, minted)
		expect(await headroom()).toBe(surplus)
		await writeContractAndWait(zoltar, () => zoltar.writeContract({ ...target, functionName: 'transfer', args: [other, 37n] }))
		await writeContractAndWait(zoltar, () => zoltar.writeContract({ ...target, functionName: 'burn', args: [other, 37n] }))
		expect(await headroom()).toBe(surplus)
		await mint(owner, surplus)
		expect(await headroom()).toBe(0n)
	})
})
