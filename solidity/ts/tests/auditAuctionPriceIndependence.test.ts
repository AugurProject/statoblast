import { describe, expect, test } from 'bun:test'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as poolArtifact,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { YES } from './auditE2EHarness'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

// #1241, #1242, #1363 and #2132: the repair sale once took its REP per lot from price reports. A stale quote, a report one
// unit higher or a dispute could then cancel the sale, and a false report could raise the REP each winner received.
// The sale now reads no price, and a branch accepts no report before it activates.
describe('audit: no price report can change a collateral repair auction', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	/** Everything the sale depends on and everything it produces, for one last price in the parent universe. */
	const sellAfterParentPrice = async (parentPrice: bigint) => {
		const owner = fixture.owner()
		const other = fixture.other()
		const source = fixture.base.genesisUniverse
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source), functionName: 'transfer', args: [other.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, other)
		await fixture.authorize(200n * unit, other)
		await fixture.mint(10n * unit)
		await fixture.refreshPrice(fixture.base.questionId, parentPrice)
		expect(await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'acceptedPrice' })).toBe(parentPrice)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const context = await repairAuctionControls(fixture, { forks, parent: source, outcome: YES, deadline: forkTime + 63n * DAY })
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const terms = await Promise.all((['shortfallRawCollateral', 'inventoryAttoRep', 'targetLots', 'lotRawCollateral', 'minimumRepPerCollateral', 'minimumBidAttoRepPerLot', 'maximumBidAttoRepPerLot'] as const).map(functionName => owner.readContract({ ...auction, functionName })))
		const bids = [await context.bid(owner, 2n, 6n * unit), await context.bid(other, 2n, 7n * unit), await context.bid(owner, 2n, 200n * unit)]
		await context.finalize()
		const clearing = await owner.readContract({ ...auction, functionName: 'clearing' })
		const fills = await Promise.all(bids.map(({ id }) => owner.readContract({ ...auction, functionName: 'previewBid', args: [id] })))
		return { terms, clearing, fills, held: await context.balance(context.capital), leftover: await owner.readContract({ abi: ledgerArtifact.abi, address: context.capital, functionName: 'leftoverRep' }) }
	}

	test('sales that differ only in the last parent price have the same lots, limits, clearing and fills', async () => {
		const sales = []
		for (const price of [unit, unit / 4n, unit + 1n, 5n * unit]) {
			const saved = await fixture.base.mockWindow.anvilSnapshot()
			sales.push(await sellAfterParentPrice(price))
			await fixture.base.mockWindow.anvilRevert(saved)
		}
		const [first, ...rest] = sales
		if (first === undefined) throw new Error('Missing sale')
		expect(first.terms).toEqual([5n * unit, 1_000n * unit, 5n, unit, 5n * unit, 5n * unit, 200n * unit])
		expect(first.clearing).toMatchObject({ attoRepPerLot: 200n * unit, filledLots: 5n, raisedRawCollateral: 5n * unit })
		expect(first.fills.map(fill => fill.filledLots)).toEqual([2n, 2n, 1n])
		for (const sale of rest) expect(sale).toEqual(first)
	})

	test('a branch accepts no price report from its first choice until it activates', async () => {
		const prepareFeed = async (child: bigint) => {
			const owner = fixture.owner()
			await writeContractAndWait(owner, () => owner.writeContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses().securityPoolFactory, functionName: 'ensurePriceFeed', args: [fixture.securityPool, child] }))
			const forks = await owner.readContract({ abi: poolArtifact.abi, address: fixture.securityPool, functionName: 'forkController' })
			expect(await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'isPriceReportingOpen', args: [child] })).toBe(false)
		}
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, undefined, undefined, prepareFeed)
		const ledger = { abi: ledgerArtifact.abi, address: context.capital }
		const open = () => context.owner.readContract({ abi: forkArtifact.abi, address: context.forks, functionName: 'isPriceReportingOpen', args: [context.child] })
		// While bidding is open, in its last seconds, and after it closed but before anyone activates the branch.
		for (const time of [undefined, context.deadline - 100n, context.deadline + DAY]) {
			if (time !== undefined) await context.mock.setTime(time)
			expect(await open()).toBe(false)
			await expect(context.report()).rejects.toThrow('Security pool reporting window closed')
		}
		await context.finalize(context.deadline + 2n * DAY)
		// The branch opens without a valid price; the first report provides one.
		expect(await open()).toBe(true)
		expect(await context.owner.readContract({ ...ledger, functionName: 'isPriceValid' })).toBe(false)
		await context.report()
		expect(await context.owner.readContract({ ...ledger, functionName: 'isPriceValid' })).toBe(true)
	})

	test('a report after activation cannot change the settled sale', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const bid = await context.bid(context.other, 5n)
		await context.finalize()
		const outcome = async () => ({ sale: await context.owner.readContract({ ...auction, functionName: 'previewSettlement' }), fill: await context.owner.readContract({ ...auction, functionName: 'previewBid', args: [bid.id] }) })
		const settled = await outcome()
		expect(settled.fill).toMatchObject({ filledLots: 5n, principalAttoRep: 30n * unit, refundRawCollateral: 0n })
		await context.report(10n * unit, 20n * unit)
		expect(await outcome()).toEqual(settled)
	})
})
