import { describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	ReputationToken_ReputationToken as tokenArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { forkUniverse, getRepTokenAddress, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { forkCoordinatorOf } from '../../testSupport/securityPoolModules'

describe('#1560 sealing after capital freeze collects no remaining fees', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 1_000n })
	test.each([0n, 30n, 300n])('partial checkpoint at %s seconds', async checkpointAt => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const owner = fixture.owner()
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		if (checkpointAt !== 0n) {
			await fixture.base.mockWindow.advanceTime(checkpointAt)
			await writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'checkpoint' }))
		}
		await fixture.base.mockWindow.advanceTime(60n + checkpointAt)
		const question = { ...fixture.base.questionData, title: 'Fee sealing fork', endTime: (await owner.getBlock()).timestamp - 1n }
		await createQuestion(owner, question, fixture.base.outcomes)
		await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), getZoltarAddress())
		await forkUniverse(owner, fixture.base.genesisUniverse, getQuestionId(question, fixture.base.outcomes))
		const securityPool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		const coordinator = await forkCoordinatorOf(owner, securityPool.address)
		const settlement = await owner.readContract({ ...securityPool, functionName: 'collateralCustody' })
		const collateral = await owner.readContract({ ...securityPool, functionName: 'collateralToken' })
		const claimLedger = { abi: claimLedgerArtifact.abi, address: await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' }) }
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const snapshot = () => owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'snapshotQuestion', args: [fixture.poolFor(fixture.base.questionId).questionLedger] })
		const balance = (holder: Address) => owner.readContract({ abi: tokenArtifact.abi, address: collateral, functionName: 'balanceOf', args: [holder] })
		const cashBeforeFreeze = (await snapshot()).questionCash
		const securityPoolBalanceBefore = await balance(fixture.securityPool)
		const settlementBalanceBefore = await balance(settlement)
		// The coordinator freezes capital, which checkpoints every earned fee, and then seals settlement in
		// one transaction. Sealing reverts with 'Uncollected settlement fees' if any earned fee remained uncredited.
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'freeze', args: [fixture.base.genesisUniverse] }))
		expect(await owner.readContract({ ...capital, functionName: 'frozen' })).toBe(true)
		expect((await snapshot()).questionCash).toBeLessThan(cashBeforeFreeze)
		const [, , feeCash, , isSealed] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		expect(isSealed).toBe(true)
		expect(feeCash).toBe(0n)
		// Collected fees stay owed to the frozen underwriter ledger; neither the freeze nor the seal moves collateral.
		expect(await balance(fixture.securityPool)).toBe(securityPoolBalanceBefore)
		expect(await balance(settlement)).toBe(settlementBalanceBefore)
	})
})
