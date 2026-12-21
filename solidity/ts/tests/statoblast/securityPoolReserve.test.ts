import { securityPoolReserveDropBps } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: underwriting reserve', () => {
	const f = useCapitalTestFixture()
	const retainedBps = 10_000n - securityPoolReserveDropBps
	const price = (p: bigint) => (p * 10_000n + retainedBps - 1n) / retainedBps
	const backing = (p: bigint) => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [p] })
	const reserve = () => f.client().readContract({ ...f.capital, functionName: 'reservePrice' })
	const available = () => f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })
	const demand = (d: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [d] }))
	const withdraw = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [amount, f.client().account.address] }))
	const setup = async () => {
		await f.fundOwners()
		for (const i of [0, 1, 2]) {
			await f.deposit(i, (315n * E) / 2n)
			await f.authorize(i, 100n * E)
		}
		return backing(price(E))
	}
	const execute = (id: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [id] }))
	const buyToLimit = async (limit: bigint) => {
		expect(await available()).toBe(limit)
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(limit)
	}

	test.each([false, true])('a queued position backing 80 of 100 supports 60 of demand after reserving 20 (price shock %s)', async shock => {
		await f.fundOwners()
		await f.deposit(0, 210n * E)
		await f.authorize(0, 100n * E)
		await demand(100n * E)
		await f.authorize(0, 80n * E)
		await demand(0n)
		await f.price((3n * E) / 2n)
		expect(await backing(await reserve())).toBe(80n * E)
		expect((await f.position(1n)).batch).not.toBe(0n)
		await buyToLimit(60n * E)
		if (shock) {
			// A 40% drop takes the ordinary price to the previous reserve price.
			await f.price((5n * E) / 2n)
			expect(await backing((5n * E) / 2n)).toBe(80n * E)
			await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [1n] }))
		} else {
			await execute(1n)
		}
		expect(await f.position(1n)).toMatchObject({ commitment: 80n * E, rep: 210n * E, batch: 0n })
	})

	test.each([false, true])('the maximum purchase leaves both reduction batches executable (reverse %s)', async reverse => {
		const initial = await setup()
		await demand(initial)
		await f.authorize(0, 70n * E)
		await f.authorize(1, 60n * E)
		const first = await f.position(1n)
		const second = await f.position(2n)
		expect(first.batch).not.toBe(0n)
		expect(second.batch).not.toBe(0n)
		expect(first.batch).not.toBe(second.batch)
		await demand(0n)
		const limit = initial - 70n * E
		await buyToLimit(limit)
		for (const id of reverse ? [2n, 1n] : [1n, 2n]) {
			await execute(id)
			expect((await f.position(id)).commitment).toBe(id === 1n ? 70n * E : 60n * E)
			expect(await backing(await reserve())).toBeGreaterThanOrEqual(limit)
		}
	})

	test('a purchase leaves the last raw unit needed for a fully queued exit', async () => {
		const initial = await setup()
		await demand(initial)
		await f.authorize(0, 0n)
		await demand(0n)
		// The individual exit charges its own floored backing. Pooling three
		// positions rounds down one unit further than pooling the two that stay.
		const exiting = (150n * E * E) / price(E)
		await buyToLimit(initial - exiting)
		await execute(1n)
		expect((await f.position(1n)).commitment).toBe(0n)
		expect(await backing(await reserve())).toBeGreaterThanOrEqual(initial - exiting)
	})

	test('sales preserve a 40% downside buffer and queued exits stay ahead', async () => {
		const limit = await setup()
		expect(securityPoolReserveDropBps).toBe(4_000n)
		expect(await reserve()).toBe(price(E))
		expect(await available()).toBe(limit)
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(limit)
		await f.authorize(0, 0n)
		expect(await backing(price(E))).toBe(limit)
		expect(await available()).toBe(0n)
		await f.price(price(E))
		expect(await backing(price(E))).toBe(limit)
	})
	test('a spot-neutral withdrawal cannot drain committed reserves', async () => {
		const limit = await setup()
		await demand(limit)
		await expect(withdraw(E)).rejects.toThrow('Reserve backing insufficient')
		await demand(limit - 2n * E)
		await withdraw(E)
	})
	test('a voluntary exit needs reserve cover even when spot backing suffices', async () => {
		await setup()
		await demand(190n * E)
		await f.authorize(0, 0n)
		expect((await f.position(1n)).commitment).toBe(100n * E)
	})

	test('a single favorable report after a quiet period cannot release the old high', async () => {
		await setup()
		const clock = f.getAnvilWindowEthereum()
		const base = ((await f.client().getBlock()).timestamp / 7200n + 4n) * 7200n
		await clock.setTime(base + 7198n)
		await f.price(E / 3n)
		expect(await reserve()).toBe(E)
		await clock.setTime(base + 7200n)
		await f.price(E / 4n)
		expect(await reserve()).toBe(E)
		await clock.advanceTime(7201n)
		expect(await reserve()).toBe(E)
		await f.price(E / 4n)
		expect(await reserve()).toBe(price(E / 4n))
		await f.price(3n * E)
		expect(await reserve()).toBe(5n * E)
	})
	test('a stale observation stops demand growth, but releasing demand still works', async () => {
		await setup()
		await demand(100n * E)
		await f.getAnvilWindowEthereum().advanceTime(10_000_001n)
		expect(await available()).toBe(0n)
		await expect(demand(101n * E)).rejects.toThrow('Capital price stale')
		await demand(0n)
	})
	test('the lens quotes the exact last withdrawable attoREP at the reserve boundary', async () => {
		const limit = await setup()
		await demand(limit - 10n * E)
		const collateral = () => readOwnerCollateral(f.client(), f.capital.address, f.client().account.address)
		const amount = (await collateral())[2]
		expect(amount).toBeGreaterThan(17n * E)
		await expect(withdraw(amount + 1n)).rejects.toThrow('Reserve backing insufficient')
		await withdraw(amount)
		expect((await collateral())[2]).toBe(0n)
		expect(await backing(price(E))).toBeGreaterThanOrEqual(limit - 10n * E)
	})
	test('a ready reduction can move a partially backed position to full reserve coverage before withdrawal', async () => {
		await f.fundOwners()
		await f.deposit(0, 210n * E)
		await f.authorize(0, 100n * E)
		await demand(100n * E)
		await f.authorize(0, 80n * E)
		await demand(70n * E)
		await f.price((5n * E) / 4n)
		const stressed = await reserve()
		expect((await f.position(1n)).commitment).toBe(100n * E)
		expect(await backing(stressed)).toBeLessThan(100n * E)
		expect(await backing(stressed)).toBeGreaterThan(80n * E)
		const amount = (await readOwnerCollateral(f.client(), f.capital.address, f.client().account.address))[2]
		await expect(withdraw(amount + 1n)).rejects.toThrow('Reserve backing insufficient')
		await withdraw(amount)
		expect((await f.position(1n)).commitment).toBe(80n * E)
		expect(await backing(stressed)).toBe(70n * E)
	})

	test('a stress-neutral partial reduction remains executable below the reserve target', async () => {
		await setup()
		await demand(250n * E)
		await f.price((3n * E) / 2n)
		const before = await backing(await reserve())
		expect(before).toBeLessThan(250n * E)
		await f.authorize(0, 75n * E)
		expect((await f.position(1n)).commitment).toBe(75n * E)
		expect(await backing(await reserve())).toBe(before)
	})
})
