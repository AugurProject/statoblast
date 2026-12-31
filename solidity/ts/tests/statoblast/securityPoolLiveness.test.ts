import { describe, expect, test } from 'bun:test'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Statoblast contract liveness', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('a finalized inherited question releases demand before its child pool exists', async () => {
		const owner = fixture.owner()
		const caller = fixture.other()
		const questionId = fixture.base.questionId
		const root = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		await fixture.prepare()
		await fixture.mint(10n * unit)
		await fixture.mint(20n * unit, fixture.secondQuestionId)
		const { child, forks, forkTime } = await fixture.forkAndStartYesBranch()
		const window = fixture.base.mockWindow
		await window.setTime(forkTime + 63n * DAY)
		// Until its activation a branch reads its inherited time.
		const inheritedTime = await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'securityPoolTime', args: [child] })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkArtifact.abi, address: forks, functionName: 'activateBranch', args: [child] }))
		const { activatedAt } = await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'getBranchStatus', args: [child] })
		const settlement = { abi: settlementArtifact.abi, address: await owner.readContract({ ...root, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await owner.readContract({ ...settlement, functionName: 'claimLedger' }) }
		const collateralStateId = await owner.readContract({ ...settlement, functionName: 'collateralStateIds', args: [child] })
		const capital = { abi: capitalArtifact.abi, address: await owner.readContract({ ...root, functionName: 'underwriterLedger', args: [child] }) }
		const demand = () => caller.readContract({ ...capital, functionName: 'demandRawCollateral' })
		const question = () => caller.readContract({ ...claimLedger, functionName: 'question', args: [collateralStateId, questionId] })
		const finalize = { ...settlement, functionName: 'finalizeQuestion' as const, args: [child, questionId] as const }
		const before = await demand()
		expect((await question()).frozenStateId).toBe(0n)
		await expect(owner.readContract({ ...root, functionName: 'getQuestionLedger', args: [questionId, child] })).rejects.toThrow('Question pool unavailable')
		// The fork fixed this question in the child, so it is final from the branch's activation.
		expect(await owner.readContract({ abi: forkArtifact.abi, address: forks, functionName: 'securityPoolTime', args: [child] })).toBeGreaterThan(inheritedTime)
		await window.setTime(activatedAt + 1n)
		await writeContractAndWait(caller, () => caller.writeContract(finalize))
		const [, frozen] = await question()
		expect(frozen).not.toBe(0n)
		expect(await demand()).toBe(before - 10n * unit)
		await writeContractAndWait(caller, () => caller.writeContract(finalize))
		expect((await question()).frozenStateId).toBe(frozen)
		expect(await demand()).toBe(before - 10n * unit)
	})
})
