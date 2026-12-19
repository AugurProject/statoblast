import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
import { deployContract } from '../../testSupport/deployContract'
import { test_statoblast_SecurityPoolPriceHistoryHarness_SecurityPoolPriceHistoryHarness as artifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

describe('Statoblast: accepted price history', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const record = (prices: readonly bigint[]) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'record', args: [prices] }))
	const search = async (threshold: bigint) => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'search', args: [threshold] }))]
	const recoveries = async (threshold: bigint) => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'recoveries', args: [threshold] }))]
	/** Scan the prices directly. Epoch `n` is the price at index `n - 1`. */
	const scan = (prices: readonly bigint[], threshold: bigint) => Array.from({ length: prices.length + 1 }, (_, afterEpoch) => BigInt(prices.findIndex((price, index) => index >= afterEpoch && price > threshold) + 1))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		address = await deployContract(client, encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }))
		await setBaselineSnapshot()
	})

	test('an empty history has no match', async () => {
		expect(await search(0n)).toEqual([0n])
		expect(await recoveries(0n)).toEqual([0n])
	})

	test('recovery requires conservative coverage and resets the clock before the next breach', async () => {
		for (const [liquidation, conservative] of [
			[6n, 7n],
			[4n, 6n],
			[4n, 5n],
			[6n, 7n],
			[5n, 6n],
		] as const) {
			await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'recordPair', args: [liquidation, conservative] }))
		}
		expect(await recoveries(5n)).toEqual([0n, 0n, 0n, 3n, 3n, 3n])
		expect(await search(5n)).toEqual([1n, 4n, 4n, 4n, 0n, 0n])
	})

	test('every start and threshold agrees with a linear scan as the history grows', async () => {
		const thresholds = [0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n]
		const prices: bigint[] = []
		let seed = 7n
		// Batch sizes end the history on, before and after power-of-two boundaries.
		for (const count of [1, 1, 1, 1, 3, 1, 1, 6, 1, 1, 14, 2, 31]) {
			const batch = Array.from({ length: count }, () => {
				seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
				return (seed >> 40n) % 8n
			})
			prices.push(...batch)
			await record(batch)
			for (const threshold of thresholds) expect(await search(threshold)).toEqual(scan(prices, threshold))
		}
		for (const threshold of thresholds) {
			let last = 0n
			const expected = [0n]
			for (const [index, price] of prices.entries()) {
				if (price <= threshold) last = BigInt(index + 1)
				expected.push(last)
			}
			expect(await recoveries(threshold)).toEqual(expected)
		}
	})

	test('a price equal to the threshold does not match, up to the largest price', async () => {
		const maximum = 2n ** 256n - 1n
		await record([5n, maximum, 5n])
		expect(await search(4n)).toEqual([1n, 2n, 3n, 0n])
		expect(await search(5n)).toEqual([2n, 2n, 0n, 0n])
		expect(await search(maximum)).toEqual([0n, 0n, 0n, 0n])
		expect(await recoveries(4n)).toEqual([0n, 0n, 0n, 0n])
		expect(await recoveries(5n)).toEqual([0n, 1n, 1n, 3n])
		expect(await recoveries(maximum)).toEqual([0n, 1n, 2n, 3n])
	})
})
