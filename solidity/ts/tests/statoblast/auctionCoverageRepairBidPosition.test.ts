import { readRepairAuctionPositions } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'

describe('Statoblast: repair-auction bid positions before finalization', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('an open auction has no bid positions, not even for an early-refunded bid', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const loser = await context.bid(context.other, 2n, 100n * unit)
		const winner = await context.bid(context.owner, 5n, 10n * unit)
		const bidPosition = (bidId: bigint) => context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'bidPosition', args: [bidId] })
		await expect(bidPosition(winner.id)).rejects.toThrow('Auction has not been finalized')
		await expect(bidPosition(loser.id)).rejects.toThrow('Auction has not been finalized')
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, context.other.account.address] }))
		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'finalized' })).toBeFalse()
		// The refund pays before closing; the bid itself is claimed after closing, like every other bid.
		await expect(bidPosition(loser.id)).rejects.toThrow('Auction has not been finalized')
		await expect(readRepairAuctionPositions(context.owner, context.capital, [loser.id])).rejects.toThrow('Auction has not been finalized')
		await expect(context.other.simulateContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[loser.id]] })).rejects.toThrow('Auction capital unavailable')
	})
})
