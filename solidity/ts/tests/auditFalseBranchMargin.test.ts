import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

/** Amounts are whole collateral units. Yes is the true answer, and the chooser always commits 300 of 1,000. */
type Scenario = {
	/** How far the REP price has fallen by the time of the repair auction, in basis points. Nobody can act on it before the fork. */
	fallBps: bigint
	/** The part of that fall that a price report already showed before the fork. */
	reportedFallBps: bigint
	/** REP each owner pledges, as a share of the least its commitment needs at the price before the fall. */
	pledgeBps: bigint
	/** Which branch the chooser picks. `YES` is the control. */
	choice: typeof YES | typeof NO
	/** Who bids first in the Yes branch's repair auction. */
	firstBidder: 'chooser' | 'rival'
	/**
	 * `everyLot`: the first bid takes every lot at the smallest limit. `oneLot`: it is the only bid and asks for all the
	 * REP on sale in return for a single lot. `everyLotAtLargestLimit`: it asks for as much on every lot, so only one can fill.
	 * `oneLotContested`: like `oneLot`, but the other bidder then bids for every lot at the smallest limit.
	 */
	bid: 'everyLot' | 'oneLot' | 'everyLotAtLargestLimit' | 'oneLotContested'
	/** Complete sets sold. 799 is just under the 80% of commitment that the safety buffer lets a pool sell. */
	sold: bigint
	/** Commitment whose owner never chooses a branch. The remaining owners choose Yes. */
	abstaining: bigint
	/** `falseShares`: all No shares and nothing else. `completeSets`: 90% of all complete sets. */
	holding: 'falseShares' | 'completeSets'
}

const COMMITMENT = 1_000n
const CHOOSER_COMMITMENT = 300n
const base: Scenario = { fallBps: 0n, reportedFallBps: 0n, pledgeBps: 10_000n, choice: NO, firstBidder: 'chooser', bid: 'everyLot', sold: 799n, abstaining: 0n, holding: 'falseShares' }
const priceAfterFall = (fallBps: bigint) => (unit * 10_000n) / (10_000n - fallBps)
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6

/**
 * Issue #2125. An owner who chooses a false branch forfeits its pledged REP, takes collateral there with the shares that
 * win there, and can buy the forfeited REP back in the true branch's repair auction, which sells it at its backing floor or, if nobody else bids, for a single lot.
 * These tests record what that is worth today. They describe a known weakness, not a wanted property: if a design
 * change makes one fail, update docs/explanation/collateral-repair-auctions.html with it.
 *
 * `net` is the change in the chooser's wealth across the fork, with true-branch REP at the price after the fall and
 * false-branch REP at zero. What the chooser paid for its shares, the cost of the fork and gas are not deducted.
 */
const measure = (multiplierBps: bigint) => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, multiplierBps)
	const e2e = createE2E(fixture)
	return async (overrides: Partial<Scenario>) => {
		const scenario = { ...base, ...overrides }
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		const holder = fixture.other()
		const [chooser, abstainer, rival, forker] = [e2e.account(2), e2e.account(3), e2e.account(4), e2e.account(6)]
		for (const client of [chooser, rival]) await wrapWeth(client, 3_000n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)

		// By default every owner pledges exactly the REP its commitment needs, the least a position may have.
		const capital = { abi: ledgerArtifact.abi, address: fixture.underwriterLedger }
		const provide = async (provider: WriteClient, commitment: bigint) => {
			const pledge = await owner.readContract({ ...capital, functionName: 'requiredRep', args: [commitment * unit, scenario.pledgeBps] })
			if (provider !== owner) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [provider.account.address, pledge] }))
			await fixture.deposit(pledge, provider)
			await fixture.authorize(commitment * unit, provider)
			return pledge
		}
		const pledged = await provide(chooser, CHOOSER_COMMITMENT)
		await provide(owner, COMMITMENT - CHOOSER_COMMITMENT - scenario.abstaining)
		if (scenario.abstaining !== 0n) await provide(abstainer, scenario.abstaining)

		const sold = scenario.sold * unit
		if (scenario.holding === 'completeSets') {
			await fixture.mint((sold * 9n) / 10n, fixture.base.questionId, { sender: chooser })
			await fixture.mint(sold / 10n)
		} else {
			await fixture.mint(sold)
			const falseShares = await e2e.shareBalance(holder.account.address, genesis, NO)
			await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(), functionName: 'safeTransferFrom', args: [holder.account.address, chooser.account.address, getShareId(genesis, NO), falseShares, '0x'] }))
		}
		if (scenario.reportedFallBps !== 0n) await fixture.refreshPrice(fixture.base.questionId, priceAfterFall(scenario.reportedFallBps), fixture.securityPool, 400n * unit)
		const cashBefore = await e2e.cash(chooser.account.address)

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const forkTime = await e2e.forkOn(forker, genesis, fixture.base.questionId)
		await e2e.choose(owner, genesis, YES)
		await e2e.choose(chooser, genesis, scenario.choice)
		const yes = await e2e.startBranch(genesis, YES)
		const coordinator = await e2e.coordinator()
		const auctionAddress = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [yes] })
		const priceAfter = priceAfterFall(scenario.fallBps)
		const yesLedger = { abi: ledgerArtifact.abi, address: await e2e.capital(yes) }
		let bought = 0n
		if (auctionAddress === zeroAddress) await e2e.activateBranch(genesis, YES)
		else {
			await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
			const auction = await repairAuctionControls(fixture, { forks: coordinator.address, parent: genesis, outcome: YES, deadline: forkTime + 63n * DAY })
			await auction.report(priceAfter, 400n * unit)
			await auction.open()
			const [lots, smallestLimit] = await Promise.all([owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'targetLots' }), owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'repGrid' })])
			const [first, second] = scenario.firstBidder === 'chooser' ? [chooser, rival] : [rival, chooser]
			// Asking for the smallest limit costs a bidder nothing, because every winner gets at least the backing floor, and
			// such a bid for every lot shuts out all later bids. Without competition no floor limits what one lot can ask for.
			const largestLimit = await owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'maximumBidAttoRepPerLot' })
			const { id } = scenario.bid === 'everyLot' ? await auction.bid(first, lots, smallestLimit) : await auction.bid(first, scenario.bid === 'everyLotAtLargestLimit' ? lots : 1n, largestLimit)
			if (scenario.bid === 'oneLotContested') await auction.bid(second, lots, smallestLimit)
			if (scenario.bid === 'everyLot') await expect(auction.bid(second, 1n, smallestLimit)).rejects.toThrow('Better bids already exclude this bid')
			await auction.closingQuote(priceAfter)
			await auction.finalize()
			await writeContractAndWait(first, () => first.writeContract({ ...yesLedger, functionName: 'claimRepairAuctionBids', args: [[id]], gas: BRANCH_GAS }))
			const { filledLots, principalAttoRep, refundRawCollateral } = await owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'previewBid', args: [id] })
			if (scenario.bid !== 'everyLot') expect(filledLots).toBe(scenario.bid === 'oneLotContested' ? 0n : 1n)
			if (scenario.firstBidder === 'chooser') bought = principalAttoRep
			if (refundRawCollateral !== 0n) await writeContractAndWait(first, () => first.writeContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'refundBid', args: [id, first.account.address] }))
		}
		if (scenario.choice === NO) {
			const no = await e2e.startAndActivateBranch(genesis, NO)
			await e2e.migrateShares(chooser, genesis, NO, [NO])
			await e2e.redeemShares(chooser, (await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, no)).pool)
		}
		const yesPool = (await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, yes)).pool
		if (scenario.holding === 'completeSets') {
			await e2e.migrateShares(chooser, genesis, YES, [YES])
			await e2e.redeemShares(chooser, yesPool)
		}
		await e2e.migrateShares(holder, genesis, YES, [YES])
		const holderPaid = (await e2e.redeemShares(holder, yesPool)).cash
		const holderOwed = scenario.holding === 'completeSets' ? sold / 10n : sold

		const cashChange = (await e2e.cash(chooser.account.address)) - cashBefore
		const { principal } = await readOwnerCollateral(owner, yesLedger.address, chooser.account.address)
		// A bid that wins while the bidder's own position is short stays separate, and "principal" would miss it.
		expect(principal).toBe(bought + (scenario.choice === YES ? pledged : 0n))
		const net = cashChange + ((principal - pledged) * unit) / priceAfter
		const locked = await owner.readContract({ ...coordinator, functionName: 'lockedForkCash', args: [genesis] })
		/** The chooser leaves the true branch with its REP, once the claims there are redeemed. */
		const withdraw = async () => {
			await writeContractAndWait(chooser, () => chooser.writeContract({ ...yesLedger, functionName: 'setCommitment', args: [0n], gas: BRANCH_GAS }))
			await writeContractAndWait(chooser, () => chooser.writeContract({ ...yesLedger, functionName: 'withdrawPrincipal', args: [principal, chooser.account.address], gas: BRANCH_GAS }))
			return { withdrawn: await e2e.rep(yes, chooser.account.address), bought }
		}
		return { net: inEth(net), holdersShort: inEth(holderOwed - holderPaid), locked: inEth(locked), withdraw }
	}
}

type Expected = {
	/** Change in the chooser's wealth. For `completeSets` it includes the sets' own redemption, so compare it with the control. */
	net: number
	/** What the holders of the other Yes shares receive less than one unit per share. */
	short: number
	/** Collateral that no branch carries. */
	locked?: number
}
type Row = [name: string, scenario: Partial<Scenario>, expected: Expected]

const suite = (title: string, multiplierBps: bigint, rows: readonly Row[]) =>
	describe(title, () => {
		const run = measure(multiplierBps)
		for (const [name, scenario, expected] of rows)
			test(name, async () => {
				const { net, holdersShort, locked } = await run(scenario)
				expect(net).toBeCloseTo(expected.net, 1)
				expect(holdersShort).toBeCloseTo(expected.short, 1)
				expect(locked).toBeCloseTo(expected.locked ?? 0, 1)
			})
	})

const abstaining = 300n
const completeSets = { holding: 'completeSets' } as const
const control = { choice: YES } as const
const rivalFirst = { firstBidder: 'rival' } as const

suite('false branch choice at a 2x multiplier (#2125)', 20_000n, [
	['loses just below a 20% fall when the chooser bids first', { fallBps: 1_800n }, { net: -13.26, short: 0 }],
	['pays just above a 20% fall when the chooser bids first, at the expense of true-outcome holders', { fallBps: 2_200n }, { net: 5.35, short: 6.02 }],
	['pays well at a 50% fall when the chooser bids first', { fallBps: 5_000n }, { net: 89.08, short: 90.26 }],
	['loses at a 50% fall when somebody else bids first, although holders are as short', { fallBps: 5_000n, ...rivalFirst }, { net: -76.09, short: 90.26 }],
	['control: choosing the true branch neither gains nor leaves holders short at a 50% fall', { fallBps: 5_000n, ...control }, { net: 0, short: 0 }],
	['without the buyback, still loses at a 60% fall', { fallBps: 6_000n, ...rivalFirst }, { net: -12.93, short: 120.35 }],
	['without the buyback, pays at a 65% fall', { fallBps: 6_500n, ...rivalFirst }, { net: 18.65, short: 135.4 }],
	['with half of the commitment sold, still loses at a 48% fall', { sold: 500n, fallBps: 4_800n }, { net: -12.63, short: 0 }],
	['with half of the commitment sold, pays at a 52% fall', { sold: 500n, fallBps: 5_200n }, { net: 6, short: 6 }],
	['counts a fall reported before the fork: a pool that used up its buffer pays after 5% more', { pledgeBps: 12_500n, sold: 999n, reportedFallBps: 2_000n, fallBps: 2_400n }, { net: 14.33, short: 15.04 }],
	['control: the same pool does not pay without the further fall', { pledgeBps: 12_500n, sold: 999n, reportedFallBps: 2_000n, fallBps: 2_000n }, { net: -0.63, short: 0 }],
	['pays without any fall or abstainer when nobody else bids, because one lot buys all the REP on sale', { bid: 'oneLot' }, { net: 238.7, short: 238.7 }],
	['pays the same after a 50% fall when nobody else bids', { bid: 'oneLot', fallBps: 5_000n }, { net: 238.7, short: 238.7 }],
	['leaves holders as short when the only bid covers every lot at the largest limit', { bid: 'everyLotAtLargestLimit' }, { net: 238.7, short: 238.7 }],
	['loses when somebody else bids for every lot after the one-lot bid', { bid: 'oneLotContested' }, { net: -391.88, short: 0 }],
	['loses when somebody else makes the only one-lot bid, although holders are as short', { bid: 'oneLot', ...rivalFirst }, { net: -391.88, short: 238.7 }],
	['pays without any fall when 30% of the commitment abstains', { abstaining }, { net: 89.32, short: 0 }],
	['a 20% fall with 30% abstaining raises the profit while the auction still pays holders in full', { abstaining, fallBps: 2_000n }, { net: 215.64, short: 0 }],
	['loses with 30% abstaining when somebody else bids first', { abstaining, ...rivalFirst }, { net: -289.15, short: 0 }],
	['control: choosing the true branch with 30% abstaining gains nothing', { abstaining, ...control }, { net: 0, short: 0 }],
	['complete sets with 30% abstaining pay 55 more than the control', { abstaining, ...completeSets }, { net: 774.18, short: 0 }],
	['control: complete sets with 30% abstaining', { abstaining, ...completeSets, ...control }, { net: 719.1, short: 0 }],
	['complete sets with 60% abstaining pay 90 more than the control', { abstaining: 600n, ...completeSets }, { net: 1161.99, short: 0, locked: 319 }],
	['control: complete sets with 60% abstaining', { abstaining: 600n, ...completeSets, ...control }, { net: 1071.68, short: 0, locked: 319 }],
	['complete sets without abstainers pay less than the control', completeSets, { net: 568.18, short: 0 }],
	['control: complete sets without abstainers', { ...completeSets, ...control }, { net: 719.1, short: 0 }],
])

suite('false branch choice at a 3x multiplier (#2125)', 30_000n, [
	['loses just below a 20% fall when the chooser bids first', { fallBps: 1_800n }, { net: -19.89, short: 0 }],
	['pays just above a 20% fall when the chooser bids first', { fallBps: 2_200n }, { net: 5.01, short: 6.02 }],
	['complete sets with 30% abstaining pay 100 more than the control', { abstaining, ...completeSets }, { net: 818.84, short: 0 }],
	['control: complete sets with 30% abstaining', { abstaining, ...completeSets, ...control }, { net: 719.1, short: 0 }],
])

suite('false branch choice at a 1.05x multiplier (#2166)', 10_500n, [
	['loses just below a 20% fall when the chooser bids first', { fallBps: 1_800n }, { net: -6.96, short: 0 }],
	['pays just above a 20% fall when the chooser bids first', { fallBps: 2_200n }, { net: 5.67, short: 6.02 }],
	['without the buyback, still loses at a 26% fall', { fallBps: 2_600n, ...rivalFirst }, { net: -5.67, short: 18.05 }],
	['without the buyback, already pays at a 30% fall', { fallBps: 3_000n, ...rivalFirst }, { net: 7.59, short: 30.09 }],
])

describe('false branch choice profit is realizable (#2125)', () => {
	const run = measure(20_000n)
	const buybacks: readonly [string, Partial<Scenario>][] = [
		['by bidding first for every lot', { abstaining }],
		['with a single lot when nobody else bids', { bid: 'oneLot' }],
	]
	for (const [how, scenario] of buybacks)
		test(`the chooser can withdraw all the REP it bought back ${how}`, async () => {
			const { withdraw } = await run(scenario)
			const { withdrawn, bought } = await withdraw()
			expect(bought).toBeGreaterThan(0n)
			expect(withdrawn).toBe(bought)
		})
})
