import { deployCommitmentIndexHarness } from './statoblast/securityPoolCommitmentIndexHarness'
import { describe, expect, test } from 'bun:test'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionPositionOf } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { burnedCollateralBalance, collateralBalance } from './statoblast/burnEvidence'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { addRepToMigrationBalance, splitMigrationRep } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import {
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as poolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as mathArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	ReputationToken_ReputationToken as repArtifact,
} from '../types/contractArtifact'

// Full-stack scenarios for the closing-price floor of the collateral repair auction:
// the real security pool, fork coordinator, price feed, auction and the child
// underwriter ledger, where winning lots join each bidder's own account, compared with a brute-force clearing model.
// Long run: AUDIT_FUZZ_FULL=1 (all seven closing prices instead of three) AUDIT_FUZZ_SEED=<n> (bid shapes and materialization order) bun ./tooling/testing/bun-test.mts solidity/ts/tests/auditAuctionSecurityPoolFloorFuzz.test.ts

let seed = Number(BigInt(process.env['AUDIT_FUZZ_SEED'] ?? '20261113') % 0xffffffffn)
const random = () => {
	seed = (seed + 0x6d2b79f5) | 0
	let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
	return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}
const below = (limit: number) => Math.floor(random() * limit)

type ModelBid = { id: bigint; lots: bigint; payment: bigint; bidder: WriteClient }

// Brute force: every winning lot gets `floor` REP; the highest payments win, equal ones in submission order.
function modelClearing(inventory: bigint, bids: readonly ModelBid[], maximum: bigint, floor: bigint) {
	const ascending = (a: bigint, b: bigint) => {
		if (a < b) return -1
		return a > b ? 1 : 0
	}
	const order = [...bids].sort((a, b) => ascending(b.payment, a.payment) || ascending(a.id, b.id))
	const fills = new Map<bigint, bigint>()
	let filled = 0n
	let raised = 0n
	for (const bid of order) {
		let won = 0n
		while (won < bid.lots && filled < maximum && (filled + 1n) * floor <= inventory) {
			won++
			filled++
			raised += bid.payment
		}
		fills.set(bid.id, won)
	}
	return { filled, attoRepPerLot: filled === 0n ? 0n : floor, raised, sold: filled * floor, fills }
}

describe('audit fuzz: collateral repair auction closing-price floor on the full stack', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	// Closing prices as a multiple (in percent) of the opening price.
	for (const closingPercent of process.env['AUDIT_FUZZ_FULL'] === '1' ? [100n, 60n, 130n, 4_000n, 14_000n, 30_000n, 60_000n] : [60n, 130n, 14_000n]) {
		test(`closing price at ${closingPercent}% of the opening price`, async () => {
			const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
			await context.report(unit)
			await context.open()
			const read = { abi: auctionArtifact.abi, address: context.auction } as const
			const [grid, lot, targetLots, inventory, minimumPayment, opening, shortfall] = await Promise.all([
				context.owner.readContract({ ...read, functionName: 'repGrid' }),
				context.owner.readContract({ ...read, functionName: 'lotRawCollateral' }),
				context.owner.readContract({ ...read, functionName: 'targetLots' }),
				context.owner.readContract({ ...read, functionName: 'inventoryAttoRep' }),
				context.owner.readContract({ ...read, functionName: 'minimumPaymentRawCollateralPerLot' }),
				context.owner.readContract({ ...read, functionName: 'openingConservativePrice' }),
				context.owner.readContract({ ...read, functionName: 'shortfallRawCollateral' }),
			])
			const multiplier = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'securityMultiplierBps' })
			const { harness: math } = await deployCommitmentIndexHarness(context.owner)
			const requiredAt = (price: bigint, health: bigint) => context.owner.readContract({ abi: mathArtifact.abi, address: math, functionName: 'requiredRep', args: [lot, price, multiplier, health] })
			const onGrid = (value: bigint) => ((value + grid - 1n) / grid) * grid
			// Random bids with ties around a few payments, from the minimum to more than the lot's REP is worth.
			const levels = [minimumPayment, minimumPayment + 1n, (17n * unit) / 10n, 2n * unit, 3n * unit]
			const bids: ModelBid[] = []
			const bidCount = 3 + below(4)
			for (let index = 0; index < bidCount; index++) {
				const bidder = index % 2 === 0 ? context.other : context.owner
				const payment = levels[below(levels.length)] ?? minimumPayment
				const lots = BigInt(1 + below(3))
				// A new bid ranks after every existing bid that pays as much.
				const rankedBefore = bids.filter(bid => bid.payment >= payment).reduce((sum, bid) => sum + bid.lots, 0n)
				if (rankedBefore >= targetLots) {
					await expect(context.bid(bidder, lots, payment)).rejects.toThrow('Better bids already exclude this bid')
					continue
				}
				const submitted = await context.bid(bidder, lots, payment)
				bids.push({ id: submitted.id, lots, payment, bidder })
			}
			// A valid quote shortly before the fixed close, funded with the smallest budget the feed accepts for that price.
			const closingPrice = (unit * closingPercent) / 100n
			await context.mock.setTime(context.deadline - 1_000n)
			if (closingPercent > 1_000n) {
				// A report at a much higher REP price needs more child REP than the fixture gives the reporter.
				await addRepToMigrationBalance(context.owner, context.source, 20_000n * unit)
				await splitMigrationRep(context.owner, context.source, 20_000n * unit, [1])
				await approveToken(context.owner, context.token, context.feed)
			}
			const budget = await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [closingPrice] })
			await context.report(closingPrice, budget)
			const closing = await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'conservativePrice' })
			const floor = onGrid(await requiredAt(closing, 10_000n))
			const expected = modelClearing(inventory, bids, targetLots, floor)
			const label = `closing=${closing} opening=${opening} floor=${floor} grid=${grid} lot=${lot} target=${targetLots} inventory=${inventory} bids=[${bids.map(bid => `#${bid.id}:${bid.lots}@${bid.payment}`).join(' ')}] model filled=${expected.filled} repPerLot=${expected.attoRepPerLot}`
			const capitalRepBefore = await context.balance(context.capital)
			const supply = () => context.owner.readContract({ abi: repArtifact.abi, address: context.token, functionName: 'totalSupply' })
			const supplyBefore = await supply()
			const settlement = await context.owner.readContract({ abi: poolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
			const settlementBefore = await collateralBalance(context.owner, fixture.securityPool, settlement)
			const burnedBefore = await burnedCollateralBalance(context.owner, fixture.securityPool)
			await context.finalize()
			const clearing = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization', args: [targetLots, floor] })
			expect({ label, filled: clearing.filledLots, attoRepPerLot: clearing.attoRepPerLot, sold: clearing.soldAttoRep, raised: clearing.raisedRawCollateral }).toEqual({ label, filled: expected.filled, attoRepPerLot: expected.attoRepPerLot, sold: expected.sold, raised: expected.raised })
			// ETH conservation: the child gets the raised collateral up to its shortfall and the rest is burned.
			const net = expected.raised < shortfall ? expected.raised : shortfall
			expect((await burnedCollateralBalance(context.owner, fixture.securityPool)) - burnedBefore).toBe(expected.raised - net)
			expect((await collateralBalance(context.owner, fixture.securityPool, settlement)) - settlementBefore).toBe(net)
			// Custody: the fork coordinator moves sold REP to the ledger and burns the rest; the auction never holds REP.
			expect(await context.balance(context.auction)).toBe(0n)
			expect((await context.balance(context.capital)) - capitalRepBefore).toBe(expected.sold)
			// REP conservation: the sold and burned inventory together are exactly the inventory.
			expect(expected.sold + (supplyBefore - (await supply()))).toBe(inventory)
			expect(await context.balance(context.forks)).toBe(0n)
			const refunds = bids.reduce((sum, bid) => sum + (bid.lots - (expected.fills.get(bid.id) ?? 0n)) * bid.payment, 0n)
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
			for (const bid of order) {
				const id = (await accountOf(bid.bidder)).positionId
				const lots = expected.fills.get(bid.id) ?? 0n
				const claim = () => writeContractAndWait(bid.bidder, () => bid.bidder.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[bid.id]] }))
				if (lots !== 0n && id !== 0n && BigInt(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'liquidationStarted', args: [id] })) !== 0n) {
					// Lots cannot join a liquidating position, so they wait in their own position (#2087).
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
				if (won === 0n) {
					expect(owner.positionId).toBe(base.positionId)
					continue
				}
				if (base.positionId !== 0n) expect(owner.positionId).toBe(base.positionId)
				for (const bid of bids.filter(candidate => candidate.bidder === bidder && (expected.fills.get(candidate.id) ?? 0n) !== 0n)) expect(await repairAuctionPositionOf(context.owner, context.capital, bid.id)).toMatchObject({ claimed: true, earnedRawCollateral: 0n })
				const position = await positionOf(owner.positionId)
				expect({ label, bidder: slot, rep: position.rep, commitment: position.commitment }).toEqual({ label, bidder: slot, rep: base.rep + won * expected.attoRepPerLot, commitment: base.commitment + won * lot })
				if (base.positionId !== 0n) continue
				// A bidder holding only auction lots starts healthy and backed at 100% at the ledger's conservative price.
				expect(BigInt(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'liquidationStarted', args: [owner.positionId] }))).toBe(0n)
				expect(position.rep).toBeGreaterThanOrEqual(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'requiredRep', args: [position.commitment, 10_000n] }))
			}
			expect((await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedAuctionPosition' }))[2]).toBe(0n)
			for (const bidder of [context.owner, context.other]) {
				const owed = bids.filter(bid => bid.bidder === bidder).reduce((sum, bid) => sum + (bid.lots - (expected.fills.get(bid.id) ?? 0n)) * bid.payment, 0n)
				const before = await collateralBalance(context.owner, fixture.securityPool, bidder.account.address)
				for (const bid of bids.filter(candidate => candidate.bidder === bidder && candidate.lots !== (expected.fills.get(candidate.id) ?? 0n)))
					await writeContractAndWait(bidder, () => bidder.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [bid.id, bidder.account.address] }))
				expect((await collateralBalance(context.owner, fixture.securityPool, bidder.account.address)) - before).toBe(owed)
			}
			expect(await collateralBalance(context.owner, fixture.securityPool, context.auction)).toBe(0n)
		})
	}
})
