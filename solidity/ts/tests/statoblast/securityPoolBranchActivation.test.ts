import { describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { readOwnerCollateral, writeForkChoice } from '../../testSupport/capitalLens'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { getPendingReportId, getRequestPriceCostAttoEth, openOracleSettle, requestPriceWithValue } from '../../testSupport/simulator/utils/contracts/statoblast'
import { manipulatePriceOracle } from '../../testSupport/simulator/utils/contracts/statoblastTestUtils'
import { addRepToMigrationBalance, forkUniverse, getRepTokenAddress, getZoltarAddress, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { createE2E } from '../auditE2EHarness'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const adversePrice = 4n * unit

describe('Statoblast: imported owners can answer prices around branch activation', () => {
	const fixture = useSecurityPoolFixture()

	/** Two owners with 200 commitment each back 400 of demand, so no spare commitment can cure either for free. The target pledges 1,000 REP, which backs 125 at `adversePrice`. */
	const startYesBranch = async () => {
		const { base } = fixture
		const [keeper, target] = [fixture.owner(), fixture.other()]
		const source = base.genesisUniverse
		await fixture.prepare()
		await fixture.deposit(1_000n * unit, target)
		await fixture.authorize(200n * unit, target)
		await fixture.mint(400n * unit)
		await fixture.deposit(3_000n * unit)
		const question = { ...base.questionData, title: 'Unrelated fork question', endTime: (await base.mockWindow.getTime()) - 1n }
		await createQuestion(keeper, question, base.outcomes)
		await approveToken(keeper, getRepTokenAddress(source), getZoltarAddress())
		await forkUniverse(keeper, source, getQuestionId(question, base.outcomes))
		const pool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const coordinator = { abi: coordinatorArtifact.abi, address: await keeper.readContract({ ...pool, functionName: 'forkController' }) }
		const child = getChildUniverseId(source, 1)
		for (const client of [keeper, target]) {
			await approveToken(client, getRepTokenAddress(source), getZoltarAddress())
			await addRepToMigrationBalance(client, source, 2_000n * unit)
			await splitMigrationRep(client, source, 2_000n * unit, [1n])
			await writeContractAndWait(client, () => writeForkChoice(client, coordinator.address, source, 1n))
		}
		const capital = { abi: capitalArtifact.abi, address: await keeper.readContract({ ...pool, functionName: 'underwriterLedger', args: [child] }) }
		for (const client of [keeper, target]) await approveToken(client, getRepTokenAddress(child), capital.address)
		const deadline = await keeper.readContract({ ...coordinator, functionName: 'getForkRecapitalizationDeadline', args: [source] })
		await base.mockWindow.setTime((await keeper.readContract({ ...coordinator, functionName: 'getForkChoiceDeadline', args: [source] })) + 1n)
		await writeContractAndWait(keeper, () => keeper.writeContract({ ...coordinator, functionName: 'startBranch', args: [source, 1n] }))
		await writeContractAndWait(keeper, () => keeper.writeContract({ abi: factoryArtifact.abi, address: getInfraContractAddresses().securityPoolFactory, functionName: 'ensurePriceFeed', args: [fixture.securityPool, child], gas: 2_000_000n }))
		const feed = await keeper.readContract({ ...pool, functionName: 'priceFeed', args: [child] })
		return {
			keeper,
			target,
			child,
			capital,
			feed,
			deadline,
			deposit: (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ ...capital, functionName: 'deposit', args: [amount] })),
			activate: () => writeContractAndWait(keeper, () => keeper.writeContract({ ...coordinator, functionName: 'activateBranch', args: [child] })),
			liquidationStarted: async (client: WriteClient) => {
				const { positionId } = await keeper.readContract({ ...capital, functionName: 'ownerAccount', args: [client.account.address] })
				return BigInt(await keeper.readContract({ ...capital, functionName: 'liquidationStarted', args: [positionId] }))
			},
			position: (client: WriteClient) => readOwnerCollateral(keeper, capital.address, client.account.address),
		}
	}

	const requestAdverseReport = async (keeper: WriteClient, feed: Address) => {
		await requestPriceWithValue(keeper, feed, await getRequestPriceCostAttoEth(keeper, feed), adversePrice, 100n * unit)
		return await getPendingReportId(keeper, feed)
	}

	test('#2094 a deposit during preparation cures the position before activation records the cached price', async () => {
		const branch = await startYesBranch()
		await fixture.base.mockWindow.setTime(branch.deadline - 600n)
		await manipulatePriceOracle(branch.keeper, fixture.base.mockWindow, branch.feed, adversePrice, 100n * unit)
		// Health targets still wait for activation, also when set together with a deposit.
		await expect(branch.target.writeContract({ ...branch.capital, functionName: 'depositAndSetHealthTarget', args: [1_000n * unit, 10_000n] })).rejects.toThrow('Capital universe inactive')
		await branch.deposit(branch.target, 1_000n * unit)
		const [principal, commitment] = await branch.position(branch.target)
		expect([principal, commitment]).toEqual([2_000n * unit, 200n * unit])
		await fixture.base.mockWindow.setTime(branch.deadline)
		await branch.activate()
		expect(await branch.liquidationStarted(branch.target)).toBe(0n)
		expect((await branch.position(branch.target))[0]).toBe(2_000n * unit)
		expect(await branch.keeper.readContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(branch.child), functionName: 'balanceOf', args: [branch.capital.address] })).toBe(6_000n * unit)
	})

	test('an owner that does not deposit still enters liquidation at activation, and an outsider cannot deposit early', async () => {
		const branch = await startYesBranch()
		const outsider = createE2E(fixture).account(2)
		await writeContractAndWait(branch.keeper, () => branch.keeper.writeContract({ abi: tokenArtifact.abi, address: getRepTokenAddress(branch.child), functionName: 'transfer', args: [outsider.account.address, unit] }))
		await approveToken(outsider, getRepTokenAddress(branch.child), branch.capital.address)
		await expect(outsider.writeContract({ ...branch.capital, functionName: 'deposit', args: [unit] })).rejects.toThrow('Choose this branch before depositing')
		await fixture.base.mockWindow.setTime(branch.deadline - 600n)
		await manipulatePriceOracle(branch.keeper, fixture.base.mockWindow, branch.feed, adversePrice, 100n * unit)
		await fixture.base.mockWindow.setTime(branch.deadline)
		await branch.activate()
		expect(await branch.liquidationStarted(branch.target)).toBe((await branch.keeper.getBlock()).timestamp)
	})

	for (const settleFirst of [true, false])
		test(`#2095 a report requested during preparation is rejected when settled ${settleFirst ? 'before' : 'after'} activation`, async () => {
			const branch = await startYesBranch()
			await fixture.base.mockWindow.setTime(branch.deadline - 30n)
			const reportId = await requestAdverseReport(branch.keeper, branch.feed)
			await fixture.base.mockWindow.setTime(branch.deadline + 460n)
			if (settleFirst) await openOracleSettle(branch.keeper, reportId)
			await branch.activate()
			if (!settleFirst) await openOracleSettle(branch.keeper, reportId)
			const feed = { abi: feedArtifact.abi, address: branch.feed }
			expect(await branch.keeper.readContract({ ...feed, functionName: 'reportOutcome', args: [reportId] })).toBe(2n)
			expect(await branch.keeper.readContract({ ...feed, functionName: 'lastPrice' })).toBe(0n)
			expect(await branch.keeper.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(0n)
			expect(await branch.liquidationStarted(branch.target)).toBe(0n)
			// The next report is requested in the open branch, so its price counts and the owner can see it coming.
			const nextId = await requestAdverseReport(branch.keeper, branch.feed)
			await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(branch.keeper, nextId)
			expect(await branch.keeper.readContract({ ...feed, functionName: 'reportOutcome', args: [nextId] })).toBe(1n)
			expect(await branch.liquidationStarted(branch.target)).not.toBe(0n)
		})
})

describe('Statoblast: preparation deposits cannot invalidate a branch price report', () => {
	const fixture = useSecurityPoolFixture()

	test('a deposit after the closing report is funded leaves the report accepted and the repair auction filled', async () => {
		const branch = await prepareSecurityPoolCollateralRepairAuction(fixture)
		const { owner, other, child, deadline } = branch
		const feed = { abi: feedArtifact.abi, address: branch.feed }
		await branch.report()
		await branch.open()
		const lots = await owner.readContract({ abi: auctionArtifact.abi, address: branch.auction, functionName: 'targetLots' })
		const bid = await branch.bid(other, lots)
		await branch.mock.setTime(deadline - 1_000n)
		// The REP side sets the minimum, so the report funds exactly the required REP.
		const repMinimum = await owner.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })
		const funding = await owner.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [unit] })
		expect(funding).toBe(repMinimum)
		await requestPriceWithValue(owner, branch.feed, await getRequestPriceCostAttoEth(owner, branch.feed), unit, funding)
		const reportId = await getPendingReportId(owner, branch.feed)
		await approveToken(owner, getRepTokenAddress(child), branch.capital)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: capitalArtifact.abi, address: branch.capital, functionName: 'deposit', args: [unit] }))
		expect(await owner.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })).toBe(repMinimum)
		await branch.mock.advanceTime(481n)
		await openOracleSettle(owner, reportId)
		expect(await owner.readContract({ ...feed, functionName: 'reportOutcome', args: [reportId] })).toBe(1n)
		await branch.finalize()
		expect(await owner.readContract({ abi: auctionArtifact.abi, address: branch.auction, functionName: 'previewBid', args: [bid.id] })).toMatchObject({ filledLots: lots })
		// Once open, the branch counts the deposit and the sold lots as pledged REP.
		const [pledged] = await owner.readContract({ abi: capitalArtifact.abi, address: branch.capital, functionName: 'totals' })
		expect(await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'oracleRepExposure', args: [child] })).toBe(pledged)
	})
})
