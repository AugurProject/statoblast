import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
import { test_statoblast_CapitalRepairAuctionHarness_RepairAuctionLotSizingHarness as harnessArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { deployCapitalTestComponents } from './securityPoolCapitalTestComponents'

describe('Statoblast: repair auction lot sizing', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let root: Address
	let implementation: Address
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		const components = await deployCapitalTestComponents(client)
		if (!components.contractAddress) throw new Error('Missing components')
		const rootReceipt = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ data: encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [components.contractAddress] }) }) })
		if (!rootReceipt.contractAddress) throw new Error('Missing lot-sizing dependencies')
		root = rootReceipt.contractAddress
		const implementationReceipt = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ data: `0x${auctionArtifact.evm.bytecode.object}` }) })
		if (!implementationReceipt.contractAddress) throw new Error('Missing auction implementation')
		implementation = implementationReceipt.contractAddress
		await node.setBaselineSnapshot()
	})
	const unit = 10n ** 18n
	/** The REP grid of the harness ledger, whose security multiplier is 105%. */
	const grid = 21n
	const maximumInventory = 11_000_000n * unit
	const ceilDiv = (amount: bigint, divisor: bigint) => (amount + divisor - 1n) / divisor
	const open = async (shortfall: bigint, minimum = 1n, inventory = maximumInventory, repPerCollateral = 0n) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: root, functionName: 'setMinimum', args: [minimum] }))
		const deadline = (await client.getBlock()).timestamp + 3n * 86_400n
		// The harness clones the shared implementation and initializes it, as the fork coordinator does.
		const create = { abi: harnessArtifact.abi, address: root, functionName: 'createAuction', args: [implementation, deadline, inventory, shortfall, repPerCollateral] } as const
		const { result: auction } = await client.simulateContract(create)
		const transaction = await writeContractAndWait(client, () => client.writeContract(create))
		const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'minimumBidAttoRepPerLot' | 'maximumBidAttoRepPerLot' | 'repGrid') => client.readContract({ abi: auctionArtifact.abi, address: auction, functionName })
		expect(await read('repGrid')).toBe(grid)
		return { lots: await read('targetLots'), lot: await read('lotRawCollateral'), least: await read('minimumBidAttoRepPerLot'), most: await read('maximumBidAttoRepPerLot'), gas: (await client.waitForTransactionReceipt({ hash: transaction })).gasUsed }
	}
	/** What must hold for every auction, whatever its terms. */
	const expectSoundTerms = ({ lots, lot, least, most }: Awaited<ReturnType<typeof open>>, shortfall: bigint, minimum: bigint, inventory: bigint) => {
		expect(lot).toBeGreaterThanOrEqual(minimum)
		expect(lots * lot).toBeGreaterThanOrEqual(shortfall)
		expect((lots - 1n) * lot).toBeLessThan(shortfall)
		expect(least).toBeGreaterThanOrEqual(grid)
		expect(least).toBeLessThanOrEqual(most)
		expect(least % grid).toBe(0n)
		expect(most % grid).toBe(0n)
		expect(lots * most).toBeLessThanOrEqual(inventory)
		// Rounding a lot's share down to the grid withholds less than 1% of the REP unless a single lot sells everything.
		if (lots > 1n) expect((inventory - lots * most) * 100n).toBeLessThan(inventory + 100n * lots)
	}

	test.each([1n, 7n, 999n, 1_000n])('a shortfall of %s raw units sells one lot of the minimum commitment', async shortfall => {
		const result = await open(shortfall, 1_000n)
		expect([result.lots, result.lot]).toEqual([1n, 1_000n])
		expect(result.most).toBe(maximumInventory - (maximumInventory % grid))
		expectSoundTerms(result, shortfall, 1_000n, maximumInventory)
	})
	test('a shortfall just above the minimum commitment sells one lot that raises it exactly', async () => {
		const result = await open(1_999n, 1_000n)
		expect([result.lots, result.lot]).toEqual([1n, 1_999n])
	})
	test.each([
		{ name: 'one grid step', inventory: grid, lots: 1n, most: grid },
		{ name: 'just below two grid steps', inventory: 2n * grid - 1n, lots: 1n, most: grid },
		{ name: '100 grid steps', inventory: 100n * grid, lots: 1n, most: 100n * grid },
		{ name: 'just below 200 grid steps', inventory: 200n * grid - 1n, lots: 1n, most: 199n * grid },
		{ name: '200 grid steps', inventory: 200n * grid, lots: 2n, most: 100n * grid },
		{ name: '1,050 grid steps', inventory: 1_050n * grid, lots: 10n, most: 105n * grid },
	])('$name of REP is sold in $lots lots', async ({ inventory, lots, most }) => {
		const shortfall = 1_000n * unit
		const result = await open(shortfall, unit, inventory)
		expect([result.lots, result.lot, result.most]).toEqual([lots, ceilDiv(shortfall, lots), most])
		expectSoundTerms(result, shortfall, unit, inventory)
	})
	test('an auction cannot open with less REP than one grid step', async () => {
		await expect(open(unit, unit, grid - 1n)).rejects.toThrow('Auction inventory cannot fund one REP grid unit per lot')
	})
	test('the lowest ask is the REP pledged for a lot before the fork, rounded up to the grid', async () => {
		// 100 raw units at 1.5 REP each need 150 REP units, which the grid rounds up to 168.
		expect((await open(1_000n, 100n, maximumInventory, (3n * unit) / 2n)).least).toBe(8n * grid)
		// 147 is on the grid already.
		expect((await open(980n, 98n, maximumInventory, (3n * unit) / 2n)).least).toBe(7n * grid)
		// A fraction of a REP unit rounds down first: 100 units at 1.4799 REP need 147.99.
		expect((await open(1_000n, 100n, maximumInventory, (14_799n * unit) / 10_000n)).least).toBe(7n * grid)
	})
	test('the lowest ask is at least one grid step and at most the highest ask', async () => {
		expect((await open(1_000n, 100n)).least).toBe(grid)
		const scarce = await open(1_000n, 100n, 1_000n * grid, 1_000n * unit)
		expect([scarce.lots, scarce.least, scarce.most]).toEqual([10n, 100n * grid, 100n * grid])
	})
	test('#1339 six-decimal collateral covers 35 USDC in three equal lots of at least 10 USDC', async () => {
		const result = await open(35_000_000n, 10_000_000n)
		expect([result.lots, result.lot]).toEqual([3n, 11_666_667n])
		expectSoundTerms(result, 35_000_000n, 10_000_000n, maximumInventory)
	})
	test('#1339 #2029 tiny lots merge until the REP grid withholds less than one percent of a lot', async () => {
		for (const inventory of [4_321n, 38_002n, 123_456n]) {
			const result = await open(1_000_000n, 1n, inventory)
			expect(result.lots).toBe(inventory / (100n * grid))
			expectSoundTerms(result, 1_000_000n, 1n, inventory)
		}
	})
	test('#1339 selecting lots remains gas bounded at a 128-bit deficit', async () => {
		const shortfall = 2n ** 127n
		const result = await open(shortfall)
		expectSoundTerms(result, shortfall, 1n, maximumInventory)
		expect(result.gas).toBeLessThan(3_000_000n)
	})
	test('#1551 a deficit one attoETH above a round amount still sells about one minimum-size lot per minimum commitment', async () => {
		const shortfall = 1_000n * unit + 1n
		const result = await open(shortfall, unit)
		expect([result.lots, result.lot]).toEqual([1_000n, unit + 1n])
		expectSoundTerms(result, shortfall, unit, maximumInventory)
	})
	test('#1551 the lot count does not depend on how many times two divides the deficit', async () => {
		for (const remainder of [2n, 3n, 7n, 12_345_678_901n, unit / 3n, unit - 1n]) {
			const shortfall = 1_000n * unit + remainder
			const result = await open(shortfall, unit)
			expect([result.lots, result.lot]).toEqual([1_000n, ceilDiv(shortfall, 1_000n)])
			expectSoundTerms(result, shortfall, unit, maximumInventory)
		}
	})
})
