import { describe, expect, test } from 'bun:test'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../types/contractArtifact'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256, TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, openOracleSettle, wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { addRepToMigrationBalance, getRepTokenAddress, splitMigrationRep } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getERC20Balance } from '../testSupport/simulator/utils/utilities'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

const HOUR = 3_600n
const CHALLENGE_SECONDS = 480n
const REPORT_ACCEPTED = 1n
const REPORT_REJECTED = 2n
/** Prices are REP per collateral, so the dip in REP's value is the higher number. */
const DIP_PRICE = (130n * unit) / 100n
const FAIR_PRICE = unit
const SHORTFALL = 190n * unit
const INVENTORY = 500n * unit
/** Half the REP a lot needs at the opening price, so the closing price alone decides what the bidder receives. */
const BID_LIMIT = (105n * unit) / 100n

/**
 * Accepted limitation (#2132): the repair auction closes on the last accepted price, even while a newer report is
 * pending. A bidder that likes the older price can hold the newer report back with same-price disputes.
 * These tests record what that costs and gains with production contracts and deployed oracle settings.
 */
describe('a bidder keeps a recovered price out of the repair auction close', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const oracle = () => ({ abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle })

	/** Opens the auction of a Yes child that is 190 collateral short and can sell 500 REP, the least backing the parent accepts for that debt. */
	const prepare = async () => {
		const [owner, dissenter, bidder, rival] = [fixture.owner(), fixture.other(), createWriteClient(fixture.base.mockWindow, TEST_ADDRESSES[2]), createWriteClient(fixture.base.mockWindow, TEST_ADDRESSES[3])]
		const genesis = fixture.base.genesisUniverse
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [dissenter.account.address, INVENTORY] }))
		await fixture.prepare(1_000n * unit, 200n * unit)
		await fixture.deposit(INVENTORY, dissenter)
		await fixture.authorize(200n * unit, dissenter)
		await fixture.mint(2n * SHORTFALL, fixture.secondQuestionId)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const controls = await repairAuctionControls(fixture, { forks, parent: genesis, outcome: 1, deadline: forkTime + 63n * DAY })
		const { auction, feed, token, deadline, mock } = controls
		const auctionContract = { abi: auctionArtifact.abi, address: auction }
		const feedContract = { abi: feedArtifact.abi, address: feed }
		const weth = await owner.readContract({ ...feedContract, functionName: 'weth' })

		await addRepToMigrationBalance(owner, genesis, 15_000n * unit)
		await splitMigrationRep(owner, genesis, 15_000n * unit, [1])
		for (const client of [bidder, rival]) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'transfer', args: [client.account.address, 5_000n * unit] }))
		for (const client of [owner, bidder, rival]) {
			await wrapWeth(client, 5_000n * unit)
			for (const asset of [weth, token]) for (const spender of [feed, oracle().address, auction]) await approveToken(client, asset, spender)
		}
		await controls.report(unit)
		await controls.open()
		expect(await owner.readContract({ ...auctionContract, functionName: 'shortfallRawCollateral' })).toBe(SHORTFALL)
		expect(await owner.readContract({ ...auctionContract, functionName: 'inventoryAttoRep' })).toBe(INVENTORY)
		const lots = await owner.readContract({ ...auctionContract, functionName: 'targetLots' })
		const grid = await owner.readContract({ ...auctionContract, functionName: 'repGrid' })

		/** Wallet and OpenOracle balances in collateral, with REP valued at the fair price. */
		const holdings = async (client: WriteClient) => {
			const balances = await Promise.all([weth, token].map(async asset => (await getERC20Balance(owner, asset, client.account.address)) + (await owner.readContract({ ...oracle(), functionName: 'tokenHolder', args: [client.account.address, asset] }))))
			const [collateral = 0n, rep = 0n] = balances
			return collateral + (rep * unit) / FAIR_PRICE
		}
		const outcome = (id: bigint) => owner.readContract({ ...feedContract, functionName: 'reportOutcome', args: [id] })
		/** Reports the fair price with `stakeMultiple` times the least stake the feed accepts. */
		const reportFair = async (reporter: WriteClient, stakeMultiple = 1n) => {
			const minimum = await owner.readContract({ ...feedContract, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [FAIR_PRICE] })
			const bounty = 2n * (await owner.readContract({ ...feedContract, functionName: 'getRequestPriceCostAttoEth' }))
			await writeContractAndWait(reporter, () => reporter.writeContract({ ...feedContract, functionName: 'requestSecurityPoolPrice', args: [FAIR_PRICE, minimum * stakeMultiple, bounty, MAX_UINT256], value: bounty }))
			return await owner.readContract({ ...feedContract, functionName: 'pendingReportId' })
		}
		/** The bidder replaces the report at the same price, ten seconds before each wait ends, until no wait can end before the close. */
		const holdBack = async (id: bigint) => {
			let disputes = 0
			while (true) {
				const { game, helper } = (await loadOpenOracleEventState(owner, id)).latest
				if (game.reportTimestamp + CHALLENGE_SECONDS >= deadline) return disputes
				const grown = (game.currentAmount1 * game.multiplier) / 100n
				const capped = grown > game.escalationHalt ? game.escalationHalt : grown
				const amount = game.currentAmount1 >= game.escalationHalt ? game.currentAmount1 + 1n : capped
				await mock.setTime(game.reportTimestamp + CHALLENGE_SECONDS - 10n)
				await writeContractAndWait(bidder, () => bidder.writeContract({ ...oracle(), functionName: 'dispute', args: [id, amount, (amount * FAIR_PRICE) / unit, bidder.account.address, true, true, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
				disputes++
			}
		}
		/** Accepts the dip `lead` + 20 seconds before the close. */
		const acceptDip = async (lead: bigint) => {
			await mock.setTime(deadline - lead - 520n)
			await controls.report(DIP_PRICE)
			await mock.setTime(deadline - lead)
		}
		const sale = async () => {
			const settlement = await owner.readContract({ ...auctionContract, functionName: 'previewSettlement' })
			return { lots: settlement.gross.filledLots, attoRepPerLot: settlement.gross.attoRepPerLot, soldAttoRep: settlement.gross.soldAttoRep, raised: settlement.netRawCollateral, unrepaired: settlement.remainingShortfallRawCollateral }
		}
		return { ...controls, bidder, rival, lots, grid, auctionContract, holdings, outcome, reportFair, holdBack, acceptDip, sale }
	}

	const inUnits = (amount: bigint) => Number(amount) / 1e18
	/** The bidder bids for every lot and the recovered price is reported `lead` seconds before the close. Profit values REP at that price, so it leaves out the risk of the commitment the lots carry. Costs leave out gas and the settlement bounty in native ETH, which only a bidder that opens the report itself pays. */
	const run = async ({ blocked, lead = HOUR, stakeMultiple = 1n, bidderReports = false }: { blocked: boolean; lead?: bigint; stakeMultiple?: bigint; bidderReports?: boolean }) => {
		const context = await prepare()
		const { owner, bidder, deadline } = context
		await context.bid(bidder, context.lots, BID_LIMIT)
		await context.acceptDip(lead)
		const bidderBefore = await context.holdings(bidder)
		const report = await context.reportFair(bidderReports ? bidder : owner, stakeMultiple)
		let disputes = 0
		if (blocked) {
			disputes = await context.holdBack(report)
			// A larger stake does not displace the pending report either.
			await expect(context.reportFair(owner, 5n * stakeMultiple)).rejects.toThrow('Price report already pending')
		} else {
			await context.mock.advanceTime(CHALLENGE_SECONDS + 1n)
			await openOracleSettle(owner, report)
			expect(await context.outcome(report)).toBe(REPORT_ACCEPTED)
		}
		await context.finalize()
		if (blocked) {
			// Settling after the close returns the bidder's stake, so only the dispute fees count as its cost.
			await context.mock.setTime(deadline + HOUR)
			await openOracleSettle(owner, report)
			expect(await context.outcome(report)).toBe(REPORT_REJECTED)
		}
		const sale = await context.sale()
		const cost = bidderBefore - (await context.holdings(bidder))
		return { ...sale, disputes, cost: inUnits(cost), profit: inUnits((sale.soldAttoRep * unit) / FAIR_PRICE - sale.raised - cost) }
	}

	/** What the bidder earns when the recovered price is accepted in time. */
	const UNDISTURBED_PROFIT = 210
	/** What closing on the dip adds before dispute fees: 98.1 more REP for 8 less collateral. */
	const GAIN_BEFORE_FEES = 106.105
	const expectClosedOnDip = (result: Awaited<ReturnType<typeof run>>) => {
		expect(result.lots).toBe(182n)
		expect(inUnits(result.soldAttoRep)).toBeCloseTo(498.105, 3)
		expect(result.unrepaired).toBe(8n * unit)
		expect(result.profit).toBeCloseTo(UNDISTURBED_PROFIT + GAIN_BEFORE_FEES - result.cost, 2)
	}

	test('control: an accepted recovered price completes the repair', async () => {
		const result = await run({ blocked: false })
		expect(result).toMatchObject({ lots: 190n, unrepaired: 0n, disputes: 0, cost: 0 })
		expect(inUnits(result.soldAttoRep)).toBeCloseTo(400, 3)
		expect(result.profit).toBeCloseTo(UNDISTURBED_PROFIT, 2)
	})

	test('seven same-price disputes in the last hour close the sale on the older dip and pay the bidder', async () => {
		const result = await run({ blocked: true })
		expectClosedOnDip(result)
		expect(result.disputes).toBe(7)
		expect(result.cost).toBeCloseTo(1.675, 3)
	})

	test.each([
		{ hours: 6n, disputes: 45, cost: 51.776, profitable: true },
		{ hours: 23n, disputes: 175, cost: 246.776, profitable: false },
	])('holding the report back for $hours hours costs $cost', async ({ hours, disputes, cost, profitable }) => {
		const result = await run({ blocked: true, lead: hours * HOUR })
		expectClosedOnDip(result)
		expect(result.disputes).toBe(disputes)
		expect(result.cost).toBeCloseTo(cost, 3)
		expect(result.profit > UNDISTURBED_PROFIT).toBe(profitable)
	})

	test('a report with five times the stake makes each dispute cost five times as much', async () => {
		const result = await run({ blocked: true, stakeMultiple: 5n })
		expectClosedOnDip(result)
		expect(result.disputes).toBe(7)
		expect(result.cost).toBeCloseTo(8.375, 3)
	})

	test('a bidder that reports first keeps the stake at the minimum and blocks a larger report', async () => {
		const result = await run({ blocked: true, bidderReports: true })
		expectClosedOnDip(result)
		expect(result.cost).toBeCloseTo(1.66, 3)
	})

	test('a rival with a lower limit takes the lots, but the dip still leaves the same shortfall', async () => {
		const context = await prepare()
		const first = await context.bid(context.bidder, context.lots, BID_LIMIT)
		const lower = await context.bid(context.rival, context.lots, BID_LIMIT - context.grid)
		await context.acceptDip(HOUR)
		await context.holdBack(await context.reportFair(context.owner))
		await context.finalize()
		const fill = (id: bigint) => context.owner.readContract({ ...context.auctionContract, functionName: 'previewBid', args: [id] })
		expect((await fill(first.id)).filledLots).toBe(0n)
		expect((await fill(lower.id)).filledLots).toBe(182n)
		expect((await context.sale()).unrepaired).toBe(8n * unit)
	})

	test('nobody can outbid a bidder that took every lot at the lowest limit', async () => {
		const context = await prepare()
		await context.bid(context.bidder, context.lots, context.grid)
		await expect(context.bid(context.rival, 1n, context.grid)).rejects.toThrow('Better bids already exclude this bid')
		await context.closingQuote(FAIR_PRICE)
		await context.finalize()
		// The closing price still sets what the lots receive, so the lowest limit costs the bidder nothing.
		expect(inUnits((await context.sale()).soldAttoRep)).toBeCloseTo(400, 3)
	})
})
