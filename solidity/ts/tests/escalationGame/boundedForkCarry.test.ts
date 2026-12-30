import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { QuestionOutcome } from '../../testSupport/simulator/types/types'
import { getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { test_statoblast_EscalationGameProofTestQuestionLedger_EscalationGameProofTestQuestionLedger as poolArtifact } from '../../types/contractArtifact'
import { useEscalationGameFixture } from './fixture'

describe('Escalation game: fork carry readiness', () => {
	const fixture = useEscalationGameFixture()

	test('a continuation installs its carry in the call that starts it, so it is never reachable without one', async () => {
		const child = await fixture.deployEscalationGameWithProofPool()
		const { client, readGame, reportBond, nonDecisionThresholdAttoRep } = fixture
		const hash = await fixture.startEscalationFromFork(child.escalationGameAddress, reportBond, nonDecisionThresholdAttoRep, 0n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(1_000_000n)
		expect(await readGame(child.escalationGameAddress, 'sourceGame')).toBe(child.testQuestionLedgerAddress)
		// Deposits stay closed until the continuation resumes.
		await expect(client.simulateContract({ abi: poolArtifact.abi, address: child.testQuestionLedgerAddress, functionName: 'depositOnOutcome', args: [client.account.address, QuestionOutcome.Yes, reportBond] })).rejects.toThrow('Invalid deposit preview')
		await writeContractAndWait(client, () => client.writeContract({ abi: poolArtifact.abi, address: child.testQuestionLedgerAddress, functionName: 'resumeEscalationGameFromFork' }))
		expect(await readGame(child.escalationGameAddress, 'forkResumed')).toBe(true)
	})

	test('the inherited backing is the escrow the continuation starts with, so it resumes without a funding step', async () => {
		const child = await fixture.deployEscalationGameWithProofPool()
		const { client, readGame, reportBond, nonDecisionThresholdAttoRep } = fixture
		await fixture.startEscalationFromFork(child.escalationGameAddress, reportBond, nonDecisionThresholdAttoRep, 0n, QuestionOutcome.None, { carryTotals: [0n, reportBond, 0n] })
		expect(await readGame(child.escalationGameAddress, 'getDisputeBackingAttoRep')).toBe(reportBond)
		expect(await getERC20Balance(client, getRepTokenAddress(0n), child.testQuestionLedgerAddress)).toBe(reportBond)
		await fixture.resumeEscalationFromFork(child.escalationGameAddress)
		expect(await readGame(child.escalationGameAddress, 'forkResumed')).toBe(true)
	})
})
