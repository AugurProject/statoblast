import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, type Address } from '@zoltar/core-shared/evm/ethereum'
import { auditFuzzSeeds, seededBelow } from '../auditFuzzBudget'
import { deployContract } from '../../testSupport/deployContract'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { test_statoblast_InvariantMathHarness_InvariantMathHarness as artifact } from '../../types/contractArtifact'

const E = 10n ** 18n
const BPS = 10_000n
const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n)
const min = (a: bigint, b: bigint) => (a < b ? a : b)

describe('Fork collateral split', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		address = await deployContract(client, encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }))
		await node.setBaselineSnapshot()
	})
	const split = async (fork: { cash: bigint; commitment: bigint; multiplier?: bigint }, chosen: readonly bigint[], confirmed: number | undefined) => [
		...(await client.readContract({ abi: artifact.abi, address, functionName: 'forkSplit', args: [fork.cash, fork.commitment, fork.multiplier ?? 2n * BPS, chosen, BigInt(confirmed ?? chosen.length)] })),
	]

	test('without a confirmation a fully committed pool splits by commitment and carries passive owners up to 60% of the pledge', async () => {
		expect(await split({ cash: 300n * E, commitment: 400n * E }, [200n * E, 200n * E], undefined)).toEqual([150n * E, 150n * E])
		// A chooser always keeps its own share. Beyond it, 100 commitment pledges REP worth 200 and carries at most 120 of the 300.
		expect(await split({ cash: 300n * E, commitment: 200n * E }, [100n * E, 0n], undefined)).toEqual([150n * E, 0n])
		expect(await split({ cash: 300n * E, commitment: 400n * E }, [100n * E, 0n], undefined)).toEqual([120n * E, 0n])
	})

	test('a small dissent cannot take the excess collateral of a child that holds more than its commitment', async () => {
		const child = { cash: 300n * E, commitment: 150n * E }
		// Owners who all agree keep everything.
		expect(await split(child, [150n * E, 0n], undefined)).toEqual([300n * E, 0n])
		// Each 1 of false commitment owns 2 of cash, but carries 1.2 while contested.
		expect((await split(child, [135n * E, 15n * E], undefined))[1]).toBe(18n * E)
		expect(await split(child, [75n * E, 75n * E], undefined)).toEqual([90n * E, 90n * E])
	})

	test('a confirmed branch reaches collateral up to the multiplier times its commitment', async () => {
		const pool = { cash: 300n * E, commitment: 400n * E }
		expect(await split(pool, [200n * E, 200n * E], 0)).toEqual([300n * E, 0n])
		expect(await split(pool, [100n * E, 100n * E], 0)).toEqual([200n * E, 0n])
		// A false confirmation moves no more than the pledge behind it.
		expect((await split(pool, [380n * E, 20n * E], 1))[1]).toBe(40n * E)
	})

	for (const { honest, keeps } of [
		{ honest: 19n, keeps: true },
		{ honest: 20n, keeps: false },
		{ honest: 21n, keeps: false },
	])
		test(`confirmed commitment of ${honest}% ${keeps ? 'leaves the others little' : 'cancels the others'}`, async () => {
			const dissent = 100n - honest
			const [, carried] = await split({ cash: 100n * E, commitment: 100n * E }, [honest * E, dissent * E], 0)
			if (carried === undefined) throw new Error('Branch share missing')
			expect(carried > 0n).toBe(keeps)
			expect(carried).toBeLessThanOrEqual(5n * E)
		})

	test('a confirmation nobody chose leaves the other branches with their unconfirmed share', async () => {
		const pool = { cash: 300n * E, commitment: 400n * E }
		expect(await split(pool, [0n, 200n * E, 100n * E], 0)).toEqual([0n, ...(await split(pool, [200n * E, 100n * E], undefined))])
	})

	for (const seed of auditFuzzSeeds([1, 2, 3]))
		test(`shares never exceed the collateral, the pledge or the unconfirmed share (seed ${seed})`, async () => {
			const below = seededBelow(seed)
			const amount = () => (below(4n) === 0n ? below(20n) : below(10n ** (1n + below(24n))))
			for (let i = 0; i < 150; i++) {
				const chosen = Array.from({ length: Number(1n + below(5n)) }, amount)
				const commitment = sum(chosen) + amount() + 1n
				const cash = amount()
				const multiplier = 10_001n + below(100_000n)
				const fork = { cash, commitment, multiplier }
				const open = await split(fork, chosen, undefined)
				expect(sum(open)).toBeLessThanOrEqual(cash)
				for (const [confirmed, own] of chosen.entries()) {
					const carried = await split(fork, chosen, confirmed)
					const label = { seed, i, fork, chosen, confirmed, carried, open }
					if (sum(carried) > cash) throw new Error(`Collateral exceeded: ${Bun.inspect(label)}`)
					for (const [index, value] of carried.entries()) {
						const before = open[index] ?? 0n
						if (index === confirmed ? value < before : value > before) throw new Error(`Confirmation moved collateral the wrong way: ${Bun.inspect(label)}`)
					}
					const others = sum(chosen) - own
					if (own !== 0n && others <= 4n * own && sum(carried) !== carried[confirmed]) throw new Error(`Cancelled commitment carries collateral: ${Bun.inspect(label)}`)
					// Beyond its share without a confirmation, the confirmed branch takes at most its pledge.
					const reach = (own * multiplier) / BPS
					if ((carried[confirmed] ?? 0n) > min(cash, reach > (open[confirmed] ?? 0n) ? reach : (open[confirmed] ?? 0n))) throw new Error(`Reach exceeded: ${Bun.inspect(label)}`)
				}
			}
		})
})
