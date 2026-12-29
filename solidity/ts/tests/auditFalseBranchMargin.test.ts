import { describe, expect, test } from 'bun:test'
import { type Address, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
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
	/** What the price reports at the auction's opening and close say REP is worth, in basis points of its real value. */
	openingReportBps: bigint
	closingReportBps: bigint
	/** Bids in submission order, each for `share` of all lots. `pays` is ETH per ETH of commitment; `minimum` is the least the auction accepts. */
	bids: readonly { by: 'chooser' | 'rival'; pays: number | 'minimum'; share?: number }[]
	/** Complete sets sold. 799 is just under the 80% of commitment that the safety buffer lets a pool sell. */
	sold: bigint
	/** Commitment whose owner never chooses a branch. The remaining owners choose Yes. */
	abstaining: bigint
	/** `falseShares`: all No shares and nothing else. `completeSets`: 90% of all complete sets. */
	holding: 'falseShares' | 'completeSets'
}

const COMMITMENT = 1_000n
const CHOOSER_COMMITMENT = 300n
const base: Scenario = { fallBps: 0n, reportedFallBps: 0n, pledgeBps: 10_000n, choice: NO, openingReportBps: 10_000n, closingReportBps: 10_000n, bids: [{ by: 'chooser', pays: 'minimum' }], sold: 799n, abstaining: 0n, holding: 'falseShares' }
const priceAfterFall = (fallBps: bigint) => (unit * 10_000n) / (10_000n - fallBps)
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6

/**
 * Issue #2125. An owner who chooses a false branch forfeits its pledged REP, takes collateral there with the shares that
 * win there, and can bid for the forfeited REP in the true branch's repair auction. These tests record what that is worth
 * and what it costs the holders of true-outcome shares. A large fall of the REP price still makes it pay: if a design
 * change moves one of these results, update docs/explanation/collateral-repair-auctions.html with it.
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
		let rivalNet = 0
		let burnedPayments = 0n
		if (auctionAddress === zeroAddress) await e2e.activateBranch(genesis, YES)
		else {
			await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
			const auction = await repairAuctionControls(fixture, { forks: coordinator.address, parent: genesis, outcome: YES, deadline: forkTime + 63n * DAY })
			await auction.report((priceAfter * 10_000n) / scenario.openingReportBps, 400n * unit)
			await auction.open()
			const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'minimumPaymentRawCollateralPerLot') => owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName })
			const [lots, lot, minimumPayment] = await Promise.all([read('targetLots'), read('lotRawCollateral'), read('minimumPaymentRawCollateralPerLot')])
			const placed: { id: bigint; client: WriteClient; address: Address; by: 'chooser' | 'rival' }[] = []
			const rivalBefore = await e2e.cash(rival.account.address)
			for (const { by, pays, share } of scenario.bids) {
				const client = by === 'chooser' ? chooser : rival
				const amount = share === undefined ? lots : BigInt(Math.floor(Number(lots) * share))
				const payment = pays === 'minimum' ? minimumPayment : (lot * BigInt(Math.round(pays * 1e6))) / 1_000_000n
				const { id } = await auction.bid(client, amount, payment)
				placed.push({ id, client, address: client.account.address, by })
			}
			await auction.closingQuote((priceAfter * 10_000n) / scenario.closingReportBps)
			await auction.finalize()
			let rivalRep = 0n
			for (const { id, client, address, by } of placed) {
				await writeContractAndWait(client, () => client.writeContract({ ...yesLedger, functionName: 'claimRepairAuctionBids', args: [[id]], gas: BRANCH_GAS }))
				const fill = await owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'previewBid', args: [id] })
				if (fill.refundRawCollateral !== 0n) await writeContractAndWait(client, () => client.writeContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'refundBid', args: [id, address] }))
				// Every winner holds at least the REP its commitment needs at the closing price.
				if (fill.filledLots !== 0n) expect(fill.principalAttoRep).toBeGreaterThanOrEqual(await owner.readContract({ ...yesLedger, functionName: 'requiredRep', args: [fill.filledLots * lot, 10_000n] }))
				if (by === 'chooser') bought += fill.principalAttoRep
				else rivalRep += fill.principalAttoRep
			}
			rivalNet = inEth((await e2e.cash(rival.account.address)) - rivalBefore + (rivalRep * unit) / priceAfter)
			burnedPayments = (await owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'previewSettlement' })).surplusRawCollateral
			// Payments went to the branch, to refunds or to the burn address. Nothing stays behind.
			expect(await e2e.cash(auctionAddress)).toBe(0n)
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
		return { net: inEth(net), holdersShort: inEth(holderOwed - holderPaid), locked: inEth(locked), rivalNet, burned: inEth(burnedPayments), withdraw }
	}
}

type Expected = {
	/** Change in the chooser's wealth. For `completeSets` it includes the sets' own redemption, so compare it with the control. */
	net: number
	/** What the holders of the other Yes shares receive less than one unit per share. */
	short: number
	/** Change in the rival's wealth. */
	rival?: number
	/** Payments above the shortfall. */
	burned?: number
	/** Collateral that no branch carries. */
	locked?: number
}
type Row = [name: string, scenario: Partial<Scenario>, expected: Expected]

const suite = (title: string, multiplierBps: bigint, rows: readonly Row[]) =>
	describe(title, () => {
		const run = measure(multiplierBps)
		for (const [name, scenario, expected] of rows)
			test(name, async () => {
				const { net, holdersShort, locked, rivalNet, burned } = await run(scenario)
				expect(net).toBeCloseTo(expected.net, 1)
				expect(holdersShort).toBeCloseTo(expected.short, 1)
				expect(rivalNet).toBeCloseTo(expected.rival ?? 0, 1)
				expect(burned).toBeCloseTo(expected.burned ?? 0, 1)
				expect(locked).toBeCloseTo(expected.locked ?? 0, 1)
			})
	})

const abstaining = 300n
const completeSets = { holding: 'completeSets' } as const
const control = { choice: YES } as const
/** What a bidder pays that keeps back 10% of what the REP is worth: 0.9 * multiplier / 0.95. */
const rivalPays = 1.8947
const rivalAtMinimum = { bids: [{ by: 'rival', pays: 'minimum' }] } as const
const chooserFirst = {
	bids: [
		{ by: 'chooser', pays: 'minimum' },
		{ by: 'rival', pays: rivalPays },
	],
} as const
const outbid = {
	bids: [
		{ by: 'rival', pays: rivalPays },
		{ by: 'chooser', pays: rivalPays + 0.0001 },
	],
} as const

suite('false branch choice at a 2x multiplier (#2125)', 20_000n, [
	['loses without a fall although nobody else bids', {}, { net: -272.03, short: 0, burned: 145.08 }],
	['loses at a 20% fall although nobody else bids', { fallBps: 2_000n }, { net: -145.71, short: 0, burned: 145.08 }],
	['still loses at a 50% fall when nobody else bids', { fallBps: 5_000n }, { net: -1.37, short: 0, burned: 0.18 }],
	['pays at a 53% fall when nobody else bids, at the expense of true-outcome holders', { fallBps: 5_300n }, { net: 13.06, short: 14.3 }],
	['control: choosing the true branch neither gains nor leaves holders short at a 50% fall', { fallBps: 5_000n, ...control }, { net: 0, short: 0 }],
	['one lot buys one lot of REP, not the whole inventory', { bids: [{ by: 'chooser', pays: 'minimum', share: 0.005 }] }, { net: -391.38, short: 238.09 }],
	['bidding first at the minimum wins nothing against a rival', { fallBps: 5_000n, ...chooserFirst }, { net: -76.09, short: 0, rival: 31.47, burned: 43.44 }],
	['outbidding a rival at a 50% fall costs more than it returns', { fallBps: 5_000n, ...outbid }, { net: -44.64, short: 0, burned: 43.45 }],
	['outbidding a rival at a 60% fall pays', { fallBps: 6_000n, ...outbid }, { net: 12.19, short: 13.56 }],
	[
		'a rival that funds only half of the lots leaves the rest at the minimum',
		{
			bids: [
				{ by: 'rival', pays: rivalPays, share: 0.5 },
				{ by: 'chooser', pays: 'minimum' },
			],
		},
		{ net: -331.7, short: 0, rival: 25.13, burned: 179.63 },
	],
	['a rival that funds only half of the lots repairs most of the branch', { fallBps: 5_000n, bids: [{ by: 'rival', pays: rivalPays, share: 0.5 }] }, { net: -76.09, short: 13.57, rival: 25.13 }],
	[
		'two bids of the chooser cost it more than one',
		{
			fallBps: 5_000n,
			bids: [
				{ by: 'chooser', pays: 1.8, share: 0.5 },
				{ by: 'chooser', pays: 'minimum' },
			],
		},
		{ net: -24.61, short: 0, burned: 23.43 },
	],
	['a rival that the chooser pays to bid for it gains what the chooser would', { fallBps: 5_000n, ...rivalAtMinimum }, { net: -76.09, short: 0, rival: 74.72, burned: 0.18 }],
	['without the buyback, still loses at a 60% fall', { fallBps: 6_000n, ...rivalAtMinimum }, { net: -12.93, short: 48.11, rival: 59.67 }],
	['without the buyback, pays at a 65% fall', { fallBps: 6_500n, ...rivalAtMinimum }, { net: 18.65, short: 72.26, rival: 52.15 }],
	['with half of the commitment sold, still loses at a 60% fall', { sold: 500n, fallBps: 6_000n }, { net: -42.63, short: 0, burned: 42.63 }],
	['counts a fall reported before the fork: a pool that used up its buffer', { pledgeBps: 12_500n, sold: 999n, reportedFallBps: 2_000n, fallBps: 5_000n }, { net: -1.32, short: 0, burned: 1.19 }],
	['loses with 30% abstaining when nobody else bids', { abstaining }, { net: -117.94, short: 0, burned: 207.26 }],
	['still loses at an 18% fall with 30% abstaining when nobody else bids', { abstaining, fallBps: 1_800n }, { net: -4.25, short: 0, burned: 207.26 }],
	['pays at a 21% fall with 30% abstaining when nobody else bids', { abstaining, fallBps: 2_100n }, { net: 14.7, short: 0, burned: 207.26 }],
	['outbidding a rival at a 32% fall with 30% abstaining costs more than it returns', { abstaining, fallBps: 3_200n, ...outbid }, { net: -14.98, short: 0, burned: 306.41 }],
	['outbidding a rival at a 36% fall with 30% abstaining pays', { abstaining, fallBps: 3_600n, ...outbid }, { net: 10.29, short: 0, burned: 306.41 }],
	['complete sets with 30% abstaining pay less than the control', { abstaining, ...completeSets }, { net: 566.92, short: 0, burned: 207.26 }],
	['control: complete sets with 30% abstaining', { abstaining, ...completeSets, ...control }, { net: 719.1, short: 0 }],
	['complete sets with 60% abstaining pay less than the control', { abstaining: 600n, ...completeSets }, { net: 751.02, short: 0, burned: 410.97, locked: 319 }],
	['control: complete sets with 60% abstaining', { abstaining: 600n, ...completeSets, ...control }, { net: 878.6, short: 0, burned: 193.08, locked: 319 }],
	['a buyer at the minimum gains about nothing when both reports value REP 31% too high', { ...rivalAtMinimum, openingReportBps: 13_115n, closingReportBps: 13_115n }, { net: -391.88, short: 0, burned: 145.08 }],
	['a buyer at the minimum loses when the closing report values REP 40% too high', { ...rivalAtMinimum, closingReportBps: 14_000n }, { net: -391.88, short: 0, rival: -24.33, burned: 145.08 }],
	['a buyer at the minimum gains more when the closing report values REP 20% too low', { ...rivalAtMinimum, closingReportBps: 8_000n }, { net: -391.88, short: 0, rival: 246.01, burned: 145.08 }],
	['the chooser gains from a closing report that values REP 20% too low, but still loses', { closingReportBps: 8_000n }, { net: -145.87, short: 0, burned: 145.08 }],
])

suite('false branch choice at a 3x multiplier (#2125)', 30_000n, [
	['loses without a fall although nobody else bids', {}, { net: -587.82, short: 0, burned: 397.4 }],
	['still loses at a 60% fall when nobody else bids', { fallBps: 6_000n }, { net: -79.57, short: 0, burned: 77.52 }],
	['loses with 30% abstaining when nobody else bids', { abstaining }, { net: -433.73, short: 0, burned: 567.71 }],
])

const lowRivalPays = (0.9 * 1.3) / 0.95
suite('false branch choice at the minimum 1.3x multiplier (#2166)', 13_000n, [
	['loses without a fall although nobody else bids', {}, { net: -82.52, short: 0 }],
	['still loses at a 19% fall when nobody else bids', { fallBps: 1_900n }, { net: -4.52, short: 0 }],
	['pays at a 22% fall when nobody else bids', { fallBps: 2_200n }, { net: 5.58, short: 6.02 }],
	['already pays without a fall with 30% abstaining when nobody else bids', { abstaining }, { net: 5.79, short: 0, locked: 239.7 }],
	[
		'a bidder with a 10% margin still outbids the minimum',
		{
			fallBps: 3_000n,
			bids: [
				{ by: 'chooser', pays: 'minimum' },
				{ by: 'rival', pays: lowRivalPays },
			],
		},
		{ net: -47.67, short: 0, rival: 28.68, burned: 18.45 },
	],
	['without the buyback, still loses at a 40% fall', { fallBps: 4_000n, ...rivalAtMinimum }, { net: -6.62, short: 60.18, rival: 66.14 }],
	['without the buyback, still loses at a 41% fall', { fallBps: 4_100n, ...rivalAtMinimum }, { net: -2.51, short: 63.18, rival: 65.03 }],
	['without the buyback, pays at a 43% fall', { fallBps: 4_300n, ...rivalAtMinimum }, { net: 5.7, short: 69.2, rival: 62.82 }],
	['abstainers do not lower that margin: still loses at a 41% fall with 30% abstaining', { abstaining, fallBps: 4_100n, ...rivalAtMinimum }, { net: -2.51, short: 126.11, rival: 130.16, locked: 239.7 }],
	[
		'a bidder with a 10% margin turns the gain with 30% abstaining into a loss',
		{
			abstaining,
			bids: [
				{ by: 'chooser', pays: 'minimum' },
				{ by: 'rival', pays: lowRivalPays },
			],
		},
		{ net: -170.83, short: 0, rival: 65.6, burned: 111.02, locked: 239.7 },
	],
	['a buyer at the minimum still gains 10% when both reports value REP 23% too high', { ...rivalAtMinimum, openingReportBps: 12_300n, closingReportBps: 12_300n }, { net: -170.83, short: 0, rival: 26.98 }],
])

// The capped discount is a larger part of a lot at a low multiplier, so a lone buyer needs fewer abstainers there.
suite('false branch choice at a 1.4x multiplier', 14_000n, [
	['pays without a fall with 30% abstaining when nobody else bids', { abstaining }, { net: 29.21, short: 0, locked: 211 }],
	['loses with 15% abstaining when nobody else bids', { abstaining: 150n }, { net: -30.47, short: 0, locked: 85 }],
])

suite('false branch choice at a 1.6x multiplier', 16_000n, [['loses without a fall with 30% abstaining when nobody else bids', { abstaining }, { net: -9.76, short: 0, burned: 76.45, locked: 127 }]])

describe('repair auction bid rules', () => {
	const run = measure(20_000n)
	test('the buyer can withdraw all the REP it bought', async () => {
		const { withdraw } = await run({ abstaining })
		const { withdrawn, bought } = await withdraw()
		expect(bought).toBeGreaterThan(0n)
		expect(withdrawn).toBe(bought)
	})
	test('a payment below the minimum is rejected', async () => {
		await expect(run({ bids: [{ by: 'chooser', pays: 1.6 }] })).rejects.toThrow('Auction bid is below the minimum payment')
	})
	test('a payment that full demand already matches is rejected', async () => {
		await expect(
			run({
				bids: [
					{ by: 'rival', pays: 1.8 },
					{ by: 'chooser', pays: 1.8, share: 0.1 },
				],
			}),
		).rejects.toThrow('Better bids already exclude this bid')
	})
})

describe('repair auction book', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	test.each([1, 2, 3])('fills, payments, refunds and exclusions match a sorted list of bids (seed %i)', async seed => {
		let state = seed
		const random = (limit: number) => {
			state = (state * 48_271) % 2_147_483_647
			return state % limit
		}
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 160n * unit)
		const { owner, other } = context
		await wrapWeth(other, 5_000n * unit)
		await context.report()
		await context.open()
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const [lots, lot, minimum] = await Promise.all([owner.readContract({ ...auction, functionName: 'targetLots' }), owner.readContract({ ...auction, functionName: 'lotRawCollateral' }), owner.readContract({ ...auction, functionName: 'minimumPaymentRawCollateralPerLot' })])
		const book: { id: bigint; lots: bigint; payment: bigint }[] = []
		const sorted = () => book.toSorted((a, b) => Number(b.payment - a.payment) || Number(a.id - b.id))
		const filledOf = (id: bigint, limit: bigint) => {
			let before = 0n
			for (const bid of sorted()) {
				const filled = limit - before < bid.lots ? limit - before : bid.lots
				if (bid.id === id) return filled > 0n ? filled : 0n
				before += bid.lots
			}
			throw new Error('Bid missing')
		}
		for (let index = 0; index < 24; index++) {
			const payment = minimum + (lot * BigInt(random(12))) / 10n
			const amount = BigInt(1 + random(Number(lots) / 4))
			const better = book.filter(bid => bid.payment >= payment).reduce((total, bid) => total + bid.lots, 0n)
			const lowest = await owner.readContract({ ...auction, functionName: 'minimumAdmissiblePaymentRawCollateralPerLot' })
			expect(payment >= lowest).toBe(better < lots)
			if (better >= lots) await expect(context.bid(other, amount, payment)).rejects.toThrow('Better bids already exclude this bid')
			else book.push({ id: (await context.bid(other, amount, payment)).id, lots: amount, payment })
		}
		for (const bid of book) expect((await owner.readContract({ ...auction, functionName: 'earlyRefundRawCollateral', args: [bid.id] })) > 0n).toBe(filledOf(bid.id, lots) === 0n)
		await context.closingQuote()
		await context.finalize()
		const [repPerLot, filledLots, raised, sold] = await owner.readContract({ ...auction, functionName: 'clearing' })
		const demand = book.reduce((total, bid) => total + bid.lots, 0n)
		expect(filledLots).toBe(demand < lots ? demand : lots)
		expect(sold).toBe(filledLots * repPerLot)
		expect(raised).toBe(book.reduce((total, bid) => total + filledOf(bid.id, filledLots) * bid.payment, 0n))
		for (const bid of book) {
			const filled = filledOf(bid.id, filledLots)
			expect(await owner.readContract({ ...auction, functionName: 'previewBid', args: [bid.id] })).toMatchObject({ filledLots: filled, usedRawCollateral: filled * bid.payment, refundRawCollateral: (bid.lots - filled) * bid.payment })
			if (filled < bid.lots) await writeContractAndWait(other, () => other.writeContract({ ...auction, functionName: 'refundBid', args: [bid.id, other.account.address] }))
		}
		expect(await context.balance(context.auction, await owner.readContract({ ...auction, functionName: 'collateralToken' }))).toBe(0n)
	})
})
