import { takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { statoblast_WETH9_WETH9 as wethArtifact } from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { addressString } from '../testSupport/simulator/utils/bigint'
import { BURN_ADDRESS } from '../testSupport/simulator/utils/constants'
import { capitalUnit as E, useCapitalTestFixture } from './statoblast/securityPoolCapitalTestFixture'

// Audit regression for the bounds of the unbacked commitment a takeover or an owner's cut removes. The removal
// originally removed the unbacked part of a commitment, rounded up to the economic minimum, and
// applied no rule to what it left: a position slightly under water kept a commitment below the
// minimum, which its owner could not restate. Whatever a removal leaves is now at least the minimum,
// except for an owner leaving entirely, whose rest waits in the reduction queue.
describe('audit: removing unbacked commitment never leaves a commitment below the minimum', () => {
	const fixture = useCapitalTestFixture()
	const alice = 0
	const bob = 1
	const keeper = 2
	const MINIMUM = 10n ** 15n
	const admin = () => fixture.client()
	const harnessWrite = (functionName: 'setPriceError' | 'setDemandForPurchase', value: bigint) => writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.harness, functionName, args: [value] }))
	const totals = () => admin().readContract({ ...fixture.capital, functionName: 'totals' })
	const started = (id: bigint) => admin().readContract({ ...fixture.capital, functionName: 'liquidationStarted', args: [id] })
	const takeOver = (id: bigint, commitment: bigint) => writeContractAndWait(fixture.client(keeper), async () => fixture.client(keeper).sendTransaction(await takeoverRequest(fixture.client(keeper), fixture.capital.address, id, commitment, 0n, 10_000n * E)))
	const cut = (offset: number, id: bigint) => writeContractAndWait(fixture.client(offset), () => fixture.client(offset).writeContract({ ...fixture.capital, functionName: 'settleFreeCut', args: [id] }))
	const setCommitment = (offset: number, commitment: bigint) => writeContractAndWait(fixture.client(offset), () => fixture.client(offset).writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [commitment] }))

	/** Bob commits `commitment` with exactly the required REP, then REP falls to `price` REP per ETH. */
	const underwater = async (commitment: bigint, demand: bigint, price: bigint) => {
		await fixture.fundOwners()
		await fixture.price(E)
		await fixture.deposit(alice, 1_000n * E)
		await fixture.authorize(alice, 100n * E)
		const required = await admin().readContract({ ...fixture.capital, functionName: 'requiredRep', args: [commitment, 10_000n] })
		await fixture.deposit(bob, required)
		const id = await fixture.authorize(bob, commitment)
		await harnessWrite('setDemandForPurchase', demand)
		await fixture.price(price)
		const supported = (((required * 10_000n) / 10_500n) * E) / price
		expect(await started(id)).toBeGreaterThan(0n)
		return { id, required, supported }
	}

	test.each([MINIMUM, 2n * MINIMUM, 100n * E])('a one-unit shortage cannot vest the whole pledge even after two hours (size %s)', async commitment => {
		const { id, required, supported } = await underwater(commitment, 100n * E + commitment / 2n + 1n, 2n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7200n)
		const receiver = fixture.client(alice)
		const before = (await totals())[1]
		await writeContractAndWait(receiver, async () => receiver.sendTransaction(await takeoverRequest(receiver, fixture.capital.address, id, commitment, 0n, 0n)))
		const remaining = await fixture.position(id)
		const retained = remaining.rep + (await fixture.owner(bob)).freeAttoRep
		// One raw unit at price 2 and multiplier 1.05 rounds up to 3 attoREP.
		expect(required - retained).toBe(6n)
		expect(before - (await totals())[1]).toBe(commitment === MINIMUM ? 0n : commitment - supported - 1n)
		expect(await started(id)).toBe(0n)
	})

	test('a one-unit shortage rounds the linear reward down only after scaling the doubled shortfall', async () => {
		const { id, required } = await underwater(100n * E, 150n * E + 1n, 2n * E)
		await fixture.getAnvilWindowEthereum().setTime((await started(id)) + 5399n)
		const receiver = fixture.client(alice)
		await writeContractAndWait(receiver, async () => receiver.sendTransaction(await takeoverRequest(receiver, fixture.capital.address, id, 100n * E, 4n, 0n)))
		// 3 attoREP shortfall × 2 × 5400 / 7200 = 4.5, rounded down to 4.
		expect(required - (await fixture.position(id)).rep).toBe(4n)
	})

	test('a minimum-sized position cannot lose its pledge when backing covers demand', async () => {
		const { id, required } = await underwater(MINIMUM, 0n, 2n * E)
		await fixture.deposit(keeper, 100n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7200n)
		await expect(takeOver(id, MINIMUM)).rejects.toThrow('Backing already covers demand')
		expect(await fixture.position(id)).toMatchObject({ commitment: MINIMUM, rep: required })
		await setCommitment(bob, 0n)
		expect((await fixture.position(id)).commitment).toBe(0n)
	})

	test('time with enough aggregate backing cannot vest rewards for a future shortage', async () => {
		const { id } = await underwater(10n * E, 104n * E, 2n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7200n)
		await fixture.price(4n * E)
		expect(await started(id)).toBe((await admin().getBlock()).timestamp)
	})

	// One and a half minimums with a quarter-minimum deficit: the owner's cut removes exactly the deficit,
	// so the pledged principal still backs all of the remaining commitment (#2053).
	test('an owner cut removes a deficit below the minimum without releasing backed principal', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, required, supported } = await underwater(commitment, 0n, (12n * E) / 10n)
		expect(commitment - supported).toBe(MINIMUM / 4n)

		await expect(takeOver(id, commitment)).rejects.toThrow('Backing already covers demand')
		await expect(cut(keeper, id)).rejects.toThrow('Only the owner can cut commitment')
		await cut(bob, id)
		expect(await fixture.position(id)).toMatchObject({ rep: required, commitment: supported })
		expect(await started(id)).toBe(0n)
		expect((await fixture.owner(keeper)).positionId).toBe(0n)
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
	})

	// At a higher price the same position supports less than the minimum. Removing the deficit would leave
	// too little and removing everything would release backed principal, so the removal is refused.
	test('a removal that would leave less than the minimum keeps the full position for takeover or reduction', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, required, supported } = await underwater(commitment, 0n, (16n * E) / 10n)
		expect(supported).toBeLessThan(MINIMUM)
		expect(commitment - supported).toBeLessThan(MINIMUM)

		// Nobody can turn a minimum-sized removal into a free exit.
		await expect(takeOver(id, commitment)).rejects.toThrow('Backing already covers demand')
		await cut(bob, id)
		expect(await fixture.position(id)).toMatchObject({ rep: required, commitment })
		expect(await started(id)).toBeGreaterThan(0n)
		expect((await fixture.owner(keeper)).positionId).toBe(0n)
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
		expect((await totals())[2]).toBe(100n * E + supported)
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

	// Three minimums backed for only 0.6 of one, with spare of two or two and a quarter: the uncovered 2.4
	// would leave 0.6. The cut shrinks to two minimums, so exactly the minimum is left, and that
	// remainder, still under water, is what the keeper takes over.
	for (const demand of [100n * E + MINIMUM, 100n * E + (MINIMUM * 3n) / 4n])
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

	test('a full exit during liquidation cannot leave subminimum dust to evade a takeover', async () => {
		const commitment = (3n * MINIMUM) / 2n
		const { id, supported } = await underwater(commitment, 100n * E + MINIMUM / 20n, (15n * E) / 2n)
		expect(supported).toBe(MINIMUM / 5n)
		const original = await started(id)
		expect(original).toBeGreaterThan(0n)
		await setCommitment(bob, 0n)
		expect((await fixture.position(id)).commitment).toBe(commitment)
		expect(await started(id)).toBe(original)
	})

	// Inside the error band, only the conservatively backed fraction earns fees.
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
		const conservative = await admin().readContract({ ...fixture.capital, functionName: 'conservativePrice' })
		const backed = (((required * 10_000n) / 10_500n) * E) / conservative
		expect((await totals())[2]).toBe(100n * E + backed)
		expect(await started(b)).toBe(0n)
		await fixture.deposit(keeper, 1_000n * E)
		await expect(takeOver(b, 100n * E)).rejects.toThrow('Adverse observation missing')

		// One ETH of fees vests over the reward duration while Bob stays in the band.
		const weth = await admin().readContract({ ...fixture.harness, functionName: 'collateralToken' })
		const burned = () => admin().readContract({ abi: wethArtifact.abi, address: weth, functionName: 'balanceOf', args: [addressString(BURN_ADDRESS)] })
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.harness, functionName: 'fundFees', value: E }))
		await fixture.getAnvilWindowEthereum().advanceTime(86_400n)
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.capital, functionName: 'checkpoint' }))
		const earnedByAlice = (await fixture.position(a)).feesRawCollateral
		const earnedByBob = (await fixture.position(b)).feesRawCollateral
		const earned = E
		expect(earnedByBob).toBe((earned * backed) / (100n * E + backed))
		expect(earnedByAlice + earnedByBob).toBe(earned)
		expect(await admin().readContract({ ...fixture.capital, functionName: 'pendingBurnCash' })).toBe(E - earned)
		await writeContractAndWait(admin(), () => admin().writeContract({ ...fixture.capital, functionName: 'flushBurn' }))
		expect(await burned()).toBe(E - earned)

		// With no outstanding demand Bob can withdraw all of his principal.
		await setCommitment(bob, 0n)
		await writeContractAndWait(fixture.client(bob), () => fixture.client(bob).writeContract({ ...fixture.capital, functionName: 'withdrawPrincipal', args: [required, fixture.client(bob).account.address] }))
		expect((await fixture.owner(bob)).freeAttoRep).toBe(0n)
	})
})
