import { describe, expect, test } from 'bun:test'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { createPriceReports, ReportOutcome } from './priceReports'

// Renewals cover live exposure. Concurrent growth can reject an exact-minimum report;
// explicit funding headroom can cover that growth without freezing other users.
describe('settlement checks live exposure before accepting a report or its operations', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	// At this proposed price, pledged REP is funded and collateral exposure remains the binding budget.
	const reports = createPriceReports(fixture, 10n * unit)
	/** One attoETH more commitment, collateralised by spare REP the owner already holds. */
	const growExposure = () => fixture.authorize(100n * unit + 1n)
	/** The report is funded with exactly the live-exposure minimum, while the accepted exposure budget still has headroom. */
	const openExactReport = async (bountyMultiple: bigint) => {
		const report = await reports.open({ bountyMultiple })
		expect(await report.sponsor.readContract({ ...report.feed, functionName: 'acceptedExposureLimitRawCollateral' })).toBeGreaterThan(100n * unit)
		expect(report.minimum).toBe(unit / 100n + unit)
		return report
	}

	test('#1341 a commitment above the funded exposure rejects an exact-minimum report and voids its operations', async () => {
		const { sponsor, feed, settle, sponsorFreeRep } = await openExactReport(3n)
		const lastSettlement = () => sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })
		const lastSettlementBefore = await lastSettlement()
		await growExposure()
		// Rejection preserves the accepted price, and no operation runs against it.
		expect(await settle()).toMatchObject({ rejections: ['Report uneconomic'], attempts: [], outcome: ReportOutcome.Rejected })
		expect(await lastSettlement()).toBe(lastSettlementBefore)
		expect(await sponsorFreeRep()).toBe(3_000n * unit)
	})

	test('an underfunded report retires above its fee cap without running operations at the earlier accepted price', async () => {
		// The bounty funds the additional 600,000 callback gas as well as ordinary settlement.
		const { settleAboveFeeCap, sponsorFreeRep } = await openExactReport(2n)
		await growExposure()
		expect(await settleAboveFeeCap()).toBe(ReportOutcome.Rejected)
		expect(await sponsorFreeRep()).toBe(3_000n * unit)
	})

	test('control: one attoETH of extra report funding survives the same bump', async () => {
		const { settle } = await reports.open({ headroom: 1n, withOperation: false })
		await growExposure()
		const { outcome, gasUsed } = await settle()
		expect(outcome).toBe(ReportOutcome.Accepted)
		// Gas the whole settlement used, for comparison with the 4,000,000 the feed reserves for acceptance.
		expect(gasUsed).toBeLessThan(1_500_000n)
	})
})
