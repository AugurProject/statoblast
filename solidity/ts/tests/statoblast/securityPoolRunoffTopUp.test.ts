import { describe, expect, test } from 'bun:test'
import { decodeEventLog, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as questionLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { settlementOf } from '../../testSupport/securityPoolModules'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { createQuestion, makeQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { liquidationEpochOf } from '../../testSupport/simulator/utils/contracts/takeover'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { createE2E } from '../auditE2EHarness'
import { branchPriceControls, prepareSecurityPoolCollateralRepairAuction, repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const ceilDiv = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator

// #2108: one provider with the minimum commitment and the least REP it needs can choose another branch and leave
// a child whose only repair auction has no price at which its single lot can sell.
describe('Statoblast: topping up a fork child in runoff', () => {
	const fixture = useSecurityPoolFixture()
	const e2e = createE2E(fixture)
	const minted = 100n * unit

	const accounting = async (universe: bigint) => {
		const owner = fixture.owner()
		const claimLedger = await e2e.claimLedger()
		const id = await e2e.collateralStateId(universe)
		const [cash, units, escrowedFees] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [id] })
		const required = await owner.readContract({ ...claimLedger, functionName: 'requiredCash', args: [id] })
		const demand = await owner.readContract({ abi: capitalArtifact.abi, address: await e2e.capital(universe), functionName: 'demandRawCollateral' })
		return { cash, units, escrowedFees, demand, deficit: required - cash }
	}
	const topUp = async (sender: WriteClient, universe: bigint, maximum: bigint) => {
		const settlement = await e2e.settlement()
		return writeContractAndWait(sender, () => sender.writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'topUp', args: [universe, maximum] }))
	}
	const fundedDonor = async () => {
		const donor = e2e.account(3)
		await wrapWeth(donor, 200n * unit)
		await approveToken(donor, await e2e.collateral(), await e2e.settlement())
		return donor
	}
	const buy = async (universe: bigint, questionId: bigint, amount = unit) => {
		const buyer = fixture.owner()
		await approveToken(buyer, await e2e.collateral(), await e2e.settlement())
		const fee = await buyer.readContract({ ...(await settlementOf(buyer, fixture.securityPool)), functionName: 'purchaseQuote', args: [universe, questionId, amount] })
		return writeContractAndWait(buyer, () => buyer.writeContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'createCompleteSet', args: [universe, questionId, amount, buyer.account.address, 0n, fee * 2n] }))
	}
	const checkpoint = async (questionLedger: Address) => {
		const owner = fixture.owner()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: questionLedgerArtifact.abi, address: questionLedger, functionName: 'updateSettlementCollateral' }))
	}

	/** The owner backs 200 with 1,000 REP and follows Yes. The dissenter backs the minimum with the least REP it needs and follows No. A trader holds complete sets on the long-dated second question. */
	const startDissentedChild = async (mintOtherQuestion = 0n, otherQuestionId = fixture.base.questionId) => {
		const owner = fixture.owner()
		const dissenter = fixture.other()
		const trader = e2e.account(2)
		await wrapWeth(trader, 1_000n * unit)
		await fixture.prepare()
		const minimum = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'minimumCommitmentRawCollateral' })
		const capital = { abi: capitalArtifact.abi, address: await fixture.capitalFor() }
		const price = await owner.readContract({ ...capital, functionName: 'conservativePrice' })
		const multiplier = await owner.readContract({ ...capital, functionName: 'securityMultiplierBps' })
		const pledge = ceilDiv(ceilDiv(minimum * price, unit) * multiplier, 10_000n)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(fixture.base.genesisUniverse), functionName: 'transfer', args: [dissenter.account.address, pledge] }))
		await fixture.deposit(pledge, dissenter)
		await fixture.authorize(minimum, dissenter)
		await fixture.mint(minted, fixture.secondQuestionId, { sender: trader })
		if (mintOtherQuestion !== 0n) await fixture.mint(mintOtherQuestion, otherQuestionId, { sender: trader })
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const controls = await repairAuctionControls(fixture, { forks, parent: fixture.base.genesisUniverse, outcome: 1, deadline: forkTime + 63n * DAY })
		return { ...controls, trader, minimum }
	}
	/** Ends with the unsold lot, so the child is in runoff. */
	const startRunoff = async ({ price = (unit * 1_001n) / 1_000n, mintOtherQuestion = 0n, otherQuestionId = fixture.base.questionId } = {}) => {
		const context = await startDissentedChild(mintOtherQuestion, otherQuestionId)
		await context.report(price)
		await expect(context.open()).rejects.toThrow('inventory cannot back one lot')
		await context.closingQuote(price)
		await context.finalize()
		const before = await accounting(context.child)
		expect(before.deficit).toBeGreaterThan(0n)
		expect(before.deficit).toBeLessThan(context.minimum)
		const { pool } = await e2e.materialize(fixture.poolFor(fixture.secondQuestionId).questionLedger, context.child)
		return { ...context, before, pool }
	}

	test.each([
		{ label: '0.1% above', price: (unit * 1_001n) / 1_000n },
		{ label: 'one raw unit above', price: unit + 1n },
	])('#2108 anyone can pay the deficit when the only lot is unsellable at a price $label the dissenter’s', async ({ price }) => {
		const { child, before, pool } = await startRunoff({ price })
		const donor = await fundedDonor()
		const settlement = await e2e.settlement()
		await expect(buy(child, fixture.secondQuestionId)).rejects.toThrow('Settlement in runoff')
		await fixture.base.mockWindow.advanceTime(30n * DAY)
		await checkpoint(pool)
		const paused = await accounting(child)
		expect(paused.escrowedFees).toBe(before.escrowedFees)
		expect(paused.deficit).toBe(before.deficit)

		const donorCash = await e2e.cash(donor.account.address)
		const custody = await e2e.cash(settlement)
		await expect(topUp(donor, child, before.deficit - 1n)).rejects.toThrow('Settlement deficit exceeds maximum')
		const hash = await topUp(donor, child, before.deficit + unit)
		const { logs } = await donor.getTransactionReceipt({ hash })
		const events = logs.filter(log => BigInt(log.address) === BigInt(settlement)).map(log => decodeEventLog({ abi: settlementArtifact.abi, data: log.data, topics: log.topics }))
		expect(events).toMatchObject([{ eventName: 'CollateralToppedUp', args: { universeId: child, sponsor: donor.account.address, rawCash: before.deficit } }])
		expect(donorCash - (await e2e.cash(donor.account.address))).toBe(before.deficit)
		expect((await e2e.cash(settlement)) - custody).toBe(before.deficit)
		for (const outcome of [0, 1, 2]) expect(await e2e.shareBalance(donor.account.address, child, outcome, fixture.secondQuestionId)).toBe(0n)
		const repaired = await accounting(child)
		expect(repaired).toEqual({ ...before, cash: before.cash + before.deficit, demand: before.demand + before.deficit, deficit: 0n })
		await expect(topUp(donor, child, MAX_UINT256)).rejects.toThrow('No settlement deficit')

		// Fees restart from the payment without charging the 30 paused days.
		await fixture.base.mockWindow.advanceTime(30n * DAY)
		await checkpoint(pool)
		const charged = repaired.cash - (await accounting(child)).cash
		const yearly = minted / 10n
		expect(charged).toBeGreaterThan((yearly * 29n) / 365n)
		expect(charged).toBeLessThan((yearly * 31n) / 365n)
		await buy(child, fixture.secondQuestionId)
	})

	test('#2108 a top-up is refused while the repair auction can sell, and never applies to an origin universe', async () => {
		const context = await startDissentedChild()
		const donor = await fundedDonor()
		await expect(topUp(donor, context.child, MAX_UINT256)).rejects.toThrow('Unknown settlement universe')
		await context.report(unit)
		await context.open()
		await context.bid(context.owner, 1n, 2n * unit)
		await expect(topUp(donor, context.child, MAX_UINT256)).rejects.toThrow('Unknown settlement universe')
		await context.closingQuote(unit)
		await expect(topUp(donor, context.child, MAX_UINT256)).rejects.toThrow('Unknown settlement universe')
		await context.finalize()
		expect((await accounting(context.child)).deficit).toBe(0n)
		await expect(topUp(donor, context.child, MAX_UINT256)).rejects.toThrow('No settlement deficit')
		await expect(topUp(donor, fixture.base.genesisUniverse, MAX_UINT256)).rejects.toThrow('Settlement universe forked')
	})

	test('#2108 a funded origin universe has no deficit to pay', async () => {
		await fixture.prepare()
		await fixture.mint(unit, fixture.secondQuestionId)
		await expect(topUp(await fundedDonor(), fixture.base.genesisUniverse, MAX_UINT256)).rejects.toThrow('No settlement deficit')
	})

	test('#2108 a top-up covers what a partly sold auction leaves short', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture, minted, fixture.secondQuestionId)
		await context.report()
		await context.open()
		const auction = { abi: auctionArtifact.abi, address: context.auction }
		expect(await context.owner.readContract({ ...auction, functionName: 'targetLots' })).toBeGreaterThan(2n)
		const shortfall = await context.owner.readContract({ ...auction, functionName: 'shortfallRawCollateral' })
		await context.bid(context.owner, 2n)
		await context.closingQuote()
		await context.finalize()
		const before = await accounting(context.child)
		expect(before.deficit).toBeGreaterThan(unit)
		expect(before.deficit).toBeLessThan(shortfall)
		await topUp(await fundedDonor(), context.child, before.deficit)
		expect(await accounting(context.child)).toEqual({ ...before, cash: before.cash + before.deficit, demand: before.demand + before.deficit, deficit: 0n })
		await e2e.materialize(fixture.poolFor(fixture.secondQuestionId).questionLedger, context.child)
		await buy(context.child, fixture.secondQuestionId)
	})

	test('#2108 a top-up cures a deficit of a few raw units', async () => {
		const { child, trader, pool } = await startRunoff()
		for (const outcome of [0, 1, 2]) await e2e.migrateShares(trader, fixture.base.genesisUniverse, outcome, [1], fixture.secondQuestionId)
		const held = await e2e.shareBalance(trader.account.address, child, 0, fixture.secondQuestionId)
		await writeContractAndWait(trader, () => trader.writeContract({ abi: questionLedgerArtifact.abi, address: pool, functionName: 'redeemCompleteSet', args: [held - 500n, 0n, MAX_UINT256] }))
		const before = await accounting(child)
		expect(before.deficit).toBeGreaterThan(0n)
		expect(before.deficit).toBeLessThan(10n)
		await expect(buy(child, fixture.secondQuestionId)).rejects.toThrow('Settlement in runoff')
		await topUp(await fundedDonor(), child, before.deficit)
		expect((await accounting(child)).deficit).toBe(0n)
		await buy(child, fixture.secondQuestionId)
	})

	test('#2108 a deficit carried through a second fork is paid in the grandchild', async () => {
		const { child, before, owner, forks } = await startRunoff()
		const donor = await fundedDonor()
		await e2e.migrateWalletRep(owner, fixture.base.genesisUniverse, 1_000_000n * unit, [1])
		await e2e.forkOn(owner, child, await e2e.unrelatedQuestion('A later unrelated fork'))
		await expect(topUp(donor, child, MAX_UINT256)).rejects.toThrow('Settlement universe forked')
		await e2e.choose(owner, child, 1)
		const grandchild = await e2e.startAndActivateBranch(child, 1)
		expect(await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'repairAuctions', args: [grandchild] })).toBe(zeroAddress)
		const inherited = await accounting(grandchild)
		expect(inherited.deficit).toBe(before.deficit)
		// Purchases and top-ups both wait for the first accepted price of the universe.
		await expect(topUp(donor, grandchild, MAX_UINT256)).rejects.toThrow('Healthy commitment insufficient')
		await (await branchPriceControls(fixture, child, 1)).report()
		await topUp(donor, grandchild, inherited.deficit)
		const repaired = await accounting(grandchild)
		expect(repaired.deficit).toBe(0n)
		expect(repaired.demand).toBe(repaired.cash)
		expect((await accounting(child)).cash).toBeLessThan(before.cash + before.deficit)
		const middle = await e2e.materialize(fixture.poolFor(fixture.secondQuestionId).questionLedger, child)
		await e2e.materialize(middle.pool, grandchild)
		await buy(grandchild, fixture.secondQuestionId)
	})

	test('#2073 after an adverse price a top-up cannot consume the capacity that keeps providers out of takeovers', async () => {
		const { child, before, report, owner, capital, token } = await startRunoff()
		const donor = await fundedDonor()
		const ledger = { abi: capitalArtifact.abi, address: capital }
		// At this price 1,000 REP backs 100, which covers the present demand and the deficit, but only 80 one safety buffer further.
		await report(5n * unit)
		const [, , healthy] = await owner.readContract({ ...ledger, functionName: 'totals' })
		expect(healthy).toBeGreaterThan(before.demand + before.deficit)
		expect(await owner.readContract({ ...ledger, functionName: 'remainingActiveCapacity' })).toBe(0n)
		await expect(topUp(donor, child, MAX_UINT256)).rejects.toThrow('Healthy commitment insufficient')
		expect(await accounting(child)).toEqual(before)

		// Close to the highest price at which the rule permits the payment, backing still covers all demand, so no keeper can take a pledge.
		await report((39n * unit) / 10n)
		await topUp(donor, child, before.deficit)
		const repaired = await accounting(child)
		expect(repaired.deficit).toBe(0n)
		const [, , backing] = await owner.readContract({ ...ledger, functionName: 'totals' })
		expect(backing).toBeGreaterThan((repaired.demand * 12n) / 10n)
		await fixture.base.mockWindow.advanceTime(3_601n)
		const keeper = e2e.account(4)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: token, functionName: 'transfer', args: [keeper.account.address, 50n * unit] }))
		await approveToken(keeper, token, capital)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'deposit', args: [50n * unit] }))
		const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [owner.account.address] })
		const epoch = await owner.readContract({ ...ledger, functionName: 'acceptedPriceEpoch' })
		const bounds = { maximumOwnerPrincipal: MAX_UINT256, maximumOwnerCommitment: MAX_UINT256, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch: await liquidationEpochOf(keeper, capital, positionId) }
		await expect(writeContractAndWait(keeper, () => keeper.writeContract({ ...ledger, functionName: 'takeOverWithBounds', args: [positionId, unit, 0n, MAX_UINT256, bounds] }))).rejects.toThrow('Backing already covers demand')
	})

	test('#2108 a claim that is already final keeps its payout, so the payment covers live claims only', async () => {
		const question = fixture.base.questionId
		const { child, before, trader } = await startRunoff({ mintOtherQuestion: 50n * unit })
		const [, reserved] = await e2e.collateralStateQuestionClaim(child, question)
		expect(reserved).toBeGreaterThan(0n)
		expect(reserved).toBeLessThan(50n * unit)
		expect(before.units).toBeLessThan(minted + unit)
		await topUp(await fundedDonor(), child, before.deficit)
		expect((await e2e.collateralStateQuestionClaim(child, question))[1]).toBe(reserved)
		const { pool } = await e2e.materialize(fixture.poolFor(question).questionLedger, child)
		await e2e.migrateShares(trader, fixture.base.genesisUniverse, 1, [1], question)
		expect((await e2e.redeemShares(trader, pool)).cash).toBe(reserved)
	})

	test('#2108 a claim that became final during runoff is reserved at its present rate before the payment', async () => {
		const owner = fixture.owner()
		const data = makeQuestion('A question that ends during the fork', fixture.base.questionData.endTime + 30n * DAY)
		const question = getQuestionId(data, fixture.base.outcomes)
		await createQuestion(owner, data, fixture.base.outcomes)
		await fixture.register(question)
		const { child, before, trader } = await startRunoff({ mintOtherQuestion: 50n * unit, otherQuestionId: question })
		const { pool } = await e2e.materialize(fixture.poolFor(question).questionLedger, child)
		await e2e.migrateWalletRep(owner, fixture.base.genesisUniverse, 1_000n * unit, [1])
		await e2e.deposit(owner, pool, 1, 100n * unit)
		const end = await owner.readContract({ ...e2e.game(await e2e.gameOf(pool)), functionName: 'getEscalationGameEndDate' })
		await fixture.base.mockWindow.setTime(end + DAY)
		const [, claimFrozen] = await e2e.collateralStateQuestion(child, question)
		expect(claimFrozen).toBe(0n)
		const [, finalCash] = await e2e.collateralStateQuestionClaim(child, question)
		await topUp(await fundedDonor(), child, before.deficit)
		const [, reserveId] = await e2e.collateralStateQuestion(child, question)
		expect(reserveId).not.toBe(0n)
		const [, reserved] = await e2e.collateralStateQuestionClaim(child, question)
		expect(reserved).toBe(finalCash)
		const repaired = await accounting(child)
		expect(repaired.deficit).toBe(0n)
		// The donor paid less than the earlier deficit, because the final claim's part of it stays unpaid.
		expect(repaired.cash + reserved).toBeLessThan(before.cash + before.deficit)
		await e2e.migrateShares(trader, fixture.base.genesisUniverse, 1, [1], question)
		expect((await e2e.redeemShares(trader, pool)).cash).toBe(reserved)
	})

	test('#2108 the claim ledger accepts a top-up only from its settlement', async () => {
		const { child, owner } = await startRunoff()
		const { address } = await e2e.claimLedger()
		const id = await e2e.collateralStateId(child)
		await expect(owner.writeContract({ abi: claimLedgerArtifact.abi, address, functionName: 'topUp', args: [id] })).rejects.toThrow('Only settlement')
	})
})
