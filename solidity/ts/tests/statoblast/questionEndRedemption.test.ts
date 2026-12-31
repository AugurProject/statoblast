import { describe, expect, test } from 'bun:test'
import { decodeEventLog } from '@zoltar/core-shared/evm/ethereum'
import { QuestionOutcome } from '../../testSupport/simulator/types/types'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken, getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { balanceOfShares } from '../../testSupport/simulator/utils/contracts/statoblast'
import { getShareTokenSupplyAttoShares, readQuestionSnapshot, redeemShares } from '../../testSupport/simulator/utils/contracts/questionLedger'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
} from '../../types/contractArtifact'
import { statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact } from '../../types/contractArtifact'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

describe('Statoblast: question end and security pool principal redemption', () => {
	const fixture = useSecurityPoolFixture()
	const pool = () => ({ abi: poolArtifact.abi, address: fixture.poolFor(fixture.base.questionId).questionLedger })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const supply = () => getShareTokenSupplyAttoShares(fixture.owner(), pool().address)
	const demand = () => fixture.owner().readContract({ ...capital(), functionName: 'demandRawCollateral' })
	const withdraw = (amount: bigint) => writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ ...capital(), functionName: 'withdrawPrincipal', args: [amount, fixture.owner().account.address] }))
	const finalize = async () => {
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await approveToken(fixture.other(), getRepTokenAddress(fixture.base.genesisUniverse), pool().address)
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...pool(), functionName: 'depositWalletRepToEscalationGame', args: [QuestionOutcome.Yes, 100n * unit] }))
		const game = { abi: gameArtifact.abi, address: await fixture.owner().readContract({ ...pool(), functionName: 'escalationGame' }) }
		const end = await fixture.owner().readContract({ ...game, functionName: 'getEscalationGameEndDate' })
		await fixture.base.mockWindow.setTime(end + 60n)
		return game
	}

	test('redeeming with no winning shares pays nothing and reports the remaining figures', async () => {
		await fixture.prepare()
		await fixture.mint(unit)
		await finalize()
		const ledger = pool().address
		const before = await readQuestionSnapshot(fixture.owner(), ledger)
		const hash = await redeemShares(fixture.owner(), ledger)
		const events = (await fixture.owner().getTransactionReceipt({ hash })).logs.flatMap(log => (log.address.toLowerCase() === ledger.toLowerCase() ? [decodeEventLog({ abi: poolArtifact.abi, topics: log.topics, data: log.data })] : []))
		expect(events.map(event => event.eventName)).toEqual(['SharesRedeemed', 'QuestionAccountingCheckpoint'])
		expect(events[0]?.args).toMatchObject({ winningSharesBurnedAttoShares: 0n, settlementRedeemedRawCollateral: 0n, resultingShareTokenSupplyAttoShares: unit, resultingSettlementRawCollateral: before.questionCash })
		expect(await readQuestionSnapshot(fixture.owner(), ledger)).toEqual(before)
	})

	test('allows the final pre-end mint at end minus one second', async () => {
		await fixture.prepare()
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 600n)
		await fixture.refreshPrice()
		const collateral = await fixture.other().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const services = await fixture.other().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		await approveToken(fixture.other(), collateral, services)
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 2n)
		await fixture.mint(unit)
		expect(await fixture.base.mockWindow.getTime()).toBe(fixture.base.questionData.endTime - 1n)
		expect(await supply()).toBe(unit)
	})

	test.each([0n, 1n])('rejects minting at question end plus %s seconds before any report', async offset => {
		await fixture.prepare()
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime - 600n)
		await fixture.refreshPrice()
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + offset)
		await expect(fixture.mint(unit)).rejects.toThrow('Question ended')
		expect(await supply()).toBe(0n)
		expect(await demand()).toBe(0n)
	})

	test('question end alone does not release the capital backing outstanding shares', async () => {
		await fixture.prepare(1_000n * unit, 10n * unit)
		await fixture.mint(8n * unit)
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await fixture.refreshPrice()
		await fixture.authorize(0n)
		expect(await demand()).toBeGreaterThan(0n)
		await expect(withdraw(1_000n * unit)).rejects.toThrow('Owner collateral too low')
		expect(await supply()).toBeGreaterThan(0n)
	})

	test('finality releases owner principal while preserving outstanding winning shares and reporter claims', async () => {
		await fixture.prepare(1_000n * unit, 10n * unit)
		await fixture.mint(8n * unit)
		const game = await finalize()
		await fixture.refreshPrice()
		await expect(withdraw(1_000n * unit)).rejects.toThrow('Owner collateral too low')
		const settlement = await fixture.owner().readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralCustody' })
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: settlementArtifact.abi, address: settlement, functionName: 'finalizeQuestion', args: [fixture.base.genesisUniverse, fixture.base.questionId] }))
		await fixture.authorize(0n)
		const beforeSupply = await supply()
		const token = getRepTokenAddress(fixture.base.genesisUniverse)
		const before = await getERC20Balance(fixture.owner(), token, fixture.owner().account.address)
		await withdraw(1_000n * unit)
		expect(await getERC20Balance(fixture.owner(), token, fixture.owner().account.address)).toBe(before + 1_000n * unit)
		expect(await demand()).toBe(0n)
		expect(await supply()).toBe(beforeSupply)
		// Reporting uses wallet REP; it neither escrows nor delays another owner's principal.
		expect(await fixture.owner().readContract({ ...game, functionName: 'getDisputeBackingAttoRep' })).toBe(100n * unit)
		await expect(withdraw(1n)).rejects.toThrow('Insufficient owner principal')
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ ...pool(), functionName: 'withdrawFromEscalationGame', args: [QuestionOutcome.Yes, [0n]] }))
		await redeemShares(fixture.other(), pool().address)
		const shares = await balanceOfShares(fixture.other(), fixture.poolFor(fixture.base.questionId).shareToken, fixture.base.genesisUniverse, fixture.other().account.address)
		expect(shares[QuestionOutcome.Yes]).toBe(0n)
		expect(await supply()).toBe(0n)
	})
})
