import { writeForkChoice, readOwnerCollateral, readRepairAuctionPositions } from '../../testSupport/capitalLens'
import { collateralBalance } from './burnEvidence'
import { describe, expect, test } from 'bun:test'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { decodeEventLog, keccak256, type Address } from '@zoltar/core-shared/evm/ethereum'
import { priceReportRejectionReason } from '@zoltar/statoblast-shared/statoblast/priceReportRejection'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { boundCloneRuntimeCode, buildSecurityPoolAuctionBidRequest, buildSecurityPoolAuctionOpenRequest, loadSecurityPoolAuctionSnapshot, MAX_REPAIR_AUCTION_CLAIM_BATCH, quoteSecurityPoolAuctionBid, repairAuctionCloneBindings } from '@zoltar/statoblast-shared/statoblast/securityPool'
import {
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { addRepToMigrationBalance, forkUniverse, getZoltarForkThreshold, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, openOracleSettle, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { createE2E } from '../forkLifecycleHarness'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { settlementOf } from '../../testSupport/securityPoolModules'

describe('Statoblast: collateral repair auction winners own their lots', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const prepare = () => prepareSecurityPoolCollateralRepairAuction(fixture)
	const preview = (context: Awaited<ReturnType<typeof prepare>>) => context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewSettlement' })

	test('the coordinator installs the eleven auction bindings in the client ABI order', async () => {
		const { owner, child, forks, auction, capital, deadline } = await prepare()
		const pool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const collateralToken = await owner.readContract({ ...pool, functionName: 'collateralToken' })
		const minimumCommitmentRawCollateral = await owner.readContract({ ...pool, functionName: 'minimumCommitmentRawCollateral' })
		const securityMultiplierBps = await owner.readContract({ ...pool, functionName: 'statoblastSecurityMultiplierBps' })
		const shortfallRawCollateral = await owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'shortfallRawCollateral' })
		const bindings = repairAuctionCloneBindings({ forkAuthority: forks, securityPool: fixture.securityPool, universeId: child, closesAt: deadline, inventoryAttoRep: 1_000n * unit, shortfallRawCollateral, underwriterLedger: capital, collateralToken, minimumCommitmentRawCollateral, securityMultiplierBps })
		expect((await owner.getCode({ address: auction }))?.toLowerCase()).toBe(boundCloneRuntimeCode(getInfraContractAddresses().securityPoolRepairAuctionImplementation, bindings).toLowerCase())
		const getters = ['forkAuthority', 'securityPool', 'universeId', 'closesAt', 'inventoryAttoRep', 'shortfallRawCollateral', 'capital', 'collateralToken', 'minimumLotRawCollateral', 'securityMultiplierBps', 'repGrid'] as const
		const actual = await Promise.all(getters.map(functionName => owner.readContract({ abi: auctionArtifact.abi, address: auction, functionName })))
		expect(actual.map(value => BigInt(value))).toEqual(Array.from({ length: 11 }, (_, i) => BigInt(`0x${bindings.slice(2 + 64 * i, 66 + 64 * i)}`)))
	})

	test('a bounded bid caps the entire deposit and expires independently of the auction', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const collateral = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		await approveToken(context.other, collateral, context.auction)
		const bid = (cap: bigint, deadline: bigint) => writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'submitBid', args: [2n, 6n * unit, cap, deadline] }))
		const balance = () => collateralBalance(context.other, fixture.securityPool, context.auction)
		const before = await balance()
		await expect(bid(2n * unit, 0n)).rejects.toThrow('Execution deadline passed')
		await expect(bid(2n * unit - 1n, context.deadline)).rejects.toThrow('Bid exceeds maximum collateral')
		expect(await balance()).toBe(before)
		await bid(2n * unit, context.deadline)
		expect(await balance()).toBe(before + 2n * unit)
	})

	test('unopened auctions project a full burn and the entire shortfall even after activation', async () => {
		const context = await prepare()
		const sale = await preview(context)
		expect(sale).toMatchObject({ quoteEligible: false, conservativePrice: 0n, floorAttoRepPerLot: 0n, gross: { filledLots: 0n, raisedRawCollateral: 0n, soldAttoRep: 0n }, burnedAttoRep: 1000n * unit, netRawCollateral: 0n, surplusRawCollateral: 0n, remainingShortfallRawCollateral: 5n * unit })
		await context.finalize()
		expect(await preview(context)).toEqual(sale)
	})

	test('deadline eligibility is inclusive and the projected sale survives delayed activation and later reports', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		await context.bid(context.other, 2n)
		// The opening report would be too old at the immutable close.
		expect(await preview(context)).toMatchObject({ quoteEligible: false, netRawCollateral: 0n })
		await context.mock.setTime(context.deadline - DAY - 481n)
		await context.report()
		const feed = { abi: feedArtifact.abi, address: context.feed }
		expect(await context.owner.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(context.deadline - DAY)
		const price = await context.owner.readContract({ ...feed, functionName: 'conservativePrice' })
		const sale = await preview(context)
		expect(sale).toMatchObject({
			quoteEligible: true,
			conservativePrice: price,
			gross: { attoRepPerLot: 6n * unit, filledLots: 2n, raisedRawCollateral: 2n * unit, soldAttoRep: 12n * unit, raiseLimitReached: false },
			burnedAttoRep: 988n * unit,
			netRawCollateral: 2n * unit,
			surplusRawCollateral: 0n,
			remainingShortfallRawCollateral: 3n * unit,
		})
		await context.mock.setTime(context.deadline)
		expect(await preview(context)).toEqual(sale)
		await context.finalize(context.deadline + DAY)
		expect(await preview(context)).toEqual(sale)
		await context.report(2n * unit)
		expect(await context.owner.readContract({ ...feed, functionName: 'conservativePrice' })).not.toBe(price)
		expect(await preview(context)).toEqual(sale)
	})

	test('#1339 #1551 equal lots cover a shortfall that is not a multiple of the minimum', async () => {
		const context = await prepare()
		const shortfall = (35n * unit) / 10n
		// A clone of the shared implementation, bound like the coordinator's but with the owner as fork authority.
		const pool = { abi: securityPoolArtifact.abi, address: fixture.securityPool } as const
		const [underwriterLedger, collateralToken, minimumCommitmentRawCollateral, securityMultiplierBps] = await Promise.all([
			context.owner.readContract({ ...pool, functionName: 'underwriterLedger', args: [context.child] }),
			context.owner.readContract({ ...pool, functionName: 'collateralToken' }),
			context.owner.readContract({ ...pool, functionName: 'minimumCommitmentRawCollateral' }),
			context.owner.readContract({ ...pool, functionName: 'statoblastSecurityMultiplierBps' }),
		])
		const runtime = boundCloneRuntimeCode(
			getInfraContractAddresses().securityPoolRepairAuctionImplementation,
			repairAuctionCloneBindings({
				forkAuthority: context.owner.account.address,
				securityPool: fixture.securityPool,
				universeId: context.child,
				closesAt: context.deadline,
				inventoryAttoRep: 1_000n * unit,
				shortfallRawCollateral: shortfall,
				underwriterLedger,
				collateralToken,
				minimumCommitmentRawCollateral,
				securityMultiplierBps,
			}),
		)
		const length = ((runtime.length - 2) / 2).toString(16).padStart(4, '0')
		const receipt = await context.owner.waitForTransactionReceipt({ hash: await context.owner.sendTransaction({ data: `0x3d61${length}80600b3d3981f3${runtime.slice(2)}` }) })
		if (!receipt.contractAddress) throw new Error('Auction deployment missing')
		const target = { abi: auctionArtifact.abi, address: receipt.contractAddress }
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ ...target, functionName: 'initialize' }))
		const lot = await context.owner.readContract({ ...target, functionName: 'lotRawCollateral' })
		const lots = await context.owner.readContract({ ...target, functionName: 'targetLots' })
		// One lot per whole minimum commitment, rounded up to cover the deficit.
		expect(lots).toBe(3n)
		expect(lot).toBe((shortfall + 2n) / 3n)
		expect(lots * lot - shortfall).toBeLessThan(lots)
	})

	test('#1331 opening cannot compress the competitive bidding period to seconds', async () => {
		const context = await prepare()
		await context.mock.setTime(context.deadline - 600n)
		await context.report()
		await context.mock.setTime(context.deadline - 2n)
		await expect(context.open()).rejects.toThrow('requires one day of bidding')
	})

	test('#1331 exactly one full day of bidding remains available at the opening boundary', async () => {
		const context = await prepare()
		await context.mock.setTime(context.deadline - DAY - 600n)
		await context.report()
		await context.mock.setTime(context.deadline - DAY - 1n)
		await context.open()
		expect(await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'opened' })).toBe(true)
	})

	test.each(['target', 'inventory'] as const)('#1371 quote and auction agree at the %s-funded exclusion boundary', async mode => {
		const context = await prepare()
		await context.report()
		await context.open()
		const target = { abi: auctionArtifact.abi, address: context.auction }
		const lots = await context.owner.readContract({ ...target, functionName: 'targetLots' })
		await context.bid(context.owner, mode === 'target' ? lots : 1n, 6n * unit)
		const snapshot = await loadSecurityPoolAuctionSnapshot({ client: context.other, securityPool: fixture.securityPool, bidder: context.other.account.address, universeId: context.child })
		if (snapshot.auction === undefined) throw new Error('Auction snapshot missing')
		const { repGrid, maximumAdmissibleBidAttoRepPerLot: maximum, inventoryAttoRep } = snapshot.auction
		const inventoryLimit = inventoryAttoRep / 2n
		expect(maximum).toBe(mode === 'target' ? 6n * unit - repGrid : inventoryLimit - (inventoryLimit % repGrid))
		const terms = { lots: 1n, minimumAttoRepPerLot: maximum + repGrid }
		expect(() => quoteSecurityPoolAuctionBid(snapshot, terms)).toThrow('Better funded bids')
		await expect(context.bid(context.other, 1n, maximum + repGrid)).rejects.toThrow('Better bids already exclude this bid')
		expect(quoteSecurityPoolAuctionBid(snapshot, { ...terms, minimumAttoRepPerLot: maximum }).bidRawCollateral).toBe(snapshot.auction.lotRawCollateral)
		await context.bid(context.other, 1n, maximum)
	})

	test('#2002 a competing marginal lot sets the uniform payout for earlier floor bids', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		const floor = await context.owner.readContract({ ...auction, functionName: 'minimumCollateralAttoRepPerLot' })
		const lots = await context.owner.readContract({ ...auction, functionName: 'targetLots' })
		const early = await context.bid(context.owner, lots - 1n, floor)
		const displaced = await context.bid(context.owner, 1n, 12n * unit)
		const rival = await context.bid(context.other, 1n, 10n * unit)
		await context.closingQuote()
		await context.finalize()
		const fill = (id: bigint) => context.owner.readContract({ ...auction, functionName: 'previewBid', args: [id] })
		expect(await fill(early.id)).toMatchObject({ filledLots: lots - 1n, principalAttoRep: (lots - 1n) * 10n * unit })
		expect(await fill(rival.id)).toMatchObject({ filledLots: 1n, principalAttoRep: 10n * unit })
		expect((await fill(displaced.id)).filledLots).toBe(0n)
	})

	test('all winners immediately back claims at one price before any bid is materialized', async () => {
		const context = await prepare()
		expect(await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'oracleRepExposure', args: [context.child] })).toBe(2_000n * unit)
		expect(await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'oracleExposure', args: [context.child] })).toBe(205n * unit)
		await expect(context.open()).rejects.toThrow('quote is not funded and fresh')
		await context.report()
		const readAuction = () => loadSecurityPoolAuctionSnapshot({ client: context.owner, securityPool: fixture.securityPool, bidder: context.owner.account.address, universeId: context.child })
		await writeContractAndWait(context.owner, async () => context.owner.sendTransaction(buildSecurityPoolAuctionOpenRequest(await readAuction())))
		const grid = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'repGrid' })
		const collateral = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		await approveToken(context.owner, collateral, context.auction)
		const opened = await readAuction()
		if (opened.auction === undefined) throw new Error('Auction snapshot missing')
		const terms = { lots: 2n, minimumAttoRepPerLot: 5n * unit - ((5n * unit) % grid) }
		const bidQuote = quoteSecurityPoolAuctionBid(opened, terms)
		expect(bidQuote.bidRawCollateral).toBe(2n * unit)
		await writeContractAndWait(context.owner, () => context.owner.sendTransaction(buildSecurityPoolAuctionBidRequest(opened, terms)))
		const firstSnapshot = (await readAuction()).auction?.bids[0]
		if (firstSnapshot === undefined) throw new Error('Submitted bid missing')
		const first = { id: firstSnapshot.id, bidder: firstSnapshot.bidder }
		expect(first.bidder).toBe(context.owner.account.address)
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedRepairAuctionBids', args: [first.bidder] })).toBe(1n)
		const second = await context.bid(context.other, 4n)
		// The bidder chose this branch, so its imported position already exists.
		const base = await readOwnerCollateral(context.owner, context.capital, first.bidder)
		const accountBefore = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'ownerAccount', args: [first.bidder] })
		expect(accountBefore.positionId).not.toBe(0n)
		await context.closingQuote()
		const supplyBefore = await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		await context.finalize()
		// A full repair burns the 970 unsold REP instead of attaching it to claims.
		expect(await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })).toBe(supplyBefore - 970n * unit)
		expect(await context.balance(context.forks)).toBe(0n)
		const firstFill = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [first.id] })
		const secondFill = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [second.id] })
		expect([firstFill.filledLots, secondFill.filledLots]).toEqual([2n, 3n])
		expect(firstFill.principalAttoRep * secondFill.usedRawCollateral).toBe(secondFill.principalAttoRep * firstFill.usedRawCollateral)
		expect((await readAuction()).auction?.bids[0]?.fill?.filledLots).toBe(2n)
		const totalsBefore = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'totals' })
		expect(totalsBefore[1]).toBe(205n * unit)
		expect(await context.balance(context.capital)).toBe(1_000n * unit + 30n * unit)
		// Unclaimed lots stay in the shared auction position: the account shows only its own position until the bid is claimed.
		expect((await readOwnerCollateral(context.owner, context.capital, first.bidder)).slice(0, 2)).toEqual(base.slice(0, 2))
		const [unclaimedFirst] = await readRepairAuctionPositions(context.owner, context.capital, [first.id])
		expect(unclaimedFirst).toMatchObject({ bidder: first.bidder, principal: firstFill.principalAttoRep, commitment: 2n * unit, claimed: false })
		// Anyone may claim.
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[first.id]] }))
		const virtual = [base[0] + firstFill.principalAttoRep, base[1] + 2n * unit]
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'totals' })).toEqual(totalsBefore)
		const account = await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'ownerAccount', args: [first.bidder] })
		// The lots merged into the bidder's existing position, which keeps the owner's own health target.
		expect(account.positionId).toBe(accountBefore.positionId)
		expect(account.targetHealthFactorBps).toBe(accountBefore.targetHealthFactorBps)
		expect((await readOwnerCollateral(context.owner, context.capital, first.bidder)).slice(0, 2)).toEqual(virtual.slice(0, 2))
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'unclaimedRepairAuctionBids', args: [first.bidder] })).toBe(0n)
		const before = await context.balance(context.other.account.address)
		const refundRecipient = context.owner.account.address
		const ethBefore = await collateralBalance(context.owner, fixture.securityPool, refundRecipient)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [second.id, refundRecipient] }))
		expect(await context.balance(context.other.account.address)).toBe(before)
		expect(await collateralBalance(context.owner, fixture.securityPool, refundRecipient)).toBe(ethBefore + unit)
		const settlement = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })
		expect((await context.owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'questionClaim', args: [collateralStateId, fixture.base.questionId] }))[1]).toBe(10n * unit)
		expect(await context.owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'isCashFunded', args: [collateralStateId] })).toBe(true)
		expect(await context.owner.readContract({ ...(await settlementOf(context.owner, fixture.securityPool)), functionName: 'availableMintCapacity', args: [context.child] })).toBe(205n * unit)
		await approveToken(context.owner, context.token, context.capital)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'depositAndSetHealthTarget', args: [unit, 12_000n] }))
		expect((await readOwnerCollateral(context.owner, context.capital, first.bidder))[0]).toBe((virtual[0] ?? 0n) + unit)
		expect((await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'ownerAccount', args: [first.bidder] })).targetHealthFactorBps).toBe(12_000n)
		const walletBefore = await context.balance(context.owner.account.address)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'withdrawPrincipal', args: [unit, context.owner.account.address] }))
		expect(await context.balance(context.owner.account.address)).toBe(walletBefore + unit)
	})

	test('each claimed bid merges into the bidder’s existing position; ordinary operations claim nothing', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const capital = { abi: capitalArtifact.abi, address: context.capital } as const
		const unclaimed = (holder: Address) => context.owner.readContract({ ...capital, functionName: 'unclaimedRepairAuctionBids', args: [holder] })
		const bidPositions = (bidIds: bigint[]) => readRepairAuctionPositions(context.owner, capital.address, bidIds)
		const account = (holder: Address) => context.owner.readContract({ ...capital, functionName: 'ownerAccount', args: [holder] })
		const position = (id: bigint) => context.owner.readContract({ abi: indexArtifact.abi, address: context.index, functionName: 'accountOf', args: [id] })
		const claim = (client: WriteClient, bidIds: bigint[]) => writeContractAndWait(client, () => client.writeContract({ ...capital, functionName: 'claimRepairAuctionBids', args: [bidIds] }))
		const bidder = context.owner.account.address
		const losing = context.other.account.address
		const winner = await context.bid(context.owner, 2n)
		const loser = await context.bid(context.other, 1n, 100n * unit)
		const partial = await context.bid(context.owner, 5n)
		await context.closingQuote()
		await context.finalize()
		const fills = await Promise.all([winner, partial].map(bid => context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })))
		const [winnerFill, partialFill] = fills
		if (winnerFill === undefined || partialFill === undefined) throw new Error('Fills missing')
		expect(winnerFill.filledLots).toBe(2n)
		expect(partialFill.filledLots).toBeGreaterThan(0n)
		// The owner chose this branch, so its imported position already exists.
		const before = await account(bidder)
		expect(before.positionId).not.toBe(0n)
		const imported = await position(before.positionId)
		expect(await unclaimed(bidder)).toBe(2n)
		const totals = await context.owner.readContract({ ...capital, functionName: 'totals' })
		// An ordinary operation no longer moves lots.
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ ...capital, functionName: 'setHealthTarget', args: [12_000n] }))
		expect(await unclaimed(bidder)).toBe(2n)
		expect(await position(before.positionId)).toMatchObject({ rep: imported.rep, commitment: imported.commitment })
		// Each claim merges exactly its own bid.
		await claim(context.other, [winner.id])
		expect(await unclaimed(bidder)).toBe(1n)
		expect(await position(before.positionId)).toMatchObject({ rep: imported.rep + winnerFill.principalAttoRep, commitment: imported.commitment + 2n * unit })
		// A batch may mix claimed, winning and losing bids of several bidders; claimed ones are skipped.
		await claim(context.other, [winner.id, partial.id, loser.id])
		expect(await unclaimed(bidder)).toBe(0n)
		expect(await unclaimed(losing)).toBe(0n)
		const merged = await position(before.positionId)
		expect(merged).toMatchObject({ rep: imported.rep + winnerFill.principalAttoRep + partialFill.principalAttoRep, commitment: imported.commitment + (2n + partialFill.filledLots) * unit })
		expect((await account(bidder)).positionId).toBe(before.positionId)
		expect(await context.owner.readContract({ ...capital, functionName: 'totals' })).toEqual(totals)
		const [winnerView, partialView, loserView] = await bidPositions([winner.id, partial.id, loser.id])
		// Claimed lots belong to the bidder's account, whose position the account reports.
		expect(winnerView).toMatchObject({ bidder, claimed: true, principal: winnerFill.principalAttoRep, earnedRawCollateral: 0n })
		expect(partialView).toMatchObject({ bidder, claimed: true, principal: partialFill.principalAttoRep, earnedRawCollateral: 0n })
		expect(loserView).toMatchObject({ bidder: losing, claimed: true, principal: 0n })
		expect((await account(losing)).positionId).toBe(0n)
	})

	test('one account may place more bids than any former cap and claim them in one batch', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const grid = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'repGrid' })
		// Each later bid asks for less REP, so earlier bids never exclude it.
		const price = (step: bigint) => 6n * unit - step * grid
		const ids: bigint[] = []
		for (let count = 0n; count < 10n; count++) ids.push((await context.bid(context.other, 1n, price(count))).id)
		const capital = { abi: capitalArtifact.abi, address: context.capital } as const
		expect(await context.owner.readContract({ ...capital, functionName: 'unclaimedRepairAuctionBids', args: [context.other.account.address] })).toBe(10n)
		await context.closingQuote()
		await context.finalize()
		await writeContractAndWait(context.other, () => context.other.writeContract({ ...capital, functionName: 'claimRepairAuctionBids', args: [ids] }))
		expect(await context.owner.readContract({ ...capital, functionName: 'unclaimedRepairAuctionBids', args: [context.other.account.address] })).toBe(0n)
		expect((await readRepairAuctionPositions(context.owner, capital.address, ids)).every(view => view.claimed)).toBe(true)
	})

	test('a claim batch of the clients’ maximum size of winning bids fits in one transaction', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 40n * unit)
		await context.report()
		await context.open()
		const auction = { abi: auctionArtifact.abi, address: context.auction } as const
		const capital = { abi: capitalArtifact.abi, address: context.capital } as const
		const [grid, targetLots] = await Promise.all([context.owner.readContract({ ...auction, functionName: 'repGrid' }), context.owner.readContract({ ...auction, functionName: 'targetLots' })])
		const ids: bigint[] = []
		for (let count = 0n; count < targetLots && count < BigInt(MAX_REPAIR_AUCTION_CLAIM_BATCH); count++) ids.push((await context.bid(context.other, 1n, 6n * unit - count * grid)).id)
		await context.closingQuote()
		await context.finalize()
		// Every bid in the batch won, so every claim merges lots: the costliest batch the clients send.
		const views = await readRepairAuctionPositions(context.owner, capital.address, ids)
		expect(ids).toHaveLength(MAX_REPAIR_AUCTION_CLAIM_BATCH)
		expect(views.every(view => view.commitment !== 0n)).toBe(true)
		const hash = await writeContractAndWait(context.other, () => context.other.writeContract({ ...capital, functionName: 'claimRepairAuctionBids', args: [ids] }))
		const gas = (await context.other.getTransactionReceipt({ hash })).gasUsed
		// The 2^24 per-transaction gas limit, with room for deeper bid and position trees.
		expect(gas).toBeLessThan(12_000_000n)
	})

	test('#1363 a week-old opening quote cannot settle the collateral repair sale', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const before = await collateralBalance(context.other, fixture.securityPool, context.other.account.address)
		const bid = await context.bid(context.other, 2n)
		// No report follows the opening one, so no price is valid at the deadline.
		await context.mock.setTime(context.deadline)
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'priceValidUntil' })).toBeLessThan(context.deadline)
		await context.finalize()
		expect((await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })).filledLots).toBe(0n)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [bid.id, context.other.account.address] }))
		expect(await collateralBalance(context.other, fixture.securityPool, context.other.account.address)).toBe(before)
	})

	test('#1363 final-day acceptance cannot rescue an observation eligible before that day', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const bid = await context.bid(context.other, 2n)
		await context.mock.setTime(context.deadline - DAY - 482n)
		await context.report()
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'lastSettlementTimestamp' })).toBe(context.deadline - DAY - 1n)
		expect(await preview(context)).toMatchObject({ quoteEligible: false, netRawCollateral: 0n, remainingShortfallRawCollateral: 5n * unit })
		expect((await context.owner.getBlock()).timestamp).toBeGreaterThan(context.deadline - DAY)
		await context.finalize()
		expect((await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })).filledLots).toBe(0n)
	})

	test('#1363 a final-day quote can close after its short price validity window expires', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const bid = await context.bid(context.other, 2n)
		await context.mock.setTime(context.deadline - 7_200n)
		await context.report()
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'priceValidUntil' })).toBeLessThan(context.deadline)
		await context.finalize()
		const fill = await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })
		expect(fill.filledLots).toBe(2n)
		expect(fill.refundRawCollateral).toBe(0n)
	})

	test('a closing price the inventory cannot back fills nothing, refunds bid ETH and burns the whole inventory', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const before = await context.balance(context.other.account.address)
		const bid = await context.bid(context.other, 2n)
		// At 2,000 REP per ETH one lot needs more REP than the whole inventory holds.
		await addRepToMigrationBalance(context.owner, context.source, 30_000n * unit)
		await splitMigrationRep(context.owner, context.source, 30_000n * unit, [1])
		await approveToken(context.owner, context.token, context.feed)
		await context.closingQuote(2_000n * unit)
		const sale = await preview(context)
		expect(sale.quoteEligible).toBe(true)
		expect(sale.floorAttoRepPerLot).toBeGreaterThan(1000n * unit)
		expect(sale.gross.filledLots).toBe(0n)
		expect(sale.burnedAttoRep).toBe(1000n * unit)
		const supplyBefore = await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		await context.finalize()
		expect((await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })).filledLots).toBe(0n)
		// Claims are backed by collateral only: an unrepaired branch burns every unsold REP instead of keeping it for claimants.
		expect(await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })).toBe(supplyBefore - 1_000n * unit)
		const settlement = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		for (const holder of [context.forks, context.auction, settlement]) expect(await context.balance(holder)).toBe(0n)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'refundBid', args: [bid.id, context.other.account.address] }))
		expect(await context.balance(context.other.account.address)).toBe(before)
		expect(await context.other.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'demandRawCollateral' })).toBe(0n)
		const e2e = createE2E(fixture)
		expect((await e2e.collateralStateQuestionClaim(context.child, fixture.base.questionId))[1]).toBe(5n * unit)
	})

	test('a partial fill burns the unsold REP and leaves the remaining deficit with the claims', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, 10n * unit, fixture.secondQuestionId)
		await context.report()
		await context.open()
		const auction = { abi: auctionArtifact.abi, address: context.auction } as const
		expect(await context.owner.readContract({ ...auction, functionName: 'inventoryAttoRep' })).toBe(1_000n * unit)
		const shortfall = await context.owner.readContract({ ...auction, functionName: 'shortfallRawCollateral' })
		const lot = await context.owner.readContract({ ...auction, functionName: 'lotRawCollateral' })
		const bid = await context.bid(context.other, 2n)
		await context.closingQuote()
		const supplyBefore = await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })
		await context.finalize()
		const fill = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })
		expect(fill.filledLots).toBe(2n)
		expect(2n * lot).toBeLessThan(shortfall)
		// The shortfall was only partly raised, yet every unsold REP is burned rather than attached to claims.
		expect(await context.owner.readContract({ abi: tokenArtifact.abi, address: context.token, functionName: 'totalSupply' })).toBe(supplyBefore - (1_000n * unit - fill.principalAttoRep))
		const settlement = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		for (const holder of [context.forks, context.auction, settlement]) expect(await context.balance(holder)).toBe(0n)
		const claimLedger = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })
		const totals = () => context.owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })
		const [cash, units] = await totals()
		expect(cash).toBe(10n * unit - shortfall + 2n * lot)
		expect(cash).toBeLessThan(units)
	})

	test('a later native fork cannot cancel an auction that was valid at its earlier fixed close', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const bid = await context.bid(context.other, 2n)
		await context.closingQuote()
		const threshold = await getZoltarForkThreshold(context.owner, context.child)
		await addRepToMigrationBalance(context.owner, context.source, threshold)
		await splitMigrationRep(context.owner, context.source, threshold, [1])
		await context.mock.setTime(context.deadline + 8n * DAY)
		await forkUniverse(context.owner, context.child, fixture.base.questionId)
		await context.finalize(context.deadline + 8n * DAY + 10n)
		expect((await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })).filledLots).toBe(2n)
	})

	test('a child fork before the fixed close does not cancel the sale; winners then choose in the child fork', async () => {
		const context = await prepare()
		await context.report()
		await context.open()
		const first = await context.bid(context.other, 1n)
		// Zoltar lets the child fork at any time, here while its repair auction is still taking bids.
		const threshold = await getZoltarForkThreshold(context.owner, context.child)
		await addRepToMigrationBalance(context.owner, context.source, threshold)
		await splitMigrationRep(context.owner, context.source, threshold, [1])
		await context.mock.setTime(context.deadline - 2n * DAY)
		await forkUniverse(context.owner, context.child, fixture.base.questionId)
		// Bidding and the closing quote continue to the fixed close, and the sale fills as if no fork had happened.
		const second = await context.bid(context.other, 1n)
		await context.closingQuote()
		await context.finalize()
		for (const bid of [first, second]) expect((await context.other.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })).filledLots).toBe(1n)
		const forks = { abi: forkArtifact.abi, address: context.forks } as const
		expect(await context.owner.readContract({ ...forks, functionName: 'isReady', args: [context.child] })).toBe(true)
		// The child fork's choice window starts at activation, so a winner joins it after claiming the lots.
		const [, activation] = await context.owner.readContract({ ...forks, functionName: 'clocks', args: [context.child] })
		const choiceDeadline = await context.owner.readContract({ ...forks, functionName: 'getForkChoiceDeadline', args: [context.child] })
		expect(choiceDeadline).toBe(BigInt(activation) + 8n * 7n * DAY)
		await writeContractAndWait(context.other, () => context.other.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'claimRepairAuctionBids', args: [[first.id, second.id]], gas: 16_777_216n }))
		await writeContractAndWait(context.other, () => context.other.writeContract({ ...forks, functionName: 'freeze', args: [context.child], gas: 16_777_216n }))
		await writeContractAndWait(context.other, () => writeForkChoice(context.other, forks.address, context.child, 1n, 16_777_216n))
		// The grandchild branch starts after that window, activates one week later and holds the winner's chosen backing.
		await context.mock.setTime(choiceDeadline)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ ...forks, functionName: 'startBranch', args: [context.child, 1n], gas: 16_777_216n }))
		const grandchild = getChildUniverseId(context.child, 1n)
		await context.mock.setTime(choiceDeadline + 7n * DAY)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ ...forks, functionName: 'activateBranch', args: [grandchild], gas: 16_777_216n }))
		expect(await context.owner.readContract({ ...forks, functionName: 'isReady', args: [grandchild] })).toBe(true)
		const [, , chosenPledgedAttoRep] = await context.owner.readContract({ ...forks, functionName: 'branches', args: [grandchild] })
		expect(chosenPledgedAttoRep).toBeGreaterThan(0n)
	})

	test('the REP inventory challenge requirement cannot be bypassed with a cheap proposed REP price', async () => {
		const context = await prepare()
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'minimumToken2ReportAttoRep' })).toBe(20n * unit)
		const minimum = await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [unit / 10n] })
		expect(minimum).toBe(200n * unit)
		await expect(context.report(unit / 10n, 10n * unit)).rejects.toThrow('Report funding below minimum')
	})

	test('a report disputed below the REP inventory requirement cannot be accepted', async () => {
		const context = await prepare()
		const { owner, other } = context
		const feed = { abi: feedArtifact.abi, address: context.feed }
		const bounty = await owner.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [unit, 20n * unit, bounty, MAX_UINT256], value: bounty }))
		const id = await owner.readContract({ ...feed, functionName: 'pendingReportId' })
		const { game, helper } = (await loadOpenOracleEventState(owner, id)).latest
		const oracle = { abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle }
		const amount1 = (game.currentAmount1 * game.multiplier) / 100n
		await wrapWeth(other, 3n * amount1)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: game.token2, functionName: 'transfer', args: [other.account.address, 50n * unit] }))
		await approveToken(other, game.token1, oracle.address)
		await approveToken(other, game.token2, oracle.address)
		await writeContractAndWait(other, () => other.writeContract({ ...oracle, functionName: 'dispute', args: [id, amount1, amount1 / 2n, other.account.address, false, false, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
		await context.mock.advanceTime(481n)
		const receipt = await owner.waitForTransactionReceipt({ hash: await openOracleSettle(owner, id) })
		const rejections = receipt.logs
			.filter(log => log.address.toLowerCase() === context.feed.toLowerCase() && log.topics[0] === keccak256('PriceReportRejected(uint256,uint8,uint256,uint256)'))
			.map(log => decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data }))
			.map(event => (event.eventName === 'PriceReportRejected' ? priceReportRejectionReason(event.args.reason) : undefined))
		expect(rejections).toEqual(['Report REP inventory budget insufficient'])
		await expect(context.open()).rejects.toThrow('quote is not funded and fresh')
	})

	test('the feed quote has an exact unrounded two-asset security frontier', async () => {
		const c = await prepare()
		const cash = await c.owner.readContract({ abi: feedArtifact.abi, address: c.feed, functionName: 'minimumToken1ReportRawCollateral' }),
			rep = await c.owner.readContract({ abi: feedArtifact.abi, address: c.feed, functionName: 'minimumToken2ReportAttoRep' })
		expect(cash > 0n && rep > 0n).toBe(true)
		let last,
			repBound = 0,
			cashBound = 0,
			dust = 0
		await expect(c.owner.readContract({ abi: feedArtifact.abi, address: c.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [1n] })).rejects.toThrow('Oracle liquidation price is zero')
		const switchPrice = (rep * unit + cash - 1n) / cash
		for (const p of [...new Set([2n, 13n, 997n, unit / 5n, unit - 1n, unit, unit + 1n, switchPrice - 1n, switchPrice, switchPrice + 1n, 10n ** 27n].filter(p => p > 0n))].sort((a, b) => (a < b ? -1 : 1))) {
			const needed = await c.owner.readContract({ abi: feedArtifact.abi, address: c.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [p] })
			expect(needed >= cash && needed * p >= rep * unit).toBe(true)
			expect(needed - 1n < cash || (needed - 1n) * p < rep * unit).toBe(true)
			if (last !== undefined) expect(needed <= last).toBe(true)
			if (needed === cash) cashBound++
			else repBound++
			if (needed > cash && ((needed - 1n) * p + unit - 1n) / unit >= rep) dust++
			last = needed
		}
		expect(Math.min(cashBound, repBound, dust)).toBeGreaterThan(0)
	})
})
