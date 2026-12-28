import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: linear liquidation auction', () => {
	const f = useCapitalTestFixture()
	const prepare = async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [100n * E] }))
		await f.price(2n * E)
		return source
	}
	const take = (source: bigint, commitment: bigint, minimumTakeoverReward: bigint) => writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, source, commitment, minimumTakeoverReward, 105n * E + 10n)))

	const takeWithSurplus = async (source: bigint, commitment: bigint) => writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, source, commitment, 0n, 10_000n * E)))

	const checkpoint = () => writeContractAndWait(f.client(3), () => f.client(3).writeContract({ ...f.capital, functionName: 'checkpoint' }))
	const settleAs = (offset: number, id: bigint) => writeContractAndWait(f.client(offset), () => f.client(offset).writeContract({ ...f.capital, functionName: 'settleFreeCut', args: [id] }))
	const settle = async (id: bigint) => {
		const { owner } = await f.position(id)
		await settleAs(
			[0, 1, 2, 3].findIndex(offset => f.client(offset).account.address.toLowerCase() === owner.toLowerCase()),
			id,
		)
	}

	test.each([72n, 1800n, 3600n, 5400n, 7200n])('a severe shortage vests the pledge linearly from zero to the whole over two hours (%s seconds)', async elapsed => {
		const source = await prepare()
		const started = (await f.client().getBlock()).timestamp
		await f.getAnvilWindowEthereum().setTime(started + elapsed - 1n)
		await take(source, 100n * E, 0n)
		const expected = (105n * E * elapsed) / 7200n
		expect((await f.position(source)).rep).toBe(105n * E - expected)
		expect((await f.position((await f.owner(2)).positionId)).rep).toBe(105n * E + expected)
	})

	test('a covering report ends a stale auction and a new breach starts fresh', async () => {
		const id = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await f.price(E)
		const started = () => f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [id] })
		expect(BigInt(await started())).toBe(0n)
		await f.price(2n * E)
		expect(BigInt(await started())).toBe((await f.client().getBlock()).timestamp)
	})

	test('fully reserved active backing supports demand without processing pending positions', async () => {
		await f.fundOwners()
		for (const owner of [0, 1, 2]) {
			await f.deposit(owner, 105n * E)
			await f.authorize(owner, 100n * E)
		}
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [amount] }))
		await demand(100n * E)
		await f.price(2n * E)
		const capacity = () => f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })
		expect(await capacity()).toBeGreaterThan(19n * E)
		await demand(119n * E)
		await expect(demand(120n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await checkpoint()
		await writeContractAndWait(f.client(3), () => f.client(3).writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [0n] }))
		for (const id of [1n, 2n, 3n]) expect(await f.position(id)).toMatchObject({ commitment: 100n * E, rep: 105n * E })
		await f.price(3n * E)
		expect(await capacity()).toBe(0n)
		await f.price(2n * E)
		expect(await capacity()).toBeGreaterThan(E / 2n)
	})

	test('a second adverse report reprices a fully covered cut without exposing the pledge', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await f.price(3n * E)
		await expect(take(source, 50n * E, 0n)).rejects.toThrow('Backing already covers demand')
		expect((await f.position(source)).commitment).toBe(100n * E)
		await settle(source)
		expect(await f.position(source)).toMatchObject({ commitment: (100n * E) / 3n, rep: 105n * E })
	})

	test('the last owner can settle a free cut directly after expiry without working through earlier positions', async () => {
		await f.fundOwners()
		for (const owner of [0, 1, 2]) {
			await f.deposit(owner, 105n * E)
			await f.authorize(owner, 100n * E)
		}
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'isPriceValid' })).toBe(false)
		await settle(3n)
		expect(await f.position(3n)).toMatchObject({ commitment: 50n * E, rep: 105n * E })
		for (const id of [1n, 2n]) expect((await f.position(id)).commitment).toBe(100n * E)
		expect((await f.position(3n)).feesRawCollateral).toBe(0n)
	})

	test.each([
		{ units: 1n, spare: 1n },
		{ units: 4n, spare: 4n },
		{ units: 8n, spare: 2n },
	])('settlement skips an incomplete repair for a $units-minimum commitment with $spare minimums available', async ({ units, spare }) => {
		const minimum = E / 1000n
		const commitment = units * minimum
		await f.fundOwners()
		await f.deposit(0, (commitment * 105n) / 100n)
		const id = await f.authorize(0, commitment)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [commitment - spare * minimum] }))
		await f.price(8n * E)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] })
		const before = await terms()
		expect(before[2]).toBeGreaterThan(0n)
		await settle(id)
		expect([...(await terms())]).toEqual([before[0], before[1], before[2], before[3] + 1n, ...before.slice(4)])
		expect((await f.position(id)).commitment).toBe(commitment)
	})

	test('settlement skips a partial allowance below the minimum without ending liquidation', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [100n * E - 1n] }))
		await f.price(2n * E)
		await settle(source)
		expect((await f.position(source)).commitment).toBe(100n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBeGreaterThan(0n)
	})

	test.each([true, false])('after an owner cut, a subminimum allowance survives only for an exact repair (exact=%s)', async exact => {
		const minimum = E / 1000n
		await f.fundOwners()
		await f.deposit(0, (105n * minimum) / 10n)
		const id = await f.authorize(0, 10n * minimum)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [8n * minimum] }))
		await f.price(exact ? (5n * E) / 4n : 2n * E)
		await f.authorize(0, (17n * minimum) / 2n)
		expect((await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] }))[2]).toBe(exact ? minimum / 2n : 2n * minimum)
		await settle(id)
		expect((await f.position(id)).commitment).toBe(exact ? 8n * minimum : 10n * minimum)
	})

	test('an exit after recovery needs no action on a dormant minimum-sized position', async () => {
		const minimum = E / 1000n
		await f.fundOwners()
		// The position keeps a safety buffer, so the pool can still cover demand without the exiting owner.
		await f.deposit(0, (minimum * 132n) / 100n)
		const source = await f.authorize(0, minimum)
		await f.deposit(1, 210n * E)
		const exit = await f.authorize(1, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [minimum] }))
		await f.price(2n * E)
		await f.authorize(1, 0n)
		await f.price(E)
		await writeContractAndWait(f.client(1), () => f.client(1).writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [exit] }))
		expect((await f.position(exit)).commitment).toBe(0n)
		expect((await f.position(source)).commitment).toBe(minimum)
	})

	test.each([1n, 3n])('zero support at %s minimums permitted through a voluntary queue exit when demand is zero', async units => {
		const minimum = E / 1000n
		const commitment = units * minimum
		await f.fundOwners()
		const rep = (commitment * 105n) / 100n
		await f.deposit(0, rep)
		const source = await f.authorize(0, commitment)
		await f.price((1n << 254n) - 1n)
		await settle(source)
		expect(await f.position(source)).toMatchObject({ commitment, rep })
		await f.authorize(0, 0n)
		expect(await f.position(source)).toMatchObject({ commitment: 0n, releasedRep: rep })
	})

	test('settlement cannot consume a fractional share or change another quote', async () => {
		const source = await prepare()
		await f.deposit(1, 210n * E)
		const later = await f.authorize(1, 100n * E)
		await f.price(4n * E)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] })
		const before = await terms()
		await settle(later)
		await settle(later)
		expect((await f.position(later)).commitment).toBe(100n * E)
		expect([...(await terms())]).toEqual([before[0], before[1], before[2], before[3] + 2n, ...before.slice(4)])
		expect((await f.position(source)).commitment).toBe(100n * E)
	})

	test('a rival cannot cut an unqueued position, by settlement or by takeover', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 1000n * E)
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 600n)] }))
		for (const expired of [false, true]) {
			if (expired) await f.getAnvilWindowEthereum().advanceTime(601n)
			await expect(settleAs(2, source)).rejects.toThrow('Only the owner can cut commitment')
			await expect(take(source, 100n * E, 0n)).rejects.toThrow('Backing already covers demand')
		}
		// The recovered price covers the whole commitment again.
		await f.price(E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		expect(await f.position(source)).toMatchObject({ commitment: 100n * E, rep: 105n * E })
	})

	test('anyone can cut an idle queued position at a fresh price to unblock a later exit', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const idle = await f.authorize(0, 100n * E)
		await f.deposit(1, 315n * E)
		const exit = await f.authorize(1, 100n * E)
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [amount] }))
		await demand(200n * E)
		await f.authorize(0, 40n * E)
		await f.authorize(1, 60n * E)
		const accept = async (seconds: bigint) => writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + seconds)] }))
		await accept(600n)
		await demand(90n * E)
		const execute = (id: bigint) => writeContractAndWait(f.client(3), () => f.client(3).writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [id] }))
		// The idle request cannot execute while liquidating, and still reserves more than the 50 spare.
		await execute(idle)
		await execute(exit)
		expect((await f.position(idle)).commitment).toBe(100n * E)
		expect((await f.position(exit)).commitment).toBe(100n * E)
		await f.getAnvilWindowEthereum().advanceTime(601n)
		await expect(settleAs(3, idle)).rejects.toThrow('Only the owner can cut commitment')
		await accept(600n)
		await settleAs(3, idle)
		expect(await f.position(idle)).toMatchObject({ commitment: 50n * E, targetCommitment: 40n * E, rep: 105n * E })
		await execute(exit)
		expect((await f.position(exit)).commitment).toBe(60n * E)
	})

	test('a restarted reward clock ignores the rewards paid before the pool recovered', async () => {
		const source = await prepare()
		await f.deposit(2, 1000n * E)
		await f.getAnvilWindowEthereum().advanceTime(3600n)
		await takeWithSurplus(source, 10n * E)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] })
		const status = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationStatus', args: [source] })
		const trigger = (await terms())[0]
		expect((await terms())[4]).toBeGreaterThan(0n)
		// The pool covers demand for a while, then a worse report opens a new shortage.
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [40n * E] }))
		await f.price(2n * E)
		await f.price(4n * E)
		const restarted = (await f.client().getBlock()).timestamp
		expect(await terms()).toMatchObject({ 0: trigger, 3: 0n, 4: 0n })
		expect([...(await status())]).toEqual([restarted, 0n])
		await f.getAnvilWindowEthereum().setTime(restarted + 1799n)
		const before = (await f.position(source)).rep
		await takeWithSurplus(source, 10n * E)
		const paid = before - (await f.position(source)).rep
		expect(paid).toBeGreaterThan(0n)
		expect((await terms())[4]).toBe(paid)
	})

	test.each([false, true])('repeated reports and queued exits cannot consume another position’s share (reverse order %s)', async reverse => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		await f.deposit(1, 105n * E)
		const first = await f.authorize(0, 100n * E)
		const second = await f.authorize(1, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [150n * E] }))
		await f.price(2n * E)
		const allowance = async (id: bigint) => (await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] }))[2]
		const share = await allowance(first)
		expect(share).toBeLessThanOrEqual(25n * E)
		expect(share).toBeGreaterThanOrEqual(25n * E - 2n)
		expect(await allowance(second)).toBe(share)
		await f.price(3n * E)
		await f.authorize(reverse ? 1 : 0, 0n)
		await f.price(3n * E)
		expect(await allowance(reverse ? first : second)).toBe(share)
		await f.authorize(reverse ? 0 : 1, 0n)
		for (const id of [first, second]) {
			expect((await f.position(id)).commitment).toBe(100n * E)
			expect(await allowance(id)).toBe(share)
		}
	})

	test('a partial funded fill cannot spend the full cut before a repeat report', async () => {
		const source = await prepare()
		await f.deposit(1, 105n * E)
		await f.price(E)
		const second = await f.authorize(1, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [150n * E] }))
		await f.price(2n * E)
		const peerShare = async () => (await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [second] }))[2]
		const before = await peerShare()
		const started = (await f.client().getBlock()).timestamp
		await f.getAnvilWindowEthereum().setTime(started + 3599n)
		// Half the principal has vested, so a full transfer would leave 25 units backed.
		const cut = (before * E) / (75n * E - before)
		await take(source, E, 0n)
		expect((await f.position(source)).commitment).toBe(99n * E - cut)
		await f.price(2n * E)
		expect(await peerShare()).toBeGreaterThanOrEqual(before)
	})

	test('each new price shares available spare across all current deficits', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		await f.deposit(1, 210n * E)
		await f.deposit(2, 210n * E)
		const small = await f.authorize(0, 100n * E)
		const large = await f.authorize(1, 200n * E)
		const later = await f.authorize(2, 100n * E)
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [amount] }))
		const share = async (id: bigint) => (await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] }))[2]
		await demand(325n * E)
		await f.price(2n * E)
		const first = await share(small)
		const second = await share(large)
		expect(first).toBeGreaterThanOrEqual(25n * E - 2n)
		expect([0n, 1n]).toContain(second - first * 2n)
		expect(await share(later)).toBe(0n)
		await demand(315n * E)
		await f.price(4n * E)
		const shares = await Promise.all([small, large, later].map(share))
		for (const [i, weight] of [75n, 150n, 50n].entries()) expect(shares[i]).toBe((weight * 85n * E * E) / (275n * E + 2n))
		expect(shares.reduce((sum, amount) => sum + amount, 0n)).toBeLessThanOrEqual(85n * E)
	})

	test('a partially recovered pool sells only current backing and settlement preserves it', async () => {
		await f.fundOwners()
		await f.deposit(0, (1575n * E) / 10n)
		await f.deposit(1, 105n * E)
		const id = await f.authorize(0, 100n * E)
		const other = await f.authorize(1, 100n * E)
		await f.price(2n * E)
		await f.price((15n * E) / 10n)
		// The 250 backing units after the security multiplier, one safety buffer beyond the price, less one unit of rounding.
		const limit = (400n * E) / 3n - 1n
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [amount] }))
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(limit)
		await settle(id)
		expect((await f.position(id)).commitment).toBe(100n * E)
		await settle(other)
		expect((await f.position(other)).commitment).toBe((200n * E) / 3n)
		await expect(demand(limit + 1n)).rejects.toThrow('Healthy commitment insufficient')
	})

	test('an exit uses restored capacity before anyone settles', async () => {
		await f.fundOwners()
		await f.deposit(0, (1575n * E) / 10n)
		await f.deposit(1, 105n * E)
		await f.deposit(2, 315n * E)
		const id = await f.authorize(0, 100n * E)
		const other = await f.authorize(1, 100n * E)
		const exit = await f.authorize(2, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [125n * E] }))
		await f.price(2n * E)
		await f.price((15n * E) / 10n)
		await f.authorize(2, 0n)
		expect((await f.position(exit)).commitment).toBe(0n)
		await settle(id)
		await settle(other)
		expect((await f.position(id)).commitment).toBe(100n * E)
		expect((await f.position(other)).commitment).toBe((200n * E) / 3n)
	})

	test('a purchase cannot borrow a queued exit after recovery', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		await f.deposit(1, 210n * E)
		const source = await f.authorize(0, 100n * E)
		const exit = await f.authorize(1, 100n * E)
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [amount] }))
		await demand(60n * E)
		await f.price(2n * E)
		await f.authorize(1, 0n)
		expect((await f.position(exit)).commitment).toBe(100n * E)
		await f.price(E)
		await demand(40n * E)
		await expect(demand(80n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(80n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [exit] }))
		expect((await f.position(exit)).commitment).toBe(0n)
		expect((await f.position(source)).commitment).toBe(100n * E)
		await settle(source)
		expect((await f.position(source)).commitment).toBe(100n * E)
	})

	test('a purchase can use recovered backing and a later exit waits for demand to fall', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const id = await f.authorize(0, 100n * E)
		await f.deposit(1, 210n * E)
		const exit = await f.authorize(1, 100n * E)
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [amount] }))
		await demand(100n * E)
		await f.price(2n * E)
		await f.price(E)
		await expect(demand(180n * E + 1n)).rejects.toThrow('Healthy commitment insufficient')
		await demand(180n * E)
		expect((await f.position(id)).commitment).toBe(100n * E)
		await settle(id)
		await f.authorize(1, 0n)
		expect((await f.position(exit)).commitment).toBe(100n * E)
		expect(await f.position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		await demand(80n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [exit] }))
		expect((await f.position(exit)).commitment).toBe(0n)
	})

	test('a position cannot receive its own funded takeover', async () => {
		const id = await prepare()
		await expect(writeContractAndWait(f.client(), async () => f.client().sendTransaction(await takeoverRequest(f.client(), f.capital.address, id, 100n * E, 0n, 0n)))).rejects.toThrow('Cannot take over own position')
	})

	test('pre-trigger deposits protect principal and recovery reopens the exit queue', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const protectedId = await f.authorize(0, 100n * E)
		await f.deposit(0, 105n * E)
		await f.deposit(1, 105n * E)
		const source = await f.authorize(1, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [200n * E] }))
		await f.price(2n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [protectedId] })).toBe(0n)
		await f.price(E)
		await f.authorize(1, 100n * E)
		await f.authorize(1, 0n)
		await f.deposit(3, 210n * E)
		await f.authorize(3, 200n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [source] }))
		expect((await f.position(source)).commitment).toBe(0n)
		await expect(take(source, 100n * E, 105n * E)).rejects.toThrow('Adverse observation missing')
	})

	test('a full deposit covers both prices without changing the queued reduction', async () => {
		const source = await prepare()
		await f.authorize(0, 0n)
		const queued = await f.position(source)
		const order = () => f.client().readContract({ ...f.commitments, functionName: 'reductionOrder', args: [source] })
		const before = await order()
		await f.price(3n * E)
		await f.deposit(0, 210n * E - 1n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBeGreaterThan(0n)
		expect(await order()).toBe(before)
		await f.deposit(0, 1n)
		expect(await f.position(source)).toMatchObject({ rep: 315n * E, commitment: 100n * E, batch: queued.batch, targetCommitment: 0n })
		expect(await order()).toBe(before)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		await expect(take(source, 100n * E, 0n)).rejects.toThrow('Adverse observation missing')
	})

	test('a proportional cut prices each partial fill on the remaining gap without subtracting earlier payments twice', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [51n * E] }))
		await f.price(2n * E)
		const started = (await f.client().getBlock()).timestamp
		await f.getAnvilWindowEthereum().setTime(started + 1799n)
		// 2.1 REP of shortfall vests a quarter of its 4.2 REP maximum after 30 minutes. Taking one
		// of the 1.5 units needed for a full repair earns exactly 0.7 REP.
		await take(source, E, 0n)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] })
		const cut = (49n * E * 2n) / 3n
		expect([...(await terms())]).toEqual([2n * E, 2n * E, 49n * E - cut, 1800n, (7n * E) / 10n, zeroAddress, 0n, 0n])
		const first = await f.position(source)
		expect(first.commitment).toBe(99n * E - cut)
		expect(105n * E - first.rep).toBe((7n * E) / 10n)
		await f.getAnvilWindowEthereum().setTime(started + 5399n)
		// The 0.7 REP gap now vests three quarters of its 1.4 REP maximum. The full repair requires
		// ceil(1.75 / 2.1) units. The earlier 0.7 REP is already reflected.
		const requested = (4n * E) / 10n
		const full = (5n * E + 5n) / 6n
		const expectedReward = (((105n * E) / 100n) * requested) / full
		await take(source, requested, expectedReward)
		const remaining = await f.position(source)
		expect(first.rep - remaining.rep).toBe(expectedReward)
		expect(first.commitment - remaining.commitment).toBe(requested + ((49n * E - cut) * requested) / full)
		await f.getAnvilWindowEthereum().advanceTime(2000n)
		const cap = 2n * (((remaining.commitment - (await terms())[2]) * 21n) / 10n - remaining.rep)
		await expect(take(source, remaining.commitment, cap + 1n)).rejects.toThrow('Takeover reward below minimum')
		await take(source, remaining.commitment, cap)
		const retained = (await f.position(source)).rep
		expect(retained).toBe(remaining.rep - cap)
		expect(retained).toBeGreaterThan(100n * E)
		expect(retained + (await f.position((await f.owner(2)).positionId)).rep).toBe(210n * E)
	})

	test('restoring the remainder after a paid fill preserves previous transfers and rewards', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(1800n)
		await take(source, E, 1n)
		const receiver = (await f.owner(2)).positionId
		const received = await f.position(receiver)
		expect(received.rep).toBeGreaterThan(105n * E)
		const remainder = await f.position(source)
		const needed = (remainder.commitment * 21n) / 10n - remainder.rep
		await f.deposit(0, needed - 1n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBeGreaterThan(0n)
		await f.deposit(0, 1n)
		expect(await f.position(receiver)).toEqual(received)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(0n)
		await expect(take(source, E, 0n)).rejects.toThrow('Adverse observation missing')
	})

	test('a one-unit transfer cannot disable owner recovery', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		await f.authorize(2, 10n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [110n * E] }))
		await f.price(2n * E)
		await take(source, 1n, 0n)
		expect(await f.position(source)).toMatchObject({ rep: 105n * E, commitment: 100n * E - 1n })
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(0n)
		await f.deposit(0, 105n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		expect((await f.position((await f.owner(2)).positionId)).commitment).toBe(10n * E + 1n)
	})

	test('both targets can repair without payment after demand falls', async () => {
		await f.fundOwners()
		for (const owner of [0, 1]) {
			await f.deposit(owner, 105n * E)
			await f.authorize(owner, 100n * E)
		}
		const first = (await f.owner(0)).positionId
		const second = (await f.owner(1)).positionId
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [amount] }))
		await demand(150n * E)
		await f.price(2n * E)
		await demand(0n)
		const allowance = async (id: bigint) => (await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] }))[2]
		const share = await allowance(first)
		expect(share).toBe(50n * E)
		await f.deposit(0, 105n * E)
		expect(await allowance(first)).toBe(0n)
		expect(await allowance(second)).toBe(share)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await expect(take(second, 100n * E, 0n)).rejects.toThrow('Backing already covers demand')
		await settle(second)
		expect(await f.position(second)).toMatchObject({ rep: 105n * E, commitment: 50n * E })
	})

	test('a receiver cannot collect stale rewards after recovery', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		const receiver = await f.authorize(2, 50n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [150n * E] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await expect(take(source, 100n * E, 105n * E)).rejects.toThrow('Receiver collateral insufficient')
		await f.price(E)
		await expect(take(source, 100n * E, 105n * E)).rejects.toThrow('Adverse observation missing')
		expect(await f.position(receiver)).toMatchObject({ rep: 105n * E, commitment: 50n * E })
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [receiver] })).toBe(0n)
	})

	test('at two hours the entire principal and commitment move to the funded receiver vault, with no wallet payout', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(7201n)
		const wallet = await f.client().readContract({ ...f.token, functionName: 'balanceOf', args: [f.client(2).account.address] })
		const custody = await f.client().readContract({ ...f.token, functionName: 'balanceOf', args: [f.capital.address] })
		await take(source, 100n * E, 105n * E)
		expect(await f.position(source)).toMatchObject({ rep: 0n, commitment: 0n })
		expect(await f.position((await f.owner(2)).positionId)).toMatchObject({ rep: 210n * E, commitment: 100n * E })
		expect((await f.owner(2)).freeAttoRep).toBe(0n)
		expect(await f.client().readContract({ ...f.token, functionName: 'balanceOf', args: [f.client(2).account.address] })).toBe(wallet)
		expect(await f.client().readContract({ ...f.token, functionName: 'balanceOf', args: [f.capital.address] })).toBe(custody)
		await expect(writeContractAndWait(f.client(2), () => f.client(2).writeContract({ ...f.capital, functionName: 'withdrawPrincipal', args: [E, f.client(2).account.address] }))).rejects.toThrow('Owner collateral too low')
	})

	test('maximum terms remain available after two hours instead of expiring', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(7n * 86400n)
		await take(source, 100n * E, 105n * E)
		expect(await f.position((await f.owner(2)).positionId)).toMatchObject({ rep: 210n * E, commitment: 100n * E })
	})

	test('a receiver cannot take a takeover reward without enough backing for the resulting commitment', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(7201n)
		const before = await f.position(source)
		await expect(writeContractAndWait(f.client(1), async () => f.client(1).sendTransaction(await takeoverRequest(f.client(1), f.capital.address, source, 100n * E, 105n * E, 0n)))).rejects.toThrow('Receiver collateral insufficient')
		expect(await f.position(source)).toEqual(before)
	})

	test('partial fills cannot repeatedly collect the same half-hour vested principal', async () => {
		const source = await prepare()
		await f.deposit(2, 10n)
		await f.getAnvilWindowEthereum().advanceTime(1800n)
		for (const amount of [25n * E, 10n * E]) {
			await take(source, amount, 0n)
			const current = await f.position(source)
			const paid = await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })
			const started = await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })
			const elapsed = (await f.client().getBlock()).timestamp - started
			expect(paid).toBe(105n * E - current.rep)
			expect(paid).toBeLessThanOrEqual((105n * E * elapsed) / 7200n)
			expect(current.rep + (await f.position((await f.owner(2)).positionId)).rep).toBe(210n * E + 10n)
		}
		const remainder = await f.position(source)
		await take(source, remainder.commitment, 0n)
		const healed = await f.position(source)
		expect(healed.maxHealthyPrice).toBeGreaterThanOrEqual(2n * E)
	})

	test('a worse report prices the entire repair at the current conservative price', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(900n)
		await f.price(3n * E)
		await f.getAnvilWindowEthereum().advanceTime(300n)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] })
		expect((await terms()).conservative).toBe(3n * E)
		await expect(take(source, 100n * E, 0n)).rejects.toThrow('Receiver collateral insufficient')
		await f.deposit(2, 210n * E)
		await writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, source, 100n * E, 0n, 315n * E)))
		const remaining = await f.position(source)
		expect(remaining.commitment).toBeGreaterThan(0n)
		expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(3n * E)
		expect((await terms()).conservative).toBe(0n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(0n)
	})

	test('a started auction can be fully taken over after expiry', async () => {
		const source = await prepare()
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'isPriceValid' })).toBe(false)
		await take(source, 100n * E, 105n * E)
		expect(await f.position(source)).toMatchObject({ rep: 0n, commitment: 0n })
	})

	test('a covering report after expiry cancels the original auction', async () => {
		const source = await prepare()
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await f.price(E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationElapsed', args: [source] })).toBe(0n)
		await expect(take(source, 100n * E, 105n * E)).rejects.toThrow('Adverse observation missing')
		await f.deposit(0, 1n)
		expect(await f.position(source)).toMatchObject({ rep: 105n * E + 1n, commitment: 100n * E })
	})

	test('a covering report cancels a previously available free cut and preserves the recovered backing (#2082, #2086)', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		// Half of the commitment is spare at the trigger price.
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [50n * E] }))
		await f.price(2n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).not.toBe(0n)
		expect((await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] }))[2]).toBe(50n * E)
		await f.price(E)
		await expect(take(source, 25n * E, 0n)).rejects.toThrow('Adverse observation missing')
		await settle(source)
		expect(await f.position(source)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect(await f.client().readContract({ ...f.capital, functionName: 'remainingActiveCapacity' })).toBe(30n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(0n)
	})

	test('an expired healthy quote cannot authorize takeover without an adverse observation', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(0n)
		await expect(take(source, 100n * E, 0n)).rejects.toThrow('Adverse observation missing')
		expect(await f.position(source)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
	})

	test('a renewal preserves elapsed time and earlier partial takeover rewards', async () => {
		const source = await prepare()
		await f.deposit(2, 10n)
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		const started = await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })
		await f.getAnvilWindowEthereum().advanceTime(900n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'isPriceValid' })).toBe(false)
		await take(source, 25n * E, 0n)
		const paid = await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })
		expect(paid).toBeGreaterThan(0n)
		expect(paid).toBe(105n * E - (await f.position(source)).rep)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(started)
		await f.getAnvilWindowEthereum().advanceTime(1000n)
		for (const price of [2n * E, 3n * E, 2n * E]) {
			await f.price(price)
			expect([...(await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] }))]).toEqual([2n * E, price, 0n, (await f.client().getBlock()).timestamp - started, paid, zeroAddress, 0n, 0n])
			expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe(started)
			expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(paid)
		}
		const beforeGap = await f.client().readContract({ ...f.capital, functionName: 'liquidationElapsed', args: [source] })
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationElapsed', args: [source] })).toBeGreaterThanOrEqual(beforeGap + 7200n)
		await f.price(2n * E)
		const resumed = await f.client().readContract({ ...f.capital, functionName: 'liquidationElapsed', args: [source] })
		expect(resumed).toBeGreaterThanOrEqual(beforeGap + 7200n)
		expect(await f.client().readContract({ ...f.capital, functionName: 'takeoverRewardPaidAttoRep', args: [source] })).toBe(paid)
		const remaining = await f.position(source)
		await take(source, remaining.commitment, remaining.rep)
		expect(await f.position(source)).toMatchObject({ rep: 0n, commitment: 0n })
		expect((await f.position((await f.owner(2)).positionId)).rep).toBe(210n * E + 10n)
	})
})
