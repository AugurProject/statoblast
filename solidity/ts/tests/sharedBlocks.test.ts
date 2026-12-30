import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeFunctionData, getAddress } from '@zoltar/core-shared/evm/ethereum'
import { isSolidityBytecodeCoverageEnabled } from '../testSupport/coverage/coverageConfig'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { createWriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES, WETH_ADDRESS } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { sendInSharedBlocks } from '../testSupport/simulator/utils/sharedBlocks'
import { getERC20Balance, setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { statoblast_WETH9_WETH9 as wethArtifact } from '../types/contractArtifact'

describe('sendInSharedBlocks', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	const owner = () => createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[0])
	const recipient = addressString(TEST_ADDRESSES[1])
	const weth = getAddress(WETH_ADDRESS)
	const transfer = (amount: bigint) => ({ from: owner().account.address, to: weth, data: encodeFunctionData({ abi: wethArtifact.abi, functionName: 'transfer', args: [recipient, amount] }) })
	const blockNumber = () => owner().getBlockNumber()

	beforeAll(async () => {
		await setupTestAccounts(getAnvilWindowEthereum())
		await wrapWeth(owner(), 1_000n)
		await setBaselineSnapshot()
	})

	test('applies every transaction in few blocks, one second apart', async () => {
		const ethereum = getAnvilWindowEthereum()
		const firstBlock = await blockNumber()
		const startedAt = (await owner().getBlock()).timestamp
		const balance = await getERC20Balance(owner(), weth, recipient)
		const gasUsed = await sendInSharedBlocks(
			ethereum,
			Array.from({ length: 70 }, () => transfer(1n)),
		)
		const finishedAt = (await owner().getBlock()).timestamp
		expect(await getERC20Balance(owner(), weth, recipient)).toBe(balance + 70n)
		// Coverage runs trace each transaction in its own block.
		const blocks = isSolidityBytecodeCoverageEnabled() ? 70n : 2n
		expect((await blockNumber()) - firstBlock).toBe(blocks)
		expect(finishedAt - startedAt).toBe(blocks)
		expect(await ethereum.getTime()).toBe(finishedAt)
		expect(gasUsed).toBeGreaterThan(70n * 21_000n)
	})

	test('reports a revert and leaves the node mining one block per transaction', async () => {
		const ethereum = getAnvilWindowEthereum()
		const limit = async () => JSON.stringify(await ethereum.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })).match(/"gasLimit":"(0x[0-9a-f]+)"/)?.[1]
		const originalLimit = await limit()
		await expect(sendInSharedBlocks(ethereum, [transfer(1n), transfer(5_000n)])).rejects.toThrow('revert')
		const failedAt = await blockNumber()
		await wrapWeth(owner(), 1n)
		expect(await blockNumber()).toBe(failedAt + 1n)
		expect(await limit()).toBe(originalLimit)
		expect(await ethereum.request({ method: 'txpool_status', params: [] })).toEqual({ pending: '0x0', queued: '0x0' })
	})
})
