import { decodeEventLog, type Hash } from '@zoltar/core-shared/evm/ethereum'
import { liquidationEpochOf } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS, SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { createWriteClient, writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

async function importOwners(fixture: ReturnType<typeof useCapitalTestFixture>, count: number, alternating: boolean, demand: bigint, leftover = 0n) {
	const sender = fixture.client()
	await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'beginImport' }))
	for (let start = 0; start < count; start += 8) await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'importChoices', args: [BigInt(start), 8n, alternating] }))
	if (leftover === 0n) await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'finishImport', args: [demand] }))
	else await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'finishImportWithLeftover', args: [demand, leftover] }))
}

async function cutAsOwner(fixture: ReturnType<typeof useCapitalTestFixture>, id: bigint) {
	const { owner } = await fixture.position(id)
	const ethereum = fixture.getAnvilWindowEthereum()
	await ethereum.impersonateAccount(owner)
	await ethereum.setBalance(owner, 10n * E)
	const client = createWriteClient(ethereum, BigInt(owner))
	return await writeContractAndWait(client, () => client.writeContract({ ...fixture.capital, functionName: 'settleFreeCut', args: [id] }))
}

async function fundHistoricalFees(fixture: ReturnType<typeof useCapitalTestFixture>, count: number, alternating: boolean) {
	const sender = fixture.client()
	// Historical lazy fees and healthy observations cross both batches,
	// including expired and still-vesting streams at measurement time.
	for (let epoch = 0; epoch < 6; epoch++) {
		// Keep position 2 eligible throughout history so this measures execution, not a locked request.
		const clusterBoundary = (alternating ? 4n : 2n) * E
		const hash = await fixture.price(epoch % 2 === 0 ? E : clusterBoundary)
		if (epoch === 1) expect((await sender.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(3_000_000n)
		await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'fundFees', value: BigInt(count) * E }))
		await fixture.getAnvilWindowEthereum().advanceTime(18_000n)
	}
}

// These measure production Ledger composition: stream checkpoint, three index
// registries, reduction, and the Ledger's collateral rekey of the boundary.
// An eightfold population increase may grow logarithmic paths; it is not O(1).
describe('Statoblast: production capital reduction gas', () => {
	const fixture = useCapitalTestFixture()
	test('current backing tracks independent positions through rotations, recovery and out-of-order settlement', async () => {
		const sender = fixture.client()
		await importOwners(fixture, 64, false, 0n)
		const estimates: { price: bigint; backing: bigint; id: bigint; commitment: bigint }[] = []
		for (let i = 0n; i < 64n; ++i) {
			const backing = ((42n * E + i * 10n ** 12n) * 10000n) / 10500n
			const price = backing / 20n + 1n
			const hash = await fixture.price(price)
			expect((await sender.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(3_000_000n)
			estimates.push({ price, backing, id: i + 1n, commitment: 20n * E })
		}
		const at = (price: bigint) => sender.readContract({ ...fixture.commitments, functionName: 'healthyCommitment', args: [price] })
		const check = async (price: bigint) => {
			const exact = estimates.reduce((sum, entry) => {
				const backed = (entry.backing * E) / price
				return sum + (backed < entry.commitment ? backed : entry.commitment)
			}, 0n)
			const capacity = await at(price)
			expect(capacity).toBeLessThanOrEqual(exact)
			expect(capacity).toBeGreaterThanOrEqual(exact - 63n)
		}
		for (const entry of estimates) {
			await check(entry.price)
			if (entry.id % 2n === 0n) continue
			await cutAsOwner(fixture, entry.id)
			entry.commitment = (await fixture.position(entry.id)).commitment
		}
		await fixture.price(2n * E)
		await check(2n * E)
		for (const entry of estimates) {
			if (entry.id % 2n === 0n) await cutAsOwner(fixture, entry.id)
			expect((await fixture.position(entry.id)).commitment).toBe(entry.commitment)
		}
		await check(2n * E)
	})

	test('1,000 distressed positions restore capacity together and a buyer pays for no individual cut', async () => {
		const sender = fixture.client()
		await importOwners(fixture, 1000, false, 0n)
		const report = await fixture.price((5n * E) / 2n)
		const acceptance = (await sender.waitForTransactionReceipt({ hash: report })).gasUsed
		expect(acceptance).toBeLessThan(3_000_000n)
		const capacity = () => sender.readContract({ ...fixture.capital, functionName: 'remainingActiveCapacity' })
		const before = await capacity()
		expect(before).toBeGreaterThan(2600n * E)
		const beforePosition = await fixture.position(1000n)
		const hash = await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [before] }))
		const purchase = (await sender.waitForTransactionReceipt({ hash })).gasUsed
		expect(purchase).toBeLessThan(1_000_000n)
		expect(await capacity()).toBe(0n)
		expect(await fixture.position(1000n)).toEqual(beforePosition)
		const cut = await cutAsOwner(fixture, 1000n)
		const repair = (await sender.waitForTransactionReceipt({ hash: cut })).gasUsed
		expect(repair).toBeLessThan(3_000_000n)
		expect((await fixture.position(1000n)).commitment).toBeLessThan(20n * E)
		expect((await fixture.position(1n)).commitment).toBe(20n * E)
		console.info({ acceptance, purchase, repair })
	})

	for (const alternating of [false, true]) {
		test(`${alternating ? 'alternating health' : 'clustered health'} at 64 and 512 owners retains bounded production transaction gas`, async () => {
			const ethereum = fixture.getAnvilWindowEthereum()
			const sender = fixture.client()
			const baseline = await ethereum.anvilSnapshot()
			const measurements: { owners: number; repair: bigint; purchase: bigint; preview: bigint; targeted: bigint; claim: bigint }[] = []
			for (const count of [64, 512]) {
				if (count === 512) await ethereum.anvilRevert(baseline)
				await importOwners(fixture, count, alternating, BigInt(count) * 2n * E)
				await fundHistoricalFees(fixture, count, alternating)
				await fixture.price(2n * E)
				await ethereum.advanceTime(18_000n)
				const snapshot = await ethereum.anvilSnapshot()
				// Alternating owners already have a pending cohort. Cross the first
				// 21 clustered thresholds without changing the later exit fixture.
				const prepareCut = async () => {
					if (!alternating) {
						const hash = await fixture.price(2n * E + 10n ** 12n)
						expect((await sender.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(3_000_000n)
					}
				}
				const measuredCut = async (hash: Hash, expected: number) => {
					const receipt = await sender.waitForTransactionReceipt({ hash })
					const cuts = receipt.logs
						.filter(log => log.address.toLowerCase() === fixture.capital.address.toLowerCase())
						.map(log => decodeEventLog({ abi: fixture.capital.abi, topics: log.topics, data: log.data }))
						.filter(log => log.eventName === 'UnbackedCommitmentRemoved')
					expect(cuts).toHaveLength(expected)
					if (expected !== 0) expect(cuts[0]?.args.removedCommitment).toBeGreaterThan(0n)
					return receipt.gasUsed
				}
				await prepareCut()
				const repairHash = await cutAsOwner(fixture, 1n)
				const repair = await measuredCut(repairHash, 1)
				await ethereum.anvilRevert(snapshot)
				const beforePurchase = await ethereum.anvilSnapshot()
				await prepareCut()
				const purchaseHash = await writeContractAndWait(sender, () => sender.writeContract({ ...fixture.harness, functionName: 'setDemandForPurchase', args: [BigInt(count) * 2n * E + 1n] }))
				const purchase = await measuredCut(purchaseHash, 0)
				await ethereum.anvilRevert(beforePurchase)
				const before = await sender.readContract({ ...fixture.capital, functionName: 'totals' })
				const claimant = createWriteClient(ethereum, 0x1001n)
				await ethereum.impersonateAccount(claimant.account.address)
				await ethereum.setBalance(claimant.account.address, 10n * E)
				// Claim directly from the historical state. A keeper checkpoint or reduction
				// must not be a prerequisite for collecting accrued fees.
				const beforeClaim = await ethereum.anvilSnapshot()
				const collateral = await sender.readContract({ ...fixture.harness, functionName: 'collateralToken' })
				const balance = () => getERC20Balance(sender, collateral, claimant.account.address)
				const initial = await balance()
				const claimHash = await writeContractAndWait(claimant, () => claimant.writeContract({ ...fixture.capital, functionName: 'claimEarnings', args: [claimant.account.address], gas: 3_000_000n }))
				const claim = (await sender.getTransactionReceipt({ hash: claimHash })).gasUsed
				expect(await balance()).toBeGreaterThan(initial)
				await ethereum.anvilRevert(beforeClaim)
				const price = await sender.readContract({ ...fixture.capital, functionName: 'conservativePrice' })
				const demand = await sender.readContract({ ...fixture.capital, functionName: 'demandRawCollateral' })
				const preview = await sender.estimateContractGas({ ...fixture.commitments, functionName: 'previewReduction', args: [2n, price, demand] })
				const targetedHash = await writeContractAndWait(claimant, () => claimant.writeContract({ ...fixture.capital, functionName: 'tryExecuteReduction', args: [2n] }))
				const targeted = (await sender.waitForTransactionReceipt({ hash: targetedHash })).gasUsed
				const after = await sender.readContract({ ...fixture.capital, functionName: 'totals' })
				expect(before[1] - after[1]).toBe(10n * E)
				expect(after[0]).toBe(before[0])
				expect(await fixture.position(2n)).toMatchObject({ queued: false, commitment: 10n * E, targetCommitment: 0n })
				for (const gas of [repair, purchase, preview, targeted, claim]) expect(gas).toBeLessThan(3_000_000n)
				measurements.push({ owners: count, repair, purchase, preview, targeted, claim })
			}
			const small = measurements[0]
			const large = measurements[1]
			if (small === undefined || large === undefined) throw new Error('Missing production gas populations')
			for (const operation of ['repair', 'purchase', 'preview', 'targeted', 'claim'] as const) expect(large[operation]).toBeLessThan(small[operation] * 3n + 250_000n)
			if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ productionLedgerGas: measurements, alternating })
		})
	}
})

describe('Statoblast: production bounded takeover gas', () => {
	const fixture = useCapitalTestFixture()
	for (const [alternating, uncollected] of [
		[false, false],
		[true, false],
		[false, true],
		[true, true],
	] as const) {
		test(`${alternating ? 'alternating health' : 'clustered health'}${uncollected ? ' with an uncollected share of leftover REP' : ''} at 64 and 512 owners executes a fully funded takeover with estimated gas`, async () => {
			const ethereum = fixture.getAnvilWindowEthereum()
			const buyer = fixture.client(1)
			const baseline = await ethereum.anvilSnapshot()
			const measurements: { owners: number; estimate: bigint; used: bigint; funderCollection: bigint }[] = []
			for (const count of [64, 512]) {
				if (count === 512) await ethereum.anvilRevert(baseline)
				await importOwners(fixture, count, alternating, BigInt(count) * 20n * E, uncollected ? BigInt(count) * 10n ** 12n : 0n)
				await fixture.fundOwners()
				await fixture.deposit(1, 100n * E)
				await writeContractAndWait(buyer, () => buyer.writeContract({ ...fixture.capital, functionName: 'setHealthTarget', args: [15_000n] }))
				await fundHistoricalFees(fixture, count, alternating)
				const price = (alternating ? 2n : 3n) * E
				await fixture.price(price)
				await ethereum.advanceTime(18_000n)
				const id = BigInt(count / 2 + 1)
				const indexed = await fixture.position(id)
				// The takeover adds the source owner's uncollected share before it prices anything.
				const share = await buyer.readContract({ ...fixture.capital, functionName: 'leftoverRepOf', args: [indexed.owner] })
				expect(share !== 0n).toBe(uncollected)
				const source = { ...indexed, rep: indexed.rep + share }
				const owner = await fixture.owner(1)
				const before = await buyer.readContract({ ...fixture.capital, functionName: 'totals' })
				const demand = await buyer.readContract({ ...fixture.capital, functionName: 'demandRawCollateral' })
				const epoch = await buyer.readContract({ ...fixture.capital, functionName: 'acceptedPriceEpoch' })
				const started = await buyer.readContract({ ...fixture.capital, functionName: 'liquidationStarted', args: [id] })
				// Match the bot's full-source path: no spare commitment for a removal,
				// an empty funded receiver, matching target, and a fully earned takeover reward.
				expect(before[1]).toBe(demand)
				expect(owner).toMatchObject({ positionId: 0n, freeAttoRep: 100n * E, targetHealthFactorBps: 15_000n })
				expect(source.maxHealthyPrice).toBeLessThan(price)
				expect(started).toBeGreaterThan(0n)
				expect((await buyer.getBlock()).timestamp - started).toBeGreaterThanOrEqual(7200n)
				const request = {
					...fixture.capital,
					functionName: 'takeOverWithBounds',
					args: [
						id,
						source.commitment,
						0n,
						owner.freeAttoRep,
						{
							maximumOwnerPrincipal: owner.freeAttoRep + source.rep,
							maximumOwnerCommitment: source.commitment,
							expectedTargetHealthFactorBps: owner.targetHealthFactorBps,
							expectedAcceptedPriceEpoch: epoch,
							liquidationEpoch: await liquidationEpochOf(buyer, fixture.capital.address, id),
						},
					],
				} as const
				// Receipt gas includes storage refunds; only the upfront estimate is
				// suitable for the transaction's gas allowance and gas-cost screen.
				const estimate = await buyer.estimateContractGas(request)
				// A funder that chose the branch collects its own share in the same takeover. Another owner's share costs the same.
				const otherOwner = (await fixture.position(id + 2n)).owner
				const funderCollection = uncollected ? await buyer.estimateContractGas({ ...fixture.capital, functionName: 'collectLeftoverRep', args: [otherOwner] }) : 0n
				await buyer.simulateContract({ ...request, gas: estimate })
				const hash = await writeContractAndWait(buyer, () => buyer.writeContract({ ...request, gas: estimate }))
				const used = (await buyer.waitForTransactionReceipt({ hash })).gasUsed
				expect(estimate).toBeGreaterThan(used)
				// A mature full fill closes the source and inserts a funded receiver.
				expect(estimate).toBeLessThan(SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS - 100_000n)
				expect(estimate + funderCollection).toBeLessThan(SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS - 100_000n)
				expect((await fixture.position(id)).rep).toBe(0n)
				expect((await fixture.position(id)).commitment).toBe(0n)
				const receiver = await fixture.owner(1)
				expect(receiver.freeAttoRep).toBe(0n)
				const repaired = await fixture.position(receiver.positionId)
				const required = await buyer.readContract({ ...fixture.capital, functionName: 'requiredRep', args: [source.commitment, 10_000n] })
				const cap = 2n * (required - source.rep)
				const reward = cap < source.rep ? cap : source.rep
				expect(repaired).toMatchObject({ owner: buyer.account.address, rep: owner.freeAttoRep + reward, queued: false })
				const previous = await buyer.readContract({ ...fixture.capital, functionName: 'ownerAccount', args: [source.owner] })
				expect(previous.freeAttoRep).toBe(source.rep - reward)
				expect(repaired.commitment + (await fixture.position(id)).commitment).toBe(source.commitment)
				expect((await buyer.readContract({ ...fixture.capital, functionName: 'totals' }))[1]).toBe(demand)
				measurements.push({ owners: count, estimate, used, funderCollection })
			}
			const small = measurements[0]
			const large = measurements[1]
			if (small === undefined || large === undefined) throw new Error('Missing production takeover gas populations')
			expect(large.estimate).toBeLessThan(small.estimate * 3n + 250_000n)
			if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ productionTakeoverGas: measurements, alternating, uncollected })
		})
	}
})
