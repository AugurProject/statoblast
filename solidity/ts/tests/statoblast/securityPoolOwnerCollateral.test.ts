import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { collateralBalance } from './burnEvidence'

const alice = 0
const bob = 1
const keeper = 2

describe('Statoblast: owner-wide deposited collateral', () => {
	const f = useCapitalTestFixture((3n * E) / 5n, { priceDurationSeconds: 100_000n, funded: true })
	const { getAnvilWindowEthereum, client, timestamp, price, demand, fundFees, owner, position, ownerCollateral, liquidationStarted, readLedger, totals, deposit, withdraw, setCommitment, authorize, setHealthTarget, checkpoint, takeOver } = f
	const healthy = async () => (await totals()).healthy
	const earnedEth = async (provider: number, id: bigint) => (await owner(provider)).feesRawCollateral + (await position(id)).feesRawCollateral

	test('previously free deposited REP protects the owner without a separate allocation', async () => {
		await deposit(alice, 158n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await healthy()).toBe(100n * E)
		expect(await position(id)).toMatchObject({ rep: 158n * E, commitment: 100n * E })
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('a covering report ends liquidation and lets the owner deposit any amount again', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await liquidationStarted(id)).toBeGreaterThan(0n)
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect(await healthy()).toBe((200n * E) / 3n)
		await price(E)
		expect(await healthy()).toBe(100n * E)
		expect(await liquidationStarted(id)).toBe(0n)
		await deposit(alice, 1n)
		expect(await position(id)).toMatchObject({ commitment: 100n * E, rep: 105n * E + 1n })
		expect(await ownerCollateral(alice)).toEqual({ principal: 105n * E + 1n, commitment: 100n * E, withdrawable: 0n })
	})

	test('withdrawals stop at the owner collateral floor including a one-attoREP boundary', async () => {
		// 157.5 REP covers the commitment at 1.5 REP per ETH. The 20% buffer raises the floor to 196.875.
		const floor = (1_575n * E) / 8n
		await deposit(alice, floor + E / 2n)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		await price((3n * E) / 2n)
		expect(await ownerCollateral(alice)).toEqual({ principal: floor + E / 2n, commitment: 100n * E, withdrawable: E / 2n })
		await withdraw(alice, E / 2n)
		expect((await position(id)).rep).toBe(floor)
		expect(await ownerCollateral(alice)).toEqual({ principal: floor, commitment: 100n * E, withdrawable: 0n })
		await expect(withdraw(alice, 1n)).rejects.toThrow('Withdrawal uses safety buffer')
		expect(await healthy()).toBe(100n * E)
	})

	test('partial reduction retains all principal as backing for the remaining owner commitment', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(40n * E)
		await authorize(alice, 75n * E)
		expect(await position(id)).toMatchObject({ rep: 210n * E, commitment: 75n * E })
		await price(2n * E)
		expect(await healthy()).toBe(75n * E)
		await withdraw(alice, (105n * E) / 8n)
		expect((await position(id)).rep).toBe((1_575n * E) / 8n)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Withdrawal uses safety buffer')
	})

	test('a raise ends a pending reduction and needs the same checks as any raise', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 0n)
		await price(E)
		const waiting = await position(id)
		expect(waiting.queued).toBe(true)
		await expect(authorize(alice, 201n * E)).rejects.toThrow('Chosen health target unmet')
		await price(E, 5n)
		await getAnvilWindowEthereum().advanceTime(6n)
		await expect(authorize(alice, 150n * E)).rejects.toThrow('Capital price stale')
		// A refused raise leaves the request in place.
		expect(await position(id)).toEqual(waiting)
		await price(E)
		await authorize(alice, 150n * E)
		expect(await position(id)).toMatchObject({ rep: 210n * E, commitment: 150n * E, targetCommitment: 0n, queued: false })
	})

	test('fees stop while a commitment is partly backed and resume immediately on price recovery', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await demand(200n * E)
		await price((3n * E) / 2n)
		await fundFees(86400n * E)
		const fundedAt = await timestamp()
		await getAnvilWindowEthereum().advanceTime(100n)
		await price(E)
		const restoredAt = await timestamp()
		const priorAlice = await earnedEth(alice, a)
		const priorBob = await earnedEth(bob, b)
		// Alice backs two thirds of her commitment. Bob backs all of his and earns every fee.
		expect(priorAlice).toBe(0n)
		expect(priorBob).toBe((restoredAt - fundedAt) * E)
		await getAnvilWindowEthereum().advanceTime(100n)
		await checkpoint(alice)
		const laterAlice = (await earnedEth(alice, a)) - priorAlice
		const laterBob = (await earnedEth(bob, b)) - priorBob
		expect(laterAlice).toBe(laterBob)
		expect(laterBob).toBeGreaterThanOrEqual(50n * E)
		await deposit(alice, 53n * E)
		const resumedAlice = await earnedEth(alice, a)
		const resumedBob = await earnedEth(bob, b)
		await getAnvilWindowEthereum().advanceTime(100n)
		await checkpoint(alice)
		expect((await earnedEth(alice, a)) - resumedAlice).toBeGreaterThanOrEqual(50n * E)
		expect((await earnedEth(alice, a)) - resumedAlice).toBe((await earnedEth(bob, b)) - resumedBob)
	})

	test('a partial repair transfers a proportional pledged takeover reward without changing custody', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 200n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(1800n)
		await takeOver(keeper, id, 50n * E, 0n, 200n * E)
		const source = await position(id)
		const receiver = await position((await owner(keeper)).positionId)
		expect(receiver.rep).toBeGreaterThan(200n * E)
		expect(source.commitment).toBe(50n * E)
		expect(source.rep).toBeLessThan(105n * E)
		expect((await owner(alice)).freeAttoRep).toBe(0n)
		expect(source.rep + receiver.rep).toBe(305n * E)
	})

	test('a takeover pledges free REP only up to the signed limit and leaves the rest free', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 200n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(3601n)
		expect((await owner(keeper)).freeAttoRep).toBe(200n * E)
		expect((await owner(keeper)).positionId).toBe(0n)
		// Idle REP can grow after signing, for example from a reporter fee that a rival's small takeover credits.
		await takeOver(keeper, id, 50n * E, 0n, 200n * E - 1n)
		const receiver = await owner(keeper)
		expect(receiver.freeAttoRep).toBe(1n)
		expect((await position(receiver.positionId)).commitment).toBe(50n * E)
		const source = await position(id)
		expect(source.rep + (await position(receiver.positionId)).rep).toBe(305n * E - 1n)
		expect(await readLedger('totalFreeAttoRep')).toBe(1n)
	})

	test('an improved but still adverse price lets the owner restore at the new exact floor', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await healthy()).toBe((200n * E) / 3n)
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe((200n * E) / 3n)
		await price((5n * E) / 4n)
		const shortfall = (105n * E) / 4n
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(80n * E)
		await deposit(alice, shortfall)
		expect((await position(id)).rep).toBe(105n * E + shortfall)
		expect(await healthy()).toBe(100n * E)
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('an existing receiver with a queued reduction cannot assume active obligations', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 210n * E)
		const source = await authorize(alice, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await demand(200n * E)
		await setCommitment(keeper, 0n)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(3601n)
		const takeover = async () => takeOver(keeper, source, 50n * E, 0n, 0n)
		await expect(takeover()).rejects.toThrow('Receiver reduction pending')
		expect((await position(receiver)).commitment).toBe(100n * E)
		await deposit(keeper, 105n * E)
		await expect(takeover()).rejects.toThrow('Receiver reduction pending')
		expect((await position(receiver)).queued).toBe(true)
	})

	test('earnings remain claimable income and cannot conceal an undercollateralized commitment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await fundFees(86400n * E)
		await getAnvilWindowEthereum().advanceTime(200n)
		await price(2n * E)
		expect((await position(id)).feesRawCollateral).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(50n * E)
		expect(await ownerCollateral(alice)).toEqual({ principal: 105n * E, commitment: 100n * E, withdrawable: 0n })
		const before = await collateralBalance(client(), f.harness.address, client(alice).account.address)
		await writeContractAndWait(client(alice), () => client(alice).writeContract({ ...f.capital, functionName: 'claimEarnings', args: [client(alice).account.address] }))
		const after = await collateralBalance(client(), f.harness.address, client(alice).account.address)
		expect(after - before).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(50n * E)
		expect(await liquidationStarted(id)).toBeGreaterThan(0n)
	})

	test('withdrawing live collateral requires a fresh price while uncommitted owners can exit', async () => {
		await deposit(alice, 200n * E)
		await deposit(bob, 77n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(E, 5n)
		await getAnvilWindowEthereum().advanceTime(6n)
		expect(await ownerCollateral(alice)).toEqual({ principal: 200n * E, commitment: 100n * E, withdrawable: 0n })
		expect(await ownerCollateral(bob)).toEqual({ principal: 77n * E, commitment: 0n, withdrawable: 77n * E })
		await expect(withdraw(alice, 1n)).rejects.toThrow('Capital price stale')
		await withdraw(bob, 77n * E)
		expect((await owner(bob)).freeAttoRep).toBe(0n)
		expect((await position(id)).rep).toBe(200n * E)
	})

	test('a chosen health buffer constrains withdrawals without moving the liquidation floor', async () => {
		await deposit(alice, 147n * E)
		await setHealthTarget(alice, 13_000n)
		const id = await authorize(alice, 100n * E)
		await price(E)
		await demand(60n * E)
		// A target above the 125% withdrawal floor binds first.
		await withdraw(alice, (21n * E) / 2n)
		expect(await position(id)).toMatchObject({ rep: (273n * E) / 2n, commitment: 100n * E })
		expect((await owner(alice)).targetHealthFactorBps).toBe(13_000n)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
		await price((11n * E) / 10n)
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('fork snapshots include all committed owner principal while zero-commitment cash stays withdrawable', async () => {
		await deposit(alice, 105n * E)
		await authorize(alice, 100n * E)
		await deposit(alice, 53n * E)
		await deposit(bob, 77n * E)
		const forkTime = await timestamp()
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'setFork', args: [forkTime] }))
		// The harness plays the fork coordinator, which keeps the backing the ledger froze.
		expect(await client().readContract({ ...f.harness, functionName: 'frozenBackingAttoRep' })).toBe(158n * E)
		expect(await ownerCollateral(alice)).toEqual({ principal: 158n * E, commitment: 100n * E, withdrawable: 0n })
		await writeContractAndWait(client(), () => client().writeContract({ ...f.harness, functionName: 'exportChoice', args: [client(alice).account.address] }))
		await expect(withdraw(alice, 1n)).rejects.toThrow('Capital universe inactive')
		await withdraw(bob, 77n * E)
		expect((await owner(bob)).freeAttoRep).toBe(0n)
	})
})
