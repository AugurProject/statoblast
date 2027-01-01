import { describe, expect, test } from 'bun:test'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../../types/contractArtifact'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { leftoverRepOf } from '../../testSupport/leftoverRep'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from '../forkLifecycleHarness'
import { backedAsk, repairAuctionControls } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

// The auction checks no price and has no lowest ask, so a winner may receive less REP than its lots need at the next price.
// The first report is possible only after activation, which leaves a winner time to claim and add REP before any
// liquidation can start.
describe('a repair auction winner with little REP', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)
	const send = (client: WriteClient, action: () => Promise<`0x${string}`>) => writeContractAndWait(client, action)

	/** Owners of 700 ETH of commitment choose Yes and an owner of 300 chooses No. One buyer bids for every lot. */
	const win = async (ask: (auction: Address) => Promise<bigint>) => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		const [other, buyer, keeper, forker] = [e2e.account(2), e2e.account(4), e2e.account(5), e2e.account(6)]
		for (const client of [buyer, keeper]) await wrapWeth(client, 5_000n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		const give = (client: WriteClient, amount: bigint) => send(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, amount] }))
		for (const [provider, commitment] of [
			[owner, 700n],
			[other, 300n],
		] as const) {
			const pledge = await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment * unit, 10_000n] })
			if (provider !== owner) await give(provider, pledge)
			await fixture.deposit(pledge, provider)
			await fixture.authorize(commitment * unit, provider)
		}
		await fixture.mint(799n * unit, fixture.secondQuestionId)
		for (const client of [buyer, keeper]) await give(client, 2_000n * unit)
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const forkTime = await e2e.forkOn(forker, genesis, fixture.base.questionId)
		await e2e.choose(owner, genesis, YES)
		await e2e.choose(other, genesis, NO)
		await e2e.startBranch(genesis, YES)
		await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
		for (const client of [buyer, keeper]) await e2e.migrateWalletRep(client, genesis, 1_000n * unit, [YES])
		const controls = await repairAuctionControls(fixture, { forks: (await e2e.coordinator()).address, parent: genesis, outcome: YES, deadline: forkTime + 63n * DAY })
		const auction = { abi: auctionArtifact.abi, address: controls.auction }
		const read = (functionName: 'targetLots' | 'lotRawCollateral' | 'inventoryAttoRep' | 'shortfallRawCollateral' | 'maximumAdmissibleBidAttoRepPerLot') => owner.readContract({ ...auction, functionName })
		const [lots, lot, forSale, shortfall] = await Promise.all([read('targetLots'), read('lotRawCollateral'), read('inventoryAttoRep'), read('shortfallRawCollateral')])
		const repPerLot = await ask(controls.auction)
		const cashBefore = await e2e.cash(buyer.account.address)
		const bid = await controls.bid(buyer, lots, repPerLot)
		const paid = cashBefore - (await e2e.cash(buyer.account.address))
		const highestAskLeft = await read('maximumAdmissibleBidAttoRepPerLot')
		expect(await owner.readContract({ ...(await e2e.coordinator()), functionName: 'isPriceReportingOpen', args: [getChildUniverseId(genesis, YES)] })).toBe(false)
		await controls.finalize()
		const ledger = { abi: ledgerArtifact.abi, address: controls.capital }
		const positionOf = async (client: WriteClient) => {
			const [rep, commitment] = await readOwnerCollateral(owner, controls.capital, client.account.address)
			const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [client.account.address] })
			return { rep, commitment, positionId, liquidationStarted: positionId === 0n ? 0n : BigInt(await owner.readContract({ ...ledger, functionName: 'liquidationStarted', args: [positionId] })) }
		}
		const claim = () => send(buyer, () => buyer.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[bid.id]], gas: BRANCH_GAS }))
		const deposit = async (client: WriteClient, amount: bigint) => {
			await approveToken(client, controls.token, controls.capital)
			await send(client, () => client.writeContract({ ...ledger, functionName: 'deposit', args: [amount], gas: BRANCH_GAS }))
		}
		/** The keeper brings REP of its own and takes over as much of the buyer's position as it can. */
		const takeOver = async () => {
			await deposit(keeper, 900n * unit)
			const { positionId, commitment } = await positionOf(buyer)
			await send(keeper, async () => keeper.sendTransaction({ ...(await takeoverRequest(keeper, controls.capital, positionId, commitment, 0n, 900n * unit)), gas: BRANCH_GAS }))
		}
		const totals = () => owner.readContract({ ...ledger, functionName: 'totals' })
		const branchTotals = () => e2e.collateralStateTotals(controls.child)
		return { ...controls, owner, buyer, keeper, ledger, lots, lot, forSale, shortfall, repPerLot, paid, highestAskLeft, positionOf, claim, deposit, takeOver, totals, branchTotals }
	}
	/** What the previous owners had pledged for the same commitment. */
	const asBefore = async (auction: Address) => backedAsk(fixture.owner(), auction, (await fixture.owner().readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'inventoryAttoRep' })) / 300n)
	/** REP worth 1.11 ETH per ETH paid when one REP is worth one ETH. */
	const market = (auction: Address) => backedAsk(fixture.owner(), auction, (unit * 10n) / 9n)
	const oneStep = (auction: Address) => fixture.owner().readContract({ abi: auctionArtifact.abi, address: auction, functionName: 'repGrid' })

	test.each([
		{ name: 'an ask of the former backing, after a 30% fall', ask: asBefore, price: (unit * 10n) / 7n, topUp: true },
		{ name: 'an ask of the former backing, after a 30% fall', ask: asBefore, price: (unit * 10n) / 7n, topUp: false },
		{ name: 'a competitive ask, after a 30% fall', ask: market, price: (unit * 10n) / 7n, topUp: true },
		{ name: 'a competitive ask, after a 30% fall', ask: market, price: (unit * 10n) / 7n, topUp: false },
	])('$name: the first report spares a winner that added REP ($topUp) and lets a keeper take over the lots of one that did not', async ({ ask, price, topUp }) => {
		const context = await win(ask)
		const { buyer, keeper, lots, lot, repPerLot } = context
		await context.claim()
		expect(await context.positionOf(buyer)).toMatchObject({ rep: lots * repPerLot, commitment: lots * lot, liquidationStarted: 0n })
		if (topUp) {
			// Needs no price: adding REP to a position never does.
			expect(await context.owner.readContract({ ...context.ledger, functionName: 'isPriceValid' })).toBe(false)
			await context.deposit(buyer, 500n * unit)
			expect((await context.positionOf(buyer)).rep).toBe(lots * repPerLot + 500n * unit)
		}
		await context.report(price, 400n * unit)
		const before = await context.positionOf(buyer)
		expect(before.liquidationStarted !== 0n).toBe(!topUp)
		if (topUp) return
		await fixture.base.mockWindow.advanceTime(3_600n)
		await context.takeOver()
		const after = await context.positionOf(buyer)
		// The keeper backs what it took, and is paid from the winner's REP.
		expect(after.commitment).toBeLessThan(before.commitment)
		expect((await context.positionOf(keeper)).commitment).toBeGreaterThan(50n * unit)
		expect(before.rep - after.rep).toBeGreaterThan(unit)
	})

	test('a competitive ask without a fall leaves lots short, but nobody can take them over while the pool covers its claims', async () => {
		const context = await win(market)
		await context.claim()
		await context.report(unit, 400n * unit)
		expect((await context.positionOf(context.buyer)).liquidationStarted).not.toBe(0n)
		expect((await context.totals())[2]).toBeGreaterThan(799n * unit)
		await fixture.base.mockWindow.advanceTime(3_600n)
		await expect(context.takeOver()).rejects.toThrow('Backing already covers demand')
	})

	test('a bid for every lot at one grid unit shuts out other bids, pays the whole shortfall and gets almost nothing', async () => {
		const context = await win(oneStep)
		const { owner, buyer, keeper, lots, lot, forSale, shortfall, paid } = context
		// Nobody can outbid it, but it repairs the branch in full and its REP is dust.
		expect(context.highestAskLeft).toBe(0n)
		expect(paid).toBe(lots * lot)
		expect(paid).toBeGreaterThanOrEqual(shortfall)
		const [cash, units] = await context.branchTotals()
		expect(cash).toBe(units)
		expect(await leftoverRepOf(owner, context.ledger.address, owner.account.address)).toBe(forSale - 2n * lots)
		expect(await leftoverRepOf(owner, context.ledger.address, buyer.account.address)).toBe(0n)
		// The dust position installs, claims, enters liquidation and can be taken over like any other. It pays the keeper dust.
		await context.claim()
		expect(await context.positionOf(buyer)).toMatchObject({ rep: 2n * lots, commitment: lots * lot, liquidationStarted: 0n })
		await context.report(unit, 400n * unit)
		const before = await context.positionOf(buyer)
		expect(before.liquidationStarted).not.toBe(0n)
		// The pool is short: only the owner who chose the branch backs claims, and its commitment is below them.
		expect((await context.totals())[2] / unit).toBe(700n)
		await fixture.base.mockWindow.advanceTime(3_600n)
		await context.takeOver()
		const after = await context.positionOf(buyer)
		const taken = before.commitment - after.commitment
		expect(taken).toBeGreaterThan(99n * unit)
		expect(before.rep - after.rep).toBeLessThanOrEqual(2n * lots)
		// The new backing covers all claims, although the rest of the dust position remains.
		expect((await context.positionOf(keeper)).commitment).toBeGreaterThan(98n * unit)
		expect((await context.totals())[2]).toBeGreaterThanOrEqual(799n * unit)
	})

	test('small deposits into a position with dust of REP cannot restart its liquidation clock', async () => {
		const context = await win(oneStep)
		const { buyer } = context
		await context.claim()
		await context.report(unit, 400n * unit)
		const opened = (await context.positionOf(buyer)).liquidationStarted
		expect(opened).not.toBe(0n)
		// REP then falls. The deposit would cover the first price but not the second.
		await fixture.base.mockWindow.advanceTime(1_800n)
		const reportedAt = await fixture.base.mockWindow.getTime()
		await context.report(2n * unit, 800n * unit)
		// The higher price adds shortage at age zero, so the clock moves later but keeps the age of the earlier shortage.
		const started = (await context.positionOf(buyer)).liquidationStarted
		expect(started).toBeGreaterThan(opened)
		expect(started).toBeLessThan(reportedAt)
		await context.deposit(buyer, 600n * unit)
		expect((await context.positionOf(buyer)).liquidationStarted).toBe(started)
	})
})
