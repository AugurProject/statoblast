import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	ReputationToken_ReputationToken as tokenArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../../types/contractArtifact'
import { leftoverRepOf } from '../../testSupport/leftoverRep'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { BRANCH_GAS, createE2E, NO, YES } from '../forkLifecycleHarness'
import { branchPriceReports } from '../statoblast/securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

const near = (actual: bigint, expected: bigint, tolerance: bigint) => expect(actual > expected ? actual - expected : expected - actual).toBeLessThanOrEqual(tolerance)

// One pool through three forks in a row: a tiny shortfall with late REP, a real shortfall whose auction fails and whose branch
// forks before it activates, and a fork without a shortfall. After each fork every unit of REP and collateral is accounted for.
describe('REP to sell, commitment shares, automatic backing and separate claims together', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n }, 20_000n)
	const e2e = createE2E(fixture)

	test('three forks in a row conserve REP and collateral', async () => {
		const genesis = fixture.base.genesisUniverse
		const owner = fixture.owner()
		const [large, late, stays, tiny, small, thirdForker, forker] = [e2e.account(0), e2e.account(1), e2e.account(2), e2e.account(3), e2e.account(4), e2e.account(5), e2e.account(6)]
		const coordinator = await e2e.coordinator()
		const ledgerOf = async (universe: bigint) => ({ abi: ledgerArtifact.abi, address: await e2e.capital(universe) })
		const positionOf = async (universe: bigint, holder: WriteClient) => {
			const ledger = await ledgerOf(universe)
			const { positionId } = await owner.readContract({ ...ledger, functionName: 'ownerAccount', args: [holder.account.address] })
			return owner.readContract({ abi: indexArtifact.abi, address: await owner.readContract({ ...ledger, functionName: 'commitmentIndex' }), functionName: 'accountOf', args: [positionId] })
		}
		const auctionOf = (child: bigint) => owner.readContract({ ...coordinator, functionName: 'repairAuctions', args: [child] })
		/** Source collateral that a branch carries. */
		const cashOf = async (child: bigint) => (await owner.readContract({ ...coordinator, functionName: 'getBranchStatus', args: [child] })).collateralFromParent
		/** The ledger owns every unit of REP it holds except less than one step (two units at 2x) of each sharing so far. */
		const checkConservation = async (child: bigint, expectedRep: bigint, supply: bigint, cash: bigint) => {
			const ledger = await ledgerOf(child)
			expect(await e2e.supply(child)).toBe(supply)
			expect(await e2e.rep(child, coordinator.address)).toBe(0n)
			expect(await e2e.rep(child, ledger.address)).toBe(expectedRep)
			const owned = (await owner.readContract({ ...ledger, functionName: 'totals' }))[0]
			expect(expectedRep - owned >= 0n && expectedRep - owned < 2n).toBe(true)
			expect((await e2e.collateralStateTotals(child))[0]).toBe(cash)
			return owned
		}

		await fixture.refreshPrice(fixture.base.questionId, unit, fixture.securityPool, 400n * unit)
		const providers = [
			{ client: large, pledged: 1_100n * unit, commitment: 500n * unit },
			{ client: late, pledged: 440n * unit, commitment: 200n * unit },
			{ client: stays, pledged: 660n * unit, commitment: 299n * unit },
			{ client: tiny, pledged: 3n * unit, commitment: unit },
		] as const
		for (const { client, pledged, commitment } of providers) {
			if (client !== large) await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(genesis), functionName: 'transfer', args: [client.account.address, pledged + 5_000n * unit] }))
			await fixture.deposit(pledged, client)
			await fixture.authorize(commitment, client)
		}
		await fixture.mint(799n * unit, fixture.secondQuestionId, { sender: fixture.other() })
		// REP added just before the fork gives its owner no larger share.
		await fixture.deposit(5_000n * unit, late)

		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await e2e.forkOn(forker, genesis, fixture.base.questionId)
		await e2e.choose(large, genesis, YES)
		await e2e.choose(late, genesis, YES)
		await e2e.choose(tiny, genesis, NO)
		const first = await e2e.startBranch(genesis, YES)
		const firstAuction = { abi: auctionArtifact.abi, address: await auctionOf(first) }
		const forSale = await owner.readContract({ ...firstAuction, functionName: 'inventoryAttoRep' })
		const lot = await owner.readContract({ ...firstAuction, functionName: 'lotRawCollateral' })
		const shortfall = await owner.readContract({ ...firstAuction, functionName: 'shortfallRawCollateral' })
		// The false choice took collateral for only 3 REP, so less than one lot of collateral is missing. Those who did not choose
		// Yes backed 300 of commitment with 663 REP, so the REP of two lots is for sale.
		expect(shortfall).toBeLessThan(unit)
		expect(forSale).toBe((2n * 663n * unit) / 300n)
		const supply = await e2e.supply(first)
		await wrapWeth(late, 10n * unit)
		await approveToken(late, await e2e.collateral(), firstAuction.address)
		await writeContractAndWait(late, () => late.writeContract({ ...firstAuction, functionName: 'submitBid', args: [1n, unit, MAX_UINT256, MAX_UINT256] }))
		await e2e.activateBranch(genesis, YES)
		const repOfFirst = 1_100n * unit + 5_440n * unit + 663n * unit
		await checkConservation(first, repOfFirst, supply, 799n * unit)
		const leftover = 662n * unit
		const firstLedger = await ledgerOf(first)
		near(await leftoverRepOf(owner, firstLedger.address, late.account.address), (leftover * 200n) / 700n, 4n)
		near(await leftoverRepOf(owner, firstLedger.address, large.account.address), (leftover * 500n) / 700n, 4n)

		// The first report leaves the thin lot short. Before and after a fork a stranger's claim keeps it apart from the backed position.
		await e2e.migrateWalletRep(owner, genesis, 5_000n * unit, [YES])
		for (const client of [forker, thirdForker]) await e2e.migrateWalletRep(client, genesis, 700_000n * unit, [YES])
		await (await branchPriceReports(fixture, genesis, YES)).report(unit, 90n * unit)
		const claim = (client: WriteClient) => writeContractAndWait(client, () => client.writeContract({ ...firstLedger, functionName: 'claimRepairAuctionBids', args: [[1n]], gas: BRANCH_GAS }))
		const isolated = () => owner.readContract({ ...firstLedger, functionName: 'isolatedBidPosition', args: [1n] })
		// The remaining owner of the branch commits to the second fork's false branch, and one more owner joins to share later.
		await e2e.migrateWalletRep(owner, genesis, 400n * unit, [YES])
		await writeContractAndWait(owner, () => owner.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(first), functionName: 'transfer', args: [small.account.address, 330n * unit] }))
		await approveToken(small, getRepTokenAddress(first), firstLedger.address)
		await writeContractAndWait(small, () => small.writeContract({ ...firstLedger, functionName: 'deposit', args: [330n * unit] }))
		await writeContractAndWait(small, () => small.writeContract({ ...firstLedger, functionName: 'setCommitment', args: [100n * unit], gas: BRANCH_GAS }))
		const secondFork = await e2e.unrelatedQuestion('Second fork')
		await e2e.forkOn(forker, first, secondFork)
		const beforeClaims = await positionOf(first, late)
		await claim(forker)
		expect(await isolated()).not.toBe(0n)
		expect(await positionOf(first, late)).toEqual(beforeClaims)
		await claim(late)
		expect(await isolated()).toBe(0n)
		expect(await positionOf(first, late)).toMatchObject({ rep: beforeClaims.rep + unit, commitment: beforeClaims.commitment + lot })

		// A real shortfall sells all the REP of the owner that left. Nobody bids, and the branch forks before it activates.
		await e2e.choose(large, first, YES)
		await e2e.choose(small, first, YES)
		await e2e.choose(late, first, NO)
		const second = await e2e.startBranch(first, YES)
		const departed = await positionOf(first, late)
		expect(await owner.readContract({ abi: auctionArtifact.abi, address: await auctionOf(second), functionName: 'inventoryAttoRep' })).toBeGreaterThanOrEqual(departed.rep)
		await e2e.migrateWalletRep(thirdForker, first, 700_000n * unit, [YES])
		await e2e.forkOn(thirdForker, second, await e2e.unrelatedQuestion('Third fork'))
		const secondSupply = await e2e.supply(second)
		const parentCash = await cashOf(second)
		expect(parentCash).toBeLessThan(799n * unit)
		await e2e.activateBranch(first, YES)
		const repOfSecond = (await owner.readContract({ ...coordinator, functionName: 'forks', args: [first] }))[0]
		const ownedSecond = await checkConservation(second, repOfSecond, secondSupply, parentCash)
		const secondLedger = await ledgerOf(second)
		const [largeGain, smallGain] = [await leftoverRepOf(owner, secondLedger.address, large.account.address), await leftoverRepOf(owner, secondLedger.address, small.account.address)]
		near(smallGain, departed.rep / 6n, 6n)
		near(largeGain, (departed.rep * 5n) / 6n, 6n)

		// The third fork exports those shares although nobody touched them. The owner who stays away loses its own.
		await e2e.choose(small, second, YES)
		const third = await e2e.startAndActivateBranch(second, YES)
		const repOfThird = (await owner.readContract({ ...coordinator, functionName: 'forks', args: [second] }))[0]
		expect(repOfThird).toBe(ownedSecond)
		expect((await positionOf(third, small)).commitment).toBe(100n * unit)
		await checkConservation(third, repOfThird, await e2e.supply(third), await cashOf(third))
		near((await positionOf(third, small)).rep, repOfThird, 2n)
		expect(await leftoverRepOf(owner, (await ledgerOf(third)).address, large.account.address)).toBe(0n)
		expect(await auctionOf(third)).not.toBe(zeroAddress)
	})
})
