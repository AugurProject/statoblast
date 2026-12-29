import { describe, expect, test } from 'bun:test'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

type Scenario = {
	/** Fall of the REP price before the first repair auction, in basis points. */
	firstFallBps: bigint
	/** Further fall between the two auctions. */
	secondFallBps: bigint
	/** ETH paid per ETH of lot in the first auction. The chooser buys 70% of the lots and a rival the rest. */
	firstPayment: number | 'minimum'
	/** Who bids the minimum for every lot of the second auction. */
	secondBidder: 'chooser' | 'rival'
}
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6

/**
 * A lot can cost more than its commitment. After a large price fall the REP on sale backs only part of the shortfall, so
 * these payments leave the repaired branch with more collateral than commitment, and an owner always carries its own
 * share of the collateral. These tests record what a false choice is worth when that branch forks again (#2125).
 */
describe('false branch choice in a second fork of an auction-repaired branch', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)
	const run = async ({ firstFallBps, secondFallBps, firstPayment, secondBidder }: Scenario) => {
		const genesis = fixture.base.genesisUniverse
		const q2 = fixture.secondQuestionId
		const owner = fixture.owner()
		const holder = fixture.other()
		const [chooser, rival, forker] = [e2e.account(2), e2e.account(4), e2e.account(6)]
		for (const client of [chooser, rival]) await wrapWeth(client, 5_000n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		await fixture.deposit(await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [1_000n * unit, 10_000n] }))
		await fixture.authorize(1_000n * unit)
		await fixture.mint(799n * unit, q2)

		/** Sells the REP of owners who did not choose the Yes branch of `parent`; `bids` lists the share of all lots each bidder buys. */
		const repair = async (parent: bigint, forkTime: bigint, price: bigint, bids: readonly { client: WriteClient; share: bigint; pays: number | 'minimum' }[]) => {
			await e2e.startBranch(parent, YES)
			// The first call also funds the reports of the second fork.
			await e2e.migrateWalletRep(owner, parent, (parent === genesis ? 15_000n : 5_000n) * unit, [YES])
			const auction = await repairAuctionControls(fixture, { forks: (await e2e.coordinator()).address, parent, outcome: YES, deadline: forkTime + 63n * DAY })
			await auction.report(price, 400n * unit)
			await auction.open()
			const read = (functionName: 'targetLots' | 'lotRawCollateral') => owner.readContract({ abi: auctionArtifact.abi, address: auction.auction, functionName })
			const [lots, lot] = await Promise.all([read('targetLots'), read('lotRawCollateral')])
			const inventory = await owner.readContract({ abi: auctionArtifact.abi, address: auction.auction, functionName: 'inventoryAttoRep' })
			const required = await owner.readContract({ abi: ledgerArtifact.abi, address: auction.capital, functionName: 'requiredRep', args: [lot, 10_000n] })
			const available = inventory / required < lots ? inventory / required : lots
			const placed: { id: bigint; client: WriteClient }[] = []
			for (const { client, share, pays } of bids) placed.push({ client, id: (await auction.bid(client, (available * share) / 100n, pays === 'minimum' ? undefined : (lot * BigInt(Math.round(pays * 1e6))) / 1_000_000n)).id })
			await auction.closingQuote(price)
			await auction.finalize()
			for (const { id, client } of placed) await writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: auction.capital, functionName: 'claimRepairAuctionBids', args: [[id]], gas: BRANCH_GAS }))
			return { universe: auction.child, ledger: auction.capital }
		}

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const firstPrice = (unit * 10_000n) / (10_000n - firstFallBps)
		const child = await repair(genesis, await e2e.forkOn(forker, genesis, fixture.base.questionId), firstPrice, [
			{ client: chooser, share: 70n, pays: firstPayment },
			{ client: rival, share: 30n, pays: firstPayment },
		])
		await e2e.migrateWalletRep(forker, genesis, 700_000n * unit, [YES])
		await e2e.materialize(fixture.poolFor(q2).questionLedger, child.universe)
		for (const outcome of [YES, NO]) await e2e.migrateShares(holder, genesis, outcome, [YES], q2)
		const falseShares = await e2e.shareBalance(holder.account.address, child.universe, NO, q2)
		await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(q2), functionName: 'safeTransferFrom', args: [holder.account.address, chooser.account.address, getShareId(child.universe, NO), falseShares, '0x'] }))
		const pledged = (await readOwnerCollateral(owner, child.ledger, chooser.account.address)).principal
		const [collateral] = await e2e.collateralStateTotals(child.universe)
		const [, commitment] = await owner.readContract({ abi: ledgerArtifact.abi, address: child.ledger, functionName: 'totals' })
		const cashBefore = await e2e.cash(chooser.account.address)

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 365n * DAY + 1n)
		const forkTime = await e2e.forkOn(forker, child.universe, q2)
		await e2e.choose(rival, child.universe, YES)
		await e2e.choose(chooser, child.universe, NO)
		const secondPrice = (firstPrice * 10_000n) / (10_000n - secondFallBps)
		const yes = await repair(child.universe, forkTime, secondPrice, [{ client: secondBidder === 'chooser' ? chooser : rival, share: 100n, pays: 'minimum' }])
		const no = await e2e.startAndActivateBranch(child.universe, NO)
		const pool = await e2e.poolOf(q2, child.universe)
		await e2e.migrateShares(chooser, child.universe, NO, [NO], q2)
		await e2e.redeemShares(chooser, (await e2e.materialize(pool, no)).pool)
		await e2e.migrateShares(holder, child.universe, YES, [YES], q2)
		const holderPaid = (await e2e.redeemShares(holder, (await e2e.materialize(pool, yes.universe)).pool)).cash
		const bought = (await readOwnerCollateral(owner, yes.ledger, chooser.account.address)).principal
		return { collateralPerCommitment: Number((collateral * 10_000n) / commitment) / 10_000, net: inEth((await e2e.cash(chooser.account.address)) - cashBefore + ((bought - pledged) * unit) / secondPrice), holderPaid: inEth(holderPaid) }
	}

	const rows: readonly [name: string, scenario: Scenario, expected: { collateralPerCommitment: number; net: number; holderPaid: number }][] = [
		['loses when the first auction could cover the whole shortfall', { firstFallBps: 0n, secondFallBps: 0n, firstPayment: 1.8947, secondBidder: 'chooser' }, { collateralPerCommitment: 1, net: -337.79, holderPaid: 799 }],
		['loses after a 40% fall although nobody else bids', { firstFallBps: 4_000n, secondFallBps: 0n, firstPayment: 1.8947, secondBidder: 'chooser' }, { collateralPerCommitment: 1.33, net: -115.3, holderPaid: 799 }],
		['gains nothing after a 60% fall when the first lots sold at the minimum', { firstFallBps: 6_000n, secondFallBps: 0n, firstPayment: 'minimum', secondBidder: 'chooser' }, { collateralPerCommitment: 1.61, net: -0.42, holderPaid: 640.77 }],
		['pays after a 60% fall when bidders competed first and nobody else bids later', { firstFallBps: 6_000n, secondFallBps: 0n, firstPayment: 1.8947, secondBidder: 'chooser' }, { collateralPerCommitment: 1.89, net: 80.7, holderPaid: 675.73 }],
		['loses in the same case when someone else buys the forfeited REP', { firstFallBps: 6_000n, secondFallBps: 0n, firstPayment: 1.8947, secondBidder: 'rival' }, { collateralPerCommitment: 1.89, net: -58.96, holderPaid: 675.73 }],
		['pays without the buyback after a further 15% fall', { firstFallBps: 6_000n, secondFallBps: 1_500n, firstPayment: 1.8947, secondBidder: 'rival' }, { collateralPerCommitment: 1.89, net: 29.46, holderPaid: 608.24 }],
	]
	for (const [name, scenario, expected] of rows)
		test(name, async () => {
			const { collateralPerCommitment, net, holderPaid } = await run(scenario)
			expect(collateralPerCommitment).toBeCloseTo(expected.collateralPerCommitment, 1)
			expect(net).toBeCloseTo(expected.net, 1)
			expect(holderPaid).toBeCloseTo(expected.holderPaid, 1)
		})
})
