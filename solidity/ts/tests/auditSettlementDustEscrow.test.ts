import { describe, expect, test } from 'bun:test'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
} from '../types/contractArtifact'
import { QuestionOutcome } from '../testSupport/simulator/types/types'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { createQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { forkUniverse, getRepTokenAddress, getZoltarAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { unit, useSecurityPoolFixture } from './statoblast/securityPoolFixture'
import { forkCoordinatorOf } from '../testSupport/securityPoolModules'

// #1827: finality carries its rounding dust into fee escrow. The public finality entry point must
// leave no uncollected escrow, because the fork authority's seal reverts on any it finds.
describe('#1827 finality dust escrow through the public security pool paths', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 1_000n })

	test('public finalizeQuestion collects its dust and a later fork still seals', async () => {
		await fixture.prepare()
		const owner = fixture.owner()
		const securityPool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		// A second live claim keeps the finality partial, so the reserved claim rounds and drops dust.
		await fixture.mint(10n * unit)
		await fixture.mint(3n * unit + 7n, fixture.secondQuestionId)
		// Report the base question once its calendar ends; the escalation game's end date is its finality deadline.
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const pool = { abi: poolArtifact.abi, address: fixture.poolFor(fixture.base.questionId).questionLedger }
		await approveToken(fixture.other(), getRepTokenAddress(fixture.base.genesisUniverse), pool.address)
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...pool, functionName: 'depositWalletRepToEscalationGame', args: [QuestionOutcome.Yes, 100n * unit] }))
		const game = await owner.readContract({ ...pool, functionName: 'escalationGame' })
		await fixture.base.mockWindow.setTime((await owner.readContract({ abi: gameArtifact.abi, address: game, functionName: 'getEscalationGameEndDate' })) + 60n)
		await fixture.refreshPrice()

		const settlement = await owner.readContract({ ...securityPool, functionName: 'collateralCustody' })
		const coordinator = await forkCoordinatorOf(owner, securityPool.address)
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const claimLedger = { abi: claimLedgerArtifact.abi, address: ledger }
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [fixture.base.genesisUniverse, fixture.base.questionId] }))
		const [, frozenStateId] = await owner.readContract({ ...claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] })
		expect(frozenStateId).not.toBe(0n)
		const [, , feeCash] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		expect(feeCash).toBe(0n)
		expect(await owner.readContract({ ...claimLedger, functionName: 'isCashFunded', args: [collateralStateId] })).toBe(true)

		// Fork the universe; the coordinator freezes capital and then seals settlement in one transaction.
		await fixture.base.mockWindow.advanceTime(60n)
		const question = { ...fixture.base.questionData, title: 'Dust escrow fork', endTime: (await owner.getBlock()).timestamp - 1n }
		await createQuestion(owner, question, fixture.base.outcomes)
		await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), getZoltarAddress())
		await forkUniverse(owner, fixture.base.genesisUniverse, getQuestionId(question, fixture.base.outcomes))
		// Sealing reverts with 'Uncollected settlement fees' if any dust escrow remained.
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'freeze', args: [fixture.base.genesisUniverse] }))
		expect(await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'frozen' })).toBe(true)
		const [, , sealedFeeCash, , isSealed] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		expect(isSealed).toBe(true)
		expect(sealedFeeCash).toBe(0n)
	})
})
