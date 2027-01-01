import { beforeAll, describe, expect, test } from 'bun:test'
import { parseAbi, type Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../../types/contractArtifact'
import { deployClaimLedger } from '../../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { createCollateralStateWithFees, createChildCollateralStateWithSourceFees } from './claimLedgerFees'

const scale = 1_000_000_000n

describe('Statoblast: settlement cash per claim unit', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const target = () => ({ abi: artifact.abi, address })
	const mint = (question: bigint, cash: bigint) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [1n, question, cash, 1] }))
	const redeem = (question: bigint, shares: bigint) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'redeem', args: [1n, question, shares, 1] }))
	const totals = () => client.readContract({ ...target(), functionName: 'totals', args: [1n] })
	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		address = await deployClaimLedger(client, client.account.address, 1n, 1)
		await createCollateralStateWithFees(client, address, 0)
		for (let question = 1n; question <= 20n; question++) {
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [1n, question, 10n, 0] }))
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, question, 9n * scale, 1, 0] }))
		}
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [1n, 1] }))
		for (let question = 1n; question <= 20n; question++) {
			for (let share = 0; share < 9; share++) await redeem(question, 1n)
		}
		// #1827: each dropped tenth of a raw unit joins the fee carry, so the index stays at one.
		expect((await totals()).slice(0, 3)).toEqual([2n, 2n, 198n])
		expect((await client.readContract({ ...target(), functionName: 'collateralStates', args: [1n] })).units).toBe(2n * scale)
		await node.setBaselineSnapshot()
	})
	test('new cash cannot capture old holders accumulated redemption dust', async () => {
		await mint(100n, 20n)
		const request = { ...target(), functionName: 'redeem' as const, args: [1n, 100n, 20n, 1] as const }
		const returned = (await client.simulateContract(request)).result.rawCash
		expect(returned).toBe(20n)
		await writeContractAndWait(client, () => client.writeContract(request))
		expect((await totals()).rawCash).toBe(2n)
		for (let question = 1n; question <= 20n; question++) await redeem(question, 1n)
		const [cash, units, fees] = await totals()
		expect([cash, units]).toEqual([0n, 0n])
		// The 19 partial redemptions before the last drop 1.9 raw units: one becomes fee escrow and the final burn takes the rest.
		expect(fees).toBe(199n)
	})
	test('a fresh low-decimal purchase pays its cash APR', async () => {
		const cash = 1_000_000_000_000n
		await mint(100n, cash)
		const [weighted] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 100n] })
		const duration = 30n * 86_400n
		const denominator = 10_000n * 365n * 86_400n
		const unitRate = (weighted.principalUnits * 1_000n) / denominator
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 100n, unitRate, Number(duration + 1n), 1] }))
		const [publicQuestion] = await client.readContract({ ...target(), functionName: 'question', args: [1n, 100n] })
		expect(publicQuestion.feePrincipalCash).toBe(cash)
		const expectedCashRate = (cash * 1_000n * scale) / denominator
		expect(expectedCashRate - publicQuestion.scaledFeeCashPerSecond).toBeGreaterThanOrEqual(0n)
		expect(expectedCashRate - publicQuestion.scaledFeeCashPerSecond).toBeLessThanOrEqual(10n)
		await node.getAnvilWindowEthereum().advanceTime(duration + 1n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [1n, Number(duration + 1n)] }))
		const [remainingCash, , fees] = await totals()
		const earned = fees - 198n
		const expected = (cash * 1_000n * duration) / denominator
		expect(earned).toBeGreaterThanOrEqual(expected - 1n)
		expect(earned).toBeLessThanOrEqual(expected + 1n)
		expect(remainingCash + fees).toBe(cash + 200n)
		// An old share is worth a tenth of a raw unit and rounds down.
		expect((await client.simulateContract({ ...target(), functionName: 'redeem', args: [1n, 1n, 1n, Number(duration + 1n)] })).result.rawCash).toBe(0n)
	})
	test('a half-funded child inherits claim weights while its cash quote reflects the haircut', async () => {
		// The fixture starts with two raw units of backing. Add eight, then fork with five.
		await mint(100n, 8n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [1n, 100n, 2n * scale, 4, 1] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealForFork', args: [1n, 1] }))
		await createChildCollateralStateWithSourceFees(client, address, 1n, 5n)

		const [source] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 100n] })
		const [child] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [2n, 100n] })
		const [quote] = await client.readContract({ ...target(), functionName: 'question', args: [2n, 100n] })
		expect(child).toEqual(source)
		expect(child.principalUnits).toBe(8n * scale)
		expect(child.unitsPerSecond).toBe(2n * scale)
		expect(quote.feePrincipalCash).toBe(4n)
		expect(quote.scaledFeeCashPerSecond).toBe(scale)
		expect(quote.wholeUnits).toBe(8n)
		expect(quote.outcomeSupplyAttoShares).toBe(child.outcomeSupplyAttoShares)
	})

	test('fork cash targets preserve the source value and an earlier impairment', async () => {
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealForFork', args: [1n, 1] }))
		await createChildCollateralStateWithSourceFees(client, address, 1n, 2n)
		expect(await client.readContract({ ...target(), functionName: 'quoteMint', args: [2n, 100n, 1n] })).toBe(1n)
		await createChildCollateralStateWithSourceFees(client, address, 1n, 1n)
		await expect(client.readContract({ ...target(), functionName: 'quoteMint', args: [3n, 100n, 1n] })).rejects.toThrow('Settlement in runoff')
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealForFork', args: [3n, 1] }))
		await createChildCollateralStateWithSourceFees(client, address, 3n, 1n)
		await expect(client.readContract({ ...target(), functionName: 'quoteMint', args: [4n, 100n, 1n] })).rejects.toThrow('Settlement in runoff')
	})

	test('redemptions keep pending fee cash out of the claim price', async () => {
		await createCollateralStateWithFees(client, address, 0)
		for (const question of [1n, 2n]) {
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [2n, question, 100n, 0] }))
			await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [2n, question, 300_000_000n, 100, 0] }))
		}
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [2n, 1] }))
		const request = { ...target(), functionName: 'redeem' as const, args: [2n, 1n, 100n, 1] as const }
		const first = (await client.simulateContract(request)).result.rawCash
		expect(first).toBe(99n)
		await writeContractAndWait(client, () => client.writeContract(request))
		const fundedAbi = parseAbi(['function isCashFunded(uint64 collateralStateId) view returns(bool)'])
		expect(await client.readContract({ abi: fundedAbi, address, functionName: 'isCashFunded', args: [2n] })).toBe(true)
		const finalRequest = { ...target(), functionName: 'redeem' as const, args: [2n, 2n, 100n, 1] as const }
		const last = (await client.simulateContract(finalRequest)).result.rawCash
		await writeContractAndWait(client, () => client.writeContract(finalRequest))
		// The first burn's dropped fraction joins the carried fee remainder and completes one raw fee unit.
		const [cash, units, fees] = await client.readContract({ ...target(), functionName: 'totals', args: [2n] })
		expect([cash, units]).toEqual([0n, 0n])
		expect(first + last + fees).toBe(200n)
	})
	test('the cash backing floor is converted to units at the current index', async () => {
		await mint(100n, 4n)
		const [question] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [1n, 100n] })
		expect(question.units).toBe(4n * scale)
		expect(await client.readContract({ ...target(), functionName: 'scaledAvailableFeeBudget', args: [1n, 100n] })).toBe(3n * scale)
	})

	test('an emptied indexed child accepts a fresh deposit without becoming underfunded', async () => {
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealForFork', args: [1n, 1] }))
		await createChildCollateralStateWithSourceFees(client, address, 1n, 2n)
		for (let question = 1n; question <= 20n; question++) await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'redeem', args: [2n, question, 1n, 1] }))
		expect((await client.readContract({ ...target(), functionName: 'totals', args: [2n] })).slice(0, 2)).toEqual([0n, 0n])
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [2n, 100n, 4n, 1] }))
		const fundedAbi = parseAbi(['function isCashFunded(uint64 collateralStateId) view returns(bool)'])
		expect(await client.readContract({ abi: fundedAbi, address, functionName: 'isCashFunded', args: [2n] })).toBe(true)
		expect(await client.readContract({ ...target(), functionName: 'quoteMint', args: [2n, 101n, 1n] })).toBe(1n)
	})
})
