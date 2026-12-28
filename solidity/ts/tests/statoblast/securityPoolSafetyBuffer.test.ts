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

	test('a withdrawal may use spare buffer but not the part demand needs', async () => {
		await f.fundOwners()
		await open(0, 126n * E)
		await sell(90n * E)
		// 90 collateral at the buffered price of 1.25 needs 118.125 REP.
		const reported = await withdrawable(0)
		const limit = (7_875n * E) / 1_000n
		expect(limit - reported).toBeGreaterThanOrEqual(0n)
		expect(limit - reported).toBeLessThan(10n)
		await expect(withdraw(0, limit + 10n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(0, reported)
		expect(await capacity()).toBeLessThan(10n)
	})

	test.each([
		{ first: 101n, second: 57n },
		{ first: 7n, second: 11n },
	])('a sold-out pool reports no rounding dust it would refuse to pay ($first, $second)', async ({ first, second }) => {
		await f.fundOwners()
		await f.price(3n * E + 7n)
		await open(0, 340n * E + first)
		await open(1, 340n * E + second)
		await sell(await capacity())
		expect(await capacity()).toBe(0n)
		for (const offset of [0, 1]) {
			expect(await withdrawable(offset)).toBe(0n)
			// A single attoREP can be too small to change measured backing, so the ledger may still pay it.
			await expect(withdraw(offset, 10n)).rejects.toThrow('Withdrawal uses safety buffer')
		}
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

	test('a withdrawal cannot spend buffer reserved for an earlier queued exit', async () => {
		await f.fundOwners()
		const exiting = await open(0, 200n * E)
		await open(1, 126n * E)
		await open(2, 200n * E)
		await sell(250n * E)
		await f.authorize(0, 0n)
		// 296 backed at the buffered price leaves 46 spare, all of it behind the queued 100.
		expect((await f.position(exiting)).commitment).toBe(100n * E)
		await expect(withdraw(1, E)).rejects.toThrow('Withdrawal uses safety buffer')
		expect(await withdrawable(1)).toBe(0n)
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

	test('the buffer does not let a larger liquidating position exit as a small one', async () => {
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
		await sell(0n)
		await execute(id)
		expect((await f.position(id)).commitment).toBe(2n * minimum)
	})

	test('a takeover needs only the accepted price, but its receiver keeps the buffer pledged', async () => {
		await f.fundOwners()
		const id = await open(0, 105n * E)
		await f.deposit(2, 110n * E)
		await seed(100n * E)
		await f.price(2n * E)
		await writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, id, 100n * E, 0n, 110n * E)))
		const { positionId } = await f.owner(2)
		expect(await f.position(positionId)).toMatchObject({ batch: 0n })
		expect(await clock(positionId)).toBe(0n)
		await expect(withdraw(2, E)).rejects.toThrow('Withdrawal uses safety buffer')
		// The source keeps the 50 it still backs. 125% of the 105 REP minimum frees everything above it.
		await f.deposit(2, 25n * E)
		await withdraw(2, E)
	})

	test('anyone can finish a queued partial exit whose REP no longer backs the pool minimum', async () => {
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
		const cut = () => writeContractAndWait(f.client(3), () => f.client(3).writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [stuck] }))
		await execute(waiting)
		expect((await f.position(waiting)).commitment).toBe(unit)
		await cut()
		// The owner gets the reduction they asked for. The rest stays in the same liquidation.
		expect(await f.position(stuck)).toMatchObject({ commitment: unit, batch: 0n, targetCommitment: 0n, rep: (210n * unit) / 100n })
		expect(await clock(stuck)).toBe(started)
		// It left the queue, so only its owner may cut it again.
		await expect(cut()).rejects.toThrow('Only the owner can cut commitment')
		await execute(waiting)
		expect((await f.position(waiting)).commitment).toBe(0n)
	})
})
