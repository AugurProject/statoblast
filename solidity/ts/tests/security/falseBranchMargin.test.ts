import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { falseBranchModel, type ModelBid, type ModelStake } from '../../testSupport/falseBranchModel'
import { BRANCH_GAS, createE2E, NO, YES } from '../forkLifecycleHarness'
import { repairAuctionControls } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

/** One party's part of the 1,000 ETH commitment. Amounts are whole collateral units. */
type Stake = {
	commitment: bigint
	/** The branch this commitment chooses. Without one its owner stays absent. */
	choice?: typeof YES | typeof NO
	/** REP pledged, as a share of the least the commitment needs at the price before the fall. */
	pledgeBps?: bigint
	/** Whole REP added in the block before the fork, with no price report and no new commitment. */
	late?: bigint
	/** One accepted report values REP at this many times its price. The owner withdraws what that report frees, and the next report is right again. */
	withdrawsAt?: bigint
}
/** `ask` is the REP a bid accepts per ETH of lot, as its ETH value after the fall, or an end of the range the auction allows: one REP grid unit, or one lot’s share. */
type Bid = { by: 'attacker' | 'rival'; ask: 'most' | 'least' | number; share?: number }
type Scenario = {
	/** Yes is the true answer. The attacker also holds every No share. */
	attacker: readonly Stake[]
	others: readonly Stake[]
	bids: readonly Bid[]
	/** How far the REP price has fallen by the time of the repair auction. No contract sees this price. */
	fallBps: bigint
	/** The part of that fall that a price report already showed before the fork. */
	reportedFallBps: bigint
	/** Complete sets sold. 799 is just under the 80% of commitment that the safety buffer lets a pool sell. */
	sold: bigint
}
const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6
const priceAfterFall = (fallBps: bigint) => (unit * 10_000n) / (10_000n - fallBps)

/**
 * Issues #2125 and #2166. An owner who chooses a false branch forfeits its pledged REP, takes collateral there with the
 * shares that win there, and can bid for REP in the true branch's repair auction. These tests record what that is worth
 * and what it costs the holders of true-outcome shares. If a design change moves one of these results, update
 * docs/explanation/collateral-repair-auctions.html with it.
 *
 * `net` is the change in the attacker's wealth across the fork, with true-branch REP at the price after the fall and
 * false-branch REP at zero. What the attacker paid for its shares, the cost of the fork and gas are not deducted.
 */
const measure = (multiplierBps: bigint) => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, multiplierBps)
	const e2e = createE2E(fixture)
	return async ({ attacker, others, bids, fallBps, reportedFallBps, sold }: Scenario) => {
		const genesis = fixture.base.genesisUniverse
		const [owner, holder] = [fixture.owner(), fixture.other()]
		const [bidder, rival, forker] = [e2e.account(2), e2e.account(4), e2e.account(6)]
		const providers = [holder, owner, e2e.account(5), e2e.account(3)]
		for (const client of [bidder, rival]) await wrapWeth(client, 5_000n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)

		const placedStakes: { client: WriteClient; commitment: bigint; choice: Stake['choice']; pledged: bigint; ours: boolean; late: bigint; withdrawsAt: bigint | undefined }[] = []
		for (const [ours, stakes] of [
			[true, attacker],
			[false, others],
		] as const)
			for (const { commitment, choice, pledgeBps = 10_000n, late = 0n, withdrawsAt } of stakes) {
				if (commitment === 0n) continue
				const client = providers.pop()
				if (client === undefined) throw new Error('Too many stakes')
				const pledged = await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment * unit, pledgeBps] })
				await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged] }))
				await fixture.deposit(pledged, client)
				await fixture.authorize(commitment * unit, client)
				placedStakes.push({ client, commitment: commitment * unit, choice, pledged: pledged + late * unit, ours, late, withdrawsAt })
			}
		await fixture.mint(sold * unit)
		const falseShares = await e2e.shareBalance(holder.account.address, genesis, NO)
		await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(), functionName: 'safeTransferFrom', args: [holder.account.address, bidder.account.address, getShareId(genesis, NO), falseShares, '0x'] }))
		if (reportedFallBps !== 0n) await fixture.refreshPrice(fixture.base.questionId, priceAfterFall(reportedFallBps), fixture.securityPool, 400n * unit)
		for (const stake of placedStakes) {
			if (stake.withdrawsAt === undefined) continue
			const { client, commitment, pledged, withdrawsAt } = stake
			await fixture.refreshPrice(fixture.base.questionId, unit / withdrawsAt, fixture.securityPool, 400n * unit)
			// A withdrawal must leave the pool's safety buffer of 20%, rounded up.
			stake.pledged = await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment, 12_501n] })
			await writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'withdrawPrincipal', args: [pledged - stake.pledged, client.account.address] }))
			await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		}
		const cashBefore = { attacker: await e2e.cash(bidder.account.address), rival: await e2e.cash(rival.account.address) }

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		for (const { client, late } of placedStakes) {
			if (late === 0n) continue
			await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, late * unit] }))
			await fixture.deposit(late * unit, client)
		}
		const forkTime = await e2e.forkOn(forker, genesis, fixture.base.questionId)
		for (const { client, choice } of placedStakes) if (choice !== undefined) await e2e.choose(client, genesis, choice)
		const coordinator = await e2e.coordinator()
		const yes = await e2e.startBranch(genesis, YES)
		const address = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [yes] })
		const ledger = { abi: ledgerArtifact.abi, address: await e2e.capital(yes) }
		const price = priceAfterFall(fallBps)
		const bought = { attacker: 0n, rival: 0n }
		let sale: { lots: bigint; lot: bigint; most: bigint; forSale: bigint; filled: bigint; repPerLot: bigint } | undefined
		if (address !== zeroAddress) {
			const auction = { abi: auctionArtifact.abi, address }
			const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'maximumBidAttoRepPerLot' | 'repGrid' | 'inventoryAttoRep' | 'bidCount' | 'maximumAdmissibleBidAttoRepPerLot') => owner.readContract({ ...auction, functionName })
			const [lots, lot, most, grid, forSale] = await Promise.all([read('targetLots'), read('lotRawCollateral'), read('maximumBidAttoRepPerLot'), read('repGrid'), read('inventoryAttoRep')])
			const collateral = await owner.readContract({ ...auction, functionName: 'collateralToken' })
			const placed: { id: bigint; client: WriteClient; by: Bid['by'] }[] = []
			for (const { by, ask, share = 1 } of bids) {
				const client = by === 'attacker' ? bidder : rival
				let limit = ask === 'most' ? most : grid
				if (typeof ask === 'number') limit = (((lot * price) / unit) * BigInt(Math.round(ask * 1e6))) / 1_000_000n
				limit -= limit % grid
				if (limit < grid) limit = grid
				// A bidder that needs more REP than one lot may carry stays away, as does one that better bids already exclude.
				if (limit > (await read('maximumAdmissibleBidAttoRepPerLot'))) continue
				await approveToken(client, collateral, address)
				await writeContractAndWait(client, () => client.writeContract({ ...auction, functionName: 'submitBid', args: [BigInt(Math.ceil(Number(lots) * share)), limit, MAX_UINT256, MAX_UINT256] }))
				placed.push({ id: await read('bidCount'), client, by })
			}
			await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
			await e2e.activateBranch(genesis, YES)
			for (const { id, client, by } of placed) {
				await writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[id]], gas: BRANCH_GAS }))
				const fill = await owner.readContract({ ...auction, functionName: 'previewBid', args: [id] })
				if (fill.refundRawCollateral !== 0n) await writeContractAndWait(client, () => client.writeContract({ ...auction, functionName: 'refundBid', args: [id, client.account.address] }))
				bought[by] += fill.principalAttoRep
			}
			// Payments went to the branch, to refunds or to the burn address. Nothing stays behind.
			expect(await e2e.cash(address)).toBe(0n)
			const [repPerLot, filled] = await owner.readContract({ ...auction, functionName: 'clearing' })
			sale = { lots, lot, most, forSale, filled, repPerLot }
		} else {
			await fixture.base.mockWindow.setTime(forkTime + 63n * DAY)
			await e2e.activateBranch(genesis, YES)
		}
		if (placedStakes.some(stake => stake.choice === NO)) {
			const no = await e2e.startAndActivateBranch(genesis, NO)
			await e2e.migrateShares(bidder, genesis, NO, [NO])
			await e2e.redeemShares(bidder, (await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, no)).pool)
		}
		const falseCollateral = (await e2e.cash(bidder.account.address)) - cashBefore.attacker
		await e2e.migrateShares(holder, genesis, YES, [YES])
		const paid = (await e2e.redeemShares(holder, (await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, yes)).pool)).cash
		const { principal } = await readOwnerCollateral(owner, ledger.address, bidder.account.address)
		expect(principal).toBe(bought.attacker)
		// The attacker's stakes in the true branch keep their pledge and their share of the REP that the auction did not sell.
		let kept = 0n
		for (const stake of placedStakes) if (stake.ours && stake.choice === YES) kept += (await readOwnerCollateral(owner, ledger.address, stake.client.account.address)).principal
		const [poolRep] = await owner.readContract({ ...ledger, functionName: 'totals' })
		// Rounding may leave one raw unit that no position owns.
		expect((await e2e.rep(yes, ledger.address)) - poolRep).toBeLessThanOrEqual(1n)
		expect(await e2e.rep(yes, ledger.address)).toBeGreaterThanOrEqual(poolRep)
		expect(await e2e.rep(yes, coordinator.address)).toBe(0n)
		const forfeited = placedStakes.filter(stake => stake.ours).reduce((total, stake) => total + stake.pledged, 0n) - kept
		const value = (rep: bigint) => (rep * unit) / price
		return {
			net: inEth(falseCollateral + value(bought.attacker) - value(forfeited)),
			short: inEth(sold * unit - paid),
			rival: inEth((await e2e.cash(rival.account.address)) - cashBefore.rival + value(bought.rival)),
			poolRep: inEth(poolRep),
			sale,
			/** Leaves the true branch with all the REP it bought, once the claims there are redeemed and a price is reported. */
			withdraw: async () => {
				await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
				await (await repairAuctionControls(fixture, { forks: coordinator.address, parent: genesis, outcome: YES, deadline: forkTime + 63n * DAY })).report(price, 400n * unit)
				await writeContractAndWait(bidder, () => bidder.writeContract({ ...ledger, functionName: 'setCommitment', args: [0n], gas: BRANCH_GAS }))
				await writeContractAndWait(bidder, () => bidder.writeContract({ ...ledger, functionName: 'withdrawPrincipal', args: [principal, bidder.account.address], gas: BRANCH_GAS }))
				return { withdrawn: await e2e.rep(yes, bidder.account.address), bought: bought.attacker }
			},
		}
	}
}

const branchNames = { [YES]: 'yes', [NO]: 'no' } as const
/** The same scenario for the model, which takes asks in REP per unit of collateral. */
function modelOf(multiplierBps: bigint, { attacker, others, bids, fallBps, sold }: Scenario) {
	const repValue = 1 - Number(fallBps) / 10_000
	const stakes = [attacker, others].flatMap((side, index) => side.map(({ commitment, choice, pledgeBps = 10_000n, late = 0n }): ModelStake => ({ size: Number(commitment), choice: choice && branchNames[choice], ours: index === 0, pledge: Number(pledgeBps) / 10_000, late: Number(late) })))
	const pool = { multiplier: Number(multiplierBps) / 10_000, sold: Number(sold), repValue }
	const { mostAsk } = falseBranchModel(pool, stakes, [])
	return falseBranchModel(
		pool,
		stakes,
		bids.map(({ by, ask, share = 1 }): ModelBid => ({ by, share, ask: typeof ask === 'number' ? ask / repValue : { most: mostAsk, least: 0 }[ask] })),
	)
}

const base: Scenario = { attacker: [{ commitment: 300n, choice: NO }], others: [{ commitment: 700n, choice: YES }], bids: [{ by: 'attacker', ask: 'most' }], fallBps: 0n, reportedFallBps: 0n, sold: 799n }
const choosesTrue = { attacker: [{ commitment: 300n, choice: YES }] } as const
const absent = (commitment: bigint) => ({ others: [{ commitment: 700n - commitment, choice: YES }, { commitment }] }) as const
/** Needs REP worth 1.11 ETH per ETH paid, which leaves it 10% of the REP's value. */
const rivalAsk = 1 / 0.9
const rivalOnly = { bids: [{ by: 'rival', ask: rivalAsk }] } as const
const rivalHalf = { bids: [{ by: 'rival', ask: rivalAsk, share: 0.5 }] } as const
const contested = {
	bids: [
		{ by: 'attacker', ask: 'least', share: 0.995 },
		{ by: 'attacker', ask: 'most', share: 0.001 },
		{ by: 'rival', ask: rivalAsk },
	],
} as const
/** Everyone pledged a quarter more REP than needed, so the pool could sell all of its commitment. */
const pledgedMore = { attacker: [{ commitment: 300n, choice: NO, pledgeBps: 12_500n }], others: [{ commitment: 700n, choice: YES, pledgeBps: 12_500n }] } as const
/** The attacker's other vaults chose the true branch with `own` of the commitment. */
const bothBranches = (own: bigint, absentCommitment = 0n) =>
	({
		attacker: [
			{ commitment: 300n, choice: NO },
			{ commitment: own, choice: YES },
		],
		others: [{ commitment: 700n - own - absentCommitment, choice: YES }, { commitment: absentCommitment }],
	}) as const
const nobody = { bids: [] } as const
type Row = [name: string, scenario: Partial<Scenario>, expected: { net: number; short: number; rival?: number /** REP offered in the true branch's auction. */; forSale?: number }]

const suite = (title: string, multiplierBps: bigint, rows: readonly Row[]) =>
	describe(title, () => {
		const run = measure(multiplierBps)
		for (const [name, overrides, expected] of rows)
			test(name, async () => {
				const { net, short, rival, sale } = await run({ ...base, ...overrides })
				if (expected.forSale !== undefined) expect(inEth(sale?.forSale ?? 0n).toFixed(1)).toBe(expected.forSale.toFixed(1))
				expect({ net: net.toFixed(1), short: short.toFixed(1), rival: rival.toFixed(1) }).toEqual({ net: expected.net.toFixed(1), short: expected.short.toFixed(1), rival: (expected.rival ?? 0).toFixed(1) })
			})
	})

suite('false branch choice at a 2x multiplier (#2125)', 20_000n, [
	['gains nothing when nobody else bids and it buys back all of its REP', {}, { net: 0, short: 0 }],
	['control: choosing the true branch neither gains nor leaves holders short', choosesTrue, { net: 0, short: 0 }],
	['one lot buys one lot of REP, not the whole inventory', { bids: [{ by: 'attacker', ask: 'most', share: 0.001 }] }, { net: -390.2, short: 238.7 }],
	['half of the lots cost more than all of them', { bids: [{ by: 'attacker', ask: 'most', share: 0.5 }] }, { net: -195.1, short: 119.3 }],
	['loses all of the forfeited REP when somebody else buys it', rivalOnly, { net: -391.9, short: 0, rival: 26.6 }],
	['almost all lots at one grid unit and one at the most does not shut a rival out of the price (#2002)', contested, { net: -365.4, short: 0, rival: 0.1 }],
	['a bidder that keeps 10% still repairs the branch at a 55% fall', { fallBps: 5_500n, ...rivalOnly }, { net: -44.5, short: 0, rival: 26.6 }],
	['nobody bids at a 60% fall, so holders stay short, and the false choice still loses', { fallBps: 6_000n, ...rivalOnly }, { net: -12.9, short: 239.7 }],
	['pays at a 65% fall, when the forfeited REP is worth less than the collateral', { fallBps: 6_500n, ...rivalOnly }, { net: 18.6, short: 239.7 }],
	['with 30% absent, a lone bidder gains on the absent owners REP', absent(300n), { net: 631.6, short: 0 }],
	['control: with 30% absent, the same bidder gains less in the true branch', { ...absent(300n), ...choosesTrue }, { net: 270.7, short: 0 }],
	['with 30% absent, one more bidder turns that gain into a loss', { ...absent(300n), ...contested }, { net: -251.2, short: 0, rival: 0.1 }],
	['with 60% absent, a lone bidder gains on the absent owners REP', absent(600n), { net: 944.2, short: 0 }],
	['control: with 60% absent, the same bidder gains as much in the true branch', { ...absent(600n), ...choosesTrue }, { net: 944.2, short: 0 }],
	['an owner of everything gets its REP back without paying when nobody bids, and holders stay short', { ...bothBranches(700n), ...nobody }, { net: 239.7, short: 239.7 }],
	['the same owner loses when somebody else buys the REP', { ...bothBranches(700n), ...rivalOnly }, { net: -26.6, short: 0, rival: 26.6 }],
	['with a vault of 40% in the true branch, keeping out of the auction loses without a fall', { ...bothBranches(400n), ...nobody }, { net: -31, short: 239.7 }],
	['a pool that used up its buffer before the fork gives the same result', { sold: 999n, ...pledgedMore, reportedFallBps: 2_000n, fallBps: 2_000n }, { net: 0, short: 0 }],
	['an owner that pledged three times the REP buys all of it back as well', { attacker: [{ commitment: 300n, choice: NO, pledgeBps: 30_000n }] }, { net: 0, short: 0 }],
	['owners that were underbacked at the fork leave less for sale, but enough for a 30% fall', { reportedFallBps: 3_000n, fallBps: 3_000n, ...rivalOnly }, { net: -202.4, short: 0, rival: 26.6 }],
])

suite('false branch choice at the lowest multiplier, 1.3x (#2166)', 13_000n, [
	['gains nothing when nobody else bids and it buys back all of its REP', {}, { net: 0, short: 0 }],
	['nobody bids at a 40% fall, so holders stay short, and the false choice still loses', { fallBps: 4_000n, ...rivalOnly }, { net: -6.6, short: 239.7 }],
	['pays at a 50% fall', { fallBps: 5_000n, ...rivalOnly }, { net: 34.4, short: 239.7 }],
	['with 30% absent, a lone bidder gains on the absent owners REP', absent(300n), { net: 170.8, short: 0 }],
])

suite('owners that stay absent on purpose at a 3x multiplier (#2125)', 30_000n, [
	['with 60% absent, choosing the true branch and bidding alone gains', { ...absent(600n), ...choosesTrue }, { net: 1498.2, short: 0 }],
	['with 60% absent, staying absent and bidding alone gains no more', { ...absent(600n), attacker: [{ commitment: 300n }] }, { net: 1275.7, short: 0 }],
	['staying absent loses when somebody else bids', { ...absent(600n), attacker: [{ commitment: 300n }], ...rivalOnly }, { net: -947.4, short: 0, rival: 68.8 }],
	['staying absent loses when everyone else chose', { attacker: [{ commitment: 300n }] }, { net: -947.4, short: 0 }],
])

const tinyChoice = (choice: typeof YES | typeof NO) => ({ attacker: [{ commitment: 1n, choice }], others: [{ commitment: 699n, choice: YES }, { commitment: 300n }] }) as const
const alone = (commitment: bigint) => ({ attacker: [{ commitment: 1n, choice: YES }], others: [{ commitment: 999n - commitment, choice: YES }, { commitment }] }) as const
suite('a small shortfall sells little of the unchosen REP (#2231)', 20_000n, [
	['control: choosing Yes gives an equal share of the REP of absent owners', { ...tinyChoice(YES), ...nobody }, { net: 0.9, short: 0 }],
	['one lot on No no longer buys the REP of 30% absent owners', tinyChoice(NO), { net: 3.9, short: 0, forSale: 6 }],
	['nor with 100 sold', { ...tinyChoice(NO), sold: 100n }, { net: 3.1, short: 0, forSale: 6 }],
	['nor with 10 sold', { ...tinyChoice(NO), sold: 10n }, { net: 2.9, short: 0, forSale: 6 }],
	['nor when 335 are absent and nobody chose No', alone(335n), { net: 5.3, short: 0, forSale: 5.3 }],
	['a real shortfall sells all of it', rivalOnly, { net: -391.9, short: 0, rival: 26.6, forSale: 631.6 }],
	['also after an 80% fall with 10% sold', { ...rivalOnly, sold: 100n, fallBps: 8_000n }, { net: -96.3, short: 0, rival: 3.3, forSale: 631.6 }],
	['also after an 80% fall with 25% sold', { ...rivalOnly, sold: 250n, fallBps: 8_000n }, { net: -51.3, short: 0, rival: 8.3, forSale: 631.6 }],
	['also with 30% absent, after an 80% fall with 10% sold', { ...absent(300n), ...rivalOnly, sold: 100n, fallBps: 8_000n }, { net: -83.5, short: 0, rival: 4.8, forSale: 1_263.2 }],
])

const lateRep = (late: bigint) =>
	({
		attacker: [
			{ commitment: 300n, choice: NO },
			{ commitment: 1n, choice: YES, late },
		],
		others: [{ commitment: 699n, choice: YES }],
	}) as const
const bystander = (late: bigint) => ({ attacker: [{ commitment: 1n, choice: YES, late }], others: [{ commitment: 699n, choice: YES }, { commitment: 300n }] }) as const
suite('REP added just before the fork earns no more leftover REP (#2208)', 20_000n, [
	['control: a false choice with 1 more commitment on Yes', { ...lateRep(0n), ...nobody }, { net: -391, short: 239.7 }],
	['the same with 15,000 late REP on Yes', { ...lateRep(15_000n), ...nobody }, { net: -601.2, short: 29.5 }],
	['the same when a rival bids for half of the lots', { ...lateRep(15_000n), bids: [{ by: 'rival', ask: rivalAsk, share: 0.5 }] }, { net: -601.2, short: 14.2, rival: 1.7 }],
	['the same when a rival bids for every lot', { ...lateRep(15_000n), ...rivalOnly }, { net: -601.2, short: 0, rival: 3.3 }],
	['control: a commitment of 1 with 30% absent', { ...bystander(0n), ...nobody }, { net: 0.9, short: 0 }],
	['the same with 15,000 late REP', { ...bystander(15_000n), ...nobody }, { net: 0.9, short: 0 }],
	['real commitment added late still earns its share, because it also backs claims', { attacker: [{ commitment: 7_125n, choice: YES }], others: [{ commitment: 699n, choice: YES }, { commitment: 300n }], ...nobody }, { net: 575.2, short: 0 }],
	[
		'late REP and a tiny false choice together still buy one lot of REP',
		{
			attacker: [
				{ commitment: 1n, choice: NO },
				{ commitment: 1n, choice: YES, late: 15_000n },
			],
			others: [{ commitment: 698n, choice: YES }, { commitment: 300n }],
		},
		{ net: 2.1, short: 0, forSale: 4.2 },
	],
])

/** Two owners with 200 of commitment each and 200 of claims. After the fall the other owner pledges enough REP again, and the attacker does not. */
const toppedUp = (times: bigint) => ({ attacker: [{ commitment: 200n, choice: NO }], others: [{ commitment: 200n, choice: YES, late: (times - 1n) * 422n }], sold: 200n, fallBps: 10_000n - 10_000n / times, reportedFallBps: 10_000n - 10_000n / times }) as const
/** Two owners with 200 of commitment each and 300 of claims. One false report lets the attacker withdraw most of its REP. */
const withdrawn = (withdrawsAt: bigint) => ({ attacker: [{ commitment: 200n, choice: NO, withdrawsAt }], others: [{ commitment: 200n, choice: YES }], sold: 300n }) as const
/** An owner with `own` percent of the true side's commitment also puts `late` REP and 1 of commitment on the false branch. */
const lateOnFalse = (own: bigint, late: bigint) =>
	({
		attacker: [
			{ commitment: 1n, choice: NO, late },
			{ commitment: own * 10n - 1n, choice: YES },
		],
		others: [{ commitment: 1_000n - own * 10n, choice: YES }],
	}) as const
suite('collateral follows the pledged REP that chose (#2123)', 20_000n, [
	['a false choice with 422 REP against 4,000 REP for the same commitment', { attacker: [{ commitment: 200n, choice: NO }], others: [{ commitment: 200n, choice: YES, pledgeBps: 95_000n }], sold: 200n, ...nobody }, { net: -402, short: 19 }],
	['the same after REP fell to a quarter', { attacker: [{ commitment: 200n, choice: NO }], others: [{ commitment: 200n, choice: YES, pledgeBps: 95_000n }], sold: 200n, fallBps: 7_500n, reportedFallBps: 7_500n, ...rivalOnly }, { net: -86.2, short: 0, rival: 2.1 }],
	['REP at a third and the other owner topped up', { ...toppedUp(3n), ...rivalOnly }, { net: -90.4, short: 0, rival: 5.5 }],
	['REP at a fifth and the other owner topped up', { ...toppedUp(5n), ...rivalOnly }, { net: -50.9, short: 0, rival: 3.7 }],
	['control: no false report', { attacker: [{ commitment: 200n, choice: NO }], others: [{ commitment: 200n, choice: YES }], sold: 300n, ...rivalOnly }, { net: -271.1, short: 0, rival: 16.7 }],
	['one report at twice the value of REP', { ...withdrawn(2n), ...rivalOnly }, { net: -147.8, short: 0, rival: 12.8 }],
	['one report at five times the value of REP', { ...withdrawn(5n), ...rivalOnly }, { net: -45.3, short: 0, rival: 6.7 }],
	['the same when the attacker is the only bidder', { ...withdrawn(5n) }, { net: -21, short: 0 }],
	['one report at ten times the value of REP', { ...withdrawn(10n), ...rivalOnly }, { net: -19.3, short: 33.3 }],
	['worse: a false choice with much more REP than the others moves more', { attacker: [{ commitment: 100n, choice: NO, pledgeBps: 42_750n }], others: [{ commitment: 900n, choice: YES }], ...nobody }, { net: -642.7, short: 257.3 }],
	[
		'better: much REP on the true branch keeps more there',
		{
			attacker: [{ commitment: 300n, choice: NO }],
			others: [
				{ commitment: 100n, choice: YES, pledgeBps: 42_750n },
				{ commitment: 600n, choice: YES },
			],
			...nobody,
		},
		{ net: -451, short: 180.6 },
	],
	['70% of the true side and 15,000 late REP on the false one, no bids', { ...lateOnFalse(70n, 15_000n), ...nobody }, { net: -3804.4, short: 700.8 }],
	['70% of the true side and 15,000 late REP on the false one, bids for half of the lots', { ...lateOnFalse(70n, 15_000n), ...rivalHalf }, { net: -4076.8, short: 350.4, rival: 38.9 }],
	['70% of the true side and 15,000 late REP on the false one, bids for every lot', { ...lateOnFalse(70n, 15_000n), ...rivalOnly }, { net: -4349.2, short: 0, rival: 77.9 }],
	['90% of the true side and 15,000 late REP on the false one, no bids', { ...lateOnFalse(90n, 15_000n), ...nobody }, { net: -801, short: 700.8 }],
	['90% of the true side and 15,000 late REP on the false one, bids for half of the lots', { ...lateOnFalse(90n, 15_000n), ...rivalHalf }, { net: -1151.3, short: 350.4, rival: 38.9 }],
	['90% of the true side and 15,000 late REP on the false one, bids for every lot', { ...lateOnFalse(90n, 15_000n), ...rivalOnly }, { net: -1501.6, short: 0, rival: 77.9 }],
	['99% of the true side and 15,000 late REP on the false one, no bids', { ...lateOnFalse(99n, 15_000n), ...nobody }, { net: 550.6, short: 700.8 }],
	['99% of the true side and 15,000 late REP on the false one, bids for half of the lots', { ...lateOnFalse(99n, 15_000n), ...rivalHalf }, { net: 165.2, short: 350.4, rival: 38.9 }],
	['99% of the true side and 15,000 late REP on the false one, bids for every lot', { ...lateOnFalse(99n, 15_000n), ...rivalOnly }, { net: -220.2, short: 0, rival: 77.9 }],
	['70% of the true side and 250 late REP on the false one, no bids', { ...lateOnFalse(70n, 250n), ...nobody }, { net: 9.8, short: 85.5 }],
	['70% of the true side and 250 late REP on the false one, bids for half of the lots', { ...lateOnFalse(70n, 250n), ...rivalHalf }, { net: -23.8, short: 42.3, rival: 4.8 }],
	['70% of the true side and 250 late REP on the false one, bids for every lot', { ...lateOnFalse(70n, 250n), ...rivalOnly }, { net: -56.7, short: 0, rival: 9.5 }],
	['80% of the true side and 800 late REP on the false one, no bids', { ...lateOnFalse(80n, 800n), ...nobody }, { net: 60, short: 220.6 }],
	['80% of the true side and 800 late REP on the false one, bids for half of the lots', { ...lateOnFalse(80n, 800n), ...rivalHalf }, { net: -38, short: 110.3, rival: 12.3 }],
	['80% of the true side and 800 late REP on the false one, bids for every lot', { ...lateOnFalse(80n, 800n), ...rivalOnly }, { net: -136, short: 0, rival: 24.5 }],
	['90% of the true side and 2,000 late REP on the false one, no bids', { ...lateOnFalse(90n, 2_000n), ...nobody }, { net: 189.3, short: 389.7 }],
	['90% of the true side and 2,000 late REP on the false one, bids for half of the lots', { ...lateOnFalse(90n, 2_000n), ...rivalHalf }, { net: -6.1, short: 194.3, rival: 21.7 }],
	['90% of the true side and 2,000 late REP on the false one, bids for every lot', { ...lateOnFalse(90n, 2_000n), ...rivalOnly }, { net: -200.4, short: 0, rival: 43.3 }],
])

describe('the REP an attacker buys back is its own (#2125)', () => {
	const run = measure(20_000n)
	test('it can withdraw all of it', async () => {
		const { withdrawn, bought } = await (await run(base)).withdraw()
		expect(bought).toBeGreaterThan(0n)
		expect(withdrawn).toBe(bought)
	})
})

const multipliers = [13_000n, 15_000n, 20_000n, 30_000n] as const

/**
 * Bids of the attacker and a rival at random limits and sizes, with vaults of the attacker on both sides.
 * Long run: FALSE_BRANCH_RUNS=8 FALSE_BRANCH_SEED=<n>.
 */
describe('the contracts pay what the model says for any set of bids (#2125)', () => {
	const RUNS = Number(process.env['FALSE_BRANCH_RUNS'] ?? '1')
	let state = Number(process.env['FALSE_BRANCH_SEED'] ?? '7')
	const random = (limit: number) => {
		state = (state * 48_271) % 2_147_483_647
		return state % limit
	}
	for (const multiplierBps of multipliers)
		describe(`${Number(multiplierBps) / 10_000}x`, () => {
			const run = measure(multiplierBps)
			for (const absentCommitment of [0n, 300n, 600n])
				for (let index = 0; index < RUNS; index++) {
					const fallBps = BigInt(random(9) * 1_000)
					const own = BigInt(random(Number(700n - absentCommitment) / 100 + 1) * 100)
					const pledgeBps = BigInt(10_000 + random(3) * 5_000)
					const bids = Array.from({ length: random(5) }, (): Bid => {
						const ask = (['most', 'least', 1.05 + random(20) / 10] as const)[random(3)] ?? 'most'
						return { by: random(2) === 0 ? 'attacker' : 'rival', ask, share: (1 + random(100)) / 100 }
					})
					const stakes = bothBranches(own, absentCommitment)
					const scenario: Scenario = { ...base, ...stakes, attacker: stakes.attacker.map(stake => ({ ...stake, pledgeBps })), bids, fallBps }
					test(`${absentCommitment} absent, attacker holds ${own} in the true branch, ${fallBps} bps fall, bids ${JSON.stringify(bids)}`, async () => {
						const { net, short, rival, poolRep, sale } = await run(scenario)
						const model = modelOf(multiplierBps, scenario)
						for (const [real, expected] of [
							[net, model.net],
							[short, model.short],
							[rival, model.rival],
							[poolRep, model.poolRep],
						] as const)
							expect(Math.abs(real - expected)).toBeLessThan(0.5)
						if (sale !== undefined && sale.filled !== 0n) {
							expect(sale.repPerLot * sale.filled).toBeLessThanOrEqual((sale.forSale * sale.filled) / sale.lots)
						}
					})
				}
		})
})

/** The attacker's gain of a false choice of `size` over a true one, with an honest bidder for every lot. Undefined when nobody honest bids. */
function gainAgainstHonestBidder(multiplier: number, fall: number, size: number, absentSize: number, ownShare: number) {
	const rest = 1_000 - size - absentSize
	const pool = { multiplier, sold: 799, repValue: 1 - fall }
	const stakes = (choice: 'yes' | 'no'): ModelStake[] => [
		{ size, choice, ours: true },
		{ size: rest * ownShare, choice: 'yes', ours: true },
		{ size: rest * (1 - ownShare), choice: 'yes', ours: false },
		{ size: absentSize, choice: undefined, ours: false },
	]
	const ask = 1 / 0.9 / pool.repValue
	// Nobody honest bids when even the most REP per lot is worth less than the lot costs.
	if (falseBranchModel(pool, stakes('no'), []).mostAsk < ask) return undefined
	const rival: ModelBid = { by: 'rival', ask, share: 1 }
	/** The attacker's best result over staying out, undercutting or topping the rival, before or after it, with all or some lots. */
	const best = (choice: 'yes' | 'no') => {
		const nets = [falseBranchModel(pool, stakes(choice), [rival]).net]
		for (const own of [0, ask - 0.001, ask, 1 / pool.repValue, 1.5 / pool.repValue, falseBranchModel(pool, stakes(choice), []).mostAsk])
			for (const share of [0.01, 0.25, 0.5, 0.75, 0.99, 1]) {
				const bid: ModelBid = { by: 'attacker', ask: own, share }
				nets.push(falseBranchModel(pool, stakes(choice), [bid, rival]).net, falseBranchModel(pool, stakes(choice), [rival, bid]).net)
			}
		return Math.max(...nets)
	}
	return best('no') - best('yes')
}

// The rule the design rests on: an honest bidder that wants the REP is enough to make a false choice worse than a true one.
// With absent owners that ends at the falls below, which the documentation states. At 1.3x honest bidders stop before it does.
describe('against an honest bidder for every lot, a false choice pays only after a deep fall (#2125)', () => {
	test.each([
		{ multiplier: 1.3, paysFrom: 0.42 },
		{ multiplier: 1.5, paysFrom: 0.44 },
		{ multiplier: 2, paysFrom: 0.58 },
		{ multiplier: 3, paysFrom: 0.72 },
	])('multiplier $multiplier, from a fall of $paysFrom', ({ multiplier, paysFrom }) => {
		let compared = 0
		for (const size of [50, 150, 300])
			for (const absentSize of [0, 100, 300, 600])
				for (const ownShare of [0, 0.1, 0.3, 0.6, 1])
					for (const fall of [0, 0.2, 0.3, paysFrom - 0.005]) {
						const gain = gainAgainstHonestBidder(multiplier, fall, size, absentSize, ownShare)
						if (gain === undefined) continue
						// Whole lots make amounts jump by at most one lot.
						expect(gain).toBeLessThan(1)
						compared++
					}
		expect(compared).toBeGreaterThan(150)
		const beyond = gainAgainstHonestBidder(multiplier, paysFrom + 0.01, 300, 300, 0)
		if (multiplier === 1.3) expect(beyond).toBeUndefined()
		else expect(beyond).toBeGreaterThan(1)
	})
})
