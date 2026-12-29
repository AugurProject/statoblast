import { describe, expect, test } from 'bun:test'
import { ReputationToken_ReputationToken as tokenArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact } from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { readOwnerCollateral } from '../testSupport/capitalLens'
import { BRANCH_GAS, createE2E, NO, YES } from './auditE2EHarness'
import { repairAuctionControls } from './statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

// The auction checks no price, so a winner may receive less REP than its lots need at the next price. The first report is
// possible only after activation, which leaves a winner time to claim and add REP before any liquidation can start.
describe('audit: a repair auction winner can add REP before the first price report', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)
	test.each([
		{ topUp: true, liquidated: false },
		{ topUp: false, liquidated: true },
	])('after REP lost 30 percent, a winner that adds REP ($topUp) is under liquidation: $liquidated', async ({ topUp, liquidated }) => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		const [other, buyer, forker] = [e2e.account(2), e2e.account(4), e2e.account(6)]
		await wrapWeth(buyer, 5_000n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		for (const [provider, commitment] of [
			[owner, 700n],
			[other, 300n],
		] as const) {
			const pledge = await owner.readContract({ abi: ledgerArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [commitment * unit, 10_000n] })
			if (provider !== owner) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [provider.account.address, pledge] }))
			await fixture.deposit(pledge, provider)
			await fixture.authorize(commitment * unit, provider)
		}
		await fixture.mint(799n * unit, fixture.secondQuestionId)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [buyer.account.address, 2_000n * unit] }))
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const forkTime = await e2e.forkOn(forker, genesis, fixture.base.questionId)
		await e2e.choose(owner, genesis, YES)
		await e2e.choose(other, genesis, NO)
		await e2e.startBranch(genesis, YES)
		await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
		await e2e.migrateWalletRep(buyer, genesis, 1_000n * unit, [YES])
		const controls = await repairAuctionControls(fixture, { forks: (await e2e.coordinator()).address, parent: genesis, outcome: YES, deadline: forkTime + 63n * DAY })
		const auction = { abi: auctionArtifact.abi, address: controls.auction }
		const [lots, least] = await Promise.all([owner.readContract({ ...auction, functionName: 'targetLots' }), owner.readContract({ ...auction, functionName: 'minimumBidAttoRepPerLot' })])
		const bid = await controls.bid(buyer, lots, least)
		await expect(controls.report(unit, 400n * unit)).rejects.toThrow('Security pool reporting window closed')
		await controls.finalize()
		const ledger = { abi: ledgerArtifact.abi, address: controls.capital }
		await writeContractAndWait(buyer, () => buyer.writeContract({ ...ledger, functionName: 'claimRepairAuctionBids', args: [[bid.id]], gas: BRANCH_GAS }))
		const collateral = async () => (await readOwnerCollateral(owner, controls.capital, buyer.account.address)).slice(0, 2)
		expect(await collateral()).toEqual([lots * least, lots * (await owner.readContract({ ...auction, functionName: 'lotRawCollateral' }))])
		if (topUp) {
			await approveToken(buyer, controls.token, controls.capital)
			// Needs no price: adding REP to a position never does.
			expect(await owner.readContract({ ...ledger, functionName: 'isPriceValid' })).toBe(false)
			await writeContractAndWait(buyer, () => buyer.writeContract({ ...ledger, functionName: 'deposit', args: [500n * unit], gas: BRANCH_GAS }))
			expect((await collateral())[0]).toBe(lots * least + 500n * unit)
		}
		await controls.report((unit * 10n) / 7n, 400n * unit)
		const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [buyer.account.address] })
		expect(BigInt(await owner.readContract({ ...ledger, functionName: 'liquidationStarted', args: [positionId] })) !== 0n).toBe(liquidated)
	})
})
