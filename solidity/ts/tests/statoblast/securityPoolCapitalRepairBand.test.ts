import { describe, expect, test } from 'bun:test'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

const mallory = 0
const bob = 1
const carol = 2

// Harness: security multiplier 1.05, minimum commitment 1e15. Price error is
// in 1e7 units, so 200_000 is 2%: conservative = P / 0.98, liquidation = P / 1.02.
const MIN = 10n ** 15n
const READY = 5n

describe('a position between the liquidation and conservative price stays repairable', () => {
	const f = useCapitalTestFixture(E, { priceDurationSeconds: 100_000n, funded: true })
	const { getAnvilWindowEthereum, client, timestamp, price, priceError, demand, owner, position, ownerCollateral, liquidationStarted, readLedger, totals, deposit, setCommitment, authorize, settleFreeCut, tryExecuteReduction } = f
	const healthy = async () => (await totals()).healthy
	const preview = async (id: bigint) => client().readContract({ ...f.commitments, functionName: 'previewReduction', args: [id, await readLedger('conservativePrice'), await readLedger('demandRawCollateral')] })
	const take = (receiver: number, id: bigint, amount: bigint) => f.takeOver(receiver, id, amount, 0n, 10_000n * E)
	const commit = async (provider: number, rep: bigint, commitment: bigint) => {
		await deposit(provider, rep)
		return authorize(provider, commitment)
	}
	const expectEligibleOrTakeable = async (id: bigint) => {
		const source = await position(id)
		if (source.commitment === 0n || source.maxHealthyPrice >= (await readLedger('conservativePrice'))) return
		expect(source.maxHealthyPrice < (await readLedger('liquidationPrice'))).toBe(true)
		expect(await liquidationStarted(id)).not.toBe(0n)
	}

	test('#1552 anyone can execute a ready request whose position sits in the band, freeing the spare it reserves', async () => {
		await priceError(200_000n)
		await price(E)
		const malloryId = await commit(mallory, (10715n * E) / 100n, 100n * E)
		const bobId = await commit(bob, 210n * E, 100n * E)
		await commit(carol, 210n * E, 100n * E)
		await demand(250n * E)
		// Spare is 50 ETH, so Mallory's full exit queues first.
		await setCommitment(mallory, 0n)
		expect((await position(malloryId)).queued).toBe(true)
		await price((101n * E) / 100n)
		const band = await position(malloryId)
		expect(band.maxHealthyPrice < (await readLedger('conservativePrice'))).toBe(true)
		expect(band.maxHealthyPrice >= (await readLedger('liquidationPrice'))).toBe(true)
		await demand(100n * E)
		await setCommitment(bob, 0n)
		expect((await position(bobId)).commitment).toBe(100n * E)
		expect((await preview(malloryId)).status).toBe(READY)
		// Bob executes Mallory's own ready request; her principal stays hers.
		await tryExecuteReduction(bob, malloryId)
		expect((await position(malloryId)).commitment).toBe(0n)
		expect((await ownerCollateral(mallory)).withdrawable).toBe((10715n * E) / 100n)
		expect((await preview(bobId)).status).toBe(READY)
		await tryExecuteReduction(bob, bobId)
		expect((await position(bobId)).commitment).toBe(0n)
	})

	test('#1570 a partial takeover that leaves the source between the two prices keeps its auction open', async () => {
		// 5% uncertainty; at P = 4.2 liquidation is 4.0 and conservative is 4.421.
		await priceError(500_000n)
		await price(E)
		const malloryId = await commit(mallory, 400n * E, 100n * E)
		await commit(bob, 1_000n * E, 100n * E)
		await demand(200n * E)
		await price((42n * E) / 10n)
		expect(await liquidationStarted(malloryId)).not.toBe(0n)
		await deposit(carol, 1_000n * E)
		// Taking 10 ETH would leave 90 ETH at max healthy price 4.23: in the band.
		await take(carol, malloryId, 10n * E)
		const band = await position(malloryId)
		expect(band.maxHealthyPrice >= (await readLedger('liquidationPrice'))).toBe(true)
		expect(band.maxHealthyPrice < (await readLedger('conservativePrice'))).toBe(true)
		expect(await liquidationStarted(malloryId)).not.toBe(0n)
		// The full repair restores eligibility at the conservative price.
		await take(carol, malloryId, (await position(malloryId)).commitment)
		expect((await position(malloryId)).maxHealthyPrice >= (await readLedger('conservativePrice'))).toBe(true)
		expect(await healthy()).toBeGreaterThanOrEqual(200n * E)
	})

	test.each([0n, 3n])('a partial deposit made between the two prices keeps the liquidation that an earlier report started (%s reports later)', async later => {
		await priceError(500_000n)
		await price(E)
		const malloryId = await commit(mallory, 400n * E, 100n * E)
		await commit(bob, 1_000n * E, 100n * E)
		await demand(200n * E)
		// Barely starts the liquidation, so a small deposit lifts the position above this report's liquidation price.
		await price((401n * E) / 100n)
		const start = await liquidationStarted(malloryId)
		expect(start).not.toBe(0n)
		// The liquidation price falls below the health price, but the repair price stays above it.
		for (let report = 0n; report <= later; report++) await price((39n * E) / 10n)
		const band = await position(malloryId)
		expect(band.maxHealthyPrice >= (await readLedger('liquidationPrice'))).toBe(true)
		expect(band.maxHealthyPrice < (await readLedger('conservativePrice'))).toBe(true)
		expect(await liquidationStarted(malloryId)).toBe(start)
		await deposit(mallory, 5n * E)
		expect(await liquidationStarted(malloryId)).toBe(start)
		await deposit(mallory, 5n * E)
		expect(await liquidationStarted(malloryId)).toBe(start)
		await deposit(carol, 1_000n * E)
		await getAnvilWindowEthereum().advanceTime(3_600n)
		await take(carol, malloryId, 10n * E)
		expect((await owner(carol)).positionId).not.toBe(0n)
	})

	test('a position that was only ever between the two prices starts its clock when it falls below the liquidation price', async () => {
		await priceError(500_000n)
		await price(E)
		const malloryId = await commit(mallory, 400n * E, 100n * E)
		await commit(bob, 1_000n * E, 100n * E)
		await demand(200n * E)
		await price((39n * E) / 10n)
		await deposit(mallory, 5n * E)
		// Above the first health price, but not above the one after the deposit.
		await price((403n * E) / 100n)
		expect(await liquidationStarted(malloryId)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await price((42n * E) / 10n)
		expect(await liquidationStarted(malloryId)).toBe(await timestamp())
	})

	test('#1571 an owner cut of unbacked commitment with nominal spare repairs to the conservative price', async () => {
		await priceError(200_000n)
		await price(E)
		const malloryId = await commit(mallory, (10715n * E) / 100n, 100n * E)
		await commit(bob, 400n * E, 100n * E)
		await demand(150n * E)
		await price((12n * E) / 10n)
		await settleFreeCut(mallory, malloryId)
		await expectEligibleOrTakeable(malloryId)
		expect((await position(malloryId)).maxHealthyPrice >= (await readLedger('conservativePrice'))).toBe(true)
		expect(await healthy()).toBeGreaterThanOrEqual(await readLedger('demandRawCollateral'))
	})

	test('#1571 a removal limited by nominal spare continues into a receiver-funded transfer', async () => {
		await priceError(200_000n)
		await price((3n * E) / 5n)
		const malloryId = await commit(mallory, (10715n * E) / 100n, 100n * E)
		await commit(bob, 400n * E, 100n * E)
		// Only 5 ETH of nominal spare, less than the ~16.7 ETH the source must shed.
		await demand(195n * E)
		await price((12n * E) / 10n)
		await deposit(carol, 1_000n * E)
		await take(carol, malloryId, 100n * E)
		expect((await position(malloryId)).maxHealthyPrice >= (await readLedger('conservativePrice'))).toBe(true)
		expect((await owner(carol)).positionId).not.toBe(0n)
		expect(await healthy()).toBeGreaterThanOrEqual(195n * E)
	})

	test('a spare-limited conservative removal preserves an accrued takeover reward through the price band', async () => {
		await priceError(200_000n)
		await price((3n * E) / 5n)
		const principal = (10715n * E) / 100n
		const sourceId = await commit(mallory, principal, 100n * E)
		await commit(bob, 400n * E, 100n * E)
		await demand(186n * E)
		await price((12n * E) / 10n)
		await deposit(carol, 1_000n * E)
		await getAnvilWindowEthereum().advanceTime(900n)
		await take(carol, sourceId, 100n * E)
		const source = await position(sourceId)
		const receiver = await position((await owner(carol)).positionId)
		expect(source.maxHealthyPrice).toBeGreaterThanOrEqual(await readLedger('conservativePrice'))
		expect(receiver.rep).toBeGreaterThan(1_000n * E)
		expect(source.rep + receiver.rep).toBe(principal + 1_000n * E)
		expect(await healthy()).toBeGreaterThanOrEqual(186n * E)
	})

	test('#1563 a takeover never hands the receiver a reduction target below the minimum', async () => {
		await priceError(0n)
		await price((3n * E) / 5n)
		const aliceId = await commit(mallory, (10n * MIN * 105n) / 100n + 1n, 10n * MIN)
		await commit(carol, 400n * E, 100n * E)
		await deposit(bob, 100n * E)
		await demand(100n * E + 10n * MIN)
		// Alice queues a partial reduction from 10 to 4 minimums; no spare, so it waits.
		await setCommitment(mallory, 4n * MIN)
		expect((await position(aliceId)).targetCommitment).toBe(4n * MIN)
		// At 3x the price Alice supports ~3.33 minimums, below her 4-minimum target.
		await price(3n * E)
		// Taking just enough to push Alice 1 attoETH below her retained target.
		await take(bob, aliceId, 6n * MIN + 1n)
		const bobId = (await owner(bob)).positionId
		const receiver = await position(bobId)
		expect(receiver.targetCommitment === 0n || receiver.targetCommitment >= MIN).toBe(true)
		await demand(0n)
		await tryExecuteReduction(bob, bobId)
		const afterReduction = await position(bobId)
		expect(afterReduction.commitment === 0n || afterReduction.commitment >= MIN).toBe(true)
	})
})
