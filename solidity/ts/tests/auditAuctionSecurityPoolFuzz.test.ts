import { describe, expect, test } from 'bun:test'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionPositionOf } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { collateralBalance } from './statoblast/burnEvidence'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { leftoverRepOf } from '../testSupport/leftoverRep'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { addRepToMigrationBalance, splitMigrationRep } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import {
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	ReputationToken_ReputationToken as repArtifact,
} from '../types/contractArtifact'
import { auditFuzzSeed, fuzzBudget, fuzzReplay, fuzzScenarios, withReplay } from './auditFuzzBudget'
import { createFractionStream } from './auditFuzzRandom'

// Full-stack scenarios for the collateral repair auction: the real security pool, fork coordinator, price feed, auction
// and the child underwriter ledger, where winning lots join each bidder's own account, compared with a brute-force
// clearing model. The sale itself reads no price; the first price after activation varies per scenario.
// Long run: AUDIT_FUZZ_FULL=1 (all seven prices instead of three) AUDIT_FUZZ_SEED=<n> (bid shapes and materialization order) AUDIT_FUZZ_SECONDS=60 (adds random scenarios) bun ./tooling/testing/bun-test.mts solidity/ts/tests/auditAuctionSecurityPoolFuzz.test.ts

const FILE = 'auditAuctionSecurityPoolFuzz'
const BUDGET = fuzzBudget({ rounds: 1 })
const SEED = auditFuzzSeed()
const { below, pick, restart } = createFractionStream(SEED)
const minOf = (a: bigint, b: bigint) => (a < b ? a : b)

type ModelBid = { id: bigint; lots: bigint; min: bigint; bidder: WriteClient }

function modelClearing(bids: readonly ModelBid[], targetLots: bigint) {
	const ascending = (a: bigint, b: bigint) => {
		if (a < b) return -1
		return a > b ? 1 : 0
	}
	// Price-time priority: equal limits fill in submission (id) order.
	const order = [...bids].sort((a, b) => ascending(a.min, b.min) || ascending(a.id, b.id))
	const fills = new Map<bigint, bigint>()
	let filled = 0n
	let attoRepPerLot = 0n
	for (const bid of order) {
		const fill = minOf(bid.lots, targetLots - filled)
		fills.set(bid.id, fill)
		if (fill === 0n) continue
		filled += fill
		// Every winner receives the highest winning ask.
		attoRepPerLot = bid.min
	}
	return { filled, attoRepPerLot, sold: filled * attoRepPerLot, fills }
}

describe('audit fuzz: collateral repair auction on the full stack', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	// First prices of the branch as a percentage of the price before the fork.
	const FULL = process.env['AUDIT_FUZZ_FULL'] === '1'
	const allPricePercents = [100n, 60n, 130n, 4_000n, 14_000n, 30_000n, 60_000n]
	const checkFirstPrice = async (pricePercent: bigint) => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const read = { abi: auctionArtifact.abi, address: context.auction } as const
		const [grid, lot, targetLots, inventory, maximum] = await Promise.all([
			context.owner.readContract({ ...read, functionName: 'repGrid' }),
			context.owner.readContract({ ...read, functionName: 'lotRawCollateral' }),
			context.owner.readContract({ ...read, functionName: 'targetLots' }),
			context.owner.readContract({ ...read, functionName: 'inventoryAttoRep' }),
			context.owner.readContract({ ...read, functionName: 'maximumBidAttoRepPerLot' }),
		])
		expect(maximum * targetLots).toBeLessThanOrEqual(inventory)
		await expect(context.bid(context.other, 1n, 0n)).rejects.toThrow('Auction bid must use the REP price grid')
		await expect(context.bid(context.other, 1n, maximum + grid)).rejects.toThrow('Auction bid exceeds the REP share of one lot')
		// Random bids with ties around a few price levels, including one grid unit and the maximum.
		const levels = [grid, 5n * unit - ((5n * unit) % grid), 6n * unit - ((6n * unit) % grid), 40n * unit - ((40n * unit) % grid), maximum]
		const bids: ModelBid[] = []
		const bidCount = 3 + below(4)
		for (let index = 0; index < bidCount; index++) {
			const bidder = index % 2 === 0 ? context.other : context.owner
			const min = levels[below(levels.length)] ?? grid
			const lots = BigInt(1 + below(3))
			// A new bid ranks after every existing bid at its limit.
			const rankedBefore = bids.filter(bid => bid.min <= min).reduce((sum, bid) => sum + bid.lots, 0n)
			if (rankedBefore >= targetLots) {
				await expect(context.bid(bidder, lots, min)).rejects.toThrow('Better bids already exclude this bid')
				continue
			}
			const submitted = await context.bid(bidder, lots, min)
			bids.push({ id: submitted.id, lots, min, bidder })
		}
		const expected = modelClearing(bids, targetLots)
		const label = `price=${pricePercent}% maximum=${maximum} grid=${grid} lot=${lot} target=${targetLots} inventory=${inventory} bids=[${bids.map(bid => `#${bid.id}:${bid.lots}@${bid.min}`).join(' ')}] model filled=${expected.filled} repPerLot=${expected.attoRepPerLot}`
		const capitalRepBefore = await context.balance(context.capital)
		const supply = () => context.owner.readContract({ abi: repArtifact.abi, address: context.token, functionName: 'totalSupply' })
		const supplyBefore = await supply()
		await context.finalize()
		const clearing = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })
		expect({ label, filled: clearing.filledLots, attoRepPerLot: clearing.attoRepPerLot, sold: clearing.filledLots * clearing.attoRepPerLot }).toEqual({ label, filled: expected.filled, attoRepPerLot: expected.attoRepPerLot, sold: expected.sold })
		// Every winning lot receives at least one grid unit and at most its share of the sale.
		if (clearing.filledLots !== 0n) {
			expect(clearing.attoRepPerLot).toBeGreaterThanOrEqual(grid)
			expect(clearing.attoRepPerLot).toBeLessThanOrEqual(maximum)
		}
		// Custody: the fork coordinator moves the whole inventory to the ledger, sold or not; the auction never holds REP.
		expect(await context.balance(context.auction)).toBe(0n)
		expect((await context.balance(context.capital)) - capitalRepBefore).toBe(inventory)
		// REP conservation: nothing is burned, and what is not sold belongs to the only owner who chose the branch.
		expect(await supply()).toBe(supplyBefore)
		const leftover = inventory - expected.sold
		const leftoverOf = (holder: WriteClient) => leftoverRepOf(context.owner, context.capital, holder.account.address)
		expect(await leftoverOf(context.owner)).toBe(leftover)
		expect(await leftoverOf(context.other)).toBe(0n)
		expect(await context.balance(context.forks)).toBe(0n)
		const refunds = bids.reduce((sum, bid) => sum + (bid.lots - (expected.fills.get(bid.id) ?? 0n)) * lot, 0n)
		expect(await collateralBalance(context.owner, fixture.securityPool, context.auction)).toBe(refunds)
		const auctionPosition = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedAuctionPosition' })
		expect(auctionPosition[2]).toBe(expected.filled)
		if (expected.filled !== 0n) expect(auctionPosition[3]).toBe(expected.attoRepPerLot)
		// Without any filled lot no auction position is installed; each bid still reads as an unclaimed bid without lots.
		if (expected.filled === 0n) for (const bid of bids) expect(await repairAuctionPositionOf(context.owner, context.capital, bid.id)).toMatchObject({ claimed: false, principal: 0n, commitment: 0n })
		for (const bid of expected.filled === 0n ? [] : bids) {
			const fill = expected.fills.get(bid.id) ?? 0n
			const position = await repairAuctionPositionOf(context.owner, context.capital, bid.id)
			expect({ label, bid: bid.id, principal: position.principal, commitment: position.commitment, claimed: position.claimed }).toEqual({ label, bid: bid.id, principal: fill * expected.attoRepPerLot, commitment: fill * lot, claimed: false })
			if (fill !== 0n && BigInt(position.liquidationStarted) !== 0n) throw new Error(`winner ${bid.id} is under an adverse observation (${position.liquidationStarted}, ${typeof position.liquidationStarted}) immediately after closing: ${label}`)
		}
		// The branch's first price, funded with the smallest budget the feed accepts for it.
		const price = (unit * pricePercent) / 100n
		if (pricePercent > 1_000n) {
			// A report at a much higher REP price needs more child REP than the fixture gives the reporter.
			await addRepToMigrationBalance(context.owner, context.source, 20_000n * unit)
			await splitMigrationRep(context.owner, context.source, 20_000n * unit, [1])
			await approveToken(context.owner, context.token, context.feed)
		}
		await context.report(price, await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [price] }))
		// Lazy materialization into each bidder's own account, in random bid order. Whichever of a
		// bidder's bids comes first moves all its winning lots; the owner also holds an imported position.
		const bidders = [context.owner, context.other]
		const accountOf = (bidder: WriteClient) => context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'ownerAccount', args: [bidder.account.address] })
		const positionOf = (id: bigint) => context.owner.readContract({ abi: indexArtifact.abi, address: context.index, functionName: 'accountOf', args: [id] })
		const bases = await Promise.all(
			bidders.map(async bidder => {
				const account = await accountOf(bidder)
				return account.positionId === 0n ? { positionId: 0n, rep: 0n, commitment: 0n } : { positionId: account.positionId, ...(await positionOf(account.positionId)) }
			}),
		)
		const order = [...bids]
		for (let index = order.length - 1; index > 0; index--) {
			const other = below(index + 1)
			const first = order[index]
			const second = order[other]
			if (first === undefined || second === undefined) throw new Error('Shuffle index out of range')
			order[index] = second
			order[other] = first
		}
		const waitingBids = new Set<bigint>()
		// Asks have no lower limit, so the lots may lack backing at this price although their bidder's position has enough.
		const lotsShort = expected.attoRepPerLot < (await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'requiredRep', args: [lot, 10_000n] }))
		for (const bid of order) {
			const id = (await accountOf(bid.bidder)).positionId
			const lots = expected.fills.get(bid.id) ?? 0n
			const claim = () => writeContractAndWait(bid.bidder, () => bid.bidder.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[bid.id]] }))
			if (lots !== 0n && id !== 0n && (lotsShort || BigInt(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'liquidationStarted', args: [id] })) !== 0n)) {
				// Neither side may be short when lots join a position, so they wait in their own position (#2087).
				await claim()
				waitingBids.add(bid.id)
				const separate = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'isolatedBidPosition', args: [bid.id] })
				expect(separate).not.toBe(0n)
				expect(await positionOf(separate)).toMatchObject({ rep: lots * expected.attoRepPerLot, commitment: lots * lot })
				expect((await repairAuctionPositionOf(context.owner, context.capital, bid.id)).claimed).toBe(false)
			} else await claim()
		}
		for (const [slot, bidder] of bidders.entries()) {
			const base = bases[slot]
			if (base === undefined) throw new Error('Bidder base missing')
			const owner = await accountOf(bidder)
			const won = bids.filter(bid => bid.bidder === bidder && !waitingBids.has(bid.id)).reduce((sum, bid) => sum + (expected.fills.get(bid.id) ?? 0n), 0n)
			expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedRepairAuctionBids', args: [bidder.account.address] })).toBe(BigInt(bids.filter(bid => bid.bidder === bidder && waitingBids.has(bid.id)).length))
			// The owner's position held its share of the unsold REP before any claim. Buying lots earns no share.
			expect((await readOwnerCollateral(context.owner, context.capital, bidder.account.address)).principal).toBe(base.rep + won * expected.attoRepPerLot)
			if (won === 0n) {
				expect(owner.positionId).toBe(base.positionId)
				continue
			}
			if (base.positionId !== 0n) expect(owner.positionId).toBe(base.positionId)
			for (const bid of bids.filter(candidate => candidate.bidder === bidder && !waitingBids.has(candidate.id) && (expected.fills.get(candidate.id) ?? 0n) !== 0n)) expect(await repairAuctionPositionOf(context.owner, context.capital, bid.id)).toMatchObject({ claimed: true, earnedRawCollateral: 0n })
			const position = await positionOf(owner.positionId)
			expect({ label, bidder: slot, rep: position.rep, commitment: position.commitment }).toEqual({ label, bidder: slot, rep: base.rep + won * expected.attoRepPerLot, commitment: base.commitment + won * lot })
			if (base.positionId !== 0n) continue
			// A bidder holding only auction lots is liquidatable exactly when its lots lack backing at the ledger's conservative price.
			const started = BigInt(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'liquidationStarted', args: [owner.positionId] }))
			const required = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'requiredRep', args: [position.commitment, 10_000n] })
			expect(started === 0n).toBe(position.rep >= required)
		}
		expect((await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedAuctionPosition' }))[2]).toBe(0n)
		for (const bidder of [context.owner, context.other]) {
			const owed = bids.filter(bid => bid.bidder === bidder).reduce((sum, bid) => sum + (bid.lots - (expected.fills.get(bid.id) ?? 0n)) * lot, 0n)
			const before = await collateralBalance(context.owner, fixture.securityPool, bidder.account.address)
			for (const bid of bids.filter(candidate => candidate.bidder === bidder && candidate.lots !== (expected.fills.get(candidate.id) ?? 0n)))
				await writeContractAndWait(bidder, () => bidder.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [bid.id, bidder.account.address] }))
			expect((await collateralBalance(context.owner, fixture.securityPool, bidder.account.address)) - before).toBe(owed)
		}
		expect(await collateralBalance(context.owner, fixture.securityPool, context.auction)).toBe(0n)
	}

	for (const pricePercent of FULL ? allPricePercents : [60n, 130n, 14_000n])
		test(`first price at ${pricePercent}% of the price before the fork`, () =>
			withReplay(
				// The tests share one stream, so a replay runs the whole file.
				() => fuzzReplay(FILE, { AUDIT_FUZZ_SEED: SEED, AUDIT_FUZZ_FULL: FULL ? 1 : undefined }),
				() => checkFirstPrice(pricePercent),
			))

	// The fixed prices above are the ordinary run; an explicit budget adds more bid shapes and closing orders.
	test.skipIf(process.env['AUDIT_FUZZ_SECONDS'] === undefined && process.env['AUDIT_FUZZ_ROUNDS'] === undefined)('random first prices within the requested budget', async () => {
		const ethereum = fixture.base.mockWindow
		let baseline = await ethereum.anvilSnapshot()
		restart()
		await fuzzScenarios(
			round => fuzzReplay(FILE, { AUDIT_FUZZ_SEED: SEED, AUDIT_FUZZ_ROUNDS: round }),
			BUDGET.start(),
			async () => {
				await ethereum.anvilRevert(baseline)
				baseline = await ethereum.anvilSnapshot()
				await checkFirstPrice(pick(allPricePercents))
			},
		)
	})
})
