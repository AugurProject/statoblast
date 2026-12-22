import { describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory as factoryArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { readOwnerCollateral, writeForkChoice } from '../../testSupport/capitalLens'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { getPendingReportId, getRequestPriceCostAttoEth, openOracleSettle, requestPriceWithValue } from '../../testSupport/simulator/utils/contracts/statoblast'
import { manipulatePriceOracle } from '../../testSupport/simulator/utils/contracts/statoblastTestUtils'
import { addRepToMigrationBalance, forkUniverse, getRepTokenAddress, getZoltarAddress, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { createE2E } from '../auditE2EHarness'
import { repairAuctionControls } from './securityPoolCollateralRepairAuctionFixture'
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

describe('Statoblast: a branch accepts a small remaining shortfall at activation', () => {
	const fixture = useSecurityPoolFixture()
	const e2e = createE2E(fixture)

	/** The owner commits `ownerCommitment` and chooses Yes. A dissenter with the pool minimum and the least REP it admits chooses No. The single lot cannot open after a 0.1% price rise. */
	const activateDissentedYesChild = async (ownerCommitment: bigint) => {
		const [owner, dissenter] = [fixture.owner(), fixture.other()]
		const source = fixture.base.genesisUniverse
		await fixture.prepare(1_000n * unit, ownerCommitment)
		const least = await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'requiredRep', args: [unit, 10_000n] })
		await fixture.deposit(least, dissenter)
		await fixture.authorize(unit, dissenter)
		await fixture.mint(ownerCommitment / 2n, fixture.secondQuestionId)
		const { forks, forkTime } = await fixture.forkAndStartContestedYesBranch()
		const branch = await repairAuctionControls(fixture, { forks, parent: source, outcome: 1, deadline: forkTime + 63n * DAY })
		await branch.report((unit * 1_001n) / 1_000n)
		await expect(branch.open()).rejects.toThrow('Collateral repair auction inventory cannot back one lot')
		await branch.finalize()
		await e2e.materialize(await e2e.poolOf(fixture.secondQuestionId, source), branch.child)
		const ledger = await e2e.claimLedger()
		const collateral = async (universe: bigint) => {
			const id = await e2e.collateralStateId(universe)
			const [cash, , , , , feesEnabled] = await owner.readContract({ ...ledger, functionName: 'totals', args: [id] })
			return { cash, feesEnabled, required: await owner.readContract({ ...ledger, functionName: 'requiredCash', args: [id] }), funded: await owner.readContract({ ...ledger, functionName: 'isCashFunded', args: [id] }) }
		}
		const mint = async () => {
			const services = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
			const weth = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
			await approveToken(owner, weth, services)
			return writeContractAndWait(owner, () => owner.writeContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'createCompleteSet', args: [branch.child, fixture.secondQuestionId, unit, owner.account.address, 0n, unit] }))
		}
		return { ...branch, source, collateral, mint }
	}

	test('#2108 a minimum-size dissenter whose lot cannot sell leaves the branch open', async () => {
		const branch = await activateDissentedYesChild(200n * unit)
		const parent = await branch.collateral(branch.source)
		const child = await branch.collateral(branch.child)
		// The claims absorb the dissenter's 1/201 share and the branch funds exactly the cash it holds.
		expect(child.cash).toBeLessThan(parent.cash)
		expect(child.cash).toBeGreaterThan((parent.cash * 995n) / 1_000n)
		expect(child).toMatchObject({ funded: true, feesEnabled: true, required: child.cash })
		await branch.mint()
		const funded = (await branch.collateral(branch.child)).cash
		expect(funded).toBeGreaterThan(child.cash)
		// Providers earn holding fees again.
		await branch.mock.advanceTime(30n * DAY)
		await writeContractAndWait(branch.owner, () => branch.owner.writeContract({ abi: capitalArtifact.abi, address: branch.capital, functionName: 'checkpoint', args: [] }))
		expect((await branch.collateral(branch.child)).cash).toBeLessThan(funded)
	})

	test('a shortfall above the accepted share keeps the branch in runoff at its original target', async () => {
		// One of 41 commitment dissents: 2.4%.
		const branch = await activateDissentedYesChild(40n * unit)
		const child = await branch.collateral(branch.child)
		expect(child.funded).toBe(false)
		expect(child.required).toBeGreaterThan(child.cash)
		await expect(branch.mint()).rejects.toThrow('Settlement in runoff')
	})
})
