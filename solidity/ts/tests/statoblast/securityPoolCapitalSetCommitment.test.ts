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
	const { getAnvilWindowEthereum, client, price, demand, position, liquidationStarted, totals, deposit, setCommitment, authorize, setHealthTarget, tryExecuteReduction } = f
	const healthy = async () => (await totals()).healthy
	const reductionOrder = (id: bigint) => client().readContract({ ...f.commitments, functionName: 'reductionOrder', args: [id] })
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
		// Settlement neither adds backing nor gives Bob priority.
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

	test('a pending request is locked: repeating it keeps its place and any other value reverts', async () => {
		const id = await commit(alice, 210n * E, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 50n * E)
		// The owner can recheck the request without changing its place or processing others.
		await tryExecuteReduction(alice, id)
		const order = await reductionOrder(id)
		expect((await position(id)).queued).toBe(true)
		await setCommitment(alice, 50n * E)
		expect(await reductionOrder(id)).toBe(order)
		for (const other of [0n, 40n * E, 60n * E, 100n * E, 120n * E]) await expect(setCommitment(alice, other)).rejects.toThrow('Reduction pending')
		expect(await position(id)).toMatchObject({ queued: true, commitment: 100n * E, targetCommitment: 50n * E })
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

	test('repeating a pending value while underwater removes unbacked commitment in place and keeps the rest in its place in the queue', async () => {
		const id = await queueUnderwaterRequest(45n * E)
		const order = await reductionOrder(id)
		expect((await position(id)).queued).toBe(true)
		await setCommitment(alice, 45n * E)
		const account = await position(id)
		expect(account.commitment).toBe(50n * E)
		expect(account.queued).toBe(true)
		expect(await reductionOrder(id)).toBe(order)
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
