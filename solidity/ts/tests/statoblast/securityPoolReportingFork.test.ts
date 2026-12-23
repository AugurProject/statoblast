import { writeForkChoice } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import {
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact,
	statoblast_questions_QuestionForker_QuestionForker as forkerArtifact,
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_escalation_EscalationGame_EscalationGame as gameArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
} from '../../types/contractArtifact'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken, getChildUniverseId, getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { getInfraContractAddresses } from '../../testSupport/simulator/utils/contracts/deployStatoblast'
import { addRepToMigrationBalance, splitMigrationRep, forkUniverse, getRepTokenAddress, getUniverseData, getZoltarAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createQuestion } from '../../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { sourceGameOf } from '../../testSupport/securityPoolModules'

describe('Statoblast: native fork reporter registration', () => {
	const fixture = useSecurityPoolFixture({})
	const securityPool = () => ({ abi: securityPoolArtifact.abi, address: fixture.securityPool })
	const sourcePool = () => fixture.poolFor(fixture.base.questionId).questionLedger
	const prepareReport = async (mintAmount = 10n * unit) => {
		await fixture.prepare()
		await fixture.deposit(1_000n * unit, fixture.other())
		await fixture.authorize(200n * unit, fixture.other())
		await fixture.mint(mintAmount)
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		await fixture.refreshPrice()
		await approveToken(fixture.other(), getRepTokenAddress(fixture.base.genesisUniverse), sourcePool())
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: poolArtifact.abi, address: sourcePool(), functionName: 'depositWalletRepToEscalationGame', args: [1, 100n * unit] }))
		const game = await fixture.owner().readContract({ abi: poolArtifact.abi, address: sourcePool(), functionName: 'escalationGame' })
		return game
	}
	const activateUnrelatedFork = async (chosen: boolean, materialize = true, otherChoosesYes = false) => {
		const { base } = fixture
		const owner = fixture.owner()
		const other = fixture.other()
		const question = { ...base.questionData, title: 'Unrelated fork during reporting' }
		await createQuestion(owner, question, base.outcomes)
		await approveToken(owner, getRepTokenAddress(base.genesisUniverse), getZoltarAddress())
		await forkUniverse(owner, base.genesisUniverse, getQuestionId(question, base.outcomes))
		if (otherChoosesYes) {
			await addRepToMigrationBalance(owner, base.genesisUniverse, 3_000n * unit)
			await splitMigrationRep(owner, base.genesisUniverse, 3_000n * unit, [1n])
		}
		const coordinator = await owner.readContract({ ...securityPool(), functionName: 'forkController' })
		await writeContractAndWait(owner, () => writeForkChoice(owner, coordinator, base.genesisUniverse, chosen ? 1n : 2n))
		await writeContractAndWait(other, () => writeForkChoice(other, coordinator, base.genesisUniverse, otherChoosesYes ? 1n : 2n))
		const forkTime = (await getUniverseData(owner, base.genesisUniverse)).forkTime
		await base.mockWindow.setTime(forkTime + 63n * DAY)
		const child = getChildUniverseId(base.genesisUniverse, 1)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: coordinatorArtifact.abi, address: coordinator, functionName: 'startBranch', args: [base.genesisUniverse, 1n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: coordinatorArtifact.abi, address: coordinator, functionName: 'activateBranch', args: [child] }))
		const forker = { abi: forkerArtifact.abi, address: getInfraContractAddresses().questionForker }
		await writeContractAndWait(owner, () => owner.writeContract({ ...forker, functionName: 'materialize', args: [sourcePool(), child, false] }))
		const childPool = await owner.readContract({ ...securityPool(), functionName: 'getQuestionLedger', args: [base.questionId, child] })
		if (materialize) await writeContractAndWait(owner, () => owner.writeContract({ ...forker, functionName: 'materialize', args: [sourcePool(), child, true] }))
		return { child, childPool }
	}

	test.each([false, true])('#1689 public share quote matches same-block redemption after fees (stale: %s)', async stale => {
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const owner = fixture.owner()
		const trader = fixture.other()
		const pool = { abi: poolArtifact.abi, address: sourcePool() }
		const validUntil = await owner.readContract({ abi: capitalArtifact.abi, address: fixture.underwriterLedger, functionName: 'priceValidUntil' })
		const now = (await owner.getBlock()).timestamp
		await fixture.base.mockWindow.setTime(stale ? validUntil + DAY : now + (validUntil - now) / 2n)
		const saved = await fixture.base.mockWindow.anvilSnapshot()
		// The simulator mines a transaction at the parent timestamp plus one, independent of wall time.
		const executionTime = (await trader.getBlock()).timestamp + 1n
		await fixture.base.mockWindow.setTime(executionTime)
		const quote = await trader.readContract({ ...pool, functionName: 'attoSharesToRawCollateral', args: [10n * unit] })
		expect(quote).toBeLessThan(10n * unit)
		const collateral = await trader.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'collateralToken' })
		const balance = await getERC20Balance(trader, collateral, trader.account.address)
		// Include the redemption at the exact quoted timestamp, preserving the
		// quote-versus-execution assertion without imposing a collateral floor.
		await fixture.base.mockWindow.anvilRevert(saved)
		await writeContractAndWait(trader, () => trader.writeContract({ ...pool, functionName: 'redeemCompleteSet', args: [10n * unit, 0n, MAX_UINT256] }))
		expect((await trader.getBlock()).timestamp).toBe(executionTime)
		expect((await getERC20Balance(trader, collateral, trader.account.address)) - balance).toBe(quote)
	})

	test('#1739 sealed active source shares quote no executable proceeds while the child remains funded', async () => {
		await prepareReport()
		const { childPool } = await activateUnrelatedFork(true)
		const owner = fixture.owner()
		expect(await owner.readContract({ abi: poolArtifact.abi, address: sourcePool(), functionName: 'attoSharesToRawCollateral', args: [10n * unit] })).toBe(0n)
		expect(await owner.readContract({ abi: poolArtifact.abi, address: childPool, functionName: 'attoSharesToRawCollateral', args: [10n * unit] })).toBeGreaterThan(0n)
	})

	test('security pool reporter history freezes without the removed standalone fork registry', async () => {
		const game = await prepareReport()
		await activateUnrelatedFork(true)
		expect(await fixture.owner().readContract({ abi: gameArtifact.abi, address: game, functionName: 'getFinalQuestionResolution' })).toBe(3n)
		await expect(fixture.other().writeContract({ abi: poolArtifact.abi, address: sourcePool(), functionName: 'withdrawFromEscalationGame', args: [1, [0n]] })).rejects.toThrow()
	})

	test('a reporter claim finalized before a fork stays live and withdrawable in its parent', async () => {
		const game = await prepareReport()
		const owner = fixture.owner()
		const end = await owner.readContract({ abi: gameArtifact.abi, address: game, functionName: 'getEscalationGameEndDate' })
		await fixture.base.mockWindow.setTime(end + 1n)
		const question = { ...fixture.base.questionData, title: 'Fork after reporter finality' }
		await createQuestion(owner, question, fixture.base.outcomes)
		await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), getZoltarAddress())
		await forkUniverse(owner, fixture.base.genesisUniverse, getQuestionId(question, fixture.base.outcomes))
		await writeContractAndWait(fixture.other(), () => fixture.other().writeContract({ abi: poolArtifact.abi, address: sourcePool(), functionName: 'withdrawFromEscalationGame', args: [1, [0n]] }))
	})

	test('the child game replaces the live reporter source as it starts with the source game', async () => {
		const sourceGame = await prepareReport()
		// Preparing the child in its live universe starts the continuation, installs its carry and registers it.
		const { child, childPool } = await activateUnrelatedFork(true, false)
		const owner = fixture.owner()
		const childGame = await owner.readContract({ abi: poolArtifact.abi, address: childPool, functionName: 'escalationGame' })
		expect(await owner.readContract({ abi: gameArtifact.abi, address: childGame, functionName: 'sourceGame' })).not.toBe(zeroAddress)
		expect(await owner.readContract({ abi: gameArtifact.abi, address: childGame, functionName: 'sourceGame' })).toBe(sourceGame)
		expect(await sourceGameOf(owner, fixture.securityPool, child, fixture.base.questionId)).toBe(childGame)
	})
})
