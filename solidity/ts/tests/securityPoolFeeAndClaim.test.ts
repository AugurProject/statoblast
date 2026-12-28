import { describe, expect, test } from 'bun:test'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact } from '../types/contractArtifact'
import { statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { BRANCH_GAS, createE2E } from './auditE2EHarness'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'

describe('holding fee budget', () => {
	const fixture = useSecurityPoolFixture({ minimumOutcomeRate: (8n * unit) / 10n })
	test('materializing during runoff preserves provider income once a later fork repairs the claims', async () => {
		const e2e = createE2E(fixture)
		const owner = fixture.owner()
		const passive = fixture.other()
		const trader = e2e.account(2)
		const idle = e2e.account(4)
		const forker = e2e.account(6)
		const U0 = fixture.base.genesisUniverse
		const q = fixture.secondQuestionId
		await wrapWeth(trader, 1_000n * unit)
		await fixture.prepare()
		for (const provider of [passive, idle]) {
			await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [provider.account.address, 1_000n * unit] }))
			await fixture.deposit(1_000n * unit, provider)
			await fixture.authorize(200n * unit, provider)
		}
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(U0), functionName: 'transfer', args: [forker.account.address, 1_000_000n * unit] }))
		await fixture.mint(100n * unit, q, { sender: trader })
		// The passive owner takes its collateral to another branch, so this child opens in runoff.
		await fixture.forkAndStartContestedYesBranch(async () => {
			await e2e.choose(idle, U0, 1)
		})
		const child = await e2e.activateBranch(U0, 1)
		const ledger = await e2e.claimLedger()
		const isCashFunded = async (universe: bigint) => owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [await e2e.collateralStateId(universe)] })
		await e2e.materialize(fixture.poolFor(q).questionLedger, child, trader)
		expect(await isCashFunded(child)).toBe(false)

		// The idle provider makes no choice in the next fork, so its REP is sold there for the whole shortfall.
		await e2e.migrateWalletRep(forker, U0, 700_000n * unit, [1])
		await writeContractAndWait(forker, () => forker.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(child), functionName: 'transfer', args: [owner.account.address, 200n * unit] }))
		const forkTime = await e2e.forkOn(forker, child, await e2e.unrelatedQuestion('holding fee budget: second fork'))
		await e2e.choose(owner, child, 1)
		await e2e.startBranch(child, 1)
		const context = await repairAuctionControls(fixture, { forks: await owner.readContract({ ...e2e.securityPool(), functionName: 'forkController' }), parent: child, outcome: 1, deadline: forkTime + 63n * DAY })
		await context.report(unit)
		await context.open()
		const read = (functionName: 'targetLots' | 'minimumCollateralAttoRepPerLot') => owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName })
		await context.bid(passive, await read('targetLots'), await read('minimumCollateralAttoRepPerLot'))
		await context.closingQuote(unit)
		await context.finalize()
		expect(await isCashFunded(context.child)).toBe(true)

		const capital = { abi: capitalArtifact.abi, address: context.capital }
		await fixture.base.mockWindow.setTime((await fixture.base.mockWindow.getTime()) + 365n * DAY)
		const before = await e2e.cash(owner.account.address)
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'claimEarnings', args: [owner.account.address], gas: BRANCH_GAS }))
		// The owner holds 200 of about 267 commitment, and the claims pay 10 per year.
		expect((await e2e.cash(owner.account.address)) - before).toBeGreaterThan(6n * unit)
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
		const claimAs = (client: WriteClient) => writeContractAndWait(client, () => client.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[bid.id]], gas: BRANCH_GAS }))

		const before = await position()
		// Nobody else can add healthy lots to the bidder's commitment; its own earlier claim still can.
		await expect(claimAs(stranger)).rejects.toThrow('Only the bidder can claim lots outside liquidation')
		expect(await position()).toBe(before)
		await claimAs(bidder)
		expect(await position()).toBeGreaterThan(250n * unit)
		expect(before).toBe(200n * unit)
		const claimed = await position()
		// Demand leaves no spare capacity, so the reduction waits and the owner cannot replace it.
		await setCommitment(250n * unit)
		expect(await position()).toBe(claimed)
		await expect(setCommitment(claimed)).rejects.toThrow('pending')
	})
})
