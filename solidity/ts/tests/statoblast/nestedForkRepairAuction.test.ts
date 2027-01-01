import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { type Address, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { leftoverRepOf } from '../../testSupport/leftoverRep'
import { lockedForkCash } from '../../testSupport/lockedForkCash'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { addRepToMigrationBalance, forkUniverse, getUniverseData, getZoltarForkThreshold, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E, WEEK, YES } from '../forkLifecycleHarness'
import { backedAsk, prepareSecurityPoolCollateralRepairAuction, repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

// Zoltar lets the child of a fork fork again at any time. These tests drive the child's
// collateral repair auction through such an early fork: before the auction exists, before the
// first bid and while it takes bids, for every way the sale can end, and on into the child's own fork.
describe('Statoblast: collateral repair auctions across a child forked before it activates', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	type Auction = Awaited<ReturnType<typeof prepareSecurityPoolCollateralRepairAuction>>

	/** The owner migrates a fork threshold of REP into `child` and forks it on the question its parent forked on. */
	const forkChild = async (child: bigint) => {
		const owner = fixture.owner()
		const source = fixture.base.genesisUniverse
		const threshold = await getZoltarForkThreshold(owner, child)
		await addRepToMigrationBalance(owner, source, threshold)
		await splitMigrationRep(owner, source, threshold, [YES])
		await forkUniverse(owner, child, fixture.base.questionId)
		return (await getUniverseData(owner, child)).forkTime
	}
	const coordinator = (context: Auction) => ({ abi: forkArtifact.abi, address: context.forks }) as const
	const fill = (context: Auction, bidId: bigint) => context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bidId] })
	const supply = (context: Auction) => context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
	const leftoverOf = (reader: WriteClient, capital: Address, holder: WriteClient) => leftoverRepOf(reader, capital, holder.account.address)
	const claim = (context: Auction, bidIds: bigint[]) => writeContractAndWait(context.other, () => context.other.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [bidIds], gas: BRANCH_GAS }))
	const branch = async (context: Auction, universe: bigint) => {
		const { chosenPledgedAttoRep, chosenCommitment, collateralFromParent, repairAuction } = await context.owner.readContract({ ...coordinator(context), functionName: 'getBranchStatus', args: [universe] })
		// A branch is ready once its universe clock is.
		const ready = await context.owner.readContract({ ...coordinator(context), functionName: 'isReady', args: [universe] })
		return { chosenPledgedAttoRep, chosenCommitment, collateralFromParent, ready, repairAuction }
	}
	/** The child is active and frozen in its own fork, whose choice window runs eight weeks from activation. */
	const expectChildForkScheduled = async (context: Auction) => {
		const target = coordinator(context)
		expect(await context.owner.readContract({ ...target, functionName: 'isReady', args: [context.child] })).toBe(true)
		const activation = await e2e.activationTime(context.child)
		expect((await getUniverseData(context.owner, context.child)).forkTime).toBeLessThan(activation)
		expect((await context.owner.readContract({ ...target, functionName: 'getForkSchedule', args: [context.child] })).choiceDeadline).toBe(activation + 8n * WEEK)
		return activation
	}
	/** `choosers` follow the Yes grandchild, which then activates with their backing and all other REP the child had frozen. */
	const runChildFork = async (context: Auction, choosers: WriteClient[]) => {
		let expected = 0n
		for (const chooser of choosers) {
			const [principal] = await readOwnerCollateral(context.owner, context.capital, chooser.account.address)
			expected += principal
			await e2e.choose(chooser, context.child, YES)
		}
		const grandchild = await e2e.startAndActivateBranch(context.child, YES)
		const state = await branch(context, grandchild)
		expect(state.ready).toBe(true)
		expect(state.chosenPledgedAttoRep).toBe(expected)
		const [frozen] = await context.owner.readContract({ ...coordinator(context), functionName: 'forks', args: [context.child] })
		expect(frozen).toBe(2_000n * unit)
		expect(await e2e.rep(grandchild, await e2e.capital(grandchild))).toBe(frozen)
		return grandchild
	}

	test.each([{ when: 'before its branch starts' as const }, { when: 'before its first bid' as const }])('a child forked $when still sells and activates its repair auction', async ({ when }) => {
		let forkedAt = 0n
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.base.questionId, async child => {
			if (when === 'before its branch starts') forkedAt = await forkChild(child)
		})
		if (when === 'before its first bid') forkedAt = await forkChild(context.child)
		expect(forkedAt).toBeGreaterThan(0n)
		// Bidding happens in a universe that has already forked.
		const bid = await context.bid(context.other, 2n)
		await context.finalize()
		expect((await fill(context, bid.id)).filledLots).toBe(2n)
		await expectChildForkScheduled(context)
		// The winner claims its lots on the frozen ledger and follows the owner into the child's fork.
		await claim(context, [bid.id])
		await runChildFork(context, [context.owner, context.other])
	})

	test.each([{ ending: 'without any bid' as const }, { ending: 'partly filled' as const }])('a sale that ends $ending after the child forked mid-auction still activates the child', async ({ ending }) => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const auction = { abi: auctionArtifact.abi, address: context.auction } as const
		const inventory = await context.owner.readContract({ ...auction, functionName: 'inventoryAttoRep' })
		const lot = await context.owner.readContract({ ...auction, functionName: 'lotRawCollateral' })
		expect(await context.owner.readContract({ ...auction, functionName: 'targetLots' })).toBe(5n)
		const bid = ending === 'without any bid' ? undefined : await context.bid(context.other, 2n)
		await context.mock.setTime(context.deadline - 2n * DAY)
		await forkChild(context.child)
		const supplyBefore = await supply(context)
		await context.finalize()
		await expectChildForkScheduled(context)
		const filled = bid === undefined ? undefined : await fill(context, bid.id)
		const sold = ending === 'partly filled' ? (filled?.principalAttoRep ?? 0n) : 0n
		if (ending === 'partly filled') {
			expect(filled?.filledLots).toBe(2n)
			expect(sold).toBeGreaterThan(0n)
		}
		// Whatever the sale did not sell belongs to the owner who chose the branch, and the child's collateral state holds its assigned cash plus what was raised.
		expect(await supply(context)).toBe(supplyBefore)
		expect(await leftoverOf(context.owner, context.capital, context.owner)).toBe(inventory - sold)
		expect(await e2e.rep(context.child, context.capital)).toBe(1_000n * unit + inventory)
		expect(await e2e.rep(context.child, context.auction)).toBe(0n)
		expect(await e2e.rep(context.child, context.forks)).toBe(0n)
		const [collateralStateCash] = await e2e.collateralStateTotals(context.child)
		expect(collateralStateCash).toBe(5n * unit + (ending === 'partly filled' ? 2n * lot : 0n))
		if (bid !== undefined) await claim(context, [bid.id])
		await runChildFork(context, ending === 'partly filled' ? [context.owner, context.other] : [context.owner])
	})

	test('a winner in an early-forked child who neither claims nor chooses forfeits the lots when the choice window closes', async () => {
		// The claims sit on a second, still trading question, so the child carries live cash into its own fork.
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
		const target = coordinator(context)
		const lots = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'targetLots' })
		const bid = await context.bid(context.other, lots)
		await context.mock.setTime(context.deadline - 2n * DAY)
		await forkChild(context.child)
		await context.finalize()
		const won = await fill(context, bid.id)
		expect(won.filledLots).toBe(lots)
		await expectChildForkScheduled(context)
		// Only the owner acts in the child's fork. The winner's unclaimed lots are still part of the frozen backing.
		const [ownerPrincipal] = await readOwnerCollateral(context.owner, context.capital, context.owner.account.address)
		await e2e.choose(context.owner, context.child, YES)
		const [backing] = await context.owner.readContract({ ...target, functionName: 'forks', args: [context.child] })
		expect(backing).toBe(ownerPrincipal + won.principalAttoRep)
		const grandchild = await e2e.startBranch(context.child, YES)
		// The idle winner's REP did not follow anyone. The owner's commitment carries all the cash, so nothing needs that REP. It is not sold and waits for the owner who chose.
		const started = await branch(context, grandchild)
		expect(started.chosenPledgedAttoRep).toBe(ownerPrincipal)
		expect(started.repairAuction).toBe(zeroAddress)
		expect(await e2e.rep(grandchild, context.forks)).toBe(won.principalAttoRep)
		const grandchildCapital = await e2e.capital(grandchild)
		expect(await e2e.rep(grandchild, grandchildCapital)).toBe(ownerPrincipal)
		const supplyBefore = await e2e.supply(grandchild)
		// After the window the winner can still claim the lots in the forked child, but can no longer move them.
		await claim(context, [bid.id])
		await expect(context.other.simulateContract({ ...target, functionName: 'choose', args: [context.child, BigInt(YES), 0n, 0n, MAX_UINT256], gas: BRANCH_GAS })).rejects.toThrow('Fork choice window closed')
		await e2e.activateBranch(context.child, YES)
		expect((await branch(context, grandchild)).ready).toBe(true)
		expect(await e2e.supply(grandchild)).toBe(supplyBefore)
		expect(await e2e.rep(grandchild, context.forks)).toBe(0n)
		expect(await e2e.rep(grandchild, grandchildCapital)).toBe(backing)
		expect(await leftoverOf(context.owner, grandchildCapital, context.owner)).toBe(won.principalAttoRep)
		expect(await leftoverOf(context.owner, grandchildCapital, context.other)).toBe(0n)
	})

	test('what the first auction left unrepaired is for sale again in the next fork, for the REP of owners who chose nothing', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId, async child => {
			await forkChild(child)
		})
		const { owner, other, child } = context
		const target = coordinator(context)
		await addRepToMigrationBalance(owner, context.source, 1_000n * unit)
		await splitMigrationRep(owner, context.source, 1_000n * unit, [YES])
		const lot = await owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'lotRawCollateral' })
		const first = await context.bid(other, 2n)
		await context.finalize()
		const childCash = (await e2e.collateralStateTotals(child))[0]
		const claims = 10n * unit
		expect(childCash).toBe(5n * unit + 2n * lot)
		await claim(context, [first.id])
		// Only the owner chooses, and its branch carries all the collateral the child has.
		await e2e.choose(owner, child, YES)
		const grandchild = await e2e.startBranch(child, YES)
		expect(await lockedForkCash(owner, target.address, child, [grandchild])).toBe(0n)
		const deadline = (await owner.readContract({ ...target, functionName: 'getForkSchedule', args: [child] })).activationDeadline
		const second = await repairAuctionControls(fixture, { forks: context.forks, parent: child, outcome: YES, deadline })
		const read = (functionName: 'inventoryAttoRep' | 'shortfallRawCollateral' | 'targetLots') => owner.readContract({ abi: auctionArtifact.abi, address: second.auction, functionName })
		expect(await read('shortfallRawCollateral')).toBe(claims - childCash)
		// All REP of the absent winner is for sale.
		expect(await read('inventoryAttoRep')).toBe((await fill(context, first.id)).principalAttoRep)
		await second.bid(other, await read('targetLots'), await backedAsk(owner, second.auction))
		await second.finalize()
		expect((await e2e.collateralStateTotals(grandchild))[0]).toBe(claims)
	})

	test('two forks in a row run two repair auctions, the second only after the first one settled', async () => {
		// The claims sit on a second, still trading question, so both forks leave a live liability to repair.
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId, async child => {
			await forkChild(child)
		})
		const { owner, other, child } = context
		const target = coordinator(context)
		const grandchild = getChildUniverseId(child, YES)
		// REP for the owner's price reports in the grandchild.
		await addRepToMigrationBalance(owner, context.source, 1_000n * unit)
		await splitMigrationRep(owner, context.source, 1_000n * unit, [YES])
		// ---- first auction: the child's, in a universe that forked before the auction existed ----
		const firstAuction = { abi: auctionArtifact.abi, address: context.auction } as const
		const firstLots = await owner.readContract({ ...firstAuction, functionName: 'targetLots' })
		const firstLot = await owner.readContract({ ...firstAuction, functionName: 'lotRawCollateral' })
		const first = await context.bid(other, firstLots)
		// Until the child activates, its own fork has no schedule and cannot be frozen, so no grandchild branch can start.
		expect((await owner.readContract({ ...target, functionName: 'getForkSchedule', args: [child] })).activationDeadline).toBe(0n)
		await expect(owner.simulateContract({ ...target, functionName: 'startBranch', args: [child, BigInt(YES)], gas: BRANCH_GAS })).rejects.toThrow('Prepare source branch first')
		await context.finalize()
		const won = await fill(context, first.id)
		expect(won.filledLots).toBe(firstLots)
		const activation = await expectChildForkScheduled(context)
		expect(activation).toBeGreaterThanOrEqual(context.deadline)
		const childCash = (await e2e.collateralStateTotals(child)).rawCash
		expect(childCash).toBe((await branch(context, child)).collateralFromParent + firstLots * firstLot)
		// ---- the child's fork: only the first auction's winner chooses, so its small commitment leaves a shortfall and the owner's backing to sell ----
		await claim(context, [first.id])
		await e2e.choose(other, child, YES)
		await expect(owner.simulateContract({ ...target, functionName: 'startBranch', args: [child, BigInt(YES)], gas: BRANCH_GAS })).rejects.toThrow('Fork choices still open')
		expect((await branch(context, grandchild)).repairAuction).toBe(zeroAddress)
		const [frozenBacking] = await owner.readContract({ ...target, functionName: 'forks', args: [child] })
		// ---- second auction: the grandchild's, deployed when the child's choice window closes ----
		expect(await e2e.startBranch(child, YES)).toBe(grandchild)
		const secondDeadline = (await owner.readContract({ ...target, functionName: 'getForkSchedule', args: [child] })).activationDeadline
		expect(secondDeadline).toBe(activation + 9n * WEEK)
		const second = await repairAuctionControls(fixture, { forks: context.forks, parent: child, outcome: YES, deadline: secondDeadline })
		expect(second.auction).not.toBe(context.auction)
		const secondAuction = { abi: auctionArtifact.abi, address: second.auction } as const
		expect(await owner.readContract({ ...secondAuction, functionName: 'closesAt' })).toBe(secondDeadline)
		const forSale = await owner.readContract({ ...secondAuction, functionName: 'inventoryAttoRep' })
		// The absent owner backed 200 of the 205 commitment, so 9.76 of the 10 claims. The missing 4 of them put twice their part of its REP up for sale.
		expect(frozenBacking).toBe(2_000n * unit)
		const unchosen = frozenBacking - won.principalAttoRep
		expect(forSale).toBe((2n * unchosen * 4n * 205n) / (10n * 200n))
		const started = await branch(context, grandchild)
		expect(started.chosenPledgedAttoRep).toBe(won.principalAttoRep)
		const lots = await owner.readContract({ ...secondAuction, functionName: 'targetLots' })
		const lot = await owner.readContract({ ...secondAuction, functionName: 'lotRawCollateral' })
		expect(lots).toBeGreaterThan(1n)
		const bid = await second.bid(other, lots, await backedAsk(owner, second.auction))
		await second.finalize()
		const secondFill = await owner.readContract({ abi: auctionArtifact.abi, address: second.auction, functionName: 'previewBid', args: [bid.id] })
		expect(secondFill.filledLots).toBe(lots)
		const finished = await branch(context, grandchild)
		expect(finished.ready).toBe(true)
		// The second sale raised the grandchild's whole shortfall: its collateral state is as funded as the child's was. Equal lots
		// round the shortfall up by less than one attoETH each, and that excess never enters the collateral state.
		const grandchildCash = (await e2e.collateralStateTotals(grandchild)).rawCash
		expect(grandchildCash).toBe(childCash)
		const excess = finished.collateralFromParent + lots * lot - grandchildCash
		expect(excess).toBeGreaterThanOrEqual(0n)
		expect(excess).toBeLessThan(lots)
		expect(await e2e.rep(grandchild, second.auction)).toBe(0n)
		// The winner of the first auction chose the branch, so it also receives what the second one did not sell.
		const grandchildCapital = await e2e.capital(grandchild)
		expect(await e2e.rep(grandchild, grandchildCapital)).toBe(frozenBacking)
		expect(await leftoverOf(owner, grandchildCapital, other)).toBe(unchosen - secondFill.principalAttoRep)
		expect(await leftoverOf(owner, grandchildCapital, owner)).toBe(0n)
	})
})
