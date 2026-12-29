import { readRepairAuctionPositions } from '../../testSupport/capitalLens'
import { type Address, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { addRepToMigrationBalance, getRepTokenAddress, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { unit, type useSecurityPoolFixture } from './securityPoolFixture'

/** The ledger's view of one repair auction bid, read through its batched view. */
export async function repairAuctionPositionOf(client: WriteClient, capital: Address, bidId: bigint) {
	const [position] = await readRepairAuctionPositions(client, capital, [bidId])
	if (position === undefined) throw new Error('Repair auction position missing')
	return position
}

/** `questionId` holds the minted claims; the default is the question the source universe forks on. The other provider chooses No, which leaves the Yes child half of the collateral and an auction for the rest. `beforeStart` runs after both choices and before the Yes branch starts. */
export async function prepareSecurityPoolCollateralRepairAuction(fixture: ReturnType<typeof useSecurityPoolFixture>, mintRawCollateral = 10n * unit, questionId = fixture.base.questionId, beforeStart?: (child: bigint) => Promise<void>) {
	const owner = fixture.owner()
	const other = fixture.other()
	const source = fixture.base.genesisUniverse
	await fixture.prepare()
	await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source), functionName: 'transfer', args: [other.account.address, 1_000n * unit] }))
	await fixture.deposit(1_000n * unit, other)
	await fixture.authorize(200n * unit, other)
	await fixture.mint(mintRawCollateral, questionId)
	const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch(beforeStart)
	return { source, ...(await repairAuctionControls(fixture, { forks, parent: source, outcome: 1, deadline: forkTime + 63n * DAY })) }
}

/** Reports prices to an activated branch `outcome` of `parent`. The owner funds the reports with 200 branch REP migrated from `parent`. */
export async function branchPriceReports(fixture: ReturnType<typeof useSecurityPoolFixture>, parent: bigint, outcome: number) {
	const owner = fixture.owner()
	const child = getChildUniverseId(parent, outcome)
	await writeContractAndWait(owner, () => owner.writeContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses().securityPoolFactory, functionName: 'ensurePriceFeed', args: [fixture.securityPool, child] }))
	const feed = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [child] })
	await addRepToMigrationBalance(owner, parent, 200n * unit)
	await splitMigrationRep(owner, parent, 200n * unit, [outcome])
	const token = getRepTokenAddress(child)
	const weth = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'weth' })
	await wrapWeth(owner, 100n * unit)
	await approveToken(owner, weth, feed)
	await approveToken(owner, token, feed)
	const report = async (price = unit, budget?: bigint) => {
		const minimum = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [price] })
		const funding = budget ?? (minimum > 10n * unit ? minimum : 10n * unit)
		const bounty = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: feedArtifact.abi, address: feed, functionName: 'requestSecurityPoolPrice', args: [price, funding, bounty, MAX_UINT256], value: bounty }))
		const id = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(owner, id)
		if ((await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'reportOutcome', args: [id] })) !== 1n) throw new Error('Branch price report was not accepted')
		return id
	}
	return { feed, token, weth, report }
}

/** The lowest ask that gives a lot at least `attoRepPerCollateral` REP per unit of collateral, or the highest ask if the REP for sale does not cover that. The default is what this fixture's owners pledged. */
export async function backedAsk(client: WriteClient, auction: Address, attoRepPerCollateral = 5n * unit) {
	const read = (functionName: 'lotRawCollateral' | 'repGrid' | 'maximumBidAttoRepPerLot') => client.readContract({ abi: auctionArtifact.abi, address: auction, functionName })
	const [lot, grid, maximum] = await Promise.all([read('lotRawCollateral'), read('repGrid'), read('maximumBidAttoRepPerLot')])
	const ask = ((lot * attoRepPerCollateral + unit * grid - 1n) / (unit * grid)) * grid
	return ask < maximum ? ask : maximum
}

/** Drives the repair auction of the started branch `outcome` of `parent`, which closes at `deadline`. Bidding is open from the start. The branch accepts price reports once `finalize` activated it. */
export async function repairAuctionControls(fixture: ReturnType<typeof useSecurityPoolFixture>, { forks, parent, outcome, deadline }: { forks: Address; parent: bigint; outcome: number; deadline: bigint }) {
	const owner = fixture.owner()
	const other = fixture.other()
	const mock = fixture.base.mockWindow
	const child = getChildUniverseId(parent, outcome)
	const auction = await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'repairAuctions', args: [child] })
	if (auction === zeroAddress) throw new Error('Collateral repair auction was not created')
	const capital = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'underwriterLedger', args: [child] })
	const index = await owner.readContract({ abi: capitalArtifact.abi, address: capital, functionName: 'commitmentIndex' })
	const { feed, token, weth, report } = await branchPriceReports(fixture, parent, outcome)
	const bid = async (bidder: WriteClient, lots: bigint, price = 6n * unit) => {
		const id = (await bidder.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'bidCount' })) + 1n
		await approveToken(bidder, weth, auction)
		const hash = await writeContractAndWait(bidder, () => bidder.writeContract({ abi: auctionArtifact.abi, address: auction, functionName: 'submitBid', args: [lots, price, MAX_UINT256, MAX_UINT256] }))
		return { id, bidder: bidder.account.address, hash }
	}
	const finalize = async (at = deadline) => {
		await mock.setTime(at)
		return writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [child] }))
	}
	const balance = (recipient: Address, asset = token) => owner.readContract({ abi: tokenArtifact.abi, address: asset, functionName: 'balanceOf', args: [recipient] })
	return { owner, other, mock, child, forks, auction, capital, index, feed, token, deadline, report, bid, finalize, balance }
}
