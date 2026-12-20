import { takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './statoblast/securityPoolCapitalTestFixture'

// Two equal deficits once needed an unpaid transaction to make either takeover payable.
// A receiver can now back either position directly, without choosing who loses the spare.
describe('audit: a target restored by removing unbacked commitment no longer blocks every takeover', () => {
	const fixture = useCapitalTestFixture()
	const alice = 0
	const bob = 1
	const keeper = 2
	const setDemandForPurchase = (amount: bigint) => writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [amount] }))
	const takeOver = (id: bigint, commitment: bigint) => writeContractAndWait(fixture.client(keeper), async () => fixture.client(keeper).sendTransaction(await takeoverRequest(fixture.client(keeper), fixture.capital.address, id, commitment, 0n, 10_000n * E)))
	const totals = () => fixture.client().readContract({ ...fixture.capital, functionName: 'totals' })
	const started = (id: bigint) => fixture.client().readContract({ ...fixture.capital, functionName: 'liquidationStarted', args: [id] })

	test.each([true, false])('both takeovers make progress without reducing the other share (reverse %s)', async reverse => {
		await fixture.fundOwners()
		// Two owners each back 100 ETH of commitment exactly (multiplier 1.05, price 1).
		await fixture.deposit(alice, 105n * E)
		await fixture.deposit(bob, 105n * E)
		const a = await fixture.authorize(alice, 100n * E)
		const b = await fixture.authorize(bob, 100n * E)
		// Traders hold 150 ETH of claims: spare commitment above demand is 50 ETH.
		// At 0.6 REP per ETH the stressed sale price is exactly 1 REP per ETH.
		await fixture.price((3n * E) / 5n)
		await setDemandForPurchase(150n * E)
		// REP halves in value. Each owner's 105 REP now backs only 50 ETH: each has a 50 ETH deficit.
		await fixture.price(2n * E)
		expect(await started(a)).toBeGreaterThan(0n)
		expect(await started(b)).toBeGreaterThan(0n)
		expect((await totals())[2]).toBe(100n * E - 1n)

		await fixture.deposit(keeper, 1_000n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7_200n)
		const [first, second] = reverse ? [b, a] : [a, b]
		const share = async (id: bigint) => (await fixture.client().readContract({ ...fixture.commitments, functionName: 'liquidationTerms', args: [id] }))[2]
		const cut = await share(first)
		expect(cut).toBeGreaterThanOrEqual(25n * E - 2n)
		expect(cut).toBeLessThanOrEqual(25n * E)
		await takeOver(first, 100n * E)
		expect(await fixture.position(first)).toMatchObject({ rep: 0n, commitment: 0n })
		expect(await started(first)).toBe(0n)
		const receiver = (await fixture.owner(keeper)).positionId
		expect(await fixture.position(receiver)).toMatchObject({ rep: 1105n * E, commitment: 100n * E - cut })
		expect(await share(second)).toBe(50n * E - cut)
		await expect(takeOver(first, 50n * E)).rejects.toThrow('Adverse observation missing')
		await takeOver(second, 100n * E)
		// The second owner keeps the rounding remainder above twice their shortfall.
		expect((await fixture.owner(reverse ? alice : bob)).freeAttoRep).toBe(4n)
		expect(await fixture.position(receiver)).toMatchObject({ rep: 1210n * E - 4n, commitment: 150n * E })
		expect(await fixture.position(second)).toMatchObject({ rep: 0n, commitment: 0n })
		expect((await totals())[2]).toBeGreaterThanOrEqual(150n * E)
	})
})
