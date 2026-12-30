import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact } from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { loadOpenOracleEventState, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { createPriceReports, ReportOutcome } from './priceReports'

// At 1 REP/ETH, pledged REP rather than collateral exposure sets the minimum report size.
const candidatePrice = unit

// #1822, #2163: REP-side sibling of #1341. A capital deposit raises pledged REP without an
// oracle check, so only REP pledged when the report opened counts against its REP side.
// A dispute can still settle a report below that budget. Such a report is rejected and runs
// none of its operations.
describe('pledged REP added after a report opens cannot reject it', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })

	const reports = createPriceReports(fixture, candidatePrice)
	const openExactReport = async () => {
		const report = await reports.open()
		// The REP-side minimum binds: the owner's 1,000 pledged REP / 100 = 10 REP, i.e. 10 WETH at 1 REP/ETH.
		const { sponsor, feed, minimum } = report
		expect(minimum).toBe(10n * unit)
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })).toBe(minimum)
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateral' })).toBeLessThan(minimum)
		return report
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

	test.each([
		{ label: 'one attoREP', added: 1n },
		{ label: 'ten times the pledged REP', added: 10_000n * unit },
	])('#2163 adding $label while an exact-minimum report is pending does not reject it', async ({ added }) => {
		const { sponsor, feed, settle } = await openExactReport()
		await fixture.deposit(added, fixture.owner())
		expect(await sponsor.readContract({ ...feed, functionName: 'minimumToken2ReportAttoRep' })).toBeGreaterThan(10n * unit)

		const { rejections, attempts, outcome } = await settle()
		expect(rejections).toEqual([])
		expect(outcome).toBe(ReportOutcome.Accepted)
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

	test('#1822 a report disputed below its REP budget is rejected and voids its operations', async () => {
		const { sponsor, feed, report, settle, sponsorFreeRep } = await openExactReport()
		const lastSettlementBefore = await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })
		await disputeBelowRepBudget(report)
		const { rejections, attempts, outcome } = await settle()
		expect(rejections).toEqual(['Report REP inventory budget insufficient'])
		expect(outcome).toBe(ReportOutcome.Rejected)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(lastSettlementBefore)
		// The earlier accepted price is still fresh, yet no operation uses it.
		expect(await sponsor.readContract({ ...feed, functionName: 'isPriceValid' })).toBe(true)
		expect(attempts).toEqual([])
		expect(await sponsorFreeRep()).toBe(3_000n * unit)
		// Nothing pends afterwards, and the sponsor can send the same operation directly.
		expect(await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(0n)
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...capital(), functionName: 'withdrawPrincipal', args: [unit, sponsor.account.address] }))
	})

	test('a disputed report is accepted when REP withdrawn meanwhile leaves enough coverage', async () => {
		const { sponsor, feed, report, settle } = await openExactReport()
		const { amount2 } = await disputeBelowRepBudget(report)
		// The dispute left the report short of 1,000 pledged REP, but it covers the 500 REP still pledged.
		const owner = fixture.owner()
		await writeContractAndWait(owner, () => owner.writeContract({ ...capital(), functionName: 'withdrawPrincipal', args: [500n * unit, owner.account.address] }))
		const { rejections } = await settle()
		expect(rejections).toEqual([])
		expect(await sponsor.readContract({ ...feed, functionName: 'acceptedRepExposureLimitAttoRep' })).toBe(100n * amount2)
	})

	test('a rejected report retires above the base-fee cap instead of deferring', async () => {
		const { sponsor, feed, report, settleAboveFeeCap, sponsorFreeRep } = await openExactReport()
		await disputeBelowRepBudget(report)
		expect(await settleAboveFeeCap()).toBe(ReportOutcome.Rejected)
		expect(await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(0n)
		expect(await sponsorFreeRep()).toBe(3_000n * unit)
	})

	test('control: without a deposit the same report is accepted and its operation runs', async () => {
		const { settle, sponsorFreeRep } = await openExactReport()
		const { rejections, attempts, outcome } = await settle()
		expect(rejections).toEqual([])
		expect(outcome).toBe(ReportOutcome.Accepted)
		expect(attempts).toEqual([true])
		expect(await sponsorFreeRep()).toBe(2_999n * unit)
	})
})
