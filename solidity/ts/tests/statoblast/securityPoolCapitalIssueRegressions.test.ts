import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('capital issue regressions', () => {
	const f = useCapitalTestFixture((3n * E) / 5n)
	for (const pledged of [false, true]) {
		test(`#1738 rejects capital self-recipient with pledged=${pledged}`, async () => {
			await f.fundOwners()
			await f.deposit(0, 210n * E)
			if (pledged) await f.authorize(0, 100n * E)
			const before = await f.owner(0)
			await expect(writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [E, f.capital.address] }))).rejects.toThrow('Invalid capital withdrawal')
			expect(await f.owner(0)).toEqual(before)
			await f.withdraw(0, E)
		})
	}
	test('#1738 rejects earnings self-recipient', async () => {
		await f.fundOwners()
		await f.deposit(0, 210n * E)
		const id = await f.authorize(0, 100n * E)
		await f.fundFees(86_400n * E)
		await f.getAnvilWindowEthereum().advanceTime(100n)
		await f.checkpoint(0)
		expect((await f.position(id)).feesRawCollateral).toBeGreaterThan(0n)
		const before = await f.owner(0)
		await expect(writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'claimEarnings', args: [f.capital.address] }))).rejects.toThrow('Invalid earnings recipient')
		expect(await f.owner(0)).toEqual(before)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'claimEarnings', args: [f.client().account.address] }))
	})
	const setup = async (small = false, demand = 150n * E) => {
		await f.fundOwners()
		await f.deposit(0, small ? 105n * 10n ** 13n : 105n * E)
		const id = await f.authorize(0, small ? 10n ** 15n : 100n * E)
		await f.deposit(1, 105n * E)
		await f.authorize(1, 100n * E)
		await f.seedDemand(small ? 100n * E : demand)
		return id
	}
	for (const offset of [0, 1])
		test(`#1245 owner ${offset} removes its unbacked commitment without a takeover`, async () => {
			await setup(false, 99n * E)
			const id = (await f.owner(offset)).positionId
			await f.price(2n * E)
			await f.getAnvilWindowEthereum().advanceTime(3601n)
			await f.settleFreeCut(offset, id)
			expect((await f.position(id)).commitment).toBe(50n * E)
			expect((await f.position(id)).rep).toBe(105n * E)
			expect((await f.owner(2)).positionId).toBe(0n)
		})
	test('a takeover never removes commitment without a transfer, whatever its minimum reward', async () => {
		const id = await setup(false, 99n * E)
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(3601n)
		const before = await f.position(id)
		for (const amount of [100n, 50n]) for (const minimum of [0n, 1n]) await expect(f.takeOver(2, id, amount * E, minimum, 0n)).rejects.toThrow('Backing already covers demand')
		expect(await f.position(id)).toEqual(before)
		expect((await f.owner(2)).positionId).toBe(0n)
	})
	test('#1254 a minimum position cannot release backed REP by removing commitment', async () => {
		const id = await setup(true)
		await f.price((12n * E) / 10n)
		await f.setCommitment(0, 0n)
		expect((await f.owner(0)).freeAttoRep).toBe(0n)
		expect((await f.position(id)).rep).toBe(105n * 10n ** 13n)
	})
})
