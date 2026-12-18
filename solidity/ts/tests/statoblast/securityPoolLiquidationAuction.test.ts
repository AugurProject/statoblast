import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Statoblast: one-hour liquidation auction', () => {
	const f = useCapitalTestFixture()
	const prepare = async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [100n * E] }))
		await f.price(2n * E)
		return source
	}
	const take = (source: bigint, commitment: bigint, minimumTakeoverReward: bigint) => writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, source, commitment, minimumTakeoverReward, 105n * E + 10n)))

	test('only pre-trigger deposits protect principal and later capacity cannot fund a free cut', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const protectedId = await f.authorize(0, 100n * E)
		await f.deposit(0, 105n * E)
		await f.deposit(1, 105n * E)
		const source = await f.authorize(1, 100n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [200n * E] }))
		await f.price(2n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [protectedId] })).toBe(0n)
		await f.price(E)
		await expect(f.authorize(1, 100n * E)).rejects.toThrow('Liquidation active')
		await f.authorize(1, 0n)
		await f.deposit(3, 210n * E)
		await f.authorize(3, 200n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.capital, functionName: 'tryExecuteReduction', args: [source] }))
		expect(await f.position(source)).toMatchObject({ commitment: 100n * E })
		await f.deposit(2, 105n * E)
		await f.getAnvilWindowEthereum().advanceTime(3600n)
		await take(source, 100n * E, 105n * E)
		expect(await f.position((await f.owner(2)).positionId)).toMatchObject({ commitment: 100n * E })
	})

	test('two targets share one original free cut even after demand falls', async () => {
		await f.fundOwners()
		for (const owner of [0, 1]) {
			await f.deposit(owner, 105n * E)
			await f.authorize(owner, 100n * E)
		}
		const first = (await f.owner(0)).positionId
		const second = (await f.owner(1)).positionId
		const demand = (amount: bigint) => writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [amount] }))
		await demand(150n * E)
		await f.price(2n * E)
		await demand(0n)
		await take(first, 100n * E, 0n)
		expect(await f.position(first)).toMatchObject({ rep: 105n * E, commitment: 50n * E })
		await f.deposit(2, 105n * E)
		await f.getAnvilWindowEthereum().advanceTime(3600n)
		await take(second, 100n * E, 105n * E)
		expect(await f.position(second)).toMatchObject({ rep: 0n, commitment: 0n })
	})

	test('a funded receiver after recovery is assessed against current backing without inheriting historical distress', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		const receiver = await f.authorize(2, 50n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [150n * E] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(3600n)
		await expect(take(source, 100n * E, 105n * E)).rejects.toThrow('Receiver collateral insufficient')
		await f.price(E)
		await take(source, 100n * E, 105n * E)
		expect(await f.position(receiver)).toMatchObject({ rep: 210n * E, commitment: 150n * E })
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [receiver] })).toBe(0n)
	})

	test('at one hour the entire principal and commitment move to the funded receiver vault, with no wallet payout', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(3601n)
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

	test('maximum terms remain available after an hour instead of expiring', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(7n * 86400n)
		await take(source, 100n * E, 105n * E)
		expect(await f.position((await f.owner(2)).positionId)).toMatchObject({ rep: 210n * E, commitment: 100n * E })
	})

	test('a receiver cannot take a takeover reward without enough backing for the resulting commitment', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(3601n)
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
			expect(paid).toBeLessThanOrEqual((105n * E * elapsed) / 3600n)
			expect(current.rep + (await f.position((await f.owner(2)).positionId)).rep).toBe(210n * E + 10n)
		}
		const remainder = await f.position(source)
		await take(source, remainder.commitment, 0n)
		const healed = await f.position(source)
		expect(healed.maxHealthyPrice).toBeGreaterThanOrEqual(2n * E)
	})

	test('a worse report only prices the new remainder after a funded repair at the trigger price', async () => {
		const source = await prepare()
		await f.getAnvilWindowEthereum().advanceTime(900n)
		await f.price(3n * E)
		await f.getAnvilWindowEthereum().advanceTime(300n)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] })
		expect((await terms()).conservative).toBe(2n * E)
		await expect(take(source, 100n * E, 0n)).rejects.toThrow('Receiver collateral insufficient')
		await f.deposit(2, 210n * E)
		await writeContractAndWait(f.client(2), async () => f.client(2).sendTransaction(await takeoverRequest(f.client(2), f.capital.address, source, 100n * E, 0n, 315n * E)))
		const remaining = await f.position(source)
		expect(remaining.commitment).toBeGreaterThan(0n)
		expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(2n * E)
		expect(remaining.maxHealthyPrice).toBeLessThan(3n * E)
		expect((await terms()).conservative).toBe(3n * E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).toBe((await f.client().getBlock()).timestamp)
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

	test('a recovery after expiry cannot cancel the original auction', async () => {
		const source = await prepare()
		await writeContractAndWait(f.client(), async () => f.client().writeContract({ ...f.harness, functionName: 'setPrice', args: [2n * E, Number((await f.client().getBlock()).timestamp + 60n)] }))
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		await f.price(E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationElapsed', args: [source] })).toBeGreaterThanOrEqual(7200n)
		await expect(f.deposit(0, 200n * E)).rejects.toThrow('Liquidation active')
		await take(source, 100n * E, 105n * E)
		expect(await f.position(source)).toMatchObject({ rep: 0n, commitment: 0n })
	})

	test('a takeover after recovery cannot cut commitment that the current price backs (#2086)', async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		const source = await f.authorize(0, 100n * E)
		await f.deposit(2, 105n * E)
		// Half of the commitment is spare, so the trigger price alone would allow a free cut.
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [50n * E] }))
		await f.price(2n * E)
		await f.price(E)
		expect(await f.client().readContract({ ...f.capital, functionName: 'liquidationStarted', args: [source] })).not.toBe(0n)
		const conservative = await f.client().readContract({ ...f.capital, functionName: 'conservativePrice' })
		const healthy = () => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [conservative] })
		expect(await healthy()).toBe(100n * E)
		await take(source, 25n * E, 0n)
		// The auction survives the recovery, but the takeover pays for the repair instead of removing backed commitment.
		expect((await f.client().readContract({ ...f.commitments, functionName: 'totals' }))[1]).toBe(100n * E)
		expect((await f.position(source)).commitment).toBe(75n * E)
		expect(await healthy()).toBe(100n * E)
	})

	test('a paid partial takeover after recovery keeps a currently backed remainder healthy (#2086)', async () => {
		// Found by search: a proportional reward keeps the source's REP per commitment, but the
		// remainder's floored threshold would land one base unit below the recovered price.
		const rep = 49618943688230560914n
		const commitment = 32692504576143372174n
		const current = 1445473127819579231n
		await f.fundOwners()
		await f.deposit(0, rep)
		const source = await f.authorize(0, commitment)
		await f.deposit(2, 105n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [commitment] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(3601n)
		await f.price(current)
		expect((await f.position(source)).maxHealthyPrice).toBe(current)
		const healthy = () => f.client().readContract({ ...f.commitments, functionName: 'healthyCommitment', args: [current] })
		expect(await healthy()).toBe(commitment)
		await take(source, 29672616578597442259n, 0n)
		const remaining = await f.position(source)
		expect(remaining.commitment).toBe(commitment - 29672616578597442259n)
		expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(current)
		expect(await healthy()).toBe(commitment)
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
		for (const price of [E, 3n * E, E]) {
			await f.price(price)
			expect([...(await f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [source] }))]).toEqual([2n * E, 2n * E, 0n])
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
