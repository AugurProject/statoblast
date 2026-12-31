import { writeForkChoice } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { deployContract } from '../../testSupport/deployContract'
import { encodeDeployData, parseAbi, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import {
	test_statoblast_ForkerSourceSpoof_ForkerSourceSpoof as spoofArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact,
	statoblast_questions_QuestionForker_QuestionForker as forkerArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
} from '../../types/contractArtifact'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken, getChildUniverseId } from '../../testSupport/simulator/utils/utilities'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { forkUniverse, getRepTokenAddress, getUniverseData, getZoltarAddress, getZoltarNonDecisionThreshold } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { createE2E } from '../forkLifecycleHarness'
import { sourceGameOf } from '../../testSupport/securityPoolModules'

const feeStreamAbi = parseAbi(['function feeStream(address questionLedger) view returns (uint128 rate, uint48 stop)'])

// A holding fee ends when reporting on its question begins. A fork child registers its
// pool before the branch's own escalation game exists, and a parent game that reached non-decision leaves the inherited question
// without a finality time, so neither existing guard stopped `feeStream`: the holding fee restarted in the
// child for a question already under reporting. The reporter ledger's recorded source game now stops it.
describe('a holding fee does not restart in a fork child for a question under reporting', () => {
	const fixture = useSecurityPoolFixture({})
	test('a child pool of an undecided parent game continues its reporting and has no holding fee', async () => {
		const { base } = fixture
		const owner = fixture.owner()
		const other = fixture.other()
		const securityPool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		await fixture.prepare()
		await fixture.deposit(1_000n * unit, other)
		await fixture.authorize(200n * unit, other)
		await fixture.mint(10n * unit)
		const parent = fixture.poolFor(base.questionId).questionLedger
		await base.mockWindow.setTime(base.questionData.endTime + 1n)
		await fixture.refreshPrice()
		// Both outcomes reach the non-decision threshold: the game has no winner, so no finality time is scheduled.
		const threshold = await getZoltarNonDecisionThreshold(owner, base.genesisUniverse)
		await approveToken(owner, getRepTokenAddress(base.genesisUniverse), parent)
		for (const outcome of [1, 2]) await writeContractAndWait(owner, () => owner.writeContract({ abi: poolArtifact.abi, address: parent, functionName: 'depositWalletRepToEscalationGame', args: [outcome, threshold] }))
		const parentGame = await owner.readContract({ abi: poolArtifact.abi, address: parent, functionName: 'escalationGame' })
		expect(await owner.readContract({ abi: gameArtifact.abi, address: parentGame, functionName: 'hasReachedNonDecision' })).toBe(true)

		const forkQuestion = { ...base.questionData, title: 'Unrelated fork during undecided reporting' }
		await createQuestion(owner, forkQuestion, base.outcomes)
		await approveToken(owner, getRepTokenAddress(base.genesisUniverse), getZoltarAddress())
		await forkUniverse(owner, base.genesisUniverse, getQuestionId(forkQuestion, base.outcomes))
		const coordinator = { abi: coordinatorArtifact.abi, address: await owner.readContract({ ...securityPool, functionName: 'forkController' }) }
		for (const client of [owner, other]) {
			await writeContractAndWait(client, () => writeForkChoice(client, coordinator.address, base.genesisUniverse, 1n))
		}
		const forkTime = (await getUniverseData(owner, base.genesisUniverse)).forkTime
		await base.mockWindow.setTime(forkTime + 63n * DAY)
		const child = getChildUniverseId(base.genesisUniverse, 1)
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'startBranch', args: [base.genesisUniverse, 1n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'activateBranch', args: [child] }))
		// A second fork before materialization leaves a prepared ledger without a local game.
		// Only the reporter book records that holding fees already stopped.
		const snapshot = await base.mockWindow.anvilSnapshot()
		try {
			const e2e = createE2E(fixture)
			const migrator = e2e.account(5)
			const threshold = await owner.readContract({ ...e2e.zoltar(), functionName: 'getForkThresholdAttoRep', args: [child] })
			await e2e.migrateWalletRep(migrator, base.genesisUniverse, threshold, [1])
			await base.mockWindow.setTime(forkTime + 71n * DAY)
			await e2e.forkOn(migrator, child, await e2e.unrelatedQuestion('Unrelated fork before continuation'))
			await writeContractAndWait(owner, () => owner.writeContract({ ...e2e.forker(), functionName: 'materialize', args: [parent, child, false] }))
			const prepared = await owner.readContract({ ...securityPool, functionName: 'getQuestionLedger', args: [base.questionId, child] })
			expect(await owner.readContract({ abi: poolArtifact.abi, address: prepared, functionName: 'escalationGame' })).toBe(zeroAddress)
			expect(await sourceGameOf(owner, securityPool.address, child, base.questionId)).toBe(parentGame)
			expect(await owner.readContract({ abi: feeStreamAbi, address: await e2e.settlement(), functionName: 'feeStream', args: [prepared] })).toEqual([0n, 0n])
			const state = () => owner.readContract({ abi: poolArtifact.abi, address: prepared, functionName: 'systemState' })
			const preparedState = await state()
			expect(preparedState).not.toBe(0n)
			const source = await deployContract(owner, encodeDeployData({ abi: spoofArtifact.abi, bytecode: `0x${spoofArtifact.evm.bytecode.object}`, args: [base.genesisUniverse, prepared] }))
			await expect(owner.simulateContract({ ...e2e.forker(), functionName: 'materialize', args: [source, child, true] })).rejects.toThrow('Child pool is not from the source factory')
			expect(await state()).toBe(preparedState)
		} finally {
			await base.mockWindow.anvilRevert(snapshot)
		}
		// Preparing the child in its live universe activates it at once with the continuation of the parent's game.
		await writeContractAndWait(owner, () => owner.writeContract({ abi: forkerArtifact.abi, address: getInfraContractAddresses().questionForker, functionName: 'materialize', args: [parent, child, false] }))
		const childPool = await owner.readContract({ ...securityPool, functionName: 'getQuestionLedger', args: [base.questionId, child] })
		expect(childPool).not.toBe(zeroAddress)

		const childGame = await owner.readContract({ abi: poolArtifact.abi, address: childPool, functionName: 'escalationGame' })
		expect(childGame).not.toBe(zeroAddress)
		expect(await owner.readContract({ abi: gameArtifact.abi, address: childGame, functionName: 'sourceGame' })).toBe(parentGame)
		// The inherited question has no finality time.
		const engine = { abi: settlementArtifact.abi, address: await owner.readContract({ ...securityPool, functionName: 'collateralCustody' }) }
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await owner.readContract({ ...engine, functionName: 'claimLedger' }) }
		const collateralStateId = await owner.readContract({ ...engine, functionName: 'collateralStateIds', args: [child] })
		const [question] = await owner.readContract({ ...claimLedger, functionName: 'question', args: [collateralStateId, base.questionId] })
		expect(question.finalAfter).toBe(0n)
		expect(question.feePrincipalCash).toBeGreaterThan(0n)
		expect(await owner.readContract({ ...securityPool, functionName: 'annualFeeBps' })).toBeGreaterThan(0n)

		// Reporting began in the parent, so the child charges no holding fee.
		expect(await sourceGameOf(owner, securityPool.address, child, base.questionId)).toBe(childGame)
		const services = await owner.readContract({ ...securityPool, functionName: 'collateralCustody' })
		expect(await owner.readContract({ abi: feeStreamAbi, address: services, functionName: 'feeStream', args: [childPool] })).toEqual([0n, 0n])
	})
})
