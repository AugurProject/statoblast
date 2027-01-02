import { describe, expect, test } from 'bun:test'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as artifact } from '../../types/contractArtifact'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

const alice = 0
const bob = 1
const carol = 2
// The harness ledger's economic minimum commitment.
const MINIMUM = 10n ** 15n

describe('Statoblast: owner-set capital commitment', () => {
	const f = useCapitalTestFixture((3n * E) / 5n, { priceDurationSeconds: 100_000n, funded: true })
	const { getAnvilWindowEthereum, price, demand, position, liquidationStarted, totals, deposit, setCommitment, authorize, setHealthTarget, tryExecuteReduction } = f
	const healthy = async () => (await totals()).healthy
	const commit = async (provider: number, rep: bigint, commitment: bigint) => {
		await deposit(provider, rep)
		return authorize(provider, commitment)
	}

	test('setCommitment can only reduce the caller’s own commitment', async () => {
		const names = new Set<string>(artifact.abi.flatMap(item => (item.type === 'function' ? [item.name] : [])))
		for (const removed of ['removeUnbackedCommitment', 'removeUnbackedCommitmentFromAuctionBid', 'authorize', 'authorizeWithReport', 'requestReduction', 'cancelReduction']) expect(names.has(removed)).toBe(false)
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		// Another account's call only ever addresses its own, here empty, position.
		await expect(setCommitment(carol, 0n)).rejects.toThrow('Commitment below minimum')
		expect((await position(id)).commitment).toBe(100n * E)
	})

	test('an owner’s cut preserves backed capacity without releasing a queued exit early', async () => {
		const aliceId = await commit(alice, 105n * E, 100n * E)
		const bobId = await commit(bob, 210n * E, 100n * E)
		await commit(carol, 420n * E, 100n * E)
		await demand(200n * E)
		await price(2n * E)
		// The 50 ETH surplus cannot cover Bob’s 100 ETH exit.
		await setCommitment(bob, 0n)
		expect((await position(bobId)).queued).toBe(true)
		expect((await position(bobId)).commitment).toBe(100n * E)
		const healthyBefore = await healthy()
		expect(healthyBefore).toBe(250n * E)
		// Alice's 105 REP backs 50 ETH at this price, so her 50 ETH deficit is removed without queueing.
		await setCommitment(alice, 50n * E)
		const reduced = await position(aliceId)
		expect(reduced.commitment).toBe(50n * E)
		expect(reduced.queued).toBe(false)
		expect(reduced.rep).toBe(105n * E)
		// Settlement neither adds backing nor completes Bob's exit.
		expect((await position(bobId)).commitment).toBe(100n * E)
		expect(await healthy()).toBe(healthyBefore)
		await demand(125n * E)
		await tryExecuteReduction(bob, bobId)
		expect((await position(bobId)).commitment).toBe(0n)
		expect(await healthy()).toBe(150n * E)
		expect(await liquidationStarted(aliceId)).toBe(0n)
	})

	test('lowering below the backed amount removes the unbacked part at once and queues only the rest', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await commit(carol, 420n * E, 100n * E)
		await demand(150n * E)
		await price(2n * E)
		await setCommitment(alice, 20n * E)
		const account = await position(id)
		expect(account.commitment).toBe(50n * E)
		expect(account.queued).toBe(true)
		expect(account.targetCommitment).toBe(20n * E)
	})

	test('without enough spare, a removal stops at the backed commitment and queues a small rest', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await commit(carol, 420n * E, 100n * E)
		await demand(150n * E)
		await price(2n * E)
		const target = 50n * E - MINIMUM / 2n
		await setCommitment(alice, target)
		const account = await position(id)
		// Spare covers only the deficit, so the backed rest waits, however small.
		expect(account.commitment).toBe(50n * E)
		expect(account.targetCommitment).toBe(target)
	})

	test('an owner’s reduction completes at once during liquidation when spare covers it, even below the backed commitment', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await commit(carol, 420n * E, 100n * E)
		// Spare is 60 ETH, more than the 50 ETH deficit plus the sub-minimum rest.
		await demand(140n * E)
		await price(2n * E)
		const target = 50n * E - MINIMUM / 2n
		await setCommitment(alice, target)
		// The cut stops at the backed commitment, and the queued rest then executes in the same transaction.
		expect(await position(id)).toMatchObject({ commitment: target, targetCommitment: 0n, queued: false, rep: 105n * E })
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('a stale price still allows the free cut and queues the backed rest', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(40n * E)
		await price(2n * E, 100n)
		await getAnvilWindowEthereum().advanceTime(101n)
		await setCommitment(alice, 20n * E)
		const account = await position(id)
		expect(account.commitment).toBe(50n * E)
		expect(account.targetCommitment).toBe(20n * E)
		expect(account.queued).toBe(true)
	})

	const capacity = () => f.readLedger('remainingActiveCapacity')

	test('an owner can lower, raise or cancel what a waiting request gives up', async () => {
		const id = await commit(alice, 210n * E, 100n * E)
		await demand(100n * E)
		for (const target of [50n * E, 50n * E, 0n, 40n * E, 60n * E]) {
			await setCommitment(alice, target)
			expect(await position(id)).toMatchObject({ queued: true, rep: 210n * E, commitment: 100n * E, targetCommitment: target })
		}
		await expect(setCommitment(alice, MINIMUM - 1n)).rejects.toThrow('Commitment below minimum')
		await setCommitment(alice, 100n * E)
		expect(await position(id)).toMatchObject({ queued: false, rep: 210n * E, commitment: 100n * E, targetCommitment: 0n })
	})

	test('cancelling a waiting request frees its room for new sales again', async () => {
		await commit(alice, 210n * E, 100n * E)
		await commit(bob, 210n * E, 100n * E)
		await demand(150n * E)
		expect(await capacity()).toBe(50n * E)
		await setCommitment(alice, 0n)
		expect(await capacity()).toBe(0n)
		await expect(demand(151n * E)).rejects.toThrow('Healthy commitment insufficient')
		// Giving up less frees the difference.
		await setCommitment(alice, 30n * E)
		expect(await capacity()).toBe(0n)
		await setCommitment(alice, 100n * E)
		expect(await capacity()).toBe(50n * E)
		await demand(200n * E)
	})

	test('a waiting request can be changed and cancelled at a stale price and while underwater, but not raised', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E, 100n)
		await setCommitment(alice, 0n)
		expect((await position(id)).queued).toBe(true)
		await expect(setCommitment(alice, 101n * E)).rejects.toThrow('Chosen health target unmet')
		await getAnvilWindowEthereum().advanceTime(101n)
		await expect(setCommitment(alice, 101n * E)).rejects.toThrow('Capital price stale')
		const started = await liquidationStarted(id)
		await setCommitment(alice, 60n * E)
		expect(await position(id)).toMatchObject({ queued: true, commitment: 100n * E, targetCommitment: 60n * E })
		await setCommitment(alice, 100n * E)
		expect(await position(id)).toMatchObject({ queued: false, rep: 105n * E, commitment: 100n * E, targetCommitment: 0n })
		// Cancelling adds no backing, so liquidation goes on.
		expect(started).toBeGreaterThan(0n)
		expect(await liquidationStarted(id)).toBe(started)
		// Keeping the commitment of a position without a request still needs the usual checks.
		await expect(setCommitment(alice, 100n * E)).rejects.toThrow('Capital price stale')
	})

	test('#2165 a request that is too large to run does not hold up a smaller one', async () => {
		const aliceId = await commit(alice, 400n * E, 180n * E)
		const bobId = await commit(bob, 100n * E, 20n * E)
		await demand(100n * E)
		await setCommitment(alice, 0n)
		expect((await position(aliceId)).commitment).toBe(180n * E)
		await setCommitment(bob, 0n)
		expect((await position(bobId)).commitment).toBe(0n)
		// Bob took 20 of the 100 that were spare. Alice lowers her request to the other 80 and gets it at once.
		await setCommitment(alice, 99n * E)
		expect(await position(aliceId)).toMatchObject({ queued: true, commitment: 180n * E, targetCommitment: 99n * E })
		await setCommitment(alice, 100n * E)
		expect(await position(aliceId)).toMatchObject({ queued: false, commitment: 100n * E, targetCommitment: 0n })
		expect(await healthy()).toBe(100n * E)
	})

	// Healthy capacity (carol's 100 ETH) stays below demand, so no queued reduction can execute and only the owner's own removal can act.
	const queueUnderwaterRequest = async (target: bigint) => {
		const id = await commit(alice, 105n * E, 100n * E)
		await commit(carol, 420n * E, 100n * E)
		// The shortage allows no free cut, so the whole reduction queues.
		await demand(200n * E)
		await price(2n * E)
		await setCommitment(alice, target)
		expect((await position(id)).commitment).toBe(100n * E)
		await demand(150n * E)
		return id
	}

	test('repeating a pending value while underwater removes unbacked commitment in place and completes the request at its target', async () => {
		const id = await queueUnderwaterRequest(50n * E)
		await setCommitment(alice, 50n * E)
		const account = await position(id)
		expect(account.commitment).toBe(50n * E)
		expect(account.queued).toBe(false)
		expect(account.targetCommitment).toBe(0n)
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('repeating a pending value while underwater removes unbacked commitment in place and keeps the rest waiting', async () => {
		const id = await queueUnderwaterRequest(45n * E)
		expect((await position(id)).queued).toBe(true)
		await setCommitment(alice, 45n * E)
		const account = await position(id)
		expect(account.commitment).toBe(50n * E)
		expect(account.queued).toBe(true)
		expect(account.targetCommitment).toBe(45n * E)
	})

	test('lowering never requires the saved health target', async () => {
		await setHealthTarget(alice, 12_000n)
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		// The pledge now misses the target by far. No spare exists, so the whole exit waits instead of reverting.
		await setCommitment(alice, 0n)
		expect((await position(id)).queued).toBe(true)
		expect((await position(id)).commitment).toBe(100n * E)
	})
})
