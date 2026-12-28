import { MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { priceReportRejectionReason } from '@zoltar/statoblast-shared/statoblast/priceReportRejection'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { decodeEventLog, encodeFunctionData, keccak256 } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
} from '../types/contractArtifact'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, openOracleSettle, openOracleSettleWithGasPrice, wrapWeth } from '../testSupport/simulator/utils/contracts/statoblast'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'

// At 1 REP/ETH, pledged REP rather than collateral exposure sets the minimum report size.
const candidatePrice = unit

// #1822, #2163: REP-side sibling of #1341. A capital deposit raises pledged REP without an
// oracle check, so only REP pledged when the report opened counts against its REP side.
// A dispute can still settle a report below that budget. Such a report is rejected, but its
// bounded operations run against a fresh accepted price instead of being voided.
describe('audit4: pledged REP added after a report opens cannot reject it', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })

	const requestExactMinimumReport = async (headroomAttoEth: bigint) => {
		await fixture.prepare(1_000n * unit, 100n * unit)
		const sponsor = fixture.other()
		await fixture.deposit(3_000n * unit, sponsor)
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		await wrapWeth(sponsor, 200n * unit)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)

		// The REP-side minimum binds: the griefer's 1,000 pledged REP / 100 = 10 REP, i.e. 10 WETH at 1 REP/ETH.
		// The sponsor's 3,000 REP is free capital and does not count as pledged.
		const repMinimum = await sponsor.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })
		const minimum = await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [candidatePrice] })
		expect(repMinimum).toBe(10n * unit)
		expect(minimum).toBe(repMinimum)
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateral' })).toBeLessThan(minimum)

		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const timestamp = (await sponsor.getBlock()).timestamp
		const operations = [{ gasLimit: 500_000n, data: encodeFunctionData({ abi: capitalArtifact.abi, functionName: 'withdrawPrincipal', args: [unit, sponsor.account.address] }) }]
		await writeContractAndWait(sponsor, () =>
			sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithOperations', args: [candidatePrice, minimum + headroomAttoEth, bounty, MAX_UINT256, { gasLimit: 600_000n, minimumPrice: unit, maximumPrice: unit, deadline: timestamp + 2_000n, operations }], value: bounty }),
		)
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		return { sponsor, feed, address, report }
	}

	/** Replaces the report at half its price. The stake grows, but its REP side falls below the 10 REP budget. */
	const disputeBelowRepBudget = async (report: bigint) => {
		const disputer = fixture.owner()
		const { game, helper } = (await loadOpenOracleEventState(disputer, report)).latest
		const oracle = { abi: oracleArtifact.abi, address: getInfraContractAddresses().openOracle }
		await wrapWeth(disputer, 3n * game.currentAmount1)
		await approveToken(disputer, game.token1, oracle.address)
		await approveToken(disputer, game.token2, oracle.address)
		const amount1 = (game.currentAmount1 * game.multiplier) / 100n
		const amount2 = amount1 / 2n
		expect(amount2).toBeLessThan(10n * unit)
		await writeContractAndWait(disputer, () => disputer.writeContract({ ...oracle, functionName: 'dispute', args: [report, amount1, amount2, disputer.account.address, false, false, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper), [0n, 0n, 0n, 0n]] }))
		return { amount1, amount2 }
	}

	const settle = async (address: `0x${string}`, report: bigint, delaySeconds = 481n) => {
		const griefer = fixture.owner()
		await fixture.base.mockWindow.advanceTime(delaySeconds)
		const receipt = await griefer.waitForTransactionReceipt({ hash: await openOracleSettle(griefer, report) })
		const feedLogs = receipt.logs.filter(log => log.address.toLowerCase() === address.toLowerCase())
		const rejections = feedLogs
			.filter(log => log.topics[0] === keccak256('PriceReportRejected(uint256,uint8,uint256,uint256)'))
			.map(log => decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data }))
			.map(event => (event.eventName === 'PriceReportRejected' ? priceReportRejectionReason(event.args.reason) : undefined))
		const attempts = feedLogs
			.filter(log => log.topics[0] === keccak256('ReportOperationAttempted(uint256,address,uint256,bool)'))
			.map(log => decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data }))
			.map(event => (event.eventName === 'ReportOperationAttempted' ? event.args.success : undefined))
		return { rejections, attempts }
	}

	test.each([
		{ label: 'one attoREP', added: 1n },
		{ label: 'ten times the pledged REP', added: 10_000n * unit },
	])('#2163 adding $label while an exact-minimum report is pending does not reject it', async ({ added }) => {
		const { sponsor, feed, address, report } = await requestExactMinimumReport(0n)
		await fixture.deposit(added, fixture.owner())
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })).toBeGreaterThan(10n * unit)

		const { rejections, attempts } = await settle(address, report)
		expect(rejections).toEqual([])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(attempts).toEqual([true])
		// Acceptance grants only the coverage the report paid for, not the REP that joined later.
		expect(await sponsor.readContract({ ...feed, functionName: 'acceptedRepExposureLimitAttoRep' })).toBe(1_000n * unit)
		const limit = await sponsor.readContract({ ...feed, functionName: 'acceptedExposureLimitRawCollateral' })
		expect(limit).toBe(999n * unit)
		if (added > unit) await expect(fixture.authorize(limit + 1n)).rejects.toThrow('Accepted report exposure exceeded')
		// The next report must cover all pledged REP again.
		const bounty = await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' })
		await expect(sponsor.simulateContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [candidatePrice, 10n * unit, 2n * bounty, MAX_UINT256], value: 2n * bounty })).rejects.toThrow('Report funding below minimum')
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })).toBe(10n * unit + (added + 99n) / 100n)
	})

	test('#1822 a report disputed below its REP budget is rejected, but its operations still run', async () => {
		const { sponsor, feed, address, report } = await requestExactMinimumReport(0n)
		const lastSettlementBefore = await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })
		await disputeBelowRepBudget(report)
		const { rejections, attempts } = await settle(address, report)
		expect(rejections).toEqual(['Report REP inventory budget insufficient'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(2n)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(lastSettlementBefore)
		// Rejection grants no price authority; the signed withdrawal uses the fresh accepted price.
		expect(attempts).toEqual([true])
		expect((await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).freeAttoRep).toBe(2_999n * unit)
	})

	test('a disputed report is accepted when REP withdrawn meanwhile leaves enough coverage', async () => {
		const { sponsor, feed, address, report } = await requestExactMinimumReport(0n)
		const { amount2 } = await disputeBelowRepBudget(report)
		// The dispute left the report short of 1,000 pledged REP, but it covers the 500 REP still pledged.
		const owner = fixture.owner()
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital(), functionName: 'withdrawPrincipal', args: [500n * unit, owner.account.address] }))
		const { rejections } = await settle(address, report)
		expect(rejections).toEqual([])
		expect(await sponsor.readContract({ ...feed, functionName: 'acceptedRepExposureLimitAttoRep' })).toBe(100n * amount2)
	})

	test('a REP-budget rejection above the base-fee cap is deferred, then recovered with its operations', async () => {
		const { sponsor, feed, report } = await requestExactMinimumReport(0n)
		const griefer = fixture.owner()
		await disputeBelowRepBudget(report)
		const [, ceiling] = await sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [report] })
		await fixture.base.mockWindow.advanceTime(481n)
		const spike = ceiling + 1n
		await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${spike.toString(16)}`] })
		await openOracleSettleWithGasPrice(griefer, report, spike)
		// Settling in an expensive block neither rejects the report nor discards its operations.
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(0n)
		expect((await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).freeAttoRep).toBe(3_000n * unit)
		await expect(sponsor.simulateContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: spike })).rejects.toThrow('Base fee too high')

		await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${ceiling.toString(16)}`] })
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: ceiling, gas: 5_000_000n }))
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(2n)
		expect((await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).freeAttoRep).toBe(2_999n * unit)
	})

	test('a REP-budget rejection drops operations once the accepted price is stale', async () => {
		const { sponsor, feed, address, report } = await requestExactMinimumReport(0n)
		await disputeBelowRepBudget(report)
		// The accepted price expires before settlement, so no price authorises the operations.
		const { rejections, attempts } = await settle(address, report, 800n)
		expect(await sponsor.readContract({ ...feed, functionName: 'isPriceValid' })).toBe(false)
		expect(rejections).toEqual(['Report REP inventory budget insufficient'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(2n)
		expect(attempts).toEqual([])
		expect((await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).freeAttoRep).toBe(3_000n * unit)
	})

	test('control: without a deposit the same report is accepted and its operation runs', async () => {
		const { sponsor, feed, address, report } = await requestExactMinimumReport(0n)
		const { rejections, attempts } = await settle(address, report)
		expect(rejections).toEqual([])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(1n)
		expect(attempts).toEqual([true])
		expect((await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [sponsor.account.address] })).freeAttoRep).toBe(2_999n * unit)
	})
})
