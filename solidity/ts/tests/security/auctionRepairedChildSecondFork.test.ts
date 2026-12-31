import { writeForkChoice, readOwnerCollateral } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact,
} from '../../types/contractArtifact'
import { leftoverRepOf } from '../../testSupport/leftoverRep'
import { lockedForkCash } from '../../testSupport/lockedForkCash'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E, NO, OUTCOMES, WEEK, YES } from '../forkLifecycleHarness'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionPositionOf } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { settlementOf } from '../../testSupport/securityPoolModules'

// Scenario 4: a branch that not every provider chose is repaired by the collateral repair
// auction, its winners' lots join their own accounts lazily, and then that child universe forks.
describe('an auction-repaired child keeps winner rights and conserves assets across a second fork', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)

	test('tie at the margin, lazy winners, second fork', async () => {
		const { base } = fixture
		const U0 = base.genesisUniverse
		const q1 = base.questionId
		const q2 = fixture.secondQuestionId
		const trader = fixture.other()
		// A second, still trading question keeps live claims through both forks.
		await fixture.prepare()
		await fixture.mint(10n * unit, q2)
		// Both providers end up with 2,000 pledged REP, so each branch receives half of the collateral.
		await writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [trader.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, trader)
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const owner = context.owner
		const C = context.child
		const [loser, b3, b4, b5, forker] = [e2e.account(2), e2e.account(3), e2e.account(4), e2e.account(5), e2e.account(6)]
		const coordinator = { abi: coordinatorArtifact.abi, address: context.forks }
		const capitalC = { abi: capitalArtifact.abi, address: context.capital }
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const settlement = await e2e.settlement()
		const fork0 = await e2e.forkTime(U0)
		const cashOf = async (holders: Record<string, Address>) => Object.fromEntries(await Promise.all(Object.entries(holders).map(async ([name, holder]) => [name, await e2e.cash(holder)] as const)))
		const repOf = async (universe: bigint, holders: Record<string, Address>) => Object.fromEntries(await Promise.all(Object.entries(holders).map(async ([name, holder]) => [name, await e2e.rep(universe, holder)] as const)))
		const sum = (values: Record<string, bigint>) => Object.values(values).reduce((total, value) => total + value, 0n)

		const targetLots = await owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'targetLots' })
		const inventory = await owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'inventoryAttoRep' })
		expect(targetLots).toBe(10n)
		// The other provider's 2,000 REP chose No, and all of it is for sale here.
		expect(inventory).toBe(2_000n * unit)
		// The fork coordinator keeps the inventory; the auction only records its amount.
		expect(await e2e.rep(C, context.forks)).toBe(inventory)
		expect(await e2e.rep(C, context.auction)).toBe(0n)

		// ---- the auction ----
		for (const bidder of [loser, b3, b4, b5]) await wrapWeth(bidder, 20n * unit)
		const wallets = { loser: loser.account.address, b3: b3.account.address, b4: b4.account.address, b5: b5.account.address }
		const cashBeforeBids = await cashOf(wallets)
		// The expensive bid arrives first; the three better bids then exclude it.
		const losing = await context.bid(loser, 2n, 80n * unit)
		const best = await context.bid(b3, 4n, 5n * unit)
		const tieA = await context.bid(b4, 3n, 6n * unit)
		const tieB = await context.bid(b5, 5n, 6n * unit)
		expect(await e2e.cash(context.auction)).toBe(14n * unit)
		// The excluded bid is refundable before the close; no better bid can be displaced by a worse one.
		expect(await owner.readContract({ ...auction, functionName: 'earlyRefundRawCollateral', args: [losing.id] })).toBe(2n * unit)
		await writeContractAndWait(loser, () => loser.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [losing.id, loser.account.address] }))
		expect(await e2e.cash(loser.account.address)).toBe(cashBeforeBids['loser'] ?? 0n)
		await expect(loser.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'submitBid', args: [1n, 80n * unit, MAX_UINT256, MAX_UINT256] })).rejects.toThrow('Better bids already exclude this bid')

		const supplyBeforeClose = await e2e.supply(C)
		await context.finalize()
		const clearing = await owner.readContract({ ...auction, functionName: 'clearing' })
		const [repPerLot, filledLots] = clearing
		const sold = filledLots * repPerLot
		expect(filledLots).toBe(10n)
		// Every winner receives the highest winning ask.
		expect(repPerLot).toBe(6n * unit)
		expect(sold).toBe(10n * repPerLot)
		const fills = await Promise.all([losing, best, tieA, tieB].map(bid => owner.readContract({ ...auction, functionName: 'previewBid', args: [bid.id] })))
		// Four lots at the best price; equal limits fill in submission order, so the earlier tied bid fills first.
		expect(fills.map(fill => fill.filledLots)).toEqual([0n, 4n, 3n, 3n])
		expect(fills.map(fill => fill.refundRawCollateral)).toEqual([2n * unit, 0n, 0n, 2n * unit])
		// The early refund was final: the excluded bid cannot be refunded a second time after the close.
		await expect(loser.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [losing.id, loser.account.address] })).rejects.toThrow('Auction bid has already been settled')
		for (const fill of fills) expect(fill.principalAttoRep).toBe(fill.filledLots * repPerLot)
		await expect(b4.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [tieA.id, b4.account.address] })).rejects.toThrow('Auction bid has no refund')
		await writeContractAndWait(b5, () => b5.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [tieB.id, b5.account.address] }))
		const cashAfterAuction = await cashOf(wallets)
		expect([cashAfterAuction['loser'], cashAfterAuction['b3'], cashAfterAuction['b4'], cashAfterAuction['b5']]).toEqual([cashBeforeBids['loser'], (cashBeforeBids['b3'] ?? 0n) - 4n * unit, (cashBeforeBids['b4'] ?? 0n) - 3n * unit, (cashBeforeBids['b5'] ?? 0n) - 3n * unit])
		// Custody after the close: the auction and coordinator are empty, sold REP is in capital, and the unsold rest belongs to the owner who chose the branch.
		expect(await e2e.cash(context.auction)).toBe(0n)
		expect(await e2e.cash(context.forks)).toBe(0n)
		expect(await e2e.rep(C, context.auction)).toBe(0n)
		expect(await e2e.rep(C, context.forks)).toBe(0n)
		expect(await e2e.rep(C, context.capital)).toBe(2_000n * unit + inventory)
		expect(await e2e.rep(C, settlement)).toBe(0n)
		expect(await e2e.supply(C)).toBe(supplyBeforeClose)
		const unsold = inventory - sold
		const leftoverOf = (capital: Address, holder: WriteClient) => leftoverRepOf(owner, capital, holder.account.address)
		expect(await leftoverOf(context.capital, owner)).toBe(unsold)
		// Winning lots earn no share of it.
		for (const winner of [b3, b4, b5]) expect(await leftoverOf(context.capital, winner)).toBe(0n)
		// One settlement engine holds every universe: 20 sealed in the origin (10 carried here, 10 reserved for the No child) plus 10 raised.
		expect((await e2e.cash(settlement)) - (await e2e.owedFees(U0))).toBe(30n * unit)
		// The first price after activation reserves the fork question, whose claims are final; the other question's claims stay live.
		expect((await e2e.collateralStateTotals(C))[0]).toBe(20n * unit)
		await context.report()
		expect((await e2e.collateralStateTotals(C))[0]).toBe(10n * unit)
		expect((await e2e.collateralStateQuestionClaim(C, q1))[1]).toBe(10n * unit)

		// ---- lazy materialization: a keeper materializes b3; b4 and b5 stay in the shared auction position ----
		await writeContractAndWait(forker, () => forker.writeContract({ ...capitalC, functionName: 'claimRepairAuctionBids', args: [[best.id]] }))
		const position = (bidId: bigint) => repairAuctionPositionOf(owner, capitalC.address, bidId)
		expect((await position(best.id)).claimed).toBe(true)
		expect((await position(tieA.id)).claimed).toBe(false)
		expect((await position(tieB.id)).claimed).toBe(false)
		const totalsC = await owner.readContract({ ...capitalC, functionName: 'totals' })
		expect(totalsC[0]).toBe(2_000n * unit + inventory)
		expect(totalsC[1]).toBe(210n * unit)

		// The fork question itself is final in this child three days after activation; its holders redeem here.
		const pool1C = (await e2e.materialize(fixture.poolFor(q1).questionLedger, C)).pool
		await base.mockWindow.setTime(context.deadline + 3n * DAY + 1n)
		for (const outcome of OUTCOMES) await e2e.migrateShares(trader, U0, outcome, [YES], q1)
		const q1Quote = await owner.readContract({ ...(await settlementOf(owner, e2e.securityPool().address)), functionName: 'previewRedemptionNow', args: [pool1C, 10n * unit] })

		// ---- the repaired child forks on an unrelated question ----
		await e2e.migrateWalletRep(forker, U0, 700_000n * unit, [YES])
		await base.mockWindow.setTime(fork0 + 10n * WEEK)
		await e2e.forkOn(forker, C, await e2e.unrelatedQuestion('auction child: second fork'))
		await e2e.freeze(C, forker)
		const forkState = await owner.readContract({ ...coordinator, functionName: 'forks', args: [C] })
		const [backing, commitment, cash] = forkState
		// The snapshot counts the whole auction position, materialized or not, and the owner's share of the unsold REP.
		expect(backing).toBe(2_000n * unit + inventory)
		expect(commitment).toBe(210n * unit)

		// The finalized fork question pays its collateral quote in the forked child, and never REP.
		const q1Redeemed = await e2e.redeemShares(trader, pool1C)
		expect(q1Redeemed).toEqual({ cash: q1Quote, rep: 0n })

		// ---- choices: owner and the unmaterialized b4 follow Yes, the materialized b3 follows No, b5 never acts ----
		await e2e.choose(owner, C, YES)
		const chooseAs = (bidder: WriteClient, outcome: number) => writeContractAndWait(bidder, () => writeForkChoice(bidder, coordinator.address, C, BigInt(outcome), BRANCH_GAS))
		// An unclaimed bid blocks its bidder's choice until anyone claims it; the claim then lets the lots follow the choice.
		expect((await position(tieA.id)).claimed).toBe(false)
		await expect(chooseAs(b4, YES)).rejects.toThrow('Claim repair auction bids before choosing')
		await writeContractAndWait(forker, () => forker.writeContract({ ...capitalC, functionName: 'claimRepairAuctionBids', args: [[tieA.id]] }))
		expect((await position(tieA.id)).claimed).toBe(true)
		await chooseAs(b4, YES)
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'prepareBranch', args: [C, BigInt(NO)], gas: BRANCH_GAS }))
		await chooseAs(b3, NO)
		await expect(chooseAs(b3, YES)).rejects.toThrow('Fork choice already recorded')
		const G1 = getChildUniverseId(C, YES)
		const G2 = getChildUniverseId(C, NO)
		const branch = async (universe: bigint) => {
			const [, , chosenPledgedAttoRep, chosenCommitment, collateralFromParent] = await owner.readContract({ ...coordinator, functionName: 'branches', args: [universe] })
			return { chosenPledgedAttoRep, chosenCommitment, collateralFromParent }
		}
		expect(await branch(G1)).toMatchObject({ chosenPledgedAttoRep: 2_000n * unit + unsold + 3n * repPerLot, chosenCommitment: 203n * unit })
		expect(await branch(G2)).toMatchObject({ chosenPledgedAttoRep: 4n * repPerLot, chosenCommitment: 4n * unit })
		// After the choice window the idle winner can no longer choose.
		await e2e.startBranch(C, YES)
		await e2e.startBranch(C, NO)
		await expect(chooseAs(b5, YES)).rejects.toThrow('Fork choice window closed')
		await e2e.activateBranch(C, YES)
		await e2e.activateBranch(C, NO)
		const capitalG1 = await e2e.capital(G1)
		const capitalG2 = await e2e.capital(G2)
		const auctionG1 = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [G1] })
		const auctionG2 = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [G2] })
		const g1 = await branch(G1)
		const g2 = await branch(G2)
		// Every winner's principal arrived in the branch it chose, under the bidder's own address.
		// Neither branch sold a lot, so its choosers also share the REP of everyone who did not choose it, by commitment.
		const collateralOf = async (capital: Address, holder: Address) => readOwnerCollateral(owner, capital, holder)
		const chosenByOwner = 2_000n * unit + unsold
		const shareG1 = await leftoverOf(capitalG1, b4)
		const [exact, rest] = [((backing - g1.chosenPledgedAttoRep) * 3n) / 203n, backing - g1.chosenPledgedAttoRep - shareG1]
		expect(shareG1 - exact < 4n && exact - shareG1 < 4n).toBe(true)
		expect((await collateralOf(capitalG1, b4.account.address)).slice(0, 2)).toEqual([3n * repPerLot + shareG1, 3n * unit])
		expect((await collateralOf(capitalG2, b3.account.address)).slice(0, 2)).toEqual([backing, 4n * unit])
		expect((await collateralOf(capitalG1, owner.account.address)).slice(0, 2)).toEqual([chosenByOwner + rest, 200n * unit])
		expect((await collateralOf(capitalG1, b5.account.address))[0]).toBe(0n)
		expect((await collateralOf(capitalG2, b5.account.address))[0]).toBe(0n)

		// ---- REP per grandchild: the whole frozen backing arrived in each branch, and nothing was burned ----
		const repTable: Record<string, unknown>[] = []
		for (const [name, universe, capital, auction, state] of [
			['G1 (Yes)', G1, capitalG1, auctionG1, g1],
			['G2 (No)', G2, capitalG2, auctionG2, g2],
		] as const) {
			const held = await repOf(universe, { capital, settlement, coordinator: coordinator.address, auction })
			repTable.push({ branch: name, ...held, chosenPledgedAttoRep: state.chosenPledgedAttoRep })
			expect(held['capital']).toBe(backing)
			expect(held['coordinator']).toBe(0n)
			expect(sum(held)).toBe(backing)
		}
		// The forked child keeps no pledged REP.

		// ---- q2 claims follow origin -> C -> grandchildren ----
		for (const outcome of OUTCOMES) await e2e.migrateShares(trader, U0, outcome, [YES], q2)
		const pool2C = await e2e.poolOf(q2, C)
		// Migrating to several branches at once needs their question ledgers; anyone can prepare and activate them.
		const pools = { G1: (await e2e.materialize(pool2C, G1, trader)).pool, G2: (await e2e.materialize(pool2C, G2, trader)).pool }
		for (const outcome of OUTCOMES) await e2e.migrateShares(trader, C, outcome, [YES, NO], q2)
		const cashTable: Record<string, unknown>[] = []
		let q2Cash = 0n
		for (const [name, universe, pool] of [
			['G1 (Yes)', G1, pools.G1],
			['G2 (No)', G2, pools.G2],
		] as const) {
			for (const outcome of OUTCOMES) expect(await e2e.shareBalance(trader.account.address, universe, outcome, q2)).toBe(10n * unit)
			const quoteCash = await owner.readContract({ ...(await settlementOf(owner, e2e.securityPool().address)), functionName: 'previewRedemptionNow', args: [pool, 10n * unit] })
			const before = { cash: await e2e.cash(trader.account.address), rep: await e2e.rep(universe, trader.account.address) }
			await writeContractAndWait(trader, () => trader.writeContract({ abi: poolArtifact.abi, address: pool, functionName: 'redeemCompleteSet', args: [10n * unit, 0n, MAX_UINT256], gas: BRANCH_GAS }))
			const got = { cash: (await e2e.cash(trader.account.address)) - before.cash, rep: (await e2e.rep(universe, trader.account.address)) - before.rep }
			expect(got).toEqual({ cash: quoteCash, rep: 0n })
			q2Cash += got.cash
			cashTable.push({ branch: name, ...got, settlementRepLeft: await e2e.rep(universe, settlement) })
		}
		// The idle winner's lots leave nothing behind: the chosen REP carries their cash within the limit.
		const locked = await lockedForkCash(owner, coordinator.address, C, [G1, G2])
		expect(locked >= 0n && locked <= 1n).toBe(true)
		expect(await e2e.shareBalance(trader.account.address, G1, YES, q2)).toBe(0n)
		expect(q2Cash).toBe(g1.collateralFromParent + g2.collateralFromParent)

		// ---- origin: both providers chose, so each child has its half and nothing is locked ----
		const capital0 = await e2e.capital(U0)
		expect(await lockedForkCash(owner, coordinator.address, U0, [C, getChildUniverseId(U0, NO)])).toBe(0n)
		const reservedForNo = (await branch(getChildUniverseId(U0, NO))).collateralFromParent
		expect(reservedForNo).toBe(10n * unit)
		const custody = await cashOf({ settlement, coordinator: coordinator.address, auction: context.auction, capitalC: context.capital, capitalG1, capitalG2 })
		const originFees = await e2e.owedFees(U0)
		expect(originFees).toBeGreaterThan(0n)
		// Settlement custody ends at the origin's unclaimed fees, the cash the unstarted No child still has to receive and rounding dust.
		expect(custody['settlement']).toBe(originFees + reservedForNo + cash - g1.collateralFromParent - g2.collateralFromParent)
		expect(sum(custody)).toBeLessThanOrEqual(originFees + reservedForNo + 3n)

		// The origin's purchase-fee stream kept vesting for the providers who earned it and pays out completely.
		for (const claimant of [owner, trader]) await writeContractAndWait(claimant, () => claimant.writeContract({ abi: capitalArtifact.abi, address: capital0, functionName: 'claimEarnings', args: [claimant.account.address] }))
		expect(await e2e.owedFees(U0)).toBe(0n)
		expect(await e2e.rep(U0, capital0)).toBe(0n)

		// ---- the winner who never acted: its lots stayed in the snapshot and now back the branches' claims ----
		expect((await position(tieB.id)).claimed).toBe(false)
		await writeContractAndWait(forker, () => forker.writeContract({ ...capitalC, functionName: 'claimRepairAuctionBids', args: [[tieB.id]] }))
		expect((await position(tieB.id)).claimed).toBe(true)
		const idle = await collateralOf(context.capital, b5.account.address)
		expect(idle.slice(0, 2)).toEqual([3n * repPerLot, 3n * unit])
		await expect(b5.simulateContract({ ...capitalC, functionName: 'withdrawPrincipal', args: [1n, b5.account.address] })).rejects.toThrow('Capital universe inactive')
		expect(await e2e.rep(C, context.capital)).toBe(0n)
	})

	test('an undersubscribed auction shares unsold inventory while funded winners survive a second fork', async () => {
		const { base } = fixture
		const U0 = base.genesisUniverse
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const owner = context.owner
		const C = context.child
		const [b3, b4, forker] = [e2e.account(3), e2e.account(4), e2e.account(6)]
		const coordinator = { abi: coordinatorArtifact.abi, address: context.forks }
		const capitalC = { abi: capitalArtifact.abi, address: context.capital }
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const settlement = await e2e.settlement()
		const fork0 = await e2e.forkTime(U0)
		for (const bidder of [b3, b4]) await wrapWeth(bidder, 20n * unit)
		// Three of five lots are funded: each receives the highest winning ask, and the unsold rest goes to the owner who chose Yes.
		const first = await context.bid(b3, 1n, 5n * unit)
		const second = await context.bid(b4, 2n, 6n * unit)
		const supplyBeforeClose = await e2e.supply(C)
		await context.finalize()
		const [repPerLot, filledLots] = await owner.readContract({ ...auction, functionName: 'clearing' })
		const sold = filledLots * repPerLot
		expect(filledLots).toBe(3n)
		expect(sold).toBe(3n * repPerLot)
		expect(await e2e.rep(C, context.capital)).toBe(2_000n * unit)
		expect(await leftoverRepOf(owner, capitalC.address, owner.account.address)).toBe(1_000n * unit - sold)
		// Claims are backed by collateral only: no REP reaches settlement, and none is burned.
		expect(await e2e.rep(C, settlement)).toBe(0n)
		expect(await e2e.rep(C, context.auction)).toBe(0n)
		expect(await e2e.supply(C)).toBe(supplyBeforeClose)
		// b3's bid is claimed before the fork, b4's only afterwards, on the frozen ledger.
		await writeContractAndWait(forker, () => forker.writeContract({ ...capitalC, functionName: 'claimRepairAuctionBids', args: [[first.id]] }))
		await e2e.migrateWalletRep(forker, U0, 700_000n * unit, [YES])
		await base.mockWindow.setTime(fork0 + 10n * WEEK)
		await e2e.forkOn(forker, C, await e2e.unrelatedQuestion('auction child: undersubscribed second fork'))
		await e2e.freeze(C, forker)
		const [backing] = await owner.readContract({ ...coordinator, functionName: 'forks', args: [C] })
		expect(backing).toBe(2_000n * unit)
		await e2e.choose(owner, C, YES)
		await writeContractAndWait(forker, () => forker.writeContract({ ...capitalC, functionName: 'claimRepairAuctionBids', args: [[second.id]] }))
		for (const bidder of [b4, b3]) await writeContractAndWait(bidder, () => writeForkChoice(bidder, coordinator.address, C, BigInt(YES), BRANCH_GAS))
		const G1 = await e2e.startAndActivateBranch(C, YES)
		const capitalG1 = await e2e.capital(G1)
		// Every purchased lot and the owner's share moved to the chosen branch.
		expect(await e2e.rep(G1, capitalG1)).toBe(backing)
		for (const [holder, principal] of [
			[owner, 2_000n * unit - 3n * repPerLot],
			[b3, repPerLot],
			[b4, 2n * repPerLot],
		] as const)
			expect((await readOwnerCollateral(owner, capitalG1, holder.account.address)).principal).toBe(principal)
		expect(await e2e.rep(C, context.capital)).toBe(0n)
		const earned: bigint[] = []
		for (const bidder of [b3, b4]) {
			const before = await e2e.rep(C, bidder.account.address)
			await writeContractAndWait(bidder, () => bidder.writeContract({ ...capitalC, functionName: 'claimEarnings', args: [bidder.account.address], gas: BRANCH_GAS }))
			earned.push((await e2e.rep(C, bidder.account.address)) - before)
		}
		// Unsold inventory creates no winner earning, and no winner REP is stranded.
		expect((earned[0] ?? 0n) + (earned[1] ?? 0n) + (await e2e.rep(C, context.capital))).toBe(0n)
		expect(await e2e.rep(C, context.capital)).toBeLessThanOrEqual(1n)
	})
})
