import { describe, expect, test } from 'bun:test'
import { useSecurityPoolFixture, unit, securityPoolEconomics } from './securityPoolFixture'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_settlement_SecurityPoolSettlement_SecurityPoolSettlement as engineArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralLedger_SecurityPoolCollateralLedger as collateralLedgerArtifact,
} from '../../types/contractArtifact'

describe('Statoblast: funded security pool time-fee horizon', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 10_000n })
	test('long questions cap their fee duration at their funding above the backing floor', async () => {
		await fixture.prepare()
		await fixture.mint(unit, fixture.secondQuestionId)
		const client = fixture.owner()
		const engine = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'settlement' })
		const collateralLedger = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'collateralLedger' })
		const collateralStateId = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const [question] = await client.readContract({ abi: collateralLedgerArtifact.abi, address: collateralLedger, functionName: 'question', args: [collateralStateId, fixture.secondQuestionId] })
		const [, , , timestamp] = await client.readContract({ abi: collateralLedgerArtifact.abi, address: collateralLedger, functionName: 'totals', args: [collateralStateId] })
		const reserve = (question.outcomeSupplyAttoShares * securityPoolEconomics.minimumOutcomeRate + unit - 1n) / unit
		// The holding fee leaves the question's resolution fee in reserve.
		const resolutionFee = (question.feePrincipalCash * 10_000n * securityPoolEconomics.resolutionFeePeriod) / (10_000n * 365n * 86_400n)
		const budget = question.wholeUnits - reserve - resolutionFee
		expect(question.scaledFeeCashPerSecond).toBeGreaterThan(0n)
		// The budget-limited end rounds down to the collateral state's fee-end granularity.
		const granularity = await client.readContract({ abi: collateralLedgerArtifact.abi, address: collateralLedger, functionName: 'feeEndGranularity' })
		const unroundedEnd = BigInt(timestamp) + (budget * 1_000_000_000n) / question.scaledFeeCashPerSecond
		const expectedEnd = unroundedEnd - (unroundedEnd % granularity)
		// Unit rounding of the reserve can move the end by one second, so allow the bucket just below.
		expect([expectedEnd, expectedEnd - granularity]).toContain(BigInt(question.feeEnd))
		expect(BigInt(question.feeEnd)).toBeLessThan(fixture.secondEndTime)
		expect(question.scaledFeeCashPerSecond * (BigInt(question.feeEnd) - BigInt(timestamp))).toBeLessThanOrEqual(budget * 1_000_000_000n)
	})
})
