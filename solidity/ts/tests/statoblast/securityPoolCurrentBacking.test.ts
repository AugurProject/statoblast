import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: currently backed commitment', () => {
	const f = useCapitalTestFixture((3n * E) / 5n)
	const backed = (price: bigint) => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [price] })
	const credit = async (amount: bigint) => {
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'fundFees', value: amount }))
		await f.getAnvilWindowEthereum().advanceTime(86_401n)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'checkpoint' }))
	}

	test('one raw unit of uncovered demand still counts every backed portion before any settlement', async () => {
		await f.fundOwners()
		for (const owner of [0, 1, 2]) {
			await f.deposit(owner, 105n * E)
			await f.authorize(owner, 100n * E)
		}
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [150n * E + 1n] }))
		await f.price(2n * E)
		expect(await backed(2n * E)).toBeGreaterThanOrEqual(150n * E - 2n)
		expect(await backed(2n * E)).toBeLessThanOrEqual(150n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })).toBe(0n)
		await f.price(4n * E)
		expect(await backed(4n * E)).toBeGreaterThanOrEqual(75n * E - 2n)
		await f.price(E)
		expect(await backed(E)).toBe(300n * E)
	})

	test('queue membership preserves backing but only covered retained commitments support new demand', async () => {
		await f.fundOwners()
		for (const owner of [0, 1, 2]) {
			await f.deposit(owner, owner === 2 ? 210n * E : 105n * E)
			await f.authorize(owner, 100n * E)
		}
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [300n * E] }))
		await f.price(2n * E)
		const before = await backed(2n * E)
		expect(before).toBeGreaterThanOrEqual(200n * E - 1n)
		await f.authorize(0, 60n * E)
		await f.authorize(2, 70n * E)
		expect(await backed(2n * E)).toBe(before)
		const saleLimit = (price: bigint) => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitmentForNewDemand', args: [price] })
		expect(await saleLimit(2n * E)).toBe(120n * E)
		await f.price(E)
		expect(await saleLimit(E)).toBe(230n * E)
	})

	test('settling a free cut changes neither provider income nor the burn amount', async () => {
		await f.fundOwners()
		for (const owner of [0, 1]) {
			await f.deposit(owner, (owner === 0 ? 105n : 210n) * E)
			await f.authorize(owner, 100n * E)
		}
		await f.price(2n * E)
		await credit(150n * E)
		expect((await f.position(1n)).feesRawCollateral).toBe(50n * E)
		expect((await f.position(2n)).feesRawCollateral).toBe(100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [1n] }))
		await credit(150n * E)
		expect((await f.position(1n)).feesRawCollateral).toBe(100n * E)
		expect((await f.position(2n)).feesRawCollateral).toBe(200n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'pendingBurnCash' })).toBe(0n)
	})

	test('backed portions earn in proportion to support while earlier commitment-weighted fees survive a price change', async () => {
		await f.fundOwners()
		for (const [owner, rep] of [
			[0, 105n],
			[1, 168n],
			[2, 210n],
		] as const) {
			await f.deposit(owner, rep * E)
			await f.authorize(owner, 100n * E)
		}
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [300n * E] }))
		await credit(300n * E)
		await f.price(2n * E)
		await credit(300n * E)
		// At 4 the whole root accrues by backing units while its earlier
		// commitment-weighted credit is still deferred.
		await f.price(4n * E)
		await credit(300n * E)
		await f.price(E)
		let earned = 0n
		for (const [id, expected] of [
			[1n, 175n],
			[2n, 220n],
			[3n, 250n],
		] as const) {
			const fees = (await f.position(id)).feesRawCollateral
			expect(fees).toBeGreaterThanOrEqual(expected * E - 2n)
			expect(fees).toBeLessThanOrEqual(expected * E + 2n)
			earned += fees
		}
		const burned = await f.client().readContract({ ...f.capital, functionName: 'pendingBurnCash' })
		expect(earned + burned).toBe(900n * E)
		const before = await Promise.all([f.position(1n), f.position(3n)])
		const claimant = f.client(1)
		await writeContractAndWait(claimant, () => claimant.writeContract({ ...f.capital, functionName: 'claimEarnings', args: [claimant.account.address] }))
		expect((await f.position(2n)).feesRawCollateral).toBe(0n)
		expect(await Promise.all([f.position(1n), f.position(3n)])).toEqual(before)
	})
})
