import { writeForkChoice } from '../../testSupport/capitalLens'
import { collateralBalance } from './burnEvidence'
import { describe, expect, test } from 'bun:test'
import { decodeEventLog, parseAbi, toEventSelector, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { prepareSecurityPoolCollateralRepairAuction, repairAuctionPositionOf } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { addRepToMigrationBalance, forkUniverse, getZoltarForkThreshold, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import {
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'

describe('Statoblast: ETH-only collateral-repair-auction funding', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('a bidder with no child REP or allowance buys only its priced REP under weak demand', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const balance = await context.balance(context.other.account.address)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'transfer', args: [context.owner.account.address, balance] }))
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'approve', args: [context.auction, 0n] }))
		expect(await context.balance(context.other.account.address)).toBe(0n)
		const grid = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'repGrid' })
		const minimum = ((100n * unit + grid - 1n) / grid) * grid
		const collateralToken = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'collateralToken' })
		const collateralAbi = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)'])
		const approveCollateral = async (amount: bigint) => await writeContractAndWait(context.other, () => context.other.writeContract({ abi: collateralAbi, address: collateralToken, functionName: 'approve', args: [context.auction, amount] }))
		await approveCollateral(2n * unit - 1n)
		await expect(context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'submitBid', args: [2n, minimum, MAX_UINT256, MAX_UINT256] })).rejects.toThrow('SafeERC20Ops token call reverted')
		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'bidCount' })).toBe(0n)
		expect(await collateralBalance(context.other, fixture.securityPool, context.auction)).toBe(0n)
		await approveCollateral(2n * unit + 1n)
		const hash = await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'submitBid', args: [2n, minimum, MAX_UINT256, MAX_UINT256] }))
		const bid = { hash, id: 1n }
		expect(await context.other.readContract({ abi: collateralAbi, address: collateralToken, functionName: 'allowance', args: [context.other.account.address, context.auction] })).toBe(1n)

		const { logs } = await context.other.getTransactionReceipt({ hash: bid.hash })
		const transferAbi = parseAbi(['event Transfer(address indexed src,address indexed dst,uint256 wad)'])
		const event = transferAbi[0]
		if (event === undefined) throw new Error('Missing Transfer ABI')
		const transfers = logs.filter(log => log.address === collateralToken && log.topics[0] === toEventSelector(event)).map(log => decodeEventLog({ abi: transferAbi, data: log.data, topics: log.topics }).args)

		expect(transfers.some(transfer => 'src' in transfer && 'dst' in transfer && 'wad' in transfer && transfer['src'] === context.other.account.address && transfer['dst'] === context.auction && transfer['wad'] === 2n * unit)).toBe(true)

		// The auction holds the bid collateral itself.
		expect(await collateralBalance(context.other, fixture.securityPool, context.auction)).toBe(2n * unit)
		await context.finalize()
		const position = await repairAuctionPositionOf(context.owner, context.capital, bid.id)
		expect(position.commitment).toBe(2n * unit)
		expect(position.principal).toBe(2n * minimum)
	})

	/** What `holder` is due of the REP the auction did not sell. Only the owner chose the branch. */
	const leftoverOf = (context: Awaited<ReturnType<typeof prepareSecurityPoolCollateralRepairAuction>>, holder: Address) => context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'leftoverRepOf', args: [holder] })

	test('closing a repair auction without bids finalizes it and hands its whole inventory to the branch’s owner (#1412)', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const inventory = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'inventoryAttoRep' })
		// The fork coordinator keeps the inventory; the auction never holds REP.
		expect(inventory).toBeGreaterThan(0n)
		expect(await context.balance(context.forks)).toBe(inventory)
		expect(await context.balance(context.auction)).toBe(0n)
		const supply = () => context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		const [supplyBefore, capitalBefore] = await Promise.all([supply(), context.balance(context.capital)])
		await context.finalize()
		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'finalized' })).toBeTrue()
		const clearing = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })
		expect(clearing).toMatchObject({ filledLots: 0n, soldAttoRep: 0n, raisedRawCollateral: 0n })
		expect(await supply()).toBe(supplyBefore)
		expect((await context.balance(context.capital)) - capitalBefore).toBe(inventory)
		expect(await leftoverOf(context, context.owner.account.address)).toBe(inventory)
		expect(await context.balance(context.forks)).toBe(0n)
	})

	test('branch settlement moves the sold REP and the unsold rest of the inventory to capital', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const inventory = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'inventoryAttoRep' })
		const minimum = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'minimumBidAttoRepPerLot' })
		await context.bid(context.other, 2n, minimum)
		const supply = () => context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		const [supplyBefore, capitalBefore] = await Promise.all([supply(), context.balance(context.capital)])
		expect(await context.balance(context.forks)).toBe(inventory)
		await context.finalize()
		const { soldAttoRep } = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })
		expect(soldAttoRep).toBeGreaterThan(0n)
		expect(soldAttoRep).toBeLessThan(inventory)
		// REP conservation: every unit of the inventory reaches capital custody, sold or left over, and none is burned.
		expect(await supply()).toBe(supplyBefore)
		expect((await context.balance(context.capital)) - capitalBefore).toBe(inventory)
		// The winner's lots hold the sold REP and the branch's owner is due the rest.
		expect((await repairAuctionPositionOf(context.owner, context.capital, 1n)).principal).toBe(soldAttoRep)
		expect(await leftoverOf(context, context.other.account.address)).toBe(0n)
		expect(await leftoverOf(context, context.owner.account.address)).toBe(inventory - soldAttoRep)
		expect(await context.balance(context.forks)).toBe(0n)
		expect(await context.balance(context.auction)).toBe(0n)
	})

	test('a losing bidder deploys nothing and withdraws its refund before finalization (#1410)', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const loser = await context.bid(context.other, 2n, 100n * unit)
		await expect(context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, context.other.account.address] })).rejects.toThrow('Bid may still win')
		const winner = await context.bid(context.owner, 5n, 10n * unit)
		// A bid creates no contract: its receipt carries no contract creation and the bidder is recorded once.
		for (const bid of [loser, winner]) expect((await context.owner.getTransactionReceipt({ hash: bid.hash })).contractAddress ?? undefined).toBeUndefined()
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedRepairAuctionBids', args: [context.other.account.address] })).toBe(1n)
		// Rejecting an already-excluded bid records nothing.
		await expect(context.bid(context.other, 2n, 100n * unit)).rejects.toThrow('Better bids already exclude this bid')
		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'bidCount' })).toBe(2n)
		expect(await collateralBalance(context.owner, fixture.securityPool, context.auction)).toBe(7n * unit)
		const clearing = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })
		// Only the original bidder takes back the excluded bid's collateral, to any recipient it chooses.
		await expect(context.owner.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, context.owner.account.address] })).rejects.toThrow('Auction bid belongs to another bidder')
		const recipient = context.owner.account.address
		const before = await collateralBalance(context.owner, fixture.securityPool, recipient)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, recipient] }))
		expect((await collateralBalance(context.owner, fixture.securityPool, recipient)) - before).toBe(2n * unit)

		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })).toEqual(clearing)
		// A new bid is an independent decision; the refund is not locked into rebidding.
		const replacement = await context.bid(context.other, 2n, 6n * unit)
		await context.finalize()
		expect((await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [loser.id] })).filledLots).toBe(0n)
		expect((await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [replacement.id] })).filledLots).toBe(2n)
		await expect(context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, context.other.account.address] })).rejects.toThrow('already been settled')
	})

	test('a bidder refunds each bid once, before and after closing', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		await expect(context.other.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [1n, context.other.account.address] })).rejects.toThrow('Auction bid belongs to another bidder')
		const loser = await context.bid(context.other, 2n, 100n * unit)
		// Equal limits fill in submission order: the owner's earlier bid fills first, leaving the tied bid a partial fill.
		const full = await context.bid(context.owner, 3n)
		const tied = await context.bid(context.other, 5n)
		await expect(context.other.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, zeroAddress] })).rejects.toThrow('Auction refund recipient is required')
		await expect(context.owner.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, context.owner.account.address] })).rejects.toThrow('Auction bid belongs to another bidder')
		await expect(context.other.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [tied.id, context.other.account.address] })).rejects.toThrow('Bid may still win')
		const recipient = context.owner.account.address
		const before = await collateralBalance(context.owner, fixture.securityPool, recipient)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, recipient] }))
		expect((await collateralBalance(context.owner, fixture.securityPool, recipient)) - before).toBe(2n * unit)
		await expect(context.other.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [loser.id, recipient] })).rejects.toThrow('Auction bid has already been settled')
		await context.finalize()
		const fill = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [tied.id] })
		expect(fill.refundRawCollateral).toBeGreaterThan(0n)
		const afterClose = await collateralBalance(context.owner, fixture.securityPool, recipient)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [tied.id, recipient] }))
		expect((await collateralBalance(context.owner, fixture.securityPool, recipient)) - afterClose).toBe(fill.refundRawCollateral)
		// A fully filled bid has nothing to refund.
		await expect(context.owner.simulateContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [full.id, recipient] })).rejects.toThrow('Auction bid has no refund')
		expect((await repairAuctionPositionOf(context.owner, context.capital, tied.id)).claimed).toBe(false)
	})

	test('winners keep the REP of each lot through a second fork and get none of the unsold inventory', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		// The lowest ask is the REP that backed a lot's commitment before the fork.
		const minimum = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'minimumBidAttoRepPerLot' })
		expect(minimum).toBe(5n * unit)
		const bid = await context.bid(context.other, 3n, minimum)
		await context.finalize()
		const result = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewFinalization' })
		expect(result.soldAttoRep).toBe(3n * minimum)
		expect(result.soldAttoRep).toBe(result.filledLots * result.attoRepPerLot)
		const virtual = await repairAuctionPositionOf(context.owner, context.capital, bid.id)
		expect(virtual.principal).toBe(3n * result.attoRepPerLot)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[bid.id]] }))
		const materialized = await repairAuctionPositionOf(context.owner, context.capital, bid.id)
		expect(materialized.principal).toBe(3n * minimum)
		// The unsold REP is in custody too, for the owner who chose the branch and not for the winner.
		expect(await context.balance(context.capital)).toBe(2_000n * unit)
		expect(await leftoverOf(context, context.other.account.address)).toBe(0n)
		expect(await leftoverOf(context, context.owner.account.address)).toBe(1_000n * unit - result.soldAttoRep)
		// Unsold inventory creates no winner earning, including after the winner
		// migrates its purchased principal to another fork.
		const threshold = await getZoltarForkThreshold(context.owner, context.child)
		await addRepToMigrationBalance(context.owner, context.source, threshold)
		await splitMigrationRep(context.owner, context.source, threshold, [1])
		const forkTime = context.deadline + 8n * DAY
		await context.mock.setTime(forkTime)
		await forkUniverse(context.owner, context.child, fixture.base.questionId)
		await writeContractAndWait(context.other, () => writeForkChoice(context.other, context.forks, context.child, 1n))
		await context.mock.setTime(forkTime + 56n * DAY)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: forkArtifact.abi, address: context.forks, functionName: 'startBranch', args: [context.child, 1n] }))
		const before = await context.balance(context.other.account.address)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimEarnings', args: [context.other.account.address] }))
		expect(await context.balance(context.other.account.address)).toBe(before + 0n)
	})
})
