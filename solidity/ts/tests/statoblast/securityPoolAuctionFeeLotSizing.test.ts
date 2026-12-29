import { describe, expect, test } from 'bun:test'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { burnedCollateralBalance, collateralBalance } from './burnEvidence'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Statoblast: repair auction lots under a holding fee', () => {
	// The default fixture charges a 10% annual holding fee, so the branch deficit
	// is an attoETH-precision amount rather than a whole number of minimum commitments.
	const fixture = useSecurityPoolFixture()

	test('#1551 a fee-accrued deficit is sold in minimum-size lots and finalizes with exact conservation', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 150n * unit)
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const read = context.owner.readContract
		const shortfall = await read({ ...auction, functionName: 'shortfallRawCollateral' })
		expect(shortfall % unit).not.toBe(0n)
		const lots = await read({ ...auction, functionName: 'targetLots' })
		const lot = await read({ ...auction, functionName: 'lotRawCollateral' })
		expect(lots).toBe(shortfall / unit)
		expect(lot).toBe((shortfall + lots - 1n) / lots)
		expect(lots * lot - shortfall).toBeLessThan(lots)

		const grid = await read({ ...auction, functionName: 'repGrid' })
		// The fee shrank the collateral but not the pledges, so each lot still asks for the REP pledged before the fork.
		const minimum = await read({ ...auction, functionName: 'minimumBidAttoRepPerLot' })
		expect(minimum).toBeGreaterThanOrEqual(5n * lot)
		expect(minimum - 5n * lot).toBeLessThan(grid)
		const price = 6n * unit - ((6n * unit) % grid)
		const ownerLots = lots / 3n
		const firstOtherLots = lots / 4n
		const secondOtherLots = lots - ownerLots - firstOtherLots
		const bids = [await context.bid(context.owner, ownerLots, price), await context.bid(context.other, firstOtherLots, price), await context.bid(context.other, secondOtherLots, price)]

		const forksBefore = await collateralBalance(context.owner, fixture.securityPool, context.forks)
		const burnedBefore = await burnedCollateralBalance(context.owner, fixture.securityPool)
		const inventory = await read({ ...auction, functionName: 'inventoryAttoRep' })
		const capitalRepBefore = await context.balance(context.capital)
		const forksRepBefore = await context.balance(context.forks)
		const settlement = await read({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const settlementRepBefore = await context.balance(settlement)
		const supplyBefore = await read({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		// The fork coordinator keeps the inventory until the branch settles; the auction holds no REP.
		expect(forksRepBefore).toBe(inventory)
		expect(await context.balance(context.auction)).toBe(0n)
		const claimLedger = await read({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const parentCollateralStateId = await read({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.source] })
		const targetCash = await read({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'requiredForkCash', args: [parentCollateralStateId] })

		const preview = await read({ ...auction, functionName: 'previewSettlement' })
		expect(preview).toMatchObject({
			gross: { filledLots: lots, raisedRawCollateral: lots * lot, soldAttoRep: price * lots, raiseLimitReached: true },
			unsoldAttoRep: inventory - price * lots,
			netRawCollateral: shortfall,
			surplusRawCollateral: lots * lot - shortfall,
			remainingShortfallRawCollateral: 0n,
		})
		await context.finalize()
		expect(await read({ ...auction, functionName: 'previewSettlement' })).toEqual(preview)

		const clearing = await read({ abi: auctionArtifact.abi, address: context.auction, functionName: 'clearing' })
		const [, filledLots, raisedRawCollateral, soldAttoRep] = clearing
		expect(filledLots).toBe(lots)
		expect(raisedRawCollateral).toBe(lots * lot)
		const fills = await Promise.all(bids.map(bid => read({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })))
		expect(fills.map(fill => fill.filledLots)).toEqual([ownerLots, firstOtherLots, secondOtherLots])
		expect(fills.reduce((sum, fill) => sum + fill.usedRawCollateral, 0n)).toBe(raisedRawCollateral)

		// Collateral: exactly the deficit reaches the child collateral state; the sub-lot surplus is burned.
		const childCollateralStateId = await read({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })
		expect((await read({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'questionClaim', args: [childCollateralStateId, fixture.base.questionId] }))[1]).toBe(targetCash)
		expect(await read({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'isCashFunded', args: [childCollateralStateId] })).toBe(true)
		expect((await burnedCollateralBalance(context.owner, fixture.securityPool)) - burnedBefore).toBe(raisedRawCollateral - shortfall)
		expect(await collateralBalance(context.owner, fixture.securityPool, context.forks)).toBe(forksBefore)
		expect(await collateralBalance(context.owner, fixture.securityPool, context.auction)).toBe(0n)

		// REP: the whole inventory enters capital custody. What the full repair leaves unsold belongs to the branch's only owner.
		expect(await context.balance(context.auction)).toBe(0n)
		expect((await context.balance(context.capital)) - capitalRepBefore).toBe(inventory)
		expect(await context.balance(context.forks)).toBe(forksRepBefore - inventory)
		expect(await context.balance(settlement)).toBe(settlementRepBefore)
		expect(await read({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })).toBe(supplyBefore)
		expect(await read({ abi: capitalArtifact.abi, address: context.capital, functionName: 'leftoverRepOf', args: [context.owner.account.address] })).toBe(inventory - soldAttoRep)
		expect((await read({ abi: capitalArtifact.abi, address: context.capital, functionName: 'totals' }))[1]).toBeGreaterThanOrEqual(targetCash)
		// The first price report reserves the fork question's final claims, which leaves no demand.
		expect(await read({ abi: capitalArtifact.abi, address: context.capital, functionName: 'demandRawCollateral' })).toBe(targetCash)
		await context.report(unit, 100n * unit)
		expect(await read({ abi: capitalArtifact.abi, address: context.capital, functionName: 'demandRawCollateral' })).toBe(0n)
	})
})
