import { describe, expect, test } from 'bun:test'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
} from '../types/contractArtifact'
import { statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E } from './auditE2EHarness'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'

describe('holding fee budget', () => {
	const fixture = useSecurityPoolFixture({ minimumOutcomeRate: (8n * unit) / 10n })
	test('materializing during runoff preserves provider income after a full repair', async () => {
		const e2e = createE2E(fixture)
		const owner = fixture.owner()
		const passive = fixture.other()
		const trader = e2e.account(2)
		const sponsor = e2e.account(3)
		const U0 = fixture.base.genesisUniverse
		const q = fixture.secondQuestionId
		for (const each of [trader, sponsor]) await wrapWeth(each, 1_000n * unit)
		await fixture.prepare()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [passive.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, passive)
		await fixture.authorize(200n * unit, passive)
		await fixture.mint(100n * unit, q, { sender: trader })
		// The passive owner takes its collateral to another branch, so this child opens in runoff.
		await fixture.forkAndStartContestedYesBranch()
		const child = await e2e.activateBranch(U0, 1)
		const settlement = { abi: settlementArtifact.abi, address: await e2e.settlement() }
		const materialize = () => e2e.materialize(fixture.poolFor(q).questionLedger, child, trader)
		const topUp = async () => {
			await approveToken(sponsor, await e2e.collateral(), settlement.address)
			await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...settlement, functionName: 'topUp', args: [child, MAX_UINT256], gas: BRANCH_GAS }))
		}
		const ledger = await e2e.claimLedger()
		const isCashFunded = async () => owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [await e2e.collateralStateId(child)] })
		await materialize()
		expect(await isCashFunded()).toBe(false)
		await topUp()
		expect(await isCashFunded()).toBe(true)
		const now = await fixture.base.mockWindow.getTime()
		const capital = { abi: capitalArtifact.abi, address: await e2e.capital(child) }
		await fixture.base.mockWindow.setTime(now + 365n * DAY)
		const before = await e2e.cash(owner.account.address)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'claimEarnings', args: [owner.account.address], gas: BRANCH_GAS }))
		const income = (await e2e.cash(owner.account.address)) - before

		expect(income).toBeGreaterThan(9n * unit)
	})
	test('a purchase cannot extend an exhausted question without a holding fee', async () => {
		await fixture.prepare()
		const now = await fixture.base.mockWindow.getTime()
		const data = makeQuestion('Long dated question', now + 1200n * DAY)
		await createQuestion(fixture.owner(), data, fixture.base.outcomes)
		const q = getQuestionId(data, fixture.base.outcomes)
		await fixture.register(q)
		await fixture.mint(unit, q)
		await fixture.base.mockWindow.setTime(now + 800n * DAY)
		await fixture.refreshPrice()
		await expect(fixture.mint(100n * unit, q)).rejects.toThrow('Holding fee budget exhausted')
	})
})

describe('repair claim ordering', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	test('a claim mined before setCommitment turns an intended raise into a reduction that stays queued', async () => {
		const e2e = createE2E(fixture)
		const bidder = fixture.owner(),
			passive = e2e.account(1),
			holder = e2e.account(2),
			stranger = e2e.account(3)
		const U0 = fixture.base.genesisUniverse
		for (const client of [bidder, holder]) await wrapWeth(client, 1_000n * unit)
		await fixture.prepare()
		await writeContractAndWait(bidder, () => bidder.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [passive.account.address, 1_000n * unit] }))
		await fixture.deposit(1_000n * unit, passive)
		await fixture.authorize(200n * unit, passive)
		await fixture.mint(380n * unit, fixture.secondQuestionId, { sender: holder })
		// The bidder chooses Yes with a live position. The passive provider's share is auctioned.
		const { forks, forkTime } = await fixture.forkAndStartYesBranch()
		const context = await repairAuctionControls(fixture, { forks, parent: U0, outcome: 1, deadline: forkTime + 63n * DAY })
		await context.report(unit)
		await context.open()
		const read = (functionName: 'targetLots' | 'minimumCollateralAttoRepPerLot') => bidder.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName })
		const bid = await context.bid(bidder, await read('targetLots'), await read('minimumCollateralAttoRepPerLot'))
		await context.closingQuote(unit)
		await context.finalize()
		await context.report(unit)
		const ledger = { abi: capitalArtifact.abi, address: context.capital }
		const position = async () => (await readOwnerCollateral(bidder, context.capital, bidder.account.address))[1]
		const setCommitment = (value: bigint) => writeContractAndWait(bidder, () => bidder.writeContract({ ...ledger, functionName: 'setCommitment', args: [value], gas: BRANCH_GAS }))
		const claim = () => writeContractAndWait(stranger, () => stranger.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[bid.id]], gas: BRANCH_GAS }))

		const before = await position()
		await claim()
		expect(await position()).toBeGreaterThan(250n * unit)
		expect(before).toBe(200n * unit)
		const claimed = await position()
		// Demand leaves no spare capacity, so the reduction waits and the owner cannot replace it.
		await setCommitment(250n * unit)
		expect(await position()).toBe(claimed)
		await expect(setCommitment(claimed)).rejects.toThrow('pending')
	})
})
