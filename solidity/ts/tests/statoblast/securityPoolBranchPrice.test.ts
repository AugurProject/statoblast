import { writeForkChoice } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolPriceRequest, loadSecurityPoolPriceSnapshot, quoteSecurityPoolPriceFunding } from '@zoltar/statoblast-shared/statoblast/securityPool'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { getPriceFeedAddress } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { openOracleSettle, withdrawSettledReportFunding, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { addRepToMigrationBalance, forkUniverse, getRepTokenAddress, getUniverseData, getZoltarAddress, getZoltarForkThreshold, splitMigrationRep } from '../../testSupport/simulator/utils/contracts/zoltar'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { forkCoordinatorOf } from '../../testSupport/securityPoolModules'

describe('Statoblast: first price of a child security pool', () => {
	const fixture = useSecurityPoolFixture()
	// A universe's claim ledger records whether its holding fees accrue; a branch has no collateral state before it activates.
	const feesEnabled = async (universeId: bigint) => {
		const client = fixture.owner()
		const settlement = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const collateralStateId = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [universeId] })
		if (collateralStateId === 0n) return false
		const claimLedger = await client.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		return (await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })).feesEnabled
	}
	const prepare = async (question = fixture.base.questionId, useSdk = false) => {
		const owner = fixture.owner()
		await fixture.prepare()
		await fixture.mint(10n * unit, question)
		const source = fixture.base.genesisUniverse
		const forks = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'forkController' })
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await approveToken(owner, getRepTokenAddress(source), getZoltarAddress())
		await forkUniverse(owner, source, fixture.base.questionId)
		const forkTime = (await getUniverseData(owner, source)).forkTime
		await writeContractAndWait(owner, () => writeForkChoice(owner, forks, source, 1n))
		const child = getChildUniverseId(source, 1)
		if (useSdk) {
			const missing = await loadSecurityPoolPriceSnapshot({ client: owner, securityPool: fixture.securityPool, owner: owner.account.address, universeId: child })
			expect(missing.observation).toBeUndefined()
		}
		// The feed is created when the branch activates, at an address known in advance.
		const feed = getPriceFeedAddress(fixture.securityPool, child)
		expect(await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [child] })).toBe(zeroAddress)
		const originFeed = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [source] })
		const capital = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'underwriterLedger', args: [child] })
		await addRepToMigrationBalance(owner, source, 100n * unit)
		await splitMigrationRep(owner, source, 100n * unit, [1])
		const token = getRepTokenAddress(child)
		const weth = await owner.readContract({ abi: feedArtifact.abi, address: originFeed, functionName: 'weth' })
		await wrapWeth(owner, 100n * unit)
		await approveToken(owner, weth, feed)
		await approveToken(owner, token, feed)
		const bounty = await owner.readContract({ abi: feedArtifact.abi, address: originFeed, functionName: 'getRequestPriceCostAttoEth' })
		const request = async (price = unit) => {
			await writeContractAndWait(owner, () => owner.writeContract({ abi: feedArtifact.abi, address: feed, functionName: 'requestSecurityPoolPrice', args: [price, 10n * unit, bounty, MAX_UINT256], value: bounty }))
			return owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		}
		const start = async () => {
			await fixture.base.mockWindow.setTime(forkTime + 56n * DAY)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'startBranch', args: [source, 1n] }))
		}
		const activate = async (at = forkTime + 63n * DAY) => {
			await fixture.base.mockWindow.setTime(at)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [child] }))
		}
		const balance = (address: Address) => owner.readContract({ abi: tokenArtifact.abi, address, functionName: 'balanceOf', args: [owner.account.address] })
		return { owner, source, child, forks, feed, capital, token, weth, bounty, request, start, activate, balance, deadline: forkTime + 63n * DAY }
	}

	test('the SDK finds a production child feed once the branch activates and authenticates it through settlement', async () => {
		const context = await prepare(fixture.base.questionId, true)
		const load = () => loadSecurityPoolPriceSnapshot({ client: context.owner, securityPool: fixture.securityPool, owner: context.owner.account.address, universeId: context.child })
		const closed = await load()
		expect(closed).toMatchObject({ feed: zeroAddress, repToken: context.token, reportingOpen: false })
		expect(closed.observation).toBeUndefined()
		// Neither starting the branch nor its activation time creates or opens the feed. Only activation does.
		await context.start()
		expect((await load()).reportingOpen).toBe(false)
		await fixture.base.mockWindow.setTime(context.deadline)
		const due = await load()
		expect(due).toMatchObject({ feed: zeroAddress, reportingOpen: false })
		expect(due.observation).toBeUndefined()
		await context.activate()
		const open = await load()
		expect(open).toMatchObject({ feed: context.feed, reportingOpen: true })
		expect(open.observation?.collateralToken).toBe(context.weth)
		const funding = quoteSecurityPoolPriceFunding(open, unit, 10n * unit)
		expect(funding).toMatchObject({ amountRawCollateral: 10n * unit, rep: 10n * unit, wrap: 0n })
		expect(open.observation).toMatchObject({ bounty: context.bounty, nextBlockBounty: funding.bounty })
		expect(funding.bounty).toBeGreaterThan(context.bounty)
		await writeContractAndWait(context.owner, () => context.owner.sendTransaction(buildSecurityPoolPriceRequest(open, unit, 10n * unit)))
		const pending = await load()
		const reportId = pending.observation?.pendingReportId
		if (reportId === undefined || reportId === 0n) throw new Error('SDK report ID missing')
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(context.owner, reportId)
		expect((await load()).observation?.lastPrice).toBe(unit)
	})

	test('a sponsor can price an activated child without materializing any child question', async () => {
		const context = await prepare()
		await context.start()
		await context.activate()
		const wethBefore = await context.balance(context.weth)
		const repBefore = await context.balance(context.token)
		const report = await context.request()
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(context.owner, report)
		expect(await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'acceptedPrice' })).toBe(unit)
		await expect(context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'getQuestionLedger', args: [fixture.base.questionId, context.child] })).rejects.toThrow('Question pool unavailable')
		await withdrawSettledReportFunding(context.owner, report)
		expect(await context.balance(context.weth)).toBe(wethBefore)
		expect(await context.balance(context.token)).toBe(repBefore)
	})

	test('holding fees start when the branch actually activates and need no price', async () => {
		const context = await prepare(fixture.secondQuestionId)
		await context.start()
		const settlement = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		expect(await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })).toBe(0n)
		const before = (await context.owner.readContract({ abi: forkArtifact.abi, address: context.forks, functionName: 'branches', args: [context.child] })).collateralFromParent
		await context.activate(context.deadline + 100n)
		const collateralStateId = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })
		expect(collateralStateId).not.toBe(0n)
		const cash = async () => (await context.owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })).rawCash
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'isPriceValid' })).toBe(false)
		expect(await feesEnabled(context.child)).toBe(true)
		expect(await cash()).toBe(before)
		await fixture.base.mockWindow.advanceTime(100n)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'checkpoint' }))
		expect(await cash()).toBeLessThan(before)
	})

	test('direct requests cannot bypass branch activation or a native fork', async () => {
		const context = await prepare()
		const expectNoFeed = async () => expect(await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [context.child] })).toBe(zeroAddress)
		await expectNoFeed()
		await context.start()
		await expectNoFeed()
		// The time for activation has come, but nobody has activated the branch yet.
		await fixture.base.mockWindow.setTime(context.deadline)
		await expectNoFeed()
		const sourceFeed = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [context.source] })
		await expect(context.owner.simulateContract({ abi: feedArtifact.abi, address: sourceFeed, functionName: 'requestSecurityPoolPrice', args: [unit, 10n * unit, context.bounty, MAX_UINT256], value: context.bounty })).rejects.toThrow('Security pool reporting window closed')
	})

	test('a child that natively forked before activation closes with fees disabled and accepts no price', async () => {
		const context = await prepare()
		await context.start()
		const threshold = await getZoltarForkThreshold(context.owner, context.child)
		await addRepToMigrationBalance(context.owner, context.source, threshold)
		await splitMigrationRep(context.owner, context.source, threshold, [1])
		// Zoltar lets the child fork while its branch is still in preparation.
		await forkUniverse(context.owner, context.child, fixture.base.questionId)
		const activation = await context.owner.readContract({ abi: forkArtifact.abi, address: context.forks, functionName: 'getForkRecapitalizationDeadline', args: [context.source] })
		expect(activation).toBeGreaterThan(0n)
		if ((await fixture.base.mockWindow.getTime()) < activation) await fixture.base.mockWindow.setTime(activation)
		await writeContractAndWait(context.owner, () => context.owner.writeContract({ abi: forkArtifact.abi, address: context.forks, functionName: 'activateBranch', args: [context.child] }))
		expect((await context.owner.readContract({ ...(await forkCoordinatorOf(context.owner, fixture.securityPool)), functionName: 'clocks', args: [context.child] })).ready).toBe(true)
		expect(await feesEnabled(context.child)).toBe(false)
		await expect(context.request()).rejects.toThrow('Security pool reporting window closed')
		// The fork question is final in the child, but its claims stay active for the child's own fork seal.
		const settlement = await context.owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const collateralStateId = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [context.child] })
		const claimLedger = await context.owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const [, frozenStateId] = await context.owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'scaledQuestion', args: [collateralStateId, fixture.base.questionId] })
		expect(frozenStateId).toBe(0n)
		expect(await context.owner.readContract({ abi: capitalArtifact.abi, address: context.capital, functionName: 'demandRawCollateral' })).toBeGreaterThan(0n)
	})

	test('a direct report cannot spend above its signed funding budget when the required funding grows', async () => {
		await fixture.prepare()
		const owner = fixture.owner()
		const feed = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const weth = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'weth' })
		const rep = getRepTokenAddress(fixture.base.genesisUniverse)
		await wrapWeth(owner, 10n * unit)
		await approveToken(owner, weth, feed)
		await approveToken(owner, rep, feed)
		const budget = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumToken1ReportRawCollateral' })
		// Actual commitment growth raises the required funding after the sponsor quotes.
		await fixture.authorize(300n * unit)
		expect(await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumToken1ReportRawCollateral' })).toBeGreaterThan(budget)
		const balance = (token: Address) => owner.readContract({ abi: tokenArtifact.abi, address: token, functionName: 'balanceOf', args: [owner.account.address] })
		const wethBefore = await balance(weth)
		const repBefore = await balance(rep)
		const pendingBefore = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		const bounty = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'getRequestPriceCostAttoEth' })
		await expect(writeContractAndWait(owner, () => owner.writeContract({ abi: feedArtifact.abi, address: feed, functionName: 'requestSecurityPoolPrice', args: [unit, budget, bounty, MAX_UINT256], value: bounty }))).rejects.toThrow('Report funding below minimum')
		expect(await balance(weth)).toBe(wethBefore)
		expect(await balance(rep)).toBe(repBefore)
		expect(await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })).toBe(pendingBefore)
	})

	test('the direct sponsor path also renews an active origin feed with isolated funding', async () => {
		await fixture.prepare()
		const owner = fixture.owner()
		const feed = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const weth = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'weth' })
		// At two REP per ETH, the renewal's pledged-REP budget exceeds its collateral floor.
		const budget = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [2n * unit] })
		const floor = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'minimumReportCollateral' })
		expect(budget).toBe(5n * unit)
		expect(budget).toBeGreaterThan(floor + 2n * unit)
		await wrapWeth(owner, budget)
		await approveToken(owner, weth, feed)
		await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), feed)
		const bounty = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'getRequestPriceCostAttoEth' })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: feedArtifact.abi, address: feed, functionName: 'requestSecurityPoolPrice', args: [2n * unit, budget, bounty, MAX_UINT256], value: bounty }))
		const report = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'pendingReportId' })
		const [sponsor] = await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'reportCandidates', args: [report] })
		expect(sponsor).toBe(owner.account.address)
		await fixture.base.mockWindow.advanceTime(481n)
		await openOracleSettle(owner, report)
		expect(await owner.readContract({ abi: feedArtifact.abi, address: feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'acceptedPrice' })).toBe(2n * unit)
	})
})
