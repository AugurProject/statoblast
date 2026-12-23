import { describe, expect, test } from 'bun:test'
import { securityPoolTakeoverRewardFloor } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

const OWNER = 0
const REPORTER = 1
const KEEPER = 2
const PLEDGE = 105n * E
const VESTING = 7200n

describe('Statoblast: partial repair deposits', () => {
	const f = useCapitalTestFixture()
	const setDemand = (demand: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [demand] }))
	/** The owner pledges 105 REP to 100 collateral, and the reported price sets how severe the shortage is. */
	const prepare = async (price: bigint, demand = 100n * E) => {
		await f.fundOwners()
		await f.deposit(OWNER, PLEDGE)
		const id = await f.authorize(OWNER, 100n * E)
		await f.deposit(KEEPER, 5_000n * E)
		await setDemand(demand)
		await f.price(price)
		return { id, started: (await f.client().getBlock()).timestamp }
	}
	const terms = async (id: bigint) => {
		const [liquidation, conservative, spare, elapsed, paid, reporter, reporterBudget, repairDeposits] = await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] })
		return { liquidation, conservative, spare, elapsed, paid, reporter, reporterBudget, repairDeposits }
	}
	const clock = (id: bigint) => f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [id] })
	/** REP that backs 100 collateral at `price` with the fixture's 1.05 security multiplier. */
	const backingAt = (price: bigint) => 105n * price
	const take = async (id: bigint, commitment: bigint) => writeContractAndWait(f.client(KEEPER), async () => f.client(KEEPER).sendTransaction(await takeoverRequest(f.client(KEEPER), f.capital.address, id, commitment, 0n, 5_000n * E)))
	const takeAt = async (id: bigint, commitment: bigint, time: bigint) => {
		await f.getAnvilWindowEthereum().setTime(time - 1n)
		await take(id, commitment)
	}

	test.each([1n, 10n * E, 95n * E])('a severe shortage still costs at most the original pledge after a deposit of %s', async added => {
		// At a price of 5 the 105 REP pledge backs about a fifth of the commitment, so the pledge caps the payout.
		const { id, started } = await prepare(5n * E)
		await f.deposit(OWNER, added)
		expect(await clock(id)).toBe(started)
		expect(await terms(id)).toMatchObject({ paid: 0n, repairDeposits: added })
		await takeAt(id, 100n * E, started + VESTING)
		const left = (await f.position(id)).rep + (await f.owner(OWNER)).freeAttoRep
		expect(left).toBeGreaterThanOrEqual(added)
		expect(left).toBeLessThanOrEqual(added + 1n)
	})

	test('a deposit into a mild shortage lowers the maximum loss without restarting the clock', async () => {
		const { id, started } = await prepare((12n * E) / 10n)
		const shortfall = backingAt((await terms(id)).conservative) - PLEDGE
		expect(2n * shortfall).toBeLessThan(PLEDGE)
		const added = shortfall / 2n
		await f.deposit(OWNER, added)
		expect(await clock(id)).toBe(started)
		await takeAt(id, 100n * E, started + VESTING)
		const lost = PLEDGE + added - (await f.position(id)).rep - (await f.owner(OWNER)).freeAttoRep
		// Twice the remaining shortfall, which is half of what the owner would have lost.
		expect(lost).toBeGreaterThanOrEqual(2n * (shortfall - added) - 2n)
		expect(lost).toBeLessThanOrEqual(2n * (shortfall - added) + 2n)
	})

	test('payments made before a deposit still count towards the maximum', async () => {
		const { id, started } = await prepare(5n * E)
		await takeAt(id, 25n * E, started + VESTING / 2n)
		const { paid } = await terms(id)
		expect(paid).toBeGreaterThan(0n)
		await f.deposit(OWNER, 10n * E)
		expect(await terms(id)).toMatchObject({ paid, repairDeposits: 10n * E })
		await takeAt(id, 75n * E, started + VESTING)
		const lost = PLEDGE + 10n * E - (await f.position(id)).rep - (await f.owner(OWNER)).freeAttoRep
		expect(lost).toBeLessThanOrEqual(PLEDGE)
	})

	test('several deposits end liquidation once they add up to full backing', async () => {
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setPriceError', args: [500_000n] }))
		const { id, started } = await prepare(2n * E)
		const shortfall = backingAt((await terms(id)).conservative) - PLEDGE
		// The position clears the liquidation price here, but not the higher repair price.
		const atTrigger = backingAt((await terms(id)).liquidation) - PLEDGE
		expect(atTrigger).toBeLessThan(shortfall)
		await f.deposit(OWNER, atTrigger)
		expect(await clock(id)).toBe(started)
		await f.getAnvilWindowEthereum().advanceTime(600n)
		await f.deposit(OWNER, shortfall - atTrigger - 1n)
		expect(await clock(id)).toBe(started)
		expect((await terms(id)).repairDeposits).toBe(shortfall - 1n)
		await f.deposit(OWNER, 1n)
		expect(await clock(id)).toBe(0n)
	})

	test('a later report keeps the clock and deposits while short, and a new shortage starts without them', async () => {
		const { id, started } = await prepare(2n * E)
		await f.deposit(OWNER, 10n * E)
		await f.price(3n * E)
		expect(await clock(id)).toBe(started)
		expect((await terms(id)).repairDeposits).toBe(10n * E)
		await f.price(E)
		expect(await clock(id)).toBe(0n)
		await f.price(5n * E)
		const restarted = (await f.client().getBlock()).timestamp
		expect(await clock(id)).toBe(restarted)
		expect(await terms(id)).toMatchObject({ paid: 0n, repairDeposits: 0n })
		// The earlier deposit is ordinary pledged REP in the new shortage.
		await takeAt(id, 100n * E, restarted + VESTING)
		expect((await f.position(id)).rep + (await f.owner(OWNER)).freeAttoRep).toBeLessThanOrEqual(1n)
	})

	test('a deposit that lets the pool cover demand stops takeovers', async () => {
		const { id } = await prepare(2n * E, 60n * E)
		await f.getAnvilWindowEthereum().advanceTime(VESTING)
		await f.deposit(OWNER, 30n * E)
		expect(await clock(id)).toBeGreaterThan(0n)
		await expect(take(id, 100n * E)).rejects.toThrow('Backing already covers demand')
	})

	test('a new shortage after the pool covered demand restarts the reward and counts earlier deposits as pledge', async () => {
		const { id, started } = await prepare(2n * E, 60n * E)
		await f.getAnvilWindowEthereum().advanceTime(VESTING)
		await f.deposit(OWNER, 30n * E)
		expect(await clock(id)).toBe(started)
		await f.price(10n * E)
		const restarted = (await f.client().getBlock()).timestamp
		expect(await clock(id)).toBe(restarted)
		expect(await terms(id)).toMatchObject({ paid: 0n, repairDeposits: 0n })
		await f.deposit(OWNER, 5n * E)
		expect((await terms(id)).repairDeposits).toBe(5n * E)
		await takeAt(id, 100n * E, restarted + 60n)
		const lost = PLEDGE + 35n * E - (await f.position(id)).rep - (await f.owner(OWNER)).freeAttoRep
		expect(lost).toBeLessThanOrEqual(((PLEDGE + 30n * E) * 60n) / VESTING)
	})

	test('a trace deposit cannot cancel a takeover signed at the default floor', async () => {
		const { id, started } = await prepare((12n * E) / 10n)
		const quoted = 2n * (backingAt((await terms(id)).conservative) - PLEDGE)
		const signed = await takeoverRequest(f.client(KEEPER), f.capital.address, id, 100n * E, securityPoolTakeoverRewardFloor(quoted), 5_000n * E)
		const exact = await takeoverRequest(f.client(KEEPER), f.capital.address, id, 100n * E, quoted, 5_000n * E)
		await f.getAnvilWindowEthereum().setTime(started + VESTING)
		await f.deposit(OWNER, 1n)
		await expect(writeContractAndWait(f.client(KEEPER), () => f.client(KEEPER).sendTransaction(exact))).rejects.toThrow('Takeover reward below minimum')
		await writeContractAndWait(f.client(KEEPER), () => f.client(KEEPER).sendTransaction(signed))
		expect((await terms(id)).paid).toBe(0n)
		expect((await f.position(id)).rep).toBeLessThan(PLEDGE)
	})

	test('a deposit does not raise the reporter fee', async () => {
		await f.fundOwners()
		await f.deposit(OWNER, PLEDGE)
		const id = await f.authorize(OWNER, 100n * E)
		await f.deposit(KEEPER, 5_000n * E)
		await setDemand(100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setReporter', args: [f.client(REPORTER).account.address, 1_000n * E] }))
		await f.price(5n * E)
		const started = (await f.client().getBlock()).timestamp
		await f.deposit(OWNER, 95n * E)
		await takeAt(id, 100n * E, started + 60n)
		const fee = (await f.owner(REPORTER)).freeAttoRep
		expect(fee).toBeGreaterThan(0n)
		expect(fee).toBeLessThanOrEqual((PLEDGE * 200n) / 10_000n)
	})
})
