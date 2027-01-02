import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

const alice = 0
const bob = 1
const keeper = 2

describe('Statoblast: owner health policy', () => {
	const f = useCapitalTestFixture(E, { priceDurationSeconds: 100_000n, funded: true })
	const { getAnvilWindowEthereum, client, timestamp, price, demand, fundFees, owner, position, ownerCollateral, liquidationStarted, deposit, withdraw, setCommitment, authorize, tryExecuteReduction, checkpoint, takeOver } = f

	test('withdrawal quote excludes earned income', async () => {
		await deposit(alice, 126n * E)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		await fundFees(21n * E)
		await getAnvilWindowEthereum().advanceTime(86_401n)
		await checkpoint(alice)
		expect((await owner(alice)).feesRawCollateral + (await position(id)).feesRawCollateral).toBe(21n * E)
		expect(await ownerCollateral(alice)).toEqual({ principal: 126n * E, commitment: 100n * E, withdrawable: 0n })
	})

	test('an owner who keeps more than 100% health withdraws down to the safety buffer and no further', async () => {
		await deposit(alice, 151n * E)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		// 105 REP covers the commitment at the price. 131.25 REP covers it one 20% safety buffer beyond.
		const floor = (525n * E) / 4n
		expect(await ownerCollateral(alice)).toEqual({ principal: 151n * E, commitment: 100n * E, withdrawable: 151n * E - floor })
		await expect(withdraw(alice, 151n * E - floor + 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await withdraw(alice, 151n * E - floor)
		expect((await position(id)).rep).toBe(floor)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Withdrawal uses safety buffer')
	})

	test('an owner raises the commitment to exactly 100% health and no further', async () => {
		await deposit(alice, 105n * E - 1n)
		await expect(authorize(alice, 100n * E)).rejects.toThrow('Owner collateral too low')
		await deposit(alice, 1n)
		const id = await authorize(alice, 100n * E)
		// 126 REP is 120% health for 100 of commitment and 100% health for 120.
		await deposit(alice, 21n * E)
		await expect(authorize(alice, 120n * E + 1n)).rejects.toThrow('Owner collateral too low')
		await authorize(alice, 120n * E)
		expect(await position(id)).toMatchObject({ rep: 126n * E, commitment: 120n * E })
	})

	test('an owner can cancel a pending reduction by setting the current commitment', async () => {
		await deposit(alice, 200n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 0n)
		expect((await position(id)).queued).toBe(true)
		await setCommitment(alice, 100n * E)
		expect(await position(id)).toMatchObject({ rep: 200n * E, commitment: 100n * E, targetCommitment: 0n, queued: false })
	})

	test('a price fall that leaves full backing permits no liquidation or keeper reward', async () => {
		await deposit(alice, 126n * E)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		await price((E * 11n) / 10n)
		await expect(takeOver(keeper, id, 100n * E, 0n, 0n)).rejects.toThrow('Adverse observation missing')
		expect((await position(id)).commitment).toBe(100n * E)
		expect(await liquidationStarted(id)).toBe(0n)
		expect((await owner(keeper)).feesRawCollateral).toBe(0n)
	})

	test('settling a completed reduction permits a full withdrawal without an oracle', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		await setCommitment(alice, 0n)
		await demand(0n)
		await tryExecuteReduction(alice, id)
		expect(await position(id)).toMatchObject({ commitment: 0n, rep: 0n })
		await price(E, 5n)
		await getAnvilWindowEthereum().advanceTime(6n)
		expect(await owner(alice)).toMatchObject({ positionId: 0n, freeAttoRep: 105n * E })
		await withdraw(alice, 105n * E)
		expect((await owner(alice)).freeAttoRep).toBe(0n)
	})

	test('idle principal stays withdrawable during stale prices and after a fork', async () => {
		await deposit(alice, 100n * E)
		await price(E, 5n)
		await getAnvilWindowEthereum().advanceTime(6n)
		expect(await ownerCollateral(alice)).toEqual({ principal: 100n * E, commitment: 0n, withdrawable: 100n * E })
		await withdraw(alice, 40n * E)
		const now = await timestamp()
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'setFork', args: [now] }))
		expect(await ownerCollateral(alice)).toEqual({ principal: 60n * E, commitment: 0n, withdrawable: 60n * E })
		await withdraw(alice, 60n * E)
		expect((await owner(alice)).freeAttoRep).toBe(0n)
	})
	test('reducing to a fixed commitment frees principal without exiting the position', async () => {
		await deposit(alice, 126n * E)
		const id = await authorize(alice, 100n * E)
		await price((3n * E) / 5n)
		await demand(100n * E)
		await price(E)
		await setCommitment(alice, 80n * E)
		expect(await position(id)).toMatchObject({ commitment: 100n * E, targetCommitment: 80n * E })
		await expect(withdraw(alice, 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		await demand(80n * E)
		expect(await position(id)).toMatchObject({ commitment: 100n * E, targetCommitment: 80n * E })
		await tryExecuteReduction(alice, id)
		expect(await position(id)).toMatchObject({ rep: 126n * E, commitment: 80n * E, targetCommitment: 0n, queued: false })
		expect(await ownerCollateral(alice)).toEqual({ principal: 126n * E, commitment: 80n * E, withdrawable: 21n * E })
		await demand(0n)
		// Anyone may execute a request; a position with no pending request is unchanged.
		await tryExecuteReduction(bob, id)
		expect(await position(id)).toMatchObject({ rep: 126n * E, commitment: 80n * E, queued: false })
	})

	test('a partial reduction must leave the minimum but may itself be smaller', async () => {
		await deposit(alice, 126n * E)
		const id = await authorize(alice, 100n * E)
		await price((3n * E) / 5n)
		await demand(100n * E)
		await price(E)
		const request = (remaining: bigint) => setCommitment(alice, remaining)
		// Keeping the current commitment is not a reduction and queues nothing.
		await request(100n * E)
		expect(await position(id)).toMatchObject({ commitment: 100n * E, queued: false })
		await expect(request(10n ** 15n - 1n)).rejects.toThrow('Commitment below minimum')
		await request(100n * E - 1n)
		expect((await position(id)).targetCommitment).toBe(100n * E - 1n)
	})

	test('an owner completes their own reduction while another request keeps waiting', async () => {
		await deposit(alice, 126n * E)
		await deposit(bob, 126n * E)
		const first = await authorize(alice, 100n * E)
		const second = await authorize(bob, 100n * E)
		await price((3n * E) / 5n)
		await demand(200n * E)
		for (const provider of [alice, bob]) await setCommitment(provider, 80n * E)
		await deposit(keeper, 42n * E)
		await authorize(keeper, 40n * E)
		await tryExecuteReduction(bob, second)
		expect(await position(first)).toMatchObject({ rep: 126n * E, commitment: 100n * E, targetCommitment: 80n * E })
		expect(await position(second)).toMatchObject({ rep: 126n * E, commitment: 80n * E, targetCommitment: 0n, queued: false })
		expect(await client().readContract({ ...f.commitments, functionName: 'healthyCommitmentForNewDemand', args: [E] })).toBe(200n * E)
		await tryExecuteReduction(alice, first)
		expect(await position(first)).toMatchObject({ commitment: 80n * E, targetCommitment: 0n, queued: false })
	})

	test('a reduction makes no partial progress when the spare backing is too small', async () => {
		await deposit(alice, 126n * E)
		await deposit(bob, 126n * E)
		const first = await authorize(alice, 100n * E)
		const second = await authorize(bob, 100n * E)
		await price((3n * E) / 5n)
		await demand(200n * E)
		for (const provider of [alice, bob]) await setCommitment(provider, 80n * E)
		await deposit(keeper, 21n * E)
		await authorize(keeper, 19n * E)
		await tryExecuteReduction(bob, second)
		expect(await position(first)).toMatchObject({ commitment: 100n * E, targetCommitment: 80n * E })
		expect(await position(second)).toMatchObject({ commitment: 100n * E, targetCommitment: 80n * E })
	})
})
