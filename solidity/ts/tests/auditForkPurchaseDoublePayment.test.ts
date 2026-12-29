import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
} from '../types/contractArtifact'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { BRANCH_GAS, createE2E, NO, OUTCOMES, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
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
		const locked = await owner.readContract({ ...coordinator, functionName: 'lockedForkCash', args: [source] })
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
		// Bids for five lots raise both claims slightly and cannot turn the purchase into a profit.
		expect(spent - bought).toBeGreaterThan((LATE_PURCHASE * 19n) / 100n)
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

// Issue #2131, a known limit that the documentation states. When owners split, each child receives part of the
// collateral and the Yes child's auction raises the part that went to No once more. A complete set is paid in both
// children, so a late buyer collects its share of that auction as profit. These tests record the size of the limit.
// They do not approve of it: a change that removes the profit should update them.
describe('complete sets bought just before a fork whose owners split (#2131)', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	const HELD = 80n * unit
	const PURCHASE_FEE = unit / 1_000n
	const LEAST_REP = 422n
	const REP_FOR_FULL_SALES = 528n
	const ALL_LOTS = 1_000n * unit
	type Scenario = {
		/** Commitment in ETH that chooses Yes, chooses No and chooses nothing. */
		choices?: readonly [yes: bigint, no: bigint, none: bigint]
		/** Size of the late purchase. It defaults to everything the pool still sells. */
		late?: bigint
		/** REP that each provider pledges per 200 ETH of commitment. 422 is about the least the pool accepts. */
		repPer200?: bigint
		/** REP price of one ETH when the auction opens and closes. It is 1 before the fork. */
		closing?: bigint
		/** ETH that bidders offer in the Yes child. Nobody bids in the No child. */
		bids?: bigint
	}

	/** The late buyer redeems in both children. The holder keeps only its Yes shares of the question that forks. */
	const run = async (buys: boolean, { choices: [yesCommitment, noCommitment, passiveCommitment] = [200n, 200n, 0n], late, repPer200 = LEAST_REP, closing = unit, bids = ALL_LOTS }: Scenario = {}) => {
		const source = fixture.base.genesisUniverse
		const question = fixture.secondQuestionId
		const [owner, dissenter, holder, buyer, bidder, passive] = [fixture.owner(), fixture.other(), e2e.account(2), e2e.account(3), e2e.account(4), e2e.account(5)]
		for (const trader of [holder, buyer, bidder]) await wrapWeth(trader, 1_000n * unit)
		const repFor = (commitment: bigint) => (commitment * repPer200 * unit) / 200n
		await fixture.prepare(repFor(yesCommitment), yesCommitment * unit)
		for (const [provider, commitment] of [
			[dissenter, noCommitment],
			[passive, passiveCommitment],
		] as const) {
			if (commitment === 0n) continue
			await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(source), functionName: 'transfer', args: [provider.account.address, repFor(commitment)] }))
			await fixture.deposit(repFor(commitment), provider)
			await fixture.authorize(commitment * unit, provider)
		}
		await fixture.mint(HELD, fixture.base.questionId, { sender: holder })

		// The late buyer enters one hour before the question that causes the fork ends.
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 3_600n)
		await fixture.refreshPrice()
		const settlement = await e2e.settlement()
		const capacity = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'availableMintCapacity', args: [source] })
		const start = await e2e.cash(buyer.account.address)
		if (buys) await fixture.mint(late ?? capacity, question, { sender: buyer })
		const spent = start - (await e2e.cash(buyer.account.address))

		const { forks, forkTime, child: yes } = await (noCommitment === 0n ? fixture.forkAndStartYesBranch() : fixture.forkAndStartContestedYesBranch())
		const auction = await repairAuctionControls(fixture, { forks, parent: source, outcome: YES, deadline: forkTime + 63n * DAY })
		await auction.report(closing)
		await auction.open()
		const read = (functionName: 'targetLots' | 'minimumPaymentRawCollateralPerLot') => owner.readContract({ abi: auctionArtifact.abi, address: auction.auction, functionName })
		const [target, payment] = [await read('targetLots'), await read('minimumPaymentRawCollateralPerLot')]
		const lots = bids / payment < target ? bids / payment : target
		if (lots !== 0n) await auction.bid(bidder, lots)
		await auction.closingQuote(closing)
		await auction.finalize()

		let returned = 0n
		if (buys) {
			const no = await e2e.startAndActivateBranch(source, NO)
			const { questionLedger } = fixture.poolFor(question)
			const children = [await e2e.materialize(questionLedger, yes), await e2e.materialize(questionLedger, no)]
			for (const outcome of OUTCOMES) await e2e.migrateShares(buyer, source, outcome, [YES, NO], question)
			for (const { pool, universe } of children) {
				const before = await e2e.cash(buyer.account.address)
				const sets = await e2e.shareBalance(buyer.account.address, universe, YES, question)
				await writeContractAndWait(buyer, () => buyer.writeContract({ abi: ledgerArtifact.abi, address: pool, functionName: 'redeemCompleteSet', args: [sets, 0n, MAX_UINT256], gas: BRANCH_GAS }))
				returned += (await e2e.cash(buyer.account.address)) - before
			}
		}
		const { pool } = await e2e.materialize(fixture.poolFor(fixture.base.questionId).questionLedger, yes)
		await e2e.migrateShares(holder, source, YES, [YES])
		const { cash: held } = await e2e.redeemShares(holder, pool)
		return { capacity, held, net: returned - spent }
	}

	/** Results in ETH, checked to within half a hundredth. `held` is what the holder's 80 ETH of Yes shares pay, with and without the purchase. */
	const cases: readonly (readonly [name: string, scenario: Scenario, expected: { capacity: number; net: number; held: number; heldWithout: number }])[] = [
		// The buyer gains half of its price when half the commitment dissents and the auction fills.
		['half dissents, full auction', {}, { capacity: 240.72, net: 120.36, held: 80, heldWithout: 80 }],
		// The purchase's safety buffer leaves enough dissenting REP to refill every claim after a 20% fall.
		['half dissents, REP loses 20%', { closing: (5n * unit) / 4n }, { capacity: 240.72, net: 120.36, held: 80, heldWithout: 80 }],
		// Bidders pay more than the commitment they take, so fewer lots repair every claim even after REP loses half.
		['half dissents, REP loses half', { closing: 2n * unit }, { capacity: 240.72, net: 120.36, held: 80, heldWithout: 80 }],
		['a tenth dissents, REP loses half', { choices: [360n, 40n, 0n], closing: 2n * unit }, { capacity: 240.72, net: 24.07, held: 80, heldWithout: 80 }],
		// Once REP or bids run out, the purchase dilutes the repair of the earlier holder.
		['half dissents, REP loses 70%', { closing: (10n * unit) / 3n }, { capacity: 240.72, net: 72.45, held: 64.08, heldWithout: 80 }],
		['half dissents, 40 ETH of bids', { bids: 40n * unit }, { capacity: 240.72, net: 28.98, held: 49.63, heldWithout: 78.53 }],
		// Commitment that chooses a branch also carries passive collateral, so a small dissent can take far more than its size.
		['a tenth dissents, 80% choose nothing, small pool', { choices: [40n, 40n, 320n], late: 20n * unit }, { capacity: 240.72, net: 9.6, held: 80, heldWithout: 80 }],
		// 25% more REP than the least satisfies the buffer, so the pool sells its whole commitment of 400 again.
		['half dissents, providers pledge 25% more', { repPer200: REP_FOR_FULL_SALES }, { capacity: 320, net: 160, held: 80, heldWithout: 80 }],
		// Controls: without auction proceeds or with many providers who choose nothing, the purchase loses money.
		['half dissents, no bids', { bids: 0n }, { capacity: 240.72, net: 0, held: 40, heldWithout: 40 }],
		['a tenth dissents, 40% choose nothing, no bids', { choices: [200n, 40n, 160n], bids: 0n }, { capacity: 240.72, net: -24.56, held: 59.87, heldWithout: 66.67 }],
		['a tenth dissents, 40% choose nothing, REP loses three quarters', { choices: [200n, 40n, 160n], repPer200: REP_FOR_FULL_SALES, closing: 4n * unit }, { capacity: 320, net: -9.98, held: 67.91, heldWithout: 80 }],
	]
	const inEth = (value: bigint) => Number(value / 10n ** 12n) / 1e6
	for (const [name, scenario, expected] of cases) {
		test(`with the purchase: ${name}`, async () => {
			const { capacity, held, net } = await run(true, scenario)
			expect(inEth(capacity)).toBeCloseTo(expected.capacity, 2)
			expect(inEth(net)).toBeCloseTo(expected.net, 2)
			expect(inEth(held)).toBeCloseTo(expected.held, 2)
			// With no proceeds to share, the buyer still pays the purchase fee.
			if (scenario.bids === 0n) expect(net).toBeLessThanOrEqual(-PURCHASE_FEE)
		})
		test(`without the purchase: ${name}`, async () => {
			expect(inEth((await run(false, scenario)).held)).toBeCloseTo(expected.heldWithout, 2)
		})
	}
})
