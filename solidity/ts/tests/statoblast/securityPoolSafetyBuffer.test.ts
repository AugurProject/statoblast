import { describe, expect, test } from 'bun:test'
import { securityPoolSafetyBufferBps } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { statoblast_securityPool_capital_SecurityPoolCapitalLens_SecurityPoolCapitalLens as lensArtifact } from '../../types/contractArtifact'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: safety buffer', () => {
	const f = useCapitalTestFixture()
	const sell = (demand: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [demand] }))
	const seed = (demand: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [demand] }))
	const capacity = () => f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })
	const clock = (id: bigint) => f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [id] })
	const withdraw = (offset: number, amount: bigint) => writeContractAndWait(f.client(offset), () => f.client(offset).writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [amount, f.client(offset).account.address] }))
	const execute = (id: bigint) => writeContractAndWait(f.client(3), () => f.client(3).writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [id] }))
	const withdrawable = async (offset: number) => {
		const lens = await f.client().readContract({ ...f.capital, functionName: 'lens' })
		const [, , amount] = await f.client().readContract({ abi: lensArtifact.abi, address: lens, functionName: 'ownerCollateral', args: [f.capital.address, f.client(offset).account.address] })
		return amount
	}
	const open = async (offset: number, rep: bigint, commitment = 100n * E) => {
		await f.deposit(offset, rep)
		return await f.authorize(offset, commitment)
	}

	test('sales stop where a 20% fall in REP leaves demand exactly covered', async () => {
		expect(securityPoolSafetyBufferBps).toBe(2_000n)
		await f.fundOwners()
		const id = await open(0, 105n * E)
		expect(await capacity()).toBe(80n * E)
		await expect(sell(80n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await sell(80n * E)
		// The buffered price is the price after REP loses a fifth of its value.
		await f.price((E * 5n) / 4n)
		const [, , healthy] = await f.client().readContract({ ...f.capital, functionName: 'totals' })
		expect(healthy).toBe(80n * E)
		expect(await clock(id)).toBeGreaterThan(0n)
	})

	test('125% backing sells the whole commitment and a fall within the buffer starts no liquidation', async () => {
		await f.fundOwners()
		const id = await open(0, (105n * 5n * E) / 4n)
		await sell(100n * E)
		await f.price((E * 5n) / 4n)
		expect(await clock(id)).toBe(0n)
		expect(await capacity()).toBe(0n)
		await expect(withdraw(0, 1n)).rejects.toThrow('Owner collateral too low')
	})

	test('a withdrawal keeps 125% on the position even when the pool has spare', async () => {
		await f.fundOwners()
		await open(0, 200n * E)
		await open(1, 1_000n * E)
		// 100 collateral at the buffered price of 1.25 needs 131.25 REP, with no demand to back at all.
		const excess = 200n * E - (105n * 5n * E) / 4n
		expect(await withdrawable(0)).toBe(excess)
		await expect(withdraw(0, excess + 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(0, excess)
		expect(await withdrawable(0)).toBe(0n)
	})

	test('an owner below 125% frees REP by queueing a smaller commitment', async () => {
		await f.fundOwners()
		await open(0, 126n * E)
		await open(1, 1_000n * E)
		expect(await withdrawable(0)).toBe(0n)
		await expect(withdraw(0, 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await f.authorize(0, 80n * E)
		expect(await withdrawable(0)).toBe(21n * E)
		await withdraw(0, 21n * E)
	})

	test('the reported withdrawable amount is exact at an uneven price', async () => {
		await f.fundOwners()
		await f.price(3n * E + 7n)
		await open(0, 400n * E + 101n)
		const reported = await withdrawable(0)
		expect(reported).toBeGreaterThan(0n)
		await expect(withdraw(0, reported + 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(0, reported)
		expect(await withdrawable(0)).toBe(0n)
	})

	test('an owner with its own buffer can withdraw the excess while the pool lacks one', async () => {
		await f.fundOwners()
		await open(0, 105n * E)
		await open(1, 200n * E)
		await seed(200n * E)
		expect(await capacity()).toBe(0n)
		const excess = 200n * E - (105n * 5n * E) / 4n
		expect(await withdrawable(1)).toBe(excess)
		await expect(withdraw(1, excess + 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(1, excess)
		expect(await withdrawable(1)).toBe(0n)
		// Free REP is never held.
		await f.deposit(2, E)
		await withdraw(2, E)
	})

	test('an owner with its own buffer cannot withdraw while the pool is short of demand', async () => {
		await f.fundOwners()
		await open(0, 105n * E)
		await open(1, 1_000n * E)
		await seed(200n * E)
		await f.price(2n * E)
		expect(await withdrawable(1)).toBe(0n)
		await expect(withdraw(1, 1n)).rejects.toThrow('Security pool backing insufficient')
	})

	test('new sales leave out the full amount of every queued exit', async () => {
		await f.fundOwners()
		await open(0, 200n * E)
		await open(1, 126n * E)
		await open(2, 200n * E)
		// 296 is backed at the buffered price. All of it is sold before the exit queues.
		await sell(296n * E)
		await f.authorize(0, 0n)
		expect(await capacity()).toBe(0n)
		await sell(196n * E + 1n)
		expect(await capacity()).toBe(0n)
		await sell(195n * E)
		expect((await f.position(1n)).commitment).toBe(100n * E)
		expect(await capacity()).toBe(E)
	})

	test('a queued exit waits for the buffer and executes at its boundary', async () => {
		await f.fundOwners()
		const id = await open(0, 200n * E)
		await open(1, 105n * E)
		await sell(100n * E)
		await f.authorize(0, 0n)
		// The accepted price alone would cover demand with the other owner's 100.
		expect((await f.position(id)).commitment).toBe(100n * E)
		await sell(80n * E + 1n)
		await execute(id)
		expect((await f.position(id)).commitment).toBe(100n * E)
		await sell(80n * E)
		await execute(id)
		expect((await f.position(id)).commitment).toBe(0n)
	})

	test('a liquidating position can exit in full once the pool keeps its buffer without it', async () => {
		const minimum = E / 1_000n
		await f.fundOwners()
		// At a price of 2 the position backs 1.1 minimums, and 0.88 minimums at the buffered price.
		const id = await open(0, (2n * 105n * 11n * minimum) / 1_000n, 2n * minimum)
		await open(1, 1_000n * E)
		await sell(100n * E + minimum)
		await f.authorize(0, 0n)
		expect((await f.position(id)).commitment).toBe(2n * minimum)
		await f.price(2n * E)
		expect(await clock(id)).toBeGreaterThan(0n)
		await execute(id)
		expect((await f.position(id)).commitment).toBe(2n * minimum)
		await sell(0n)
		await execute(id)
		expect(await f.position(id)).toMatchObject({ commitment: 0n, releasedRep: (2n * 105n * 11n * minimum) / 1_000n })
		expect(await clock(id)).toBe(0n)
	})

	test('a takeover needs only the accepted price, but its receiver keeps the buffer pledged', async () => {
		await f.fundOwners()
		const id = await open(0, 105n * E)
		await f.deposit(2, 110n * E)
		await seed(100n * E)
		await f.price(2n * E)
		await writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, id, 100n * E, 0n, 110n * E)))
		const { positionId } = await f.owner(2)
		expect(await f.position(positionId)).toMatchObject({ queued: false })
		expect(await clock(positionId)).toBe(0n)
		await expect(withdraw(2, E)).rejects.toThrow('Withdrawal uses safety buffer')
		// The source keeps the 50 it still backs. 125% of the 105 REP minimum frees everything above it.
		await f.deposit(2, 25n * E)
		await withdraw(2, E)
	})

	test('a queued partial exit during liquidation keeps the clock running while the rest is still short', async () => {
		const unit = E / 1_000n
		await f.fundOwners()
		const stuck = await open(0, (210n * unit) / 100n, 2n * unit)
		const waiting = await open(1, 1_000n * unit, unit)
		await sell((24n * unit) / 10n)
		await f.authorize(0, unit)
		await f.authorize(1, 0n)
		expect(await f.position(stuck)).toMatchObject({ commitment: 2n * unit, targetCommitment: unit })
		// The first owner's REP now backs 0.91 of the 1 unit minimum, so nothing is left to cut to its backing.
		await f.price((22n * E) / 10n)
		const started = await clock(stuck)
		expect(started).toBeGreaterThan(0n)
		await sell(0n)
		// Only the owner can cut directly, and the cut does nothing below the minimum.
		const cut = (offset: number) => writeContractAndWait(f.client(offset), () => f.client(offset).writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [stuck] }))
		await expect(cut(3)).rejects.toThrow('Only the owner can cut commitment')
		await cut(0)
		expect((await f.position(stuck)).commitment).toBe(2n * unit)
		await execute(waiting)
		expect((await f.position(waiting)).commitment).toBe(unit)
		await execute(stuck)
		// The owner gets the reduction they asked for. The rest stays in the same liquidation.
		expect(await f.position(stuck)).toMatchObject({ commitment: unit, queued: false, targetCommitment: 0n, rep: (210n * unit) / 100n })
		expect(await clock(stuck)).toBe(started)
		await execute(waiting)
		expect((await f.position(waiting)).commitment).toBe(0n)
	})
})
