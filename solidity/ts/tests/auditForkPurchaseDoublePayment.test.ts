import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../types/contractArtifact'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { BRANCH_GAS, createE2E, OUTCOMES, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { uncarriedForkCash } from '../testSupport/uncarriedForkCash'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

const HOLDER_PURCHASE = 10n * unit
const LATE_PURCHASE = 300n * unit

// Issue #2066. Two providers back the pool equally and only one chooses a branch. Complete sets used to recover
// the passive half of the collateral in the parent while the child's repair auction raised the same half again,
// which paid a late buyer twice. The chosen commitment now carries passive collateral up to 60% of the security
// multiplier (240 of collateral for 200 of commitment at 2x), and the rest stays locked in the parent.
describe('complete sets bought just before a fork (#2066)', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)

	/** `fundedLots` is the number of one-ETH auction lots that receive a bid. */
	const run = async (latePurchase: bigint, fundedLots: bigint) => {
		const source = fixture.base.genesisUniverse
		const question = fixture.secondQuestionId
		const owner = fixture.owner()
		const passive = fixture.other()
		const holder = e2e.account(2)
		const buyer = e2e.account(3)
		for (const trader of [holder, buyer]) await wrapWeth(trader, 1_000n * unit)
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source), functionName: 'transfer', args: [passive.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, passive)
		await fixture.authorize(200n * unit, passive)
		await fixture.mint(HOLDER_PURCHASE, question, { sender: holder })

		// The late buyer enters one hour before the question that causes the fork ends.
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 3_600n)
		await fixture.refreshPrice()
		const buyerStart = await e2e.cash(buyer.account.address)
		if (latePurchase !== 0n) await fixture.mint(latePurchase, question, { sender: buyer })
		const spent = buyerStart - (await e2e.cash(buyer.account.address))

		// The owner chooses Yes. The passive provider never chooses.
		const { forks, forkTime, child } = await fixture.forkAndStartYesBranch()
		const coordinator = await e2e.coordinator()
		const locked = await uncarriedForkCash(owner, coordinator.address, source)
		const [, , , , carried, , , auctionAddress] = await owner.readContract({ ...coordinator, functionName: 'branches', args: [child] })
		const exposure = () => owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'oracleExposure', args: [child] })
		const preparingExposure = await exposure()
		const deadline = forkTime + 63n * DAY
		let target = 0n
		if (auctionAddress === zeroAddress) {
			await fixture.base.mockWindow.setTime(deadline)
			await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'activateBranch', args: [child] }))
		} else {
			target = await owner.readContract({ abi: auctionArtifact.abi, address: auctionAddress, functionName: 'shortfallRawCollateral' })
			const auction = await repairAuctionControls(fixture, { forks, parent: source, outcome: YES, deadline })
			await auction.report()
			await auction.open()
			await auction.closingQuote()
			if (fundedLots !== 0n) await auction.bid(owner, fundedLots)
			await auction.finalize()
		}
		const activeExposure = await exposure()
		const { pool } = await e2e.materialize(fixture.poolFor(question).questionLedger, child)

		const collect = async (trader: WriteClient) => {
			const address = trader.account.address
			for (const outcome of OUTCOMES) await e2e.migrateShares(trader, source, outcome, [YES], question)
			const start = await e2e.cash(address)
			const childSets = await e2e.shareBalance(address, child, YES, question)
			await writeContractAndWait(trader, () => trader.writeContract({ abi: ledgerArtifact.abi, address: pool, functionName: 'redeemCompleteSet', args: [childSets, 0n, MAX_UINT256], gas: BRANCH_GAS }))
			return (await e2e.cash(address)) - start
		}
		const held = await collect(holder)
		const bought = latePurchase === 0n ? 0n : await collect(buyer)
		return { held, bought, spent, locked, carried, target, preparingExposure, activeExposure, retained: await e2e.cash(await e2e.settlement()) }
	}

	test('repay the late buyer at most its price when the repair auction is fully funded', async () => {
		const { held, bought, spent, locked, carried, target, preparingExposure, activeExposure, retained } = await run(LATE_PURCHASE, 70n)
		expect(carried).toBe(240n * unit)
		// The auction raises exactly the collateral that stays locked.
		expect(target).toBe(locked)
		expect(locked).toBe(70n * unit)
		expect(bought).toBe(LATE_PURCHASE)
		expect(bought).toBeLessThan(spent)
		expect(held).toBe(HOLDER_PURCHASE)
		// Every claim has been redeemed, and the locked collateral is still in settlement.
		expect(retained).toBeGreaterThanOrEqual(locked)
		// Price reports accepted before activation were sized for every claim the branch can open with.
		expect(preparingExposure).toBe(310n * unit)
		expect(activeExposure).toBe(310n * unit)
	})

	test('size price reports for carried collateral above the chosen commitment without an auction', async () => {
		const { carried, target, preparingExposure, activeExposure } = await run(210n * unit, 0n)
		expect(target).toBe(0n)
		expect(carried).toBe(220n * unit)
		expect(preparingExposure).toBe(220n * unit)
		expect(activeExposure).toBe(220n * unit)
	})

	test('share the shortfall between the late buyer and the existing holder when nobody bids', async () => {
		const { held, bought, spent, locked, carried, target } = await run(LATE_PURCHASE, 0n)
		expect(target).toBe(locked)
		// Both claims pay the carried 240 of 310, about 77.4%, so the purchase costs the buyer over a fifth of its price.
		for (const [paid, sets] of [
			[held, HOLDER_PURCHASE],
			[bought, LATE_PURCHASE],
		] as const) {
			const expected = (carried * sets) / (HOLDER_PURCHASE + LATE_PURCHASE)
			expect(paid).toBeGreaterThanOrEqual(expected - 2n)
			expect(paid).toBeLessThanOrEqual(expected + 2n)
		}
		expect(spent - bought).toBeGreaterThan(LATE_PURCHASE / 5n)
	})

	test('leave the late buyer at a loss when bids are limited', async () => {
		const { held, bought, spent } = await run(LATE_PURCHASE, 5n)
		// Five ETH of bids raise both claims slightly and cannot turn the purchase into a profit.
		expect(spent - bought).toBeGreaterThan(LATE_PURCHASE / 5n)
		expect(held).toBeGreaterThan((HOLDER_PURCHASE * 77n) / 100n)
	})

	test('carry all the collateral without an auction when the chosen commitment can back it', async () => {
		const { held, locked, carried, target } = await run(0n, 0n)
		expect(target).toBe(0n)
		expect(locked).toBe(0n)
		expect(carried).toBe(HOLDER_PURCHASE)
		expect(held).toBe(HOLDER_PURCHASE)
	})
})
