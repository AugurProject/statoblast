import { currentCommitment } from '../testSupport/capitalLens'
import { takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { statoblast_WETH9_WETH9 as wethArtifact } from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { BURN_ADDRESS } from '../testSupport/simulator/utils/constants'
import { capitalUnit as E, useCapitalTestFixture } from './statoblast/securityPoolCapitalTestFixture'

// Audit regression for the bounds of the unbacked commitment a takeover call removes first. The removal
// originally removed the unbacked part of a commitment, rounded up to the economic minimum, and
// applied no rule to what it left: a position slightly under water kept a commitment below the
// minimum, which its owner could not restate. Whatever a removal leaves is now at least the minimum,
// except for an owner leaving entirely, whose rest waits in the retirement queue.
describe('audit: removing unbacked commitment never leaves a commitment below the minimum', () => {
	const fixture = useCapitalTestFixture()
	const alice = 0
	const bob = 1
	const keeper = 2
	const MINIMUM = 10n ** 15n
	const admin = () => fixture.client()
	const harnessWrite = (functionName: 'setPriceError' | 'setDemand', value: bigint) => writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.harness, functionName, args: [value] }))
	const totals = () => admin().readContract({ ...fixture.capital, functionName: 'totals' })
	const started = (id: bigint) => admin().readContract({ ...fixture.capital, functionName: 'liquidationStarted', args: [id] })
	const takeOver = (id: bigint, commitment: bigint) => writeContractAndWait(fixture.client(keeper), async () => fixture.client(keeper).sendTransaction(await takeoverRequest(fixture.client(keeper), fixture.capital.address, id, commitment, 0n, 10_000n * E)))
	const setCommitment = (offset: number, commitment: bigint) => writeContractAndWait(fixture.client(offset), async () => fixture.client(offset).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [await currentCommitment(fixture.client(offset), fixture.capital.address), commitment] }))

	/** Bob commits `commitment` with exactly the required REP, then REP falls to `price` REP per ETH. */
	const underwater = async (commitment: bigint, demand: bigint, price: bigint) => {
		await fixture.fundOwners()
		await fixture.price(E)
		await fixture.deposit(alice, 1_000n * E)
		await fixture.authorize(alice, 100n * E)
		const required = await admin().readContract({ ...fixture.capital, functionName: 'requiredRep', args: [commitment, 10_000n] })
		await fixture.deposit(bob, required)
		const id = await fixture.authorize(bob, commitment)
		await harnessWrite('setDemand', demand)
		await fixture.price(price)
		const supported = (((required * 10_000n) / 10_500n) * E) / price
		expect(await started(id)).toBeGreaterThan(0n)
		return { id, required, supported }
	}

	// One and a half minimums with a quarter-minimum deficit: the call removes exactly the deficit,
	// so the pledged principal still backs all of the remaining commitment (#2053).
	test('a takeover removes a deficit below the minimum without releasing backed principal', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, required, supported } = await underwater(commitment, 0n, (12n * E) / 10n)
		expect(commitment - supported).toBe(MINIMUM / 4n)

		await takeOver(id, commitment)
		expect(await fixture.position(id)).toMatchObject({ rep: required, commitment: supported })
		expect(await started(id)).toBe(0n)
		expect((await fixture.owner(keeper)).positionId).toBe(0n)
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
	})

	// At a higher price the same position supports less than the minimum. Removing the deficit would leave
	// too little and removing everything would release backed principal, so the removal is refused.
	test('a removal that would leave less than the minimum keeps the full position for takeover or retirement', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, required, supported } = await underwater(commitment, 0n, (16n * E) / 10n)
		expect(supported).toBeLessThan(MINIMUM)
		expect(commitment - supported).toBeLessThan(MINIMUM)

		// A caller with no principal cannot turn a minimum-sized removal into a free exit.
		await expect(takeOver(id, commitment)).rejects.toThrow('Receiver collateral insufficient')
		expect(await fixture.position(id)).toMatchObject({ rep: required, commitment })
		expect(await started(id)).toBeGreaterThan(0n)
		expect((await fixture.owner(keeper)).positionId).toBe(0n)
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
		expect((await totals())[2]).toBe(100n * E)
	})

	// Without spare the call removes nothing. A repair needs only the quarter-minimum deficit,
	// which is too small for a new receiver position.
	test('a subminimum receiver cannot acquire the source remainder or its REP', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, required } = await underwater(commitment, 100n * E + commitment, (12n * E) / 10n)
		await fixture.deposit(keeper, 1_000n * E)
		await expect(takeOver(id, commitment)).rejects.toThrow('Receiver commitment below minimum')
		expect(await fixture.position(id)).toMatchObject({ rep: required, commitment })
		expect((await fixture.owner(keeper)).positionId).toBe(0n)
	})

	// Three minimums backed for only 0.6 of one, with spare of two and a half or of everything: the uncovered 2.4
	// would leave 0.6. The cut shrinks to two minimums, so exactly the minimum is left, and that
	// remainder, still under water, is what the keeper takes over.
	for (const demand of [100n * E + MINIMUM / 2n, 0n])
		test(`a minimum residual can be replaced while principal not paid as a takeover reward remains with its owner (demand ${demand})`, async () => {
			const commitment = 3n * MINIMUM
			const { id, required } = await underwater(commitment, demand, 5n * E)
			await fixture.deposit(keeper, 1_000n * E)
			await takeOver(id, commitment)
			expect(await fixture.position(id)).toMatchObject({ rep: 0n, commitment: 0n })
			const receiver = await fixture.position((await fixture.owner(keeper)).positionId)
			expect(receiver.commitment).toBe(MINIMUM)
			expect(receiver.rep - 1_000n * E + (await fixture.owner(bob)).freeAttoRep).toBe(required)
		})

	// The minimum-rest rule protects a takeover, whose rest stays live. An owner's full exit
	// queues the rest for retirement instead, so its reduction still removes the whole deficit.
	test('an owner leaving entirely has the whole deficit removed even when the queued rest is below the minimum', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, supported } = await underwater(commitment, 100n * E + MINIMUM / 20n, (15n * E) / 2n)
		expect(supported).toBe(MINIMUM / 5n)

		await setCommitment(bob, 0n)
		// Spare of 1.45 minimums covers the deficit at the liquidation price. The backed remainder,
		// below the minimum, stays live only while it waits in the retirement queue.
		const remaining = (await fixture.position(id)).commitment
		expect(remaining).toBeGreaterThan(0n)
		expect(remaining).toBeLessThanOrEqual(supported)
		expect(await started(id)).toBe(0n)
	})

	// Design property, not a defect: between the liquidation price (accepted / (1 + error)) and
	// the conservative price (accepted / (1 - error)) a position is neither healthy capacity nor
	// in distress. It still underwrites existing demand and earns its proportional fees.
	test('commitment inside the price error band earns fees and cannot be removed or taken over', async () => {
		await fixture.fundOwners()
		await harnessWrite('setPriceError', 200_000n)
		await fixture.price(E)
		await fixture.deposit(alice, 300n * E)
		const a = await fixture.authorize(alice, 100n * E)
		// Bob posts exactly the admission requirement for the same commitment.
		const required = await admin().readContract({ ...fixture.capital, functionName: 'requiredRep', args: [100n * E, 10_000n] })
		await fixture.deposit(bob, required)
		const b = await fixture.authorize(bob, 100n * E)
		expect((await totals())[2]).toBe(200n * E)

		// REP weakens by 1%, well inside the 2% band on either side of the accepted price.
		await fixture.price((101n * E) / 100n)
		expect((await totals())[2]).toBe(100n * E)
		expect(await started(b)).toBe(0n)
		await fixture.deposit(keeper, 1_000n * E)
		await expect(takeOver(b, 100n * E)).rejects.toThrow('Adverse observation missing')

		// One ETH of fees vests over the reward duration while Bob stays in the band.
		const weth = await admin().readContract({ ...fixture.harness, functionName: 'collateralToken' })
		const burned = () => admin().readContract({ abi: wethArtifact.abi, address: weth, functionName: 'balanceOf', args: [addressString(BURN_ADDRESS)] })
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.harness, functionName: 'fundFees', value: E }))
		await fixture.getAnvilWindowEthereum().advanceTime(86_400n)
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.capital, functionName: 'checkpoint' }))
		const earnedByAlice = (await fixture.position(a)).ethFees
		const earnedByBob = (await fixture.position(b)).ethFees
		expect(earnedByBob).toBe(E / 2n)
		expect(earnedByAlice).toBe(E / 2n)
		expect(await admin().readContract({ ...fixture.capital, functionName: 'pendingBurnCash' })).toBe(0n)
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.capital, functionName: 'flushBurn' }))
		expect(await burned()).toBe(0n)

		// Bob keeps every unit of principal: an unhealthy exit needs no spare and no keeper.
		await setCommitment(bob, 0n)
		await writeContractAndWait(fixture.client(bob), () => fixture.client(bob).writeContract({ ...fixture.capital, functionName: 'withdrawPrincipal', args: [required, fixture.client(bob).account.address] }))
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
	})
})
