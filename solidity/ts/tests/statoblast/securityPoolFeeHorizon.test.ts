import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { useSecurityPoolFixture, unit, securityPoolEconomics } from './securityPoolFixture'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as questionLedgerArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as engineArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
} from '../../types/contractArtifact'

describe('Statoblast: funded security pool time-fee horizon', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 10_000n })
	test('long questions cap their fee duration at their funding above the backing floor', async () => {
		await fixture.prepare()
		await fixture.mint(unit, fixture.secondQuestionId)
		const client = fixture.owner()
		const engine = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const claimLedger = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'claimLedger' })
		const collateralStateId = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const [question] = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.secondQuestionId] })
		const [, , , timestamp] = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })
		const reserve = (question.outcomeSupplyAttoShares * securityPoolEconomics.minimumOutcomeRate + unit - 1n) / unit
		// The holding fee leaves the question's resolution fee in reserve.
		const resolutionFee = (question.feePrincipalCash * 10_000n * securityPoolEconomics.resolutionFeePeriod) / (10_000n * 365n * 86_400n)
		const budget = question.wholeUnits - reserve - resolutionFee
		expect(question.scaledFeeCashPerSecond).toBeGreaterThan(0n)
		// The budget-limited end rounds down to the collateral state's fee-end granularity.
		const granularity = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'feeEndGranularity' })
		const unroundedEnd = BigInt(timestamp) + (budget * 1_000_000_000n) / question.scaledFeeCashPerSecond
		const expectedEnd = unroundedEnd - (unroundedEnd % granularity)
		// Unit rounding of the reserve can move the end by one second, so allow the bucket just below.
		expect([expectedEnd, expectedEnd - granularity]).toContain(BigInt(question.feeEnd))
		expect(BigInt(question.feeEnd)).toBeLessThan(fixture.secondEndTime)
		expect(question.scaledFeeCashPerSecond * (BigInt(question.feeEnd) - BigInt(timestamp))).toBeLessThanOrEqual(budget * 1_000_000_000n)
	})

	test('a fee stream that ended since the last checkpoint can still be refreshed', async () => {
		await fixture.prepare()
		await fixture.mint(unit, fixture.secondQuestionId)
		const client = fixture.owner()
		const engine = await client.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		const purchaseFee = (await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'universes', args: [fixture.base.genesisUniverse] })).owedCapitalFees
		const claimLedger = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'claimLedger' })
		const collateralStateId = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const readQuestion = async () => (await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.secondQuestionId] }))[0]
		const feeEnd = BigInt((await readQuestion()).feeEnd)
		expect(feeEnd).toBeLessThan(fixture.secondEndTime)
		// Nothing charges fees between the purchase and the refresh, so the last fee checkpoint is older than the end.
		await fixture.base.mockWindow.setTime(feeEnd + 3_600n)
		await writeContractAndWait(client, () => client.writeContract({ abi: questionLedgerArtifact.abi, address: fixture.poolFor(fixture.secondQuestionId).questionLedger, functionName: 'refreshSecurityPoolFees' }))
		const [cash, , escrow, timestamp] = await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })
		const [, , owed] = await client.readContract({ abi: engineArtifact.abi, address: engine, functionName: 'universes', args: [fixture.base.genesisUniverse] })
		expect(BigInt(timestamp)).toBeGreaterThan(feeEnd)
		expect(escrow).toBe(0n)
		expect(owed).toBeGreaterThan(purchaseFee)
		expect(cash + owed).toBe(unit + purchaseFee)
		// Whatever budget rounding left is the only fee that can still be charged.
		expect((await readQuestion()).outcomeSupplyAttoShares).toBeGreaterThan(0n)
	})
})
