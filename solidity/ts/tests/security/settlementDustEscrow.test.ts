import { describe, expect, test } from 'bun:test'
import { decodeEventLog } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
} from '../../types/contractArtifact'
import { QuestionOutcome } from '../../testSupport/simulator/types/types'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { forkUniverse, getRepTokenAddress, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { auditFuzzSeeds, seededBelow } from '../auditFuzzBudget'
import { collateralBalance } from '../statoblast/burnEvidence'
import { redeemCompleteSet } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { forkCoordinatorOf } from '../../testSupport/securityPoolModules'

// #1827: finality carries its rounding dust into fee escrow. The public finality entry point must
// leave no uncollected escrow, because the fork authority's seal reverts on any it finds.
describe('#1827 finality dust escrow through the public security pool paths', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 1_000n })

	const mature = async () => {
		const owner = fixture.owner()
		// Report the base question once its calendar ends; the escalation game's end date is its finality deadline.
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		const pool = { abi: poolArtifact.abi, address: fixture.poolFor(fixture.base.questionId).questionLedger }
		await approveToken(fixture.other(), getRepTokenAddress(fixture.base.genesisUniverse), pool.address)
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...pool, functionName: 'depositWalletRepToEscalationGame', args: [QuestionOutcome.Yes, 100n * unit] }))
		const game = await owner.readContract({ ...pool, functionName: 'escalationGame' })
		await fixture.base.mockWindow.setTime((await owner.readContract({ abi: gameArtifact.abi, address: game, functionName: 'getEscalationGameEndDate' })) + 2n)
	}

	for (const seed of auditFuzzSeeds([13, 37, 89])) {
		test(`real custody conserves collateral through redemption, finality and fee withdrawal (seed ${seed})`, async () => {
			await fixture.prepare()
			const below = seededBelow(seed)
			const owner = fixture.owner()
			const buyer = fixture.other()
			const universe = fixture.base.genesisUniverse
			const id = fixture.base.questionId
			const custody = await owner.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
			const balance = (address: typeof custody) => collateralBalance(owner, fixture.securityPool, address)
			const total = async () => (await balance(custody)) + (await balance(fixture.underwriterLedger)) + (await balance(owner.account.address)) + (await balance(buyer.account.address))
			// Seed the first question so a partial redemption can always succeed.
			await fixture.mint(unit)
			const initial = await total()
			for (let step = 0; step < 4; step++) {
				await fixture.base.mockWindow.advanceTime(1n + below(300n))
				const amount = unit + below(5n * unit)
				await fixture.mint(amount, step % 2 === 0 ? id : fixture.secondQuestionId)
				await redeemCompleteSet(buyer, fixture.poolFor(id).questionLedger, 1n + below(unit / 4n))
				expect(await total()).toBe(initial)
			}
			await mature()
			await writeContractAndWait(buyer, () => buyer.writeContract({ abi: settlementArtifact.abi, address: custody, functionName: 'finalizeQuestion', args: [universe, id] }))
			expect(await total()).toBe(initial)
			const before = await balance(owner.account.address)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'claimEarnings', args: [owner.account.address] }))
			expect(await balance(owner.account.address)).toBeGreaterThan(before)
			expect(await total()).toBe(initial)
		})
	}

	test('public finalizeQuestion collects its dust and a later fork still seals', async () => {
		await fixture.prepare()
		const owner = fixture.owner()
		const securityPool = { abi: securityPoolArtifact.abi, address: fixture.securityPool }
		// A second live claim keeps the finality partial, so the reserved claim rounds and drops dust.
		await fixture.mint(10n * unit)
		await fixture.mint(3n * unit + 7n, fixture.secondQuestionId)
		await mature()
		// Accepting a new price here would reserve the mature claim before the call under test.

		const settlement = await owner.readContract({ ...securityPool, functionName: 'collateralCustody' })
		const coordinator = await forkCoordinatorOf(owner, securityPool.address)
		const ledger = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'claimLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'collateralStateIds', args: [fixture.base.genesisUniverse] })
		const claimLedger = { abi: claimLedgerArtifact.abi, address: ledger }
		expect((await owner.readContract({ ...claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] }))[1]).toBe(0n)
		const hash = await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [fixture.base.genesisUniverse, fixture.base.questionId] }))
		const receipt = await owner.getTransactionReceipt({ hash })
		const fees: bigint[] = []
		for (const log of receipt.logs) {
			if (log.address.toLowerCase() !== ledger.toLowerCase()) continue
			const event = decodeEventLog({ abi: claimLedgerArtifact.abi, topics: log.topics, data: log.data })
			if (event.eventName === 'AggregateFeesAccrued') fees.push(event.args.rawCash)
		}
		// The first accrual is the holding fee. The reservation carries another whole unit into escrow.
		expect(fees).toHaveLength(2)
		expect(fees[1]).toBe(1n)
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
		await expect(owner.simulateContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [fixture.base.genesisUniverse, fixture.secondQuestionId] })).rejects.toThrow('Settlement universe forked')
		// Sealing reverts with 'Uncollected settlement fees' if any dust escrow remained.
		await writeContractAndWait(owner, () => owner.writeContract({ ...coordinator, functionName: 'freeze', args: [fixture.base.genesisUniverse] }))
		expect(await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'frozen' })).toBe(true)
		const [, , sealedFeeCash, , isSealed] = await owner.readContract({ ...claimLedger, functionName: 'totals', args: [collateralStateId] })
		expect(isSealed).toBe(true)
		expect(sealedFeeCash).toBe(0n)
	})
})
