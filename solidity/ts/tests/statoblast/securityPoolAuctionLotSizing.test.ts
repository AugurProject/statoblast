import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { encodeDeployData, toHex, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	test_statoblast_CapitalRepairAuctionHarness_RepairAuctionLotSizingHarness as harnessArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
} from '../../types/contractArtifact'
import { getContractOutput, loadContractsJson, normalizeStorageLayout } from '../contractArtifactHelpers'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { deployCapitalTestComponents } from './securityPoolCapitalTestComponents'

describe('Statoblast: full-deficit auction lot sizing', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let root: Address
	let index: Address
	let implementation: Address
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		const components = await deployCapitalTestComponents(client)
		if (!components.contractAddress) throw new Error('Missing components')
		const rootReceipt = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ data: encodeDeployData({ abi: harnessArtifact.abi, bytecode: `0x${harnessArtifact.evm.bytecode.object}`, args: [components.contractAddress] }) }) })
		if (!rootReceipt.contractAddress) throw new Error('Missing lot-sizing dependencies')
		root = rootReceipt.contractAddress
		const ledger = await client.readContract({ abi: harnessArtifact.abi, address: root, functionName: 'ledger' })
		index = await client.readContract({ abi: capitalArtifact.abi, address: ledger, functionName: 'commitmentIndex' })
		const implementationReceipt = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ data: `0x${auctionArtifact.evm.bytecode.object}` }) })
		if (!implementationReceipt.contractAddress) throw new Error('Missing auction implementation')
		implementation = implementationReceipt.contractAddress
		await node.setBaselineSnapshot()
	})
	const unit = 10n ** 18n
	const setPrice = async (price: bigint) => {
		const layout = normalizeStorageLayout(getContractOutput(loadContractsJson(join(import.meta.dir, '..')), 'contracts/test/statoblast/CapitalRepairAuctionHarness.sol', 'RepairAuctionLotSizingHarness'))
		const field = layout.find(entry => entry.label === 'conservativePrice')
		if (field === undefined || field.offset !== 0) throw new Error('Missing whole-word price slot')
		await node.getAnvilWindowEthereum().request({ method: 'anvil_setStorageAt', params: [root, toHex(BigInt(field.slot), { size: 32 }), toHex(price, { size: 32 })] })
	}
	const open = async (shortfall: bigint, minimum = 1n, inventory = 11_000_000n * 10n ** 18n, price = unit) => {
		await setPrice(price)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: root, functionName: 'setMinimum', args: [minimum] }))
		const deadline = (await client.getBlock()).timestamp + 3n * 86_400n
		// The harness clones the shared implementation and initializes it, as the fork coordinator does.
		const create = { abi: harnessArtifact.abi, address: root, functionName: 'createAuction', args: [implementation, deadline, inventory, shortfall] } as const
		const { result: auction } = await client.simulateContract(create)
		await writeContractAndWait(client, () => client.writeContract(create))
		const target = { abi: auctionArtifact.abi, address: auction }
		const transaction = await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'open' }))
		const lots = await client.readContract({ ...target, functionName: 'targetLots' })
		const lot = await client.readContract({ ...target, functionName: 'lotRawCollateral' })
		const rounded = await client.readContract({ ...target, functionName: 'minimumCollateralAttoRepPerLot' })
		const required = await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'requiredRep', args: [lot, price, 10_500n, 10_000n] })
		return { lots, lot, rounded, required, withinOnePercent: rounded * unit * 10_000n * 100n < lot * price * 10_500n * 101n, gas: (await client.waitForTransactionReceipt({ hash: transaction })).gasUsed }
	}
	const expectCoveringLots = (result: { lots: bigint; lot: bigint }, shortfall: bigint) => {
		expect(result.lots * result.lot).toBeGreaterThanOrEqual(shortfall)
		expect((result.lots - 1n) * result.lot).toBeLessThan(shortfall)
		expect(result.lots * result.lot - shortfall).toBeLessThan(result.lots)
	}
	test.each([
		{ shortfall: 60n, minimum: 15n, inventory: 21n },
		{ shortfall: 58n, minimum: 5n, inventory: 42n },
		{ shortfall: 61n, minimum: 20n, inventory: 21n },
	])('rejects unaffordable default lots without searching smaller lots ($shortfall, $minimum, $inventory)', async ({ shortfall, minimum, inventory }) => {
		// A 20-attoETH lot covers the configured minimum and needs exactly one
		// REP grid of collateral. Its affordability must not change lot sizing.
		const smallerRequired = await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'requiredRep', args: [20n, unit, 10_500n, 10_000n] })
		expect(20n).toBeGreaterThanOrEqual(minimum)
		expect(smallerRequired).toBe(21n)
		expect(smallerRequired).toBeLessThanOrEqual(inventory)
		await expect(open(shortfall, minimum, inventory)).rejects.toThrow('Collateral repair auction inventory cannot back one lot')
	})
	test('opens when inventory exactly backs the default lot after rounding', async () => {
		const result = await open(60n, 15n, 63n)
		expect([result.lots, result.lot, result.rounded]).toEqual([1n, 60n, 63n])
	})
	test('rejects inventory that cannot fund a lot satisfying the minimum and rounding policy', async () => {
		await expect(open(61n, 21n, 42n)).rejects.toThrow('Collateral repair auction inventory cannot back one lot')
	})
	test('#1339 enlarges tiny lots until grid rounding adds less than one percent', async () => {
		const result = await open(1_000_000n)
		expect(result.lots).toBeGreaterThan(1n)
		expectCoveringLots(result, 1_000_000n)
		expect((result.rounded - result.required) * 100n).toBeLessThan(result.required)
		expect(result.withinOnePercent).toBe(true)
	})
	test('#2029 rounding up to whole REP units counts toward the one percent limit', async () => {
		// At 0.001 REP per token a 19,001-unit lot needs 19.95105 REP units. Rounding
		// to 21 units meets the grid exactly, but already adds more than 5%.
		const pair = await open(38_002n, 19_001n, undefined, unit / 1_000n)
		expect([pair.lots, pair.lot]).toEqual([1n, 38_002n])
		for (const shortfall of [1_000_000n, 19_001n * 64n, 123_456_789n]) {
			const result = await open(shortfall, 1n, undefined, unit / 1_000n)
			expectCoveringLots(result, shortfall)
			expect(result.lots === 1n || result.withinOnePercent).toBe(true)
		}
		expect((await open(123_456_789n, 1n, undefined, unit / 1_000n)).lots).toBeGreaterThan(1n)
	})
	test('#1339 one full-deficit lot remains possible when indivisible REP exceeds the rounding target', async () => {
		const result = await open(1n)
		expect(result.lots).toBe(1n)
		expect(result.lot).toBe(1n)
		expect((result.rounded - result.required) * 100n).toBeGreaterThan(result.required)
	})
	test('#1339 six-decimal collateral covers 35 USDC in three equal lots of at least 10 USDC', async () => {
		const result = await open(35_000_000n, 10_000_000n)
		expect([result.lots, result.lot]).toEqual([3n, 11_666_667n])
		expectCoveringLots(result, 35_000_000n)
	})
	test('#1339 selecting lots remains gas bounded at a 128-bit deficit', async () => {
		const shortfall = 2n ** 127n
		const result = await open(shortfall)
		expect(result.lots * result.lot).toBe(shortfall)
		expect(result.gas).toBeLessThan(3_000_000n)
	})
	test('#1551 a deficit one attoETH above a round amount still sells about one minimum-size lot per minimum commitment', async () => {
		const shortfall = 1_000n * unit + 1n
		const result = await open(shortfall, unit)
		expect([result.lots, result.lot]).toEqual([1_000n, unit + 1n])
		expectCoveringLots(result, shortfall)
	})
	test('#1551 the lot count does not depend on how many times two divides the deficit', async () => {
		for (const remainder of [2n, 3n, 7n, 12_345_678_901n, unit / 3n, unit - 1n]) {
			const shortfall = 1_000n * unit + remainder
			const result = await open(shortfall, unit)
			expect(result.lots).toBe(1_000n)
			expect(result.lot).toBe((shortfall + 999n) / 1_000n)
			expectCoveringLots(result, shortfall)
		}
	})
})
