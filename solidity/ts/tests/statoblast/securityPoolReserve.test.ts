import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: natural underwriting capacity', () => {
	const f = useCapitalTestFixture()
	const setError = (error: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setPriceError', args: [error] }))
	/** Conservative price after REP loses the 20% safety buffer, which limits sales, withdrawals and exits. */
	const buffered = async () => ((await f.client().readContract({ ...f.capital, functionName: 'conservativePrice' })) * 5n + 3n) / 4n
	const backing = (p: bigint) => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [p] })
	const available = () => f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })
	const demand = (d: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [d] }))
	const withdraw = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [amount, f.client().account.address] }))
	const setup = async () => {
		await f.fundOwners()
		for (const i of [0, 1, 2]) {
			await f.deposit(i, (1_575n * E) / 8n)
			await f.authorize(i, 100n * E)
		}
		return backing(await buffered())
	}
	// The ordinary oracle uncertainty band can reduce measured backing
	// while a queued position is still outside liquidation.
	const reprice = async () => {
		await setError(1_000_000n)
		await f.price((3n * E) / 2n)
		return backing(await buffered())
	}
	const execute = (id: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [id] }))
	const buyToLimit = async (limit: bigint) => {
		expect(await available()).toBe(limit)
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(limit)
	}

	test.each([false, true])('a queued position backing 80 of 100 supports 60 of demand after reserving 20 (price shock %s)', async shock => {
		await f.fundOwners()
		await f.deposit(0, (525n * E) / 2n)
		await f.authorize(0, 100n * E)
		await demand(100n * E)
		await f.authorize(0, 80n * E)
		await demand(0n)
		await setError(2_000_000n)
		await f.price(2n * E)
		expect(await backing(await buffered())).toBe(80n * E)
		expect((await f.position(1n)).batch).not.toBe(0n)
		await buyToLimit(60n * E)
		if (shock) {
			// The accepted price falls to the buffered one, which crosses the liquidation threshold.
			await setError(0n)
			await f.price((25n * E) / 8n)
			expect(await backing((25n * E) / 8n)).toBe(80n * E)
			await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [1n] }))
		} else {
			await execute(1n)
		}
		expect(await f.position(1n)).toMatchObject({ commitment: 80n * E, rep: (525n * E) / 2n, batch: 0n })
	})

	test.each([false, true])('the maximum purchase leaves both reduction batches executable (reverse %s)', async reverse => {
		await demand(await setup())
		await f.authorize(0, 70n * E)
		await f.authorize(1, 60n * E)
		const first = await f.position(1n)
		const second = await f.position(2n)
		expect(first.batch).not.toBe(0n)
		expect(second.batch).not.toBe(0n)
		expect(first.batch).not.toBe(second.batch)
		await demand(0n)
		const initial = await reprice()
		const limit = initial - 70n * E
		await buyToLimit(limit)
		for (const id of reverse ? [2n, 1n] : [1n, 2n]) {
			await execute(id)
			expect((await f.position(id)).commitment).toBe(id === 1n ? 70n * E : 60n * E)
			expect(await backing(await buffered())).toBeGreaterThanOrEqual(limit)
		}
	})

	test('a purchase leaves the last raw unit needed for a fully queued exit', async () => {
		await demand(await setup())
		await f.authorize(0, 0n)
		await demand(0n)
		const initial = await reprice()
		// The individual exit charges its own floored backing. Pooling three
		// positions rounds down one unit further than pooling the two that stay.
		const exiting = (375n * E * E) / 2n / (await buffered())
		await buyToLimit(initial - exiting)
		await execute(1n)
		expect((await f.position(1n)).commitment).toBe(0n)
		expect(await backing(await buffered())).toBeGreaterThanOrEqual(initial - exiting)
	})

	test('voluntary surplus absorbs a decline and recovery restores capacity immediately', async () => {
		await setup()
		await buyToLimit(300n * E)
		await f.price((3n * E) / 2n)
		expect(await backing(await buffered())).toBe(300n * E)
		await f.price(2n * E)
		expect(await backing(await buffered())).toBe(225n * E - 2n)
		await demand(200n * E)
		expect(await available()).toBe(25n * E - 2n)
		await f.price(E)
		expect(await available()).toBe(100n * E)
	})

	test('a voluntary exit releases unused backing while demand stays covered', async () => {
		await setup()
		await demand(190n * E)
		await f.authorize(0, 0n)
		expect((await f.position(1n)).commitment).toBe(0n)
		expect(await available()).toBe(10n * E)
	})

	test('demand can grow to the last observed capacity after the price expires', async () => {
		const limit = await setup()
		await demand(100n * E)
		await f.getAnvilWindowEthereum().advanceTime(10_000_001n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'isPriceValid' })).toBe(false)
		expect(await available()).toBe(limit - 100n * E)
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(limit)
		await demand(0n)
	})

	test('at full utilization the lens quotes the exact surplus above the safety buffer', async () => {
		await buyToLimit(await setup())
		const collateral = () => readOwnerCollateral(f.client(), f.capital.address, f.client().account.address)
		const amount = (await collateral())[2]
		expect(amount).toBe((525n * E) / 8n)
		await expect(withdraw(amount + 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(amount)
		expect((await collateral())[2]).toBe(0n)
		expect(await backing(await buffered())).toBe(300n * E)
		await f.price((3n * E) / 2n)
		expect(await backing(await buffered())).toBe(200n * E + (200n * E) / 3n)
	})
})
