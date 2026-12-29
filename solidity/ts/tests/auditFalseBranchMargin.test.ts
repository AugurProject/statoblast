import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

/** One party's part of the 1,000 ETH commitment. Amounts are whole collateral units. */
type Stake = {
	commitment: bigint
	/** The branch this commitment chooses. Without one its owner stays absent. */
	choice?: typeof YES | typeof NO
	/** REP pledged, as a share of the least the commitment needs at the price before the fall. */
	pledgeBps?: bigint
}
/** `ask` is the REP a bid accepts per ETH of lot, as its ETH value after the fall, or an end of the range the auction allows. */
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

		const placedStakes: { client: WriteClient; choice: Stake['choice']; pledged: bigint; ours: boolean }[] = []
		for (const [ours, stakes] of [
			[true, attacker],
			[false, others],
		] as const)
			for (const { commitment, choice, pledgeBps = 10_000n } of stakes) {
				if (commitment === 0n) continue
				const client = providers.pop()
				if (client === undefined) throw new Error('Too many stakes')
				const pledged = await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment * unit, pledgeBps] })
				await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged] }))
				await fixture.deposit(pledged, client)
				await fixture.authorize(commitment * unit, client)
				placedStakes.push({ client, choice, pledged, ours })
			}
		await fixture.mint(sold * unit)
		const falseShares = await e2e.shareBalance(holder.account.address, genesis, NO)
		await writeContractAndWait(holder, () => holder.writeContract({ ...e2e.shares(), functionName: 'safeTransferFrom', args: [holder.account.address, bidder.account.address, getShareId(genesis, NO), falseShares, '0x'] }))
		if (reportedFallBps !== 0n) await fixture.refreshPrice(fixture.base.questionId, priceAfterFall(reportedFallBps), fixture.securityPool, 400n * unit)
		const cashBefore = { attacker: await e2e.cash(bidder.account.address), rival: await e2e.cash(rival.account.address) }

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const forkTime = await e2e.forkOn(forker, genesis, fixture.base.questionId)
		for (const { client, choice } of placedStakes) if (choice !== undefined) await e2e.choose(client, genesis, choice)
		const coordinator = await e2e.coordinator()
		const yes = await e2e.startBranch(genesis, YES)
		const address = await owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [yes] })
		const ledger = { abi: ledgerArtifact.abi, address: await e2e.capital(yes) }
		const price = priceAfterFall(fallBps)
		const bought = { attacker: 0n, rival: 0n }
		let sale: { lots: bigint; lot: bigint; least: bigint; most: bigint; forSale: bigint; filled: bigint; repPerLot: bigint } | undefined
		if (address !== zeroAddress) {
			const auction = { abi: auctionArtifact.abi, address }
			const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'minimumBidAttoRepPerLot' | 'maximumBidAttoRepPerLot' | 'repGrid' | 'inventoryAttoRep' | 'bidCount' | 'maximumAdmissibleBidAttoRepPerLot') => owner.readContract({ ...auction, functionName })
			const [lots, lot, least, most, grid, forSale] = await Promise.all([read('targetLots'), read('lotRawCollateral'), read('minimumBidAttoRepPerLot'), read('maximumBidAttoRepPerLot'), read('repGrid'), read('inventoryAttoRep')])
			const collateral = await owner.readContract({ ...auction, functionName: 'collateralToken' })
			const placed: { id: bigint; client: WriteClient; by: Bid['by'] }[] = []
			for (const { by, ask, share = 1 } of bids) {
				const client = by === 'attacker' ? bidder : rival
				let limit = ask === 'most' ? most : least
				if (typeof ask === 'number') limit = (((lot * price) / unit) * BigInt(Math.round(ask * 1e6))) / 1_000_000n
				limit -= limit % grid
				if (limit < least) limit = least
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
			sale = { lots, lot, least, most, forSale, filled, repPerLot }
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
		const forfeited = placedStakes.filter(stake => stake.ours && stake.choice !== YES).reduce((total, stake) => total + stake.pledged, 0n)
		const value = (rep: bigint) => (rep * unit) / price
		return {
			net: inEth(falseCollateral + value(bought.attacker) - value(forfeited)),
			short: inEth(sold * unit - paid),
			rival: inEth((await e2e.cash(rival.account.address)) - cashBefore.rival + value(bought.rival)),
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

/** What the rules give before any bid, in ETH with REP at its value before the fall. */
function terms(multiplier: number, { attacker, others, sold: soldUnits }: Scenario) {
	const sold = Number(soldUnits)
	const stakes = [...attacker, ...others].map(({ commitment, choice, pledgeBps = 10_000n }) => ({ commitment: Number(commitment), choice, rep: (Number(commitment) * multiplier * Number(pledgeBps)) / 9_500 }))
	const sum = (select: (stake: (typeof stakes)[number]) => number) => stakes.reduce((total, stake) => total + select(stake), 0)
	const commitment = sum(stake => stake.commitment)
	const chosen = sum(stake => (stake.choice === undefined ? 0 : stake.commitment))
	const carry = (choice: Stake['choice']) => sum(stake => (stake.choice === choice ? Math.max((sold * stake.commitment) / commitment, Math.min((sold * stake.commitment) / chosen, 0.6 * multiplier * stake.commitment)) : 0))
	const [falseCollateral, trueCollateral] = [carry(NO), carry(YES)]
	const locked = sold - falseCollateral - trueCollateral
	const absent = commitment - chosen
	const absentRep = sum(stake => (stake.choice === undefined ? stake.rep : 0))
	const forSale = sum(stake => (stake.choice === NO ? stake.rep : 0)) + (absent === 0 ? 0 : (absentRep * Math.min(absent, locked)) / absent)
	const forfeited = attacker.reduce((total, { commitment: size, choice, pledgeBps = 10_000n }) => total + (choice === YES ? 0 : (Number(size) * multiplier * Number(pledgeBps)) / 9_500), 0)
	return { falseCollateral, shortfall: sold - trueCollateral, forSale, forfeited }
}
/** The most the attacker can end with. Its gain is linear in the share of the lots it buys, so it buys none or all of them. */
function mostAttackerCanGain(multiplier: number, scenario: Scenario) {
	const { falseCollateral, shortfall, forSale, forfeited } = terms(multiplier, scenario)
	const value = 1 - Number(scenario.fallBps) / 10_000
	const withoutBids = falseCollateral - forfeited * value
	return Math.max(withoutBids, withoutBids + forSale * value - shortfall)
}

const base: Scenario = { attacker: [{ commitment: 300n, choice: NO }], others: [{ commitment: 700n, choice: YES }], bids: [{ by: 'attacker', ask: 'most' }], fallBps: 0n, reportedFallBps: 0n, sold: 799n }
const choosesTrue = { attacker: [{ commitment: 300n, choice: YES }] } as const
const absent = (commitment: bigint) => ({ others: [{ commitment: 700n - commitment, choice: YES }, { commitment }] }) as const
/** Needs REP worth 1.11 ETH per ETH paid, which leaves it 10% of the REP's value. */
const rivalAsk = 1 / 0.9
const rivalOnly = { bids: [{ by: 'rival', ask: rivalAsk }] } as const
const contested = {
	bids: [
		{ by: 'attacker', ask: 'least', share: 0.995 },
		{ by: 'attacker', ask: 'most', share: 0.001 },
		{ by: 'rival', ask: rivalAsk },
	],
} as const
/** Everyone pledged a quarter more REP than needed, so the pool could sell all of its commitment. */
const pledgedMore = { attacker: [{ commitment: 300n, choice: NO, pledgeBps: 12_500n }], others: [{ commitment: 700n, choice: YES, pledgeBps: 12_500n }] } as const
type Expected = { net: number; short: number; rival?: number }
type Row = [name: string, scenario: Partial<Scenario>, expected: Expected]

const suite = (title: string, multiplierBps: bigint, rows: readonly Row[]) =>
	describe(title, () => {
		const run = measure(multiplierBps)
		for (const [name, overrides, expected] of rows)
			test(name, async () => {
				const scenario = { ...base, ...overrides }
				const { net, short, rival } = await run(scenario)
				expect({ net: net.toFixed(1), short: short.toFixed(1), rival: rival.toFixed(1) }).toEqual({ net: expected.net.toFixed(1), short: expected.short.toFixed(1), rival: (expected.rival ?? 0).toFixed(1) })
				expect(net).toBeLessThan(mostAttackerCanGain(Number(multiplierBps) / 10_000, scenario) + 0.5)
			})
	})

suite('false branch choice at a 2x multiplier (#2125)', 20_000n, [
	['loses a tenth of the forfeited REP although nobody else bids', {}, { net: -63.16, short: 0 }],
	['control: choosing the true branch neither gains nor leaves holders short', choosesTrue, { net: 0, short: 0 }],
	['one lot buys one lot of REP, not the whole inventory', { bids: [{ by: 'attacker', ask: 'most', share: 0.001 }] }, { net: -390.5, short: 238.7 }],
	['half of the lots cost more than all of them', { bids: [{ by: 'attacker', ask: 'most', share: 0.5 }] }, { net: -226.83, short: 119.35 }],
	['loses all of the forfeited REP when somebody else buys it', rivalOnly, { net: -391.88, short: 0, rival: 264.93 }],
	['almost all lots at the least REP and one at the most does not shut a rival out of the price (#2002)', contested, { net: -128.06, short: 0, rival: 1.11 }],
	['still loses at a 50% fall although nobody else bids', { fallBps: 5_000n }, { net: -31.58, short: 0 }],
	['a bidder that keeps 10% still repairs the branch at a 50% fall', { fallBps: 5_000n, ...rivalOnly }, { net: -76.09, short: 0, rival: 26.63 }],
	['nobody bids at a 60% fall, so holders stay short, and the false choice still loses', { fallBps: 6_000n, ...rivalOnly }, { net: -12.93, short: 239.7 }],
	['pays at a 65% fall, when the forfeited REP is worth less than the collateral', { fallBps: 6_500n, ...rivalOnly }, { net: 18.65, short: 239.7 }],
	['loses the same with 30% absent although nobody else bids', absent(300n), { net: -63.16, short: 0 }],
	['nobody bids at a 40% fall with 30% absent', { fallBps: 4_000n, ...absent(300n), ...rivalOnly }, { net: -36.52, short: 342.43 }],
	['with 60% absent, a lone bidder gains on the absent owners REP', absent(600n), { net: 289.42, short: 0 }],
	['control: with 60% absent, the same bidder gains more in the true branch', { ...absent(600n), ...choosesTrue }, { net: 352.58, short: 0 }],
	['a pool that used up its buffer before the fork loses the same', { sold: 999n, ...pledgedMore, reportedFallBps: 2_000n, fallBps: 2_000n }, { net: -63.16, short: 0 }],
	['an owner that pledged three times the REP loses three times as much', { attacker: [{ commitment: 300n, choice: NO, pledgeBps: 30_000n }] }, { net: -189.47, short: 0 }],
	['owners that were underbacked at the fork leave less for sale, but enough for a 30% fall', { reportedFallBps: 3_000n, fallBps: 3_000n, ...rivalOnly }, { net: -202.41, short: 0, rival: 113.54 }],
])

suite('false branch choice at the lowest multiplier, 1.3x (#2166)', 13_000n, [
	['loses a tenth of the forfeited REP although nobody else bids', {}, { net: -41.06, short: 0 }],
	['nobody bids at a 40% fall, so holders stay short, and the false choice still loses', { fallBps: 4_000n, ...rivalOnly }, { net: -6.62, short: 239.7 }],
	['pays at a 50% fall', { fallBps: 5_000n, ...rivalOnly }, { net: 34.44, short: 239.7 }],
	['with 30% absent, a lone bidder gains on the absent owners REP', absent(300n), { net: 47.26, short: 0 }],
	['control: with 30% absent, the same bidder gains more in the true branch', { ...absent(300n), ...choosesTrue }, { net: 88.31, short: 0 }],
])

suite('owners that stay absent on purpose at a 3x multiplier (#2125)', 30_000n, [
	['with 60% absent, choosing the true branch and bidding alone gains', { ...absent(600n), ...choosesTrue }, { net: 170.47, short: 0 }],
	['with 60% absent, staying absent and bidding alone gains more, and holders are paid in full', { ...absent(600n), attacker: [{ commitment: 300n }] }, { net: 388.37, short: 0 }],
	['staying absent loses when somebody else bids', { ...absent(600n), attacker: [{ commitment: 300n }], bids: [{ by: 'rival', ask: 'least' }] }, { net: -947.37, short: 0, rival: 1335.74 }],
	['staying absent loses when everyone else chose', { attacker: [{ commitment: 300n }] }, { net: -947.37, short: 0 }],
])

describe('the REP an attacker buys back is its own (#2125)', () => {
	const run = measure(20_000n)
	test('it can withdraw all of it', async () => {
		const { withdrawn, bought } = await (await run(base)).withdraw()
		expect(bought).toBeGreaterThan(0n)
		expect(withdrawn).toBe(bought)
	})
})

/**
 * Bids of the attacker and a rival at random limits and sizes. Bids for few lots stand for withheld ones.
 * Long run: FALSE_BRANCH_RUNS=8 FALSE_BRANCH_SEED=<n>.
 */
describe('no set of bids makes a false choice pay more than the rules allow (#2125)', () => {
	const RUNS = Number(process.env['FALSE_BRANCH_RUNS'] ?? '1')
	let state = Number(process.env['FALSE_BRANCH_SEED'] ?? '7')
	const random = (limit: number) => {
		state = (state * 48_271) % 2_147_483_647
		return state % limit
	}
	for (const multiplierBps of [13_000n, 15_000n, 20_000n, 30_000n])
		describe(`${Number(multiplierBps) / 10_000}x`, () => {
			const run = measure(multiplierBps)
			for (const absentCommitment of [0n, 300n, 600n])
				for (let index = 0; index < RUNS; index++) {
					const fallBps = BigInt(random(9) * 1_000)
					// Some attackers also keep a part of their commitment out of every branch.
					const abstains = BigInt(random(3) * 100)
					const attackerPledgeBps = BigInt(10_000 + random(3) * 5_000)
					const bids = Array.from({ length: 1 + random(5) }, (): Bid => {
						const ask = (['most', 'least', 1.05 + random(20) / 10] as const)[random(3)] ?? 'most'
						return { by: random(2) === 0 ? 'attacker' : 'rival', ask, share: (1 + random(100)) / 100 }
					})
					const scenario: Scenario = { ...base, ...absent(absentCommitment), attacker: [{ commitment: 300n - abstains, choice: NO, pledgeBps: attackerPledgeBps }, { commitment: abstains }], bids, fallBps }
					test(`${absentCommitment} absent, ${fallBps} bps fall, attacker keeps ${abstains} out, bids ${JSON.stringify(bids)}`, async () => {
						const multiplier = Number(multiplierBps) / 10_000
						const { net, rival, sale } = await run(scenario)
						const most = mostAttackerCanGain(multiplier, scenario)
						expect(net).toBeLessThan(most + 0.5)
						// A bidder that the attacker works with does not lift them above that limit together.
						expect(net + rival).toBeLessThan(most + 0.5)
						// The same bidder does at least as well in the true branch, unless REP fell so far that the forfeited REP is worth less than the collateral.
						if (abstains === 0n) {
							const { falseCollateral, forfeited } = terms(multiplier, scenario)
							const honest = mostAttackerCanGain(multiplier, { ...scenario, attacker: [{ commitment: 300n, choice: YES, pledgeBps: attackerPledgeBps }] })
							if (forfeited * (1 - Number(fallBps) / 10_000) > falseCollateral) expect(most).toBeLessThan(honest + 0.001)
						}
						if (sale !== undefined && sale.filled !== 0n) {
							expect(sale.repPerLot).toBeGreaterThanOrEqual(sale.least)
							expect(sale.repPerLot * sale.filled).toBeLessThanOrEqual((sale.forSale * sale.filled) / sale.lots)
						}
					})
				}
		})
})
