import { describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact,
	statoblast_securityPool_reporting_SecurityPoolReporterLedger_SecurityPoolReporterLedger as reporterArtifact,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody as settlementArtifact,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	statoblast_tokens_ShareToken_ShareToken as shareArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, DAY } from '../../testSupport/simulator/utils/constants'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { createE2E, NO, NONE, YES } from '../forkLifecycleHarness'
import { unit, useSecurityPoolFixture } from '../statoblast/securityPoolFixture'
import { forkCoordinatorOf } from '../../testSupport/securityPoolModules'

// A late flip must extend all three schedules together: game, settlement and reporter
// custody. No ledger may freeze claims before the honest side's curve-based reply.
describe("a carried game's resumed curve keeps game, claim ledger and reporter ledger in agreement", () => {
	const fixture = useSecurityPoolFixture()
	const e2e = createE2E(fixture)
	const { gameOf, securityPool } = e2e
	const genesis = () => fixture.base.genesisUniverse
	const sourcePool = () => fixture.poolFor(fixture.base.questionId).questionLedger
	const readGame = <const Name extends 'getFinalQuestionResolution' | 'getQuestionResolution' | 'getEscalationGameEndDate' | 'forkResumed' | 'getBindingCapitalAttoRep'>(game: Address, functionName: Name) => fixture.owner().readContract({ ...e2e.game(game), functionName })
	const depositRaw = (sender: WriteClient, pool: Address, outcome: number, amount: bigint) => writeContractAndWait(sender, () => sender.writeContract({ abi: poolArtifact.abi, address: pool, functionName: 'depositWalletRepToEscalationGame', args: [outcome, amount] }))
	// The harness mines every transaction one second after the latest block, so a
	// transaction lands at `timestamp` when the clock is first set to `timestamp - 1`.
	const landNextTransactionAt = (timestamp: bigint) => fixture.base.mockWindow.setTime(timestamp - 1n)
	const latestBlockTimestamp = async () => {
		const block = await fixture.base.mockWindow.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })
		if (typeof block !== 'object' || block === null || !('timestamp' in block) || typeof block.timestamp !== 'string') throw new Error('Latest block has no timestamp')
		return BigInt(block.timestamp)
	}
	/** Yes leads No by 150 to 100 REP, and an unrelated fork stops the game 600 seconds before its deadline. */
	const interruptLateGame = async () => {
		const { mockWindow, questionData } = fixture.base
		await mockWindow.setTime(questionData.endTime + 1n)
		await e2e.deposit(fixture.other(), sourcePool(), YES, 150n * unit)
		await e2e.deposit(fixture.owner(), sourcePool(), NO, 100n * unit)
		const parentEnd = await readGame(await gameOf(sourcePool()), 'getEscalationGameEndDate')
		await mockWindow.setTime(parentEnd - 600n)
		return parentEnd
	}
	const forkUnrelatedAndMaterializeYesChild = async ({ activationDelay = 0n, materializeDelay = 0n } = {}) => {
		const { mockWindow } = fixture.base
		const owner = fixture.owner()
		const forkTime = await e2e.forkOn(owner, genesis(), await e2e.unrelatedQuestion('unrelated fork question'))
		await e2e.migrateWalletRep(owner, genesis(), 1_000_000n * unit, [YES])
		await mockWindow.setTime(forkTime + 63n * DAY + activationDelay)
		const universe = await e2e.startAndActivateBranch(genesis(), YES)
		const activatedAt = await e2e.activationTime(universe)
		if (materializeDelay !== 0n) await mockWindow.setTime((await mockWindow.getTime()) + materializeDelay)
		return { ...(await e2e.materialize(sourcePool(), universe)), forkTime, activatedAt }
	}
	/** Child REP for the honest side, and approvals so that both sides can deposit in consecutive blocks. */
	const fundReplies = async (child: { pool: Address; universe: bigint }) => {
		await e2e.migrateWalletRep(fixture.other(), genesis(), 1_000n * unit, [YES])
		for (const sender of [fixture.owner(), fixture.other()]) await approveToken(sender, getRepTokenAddress(child.universe), child.pool)
	}

	const schedules = async (game: Address, universe: bigint) => {
		const owner = fixture.owner()
		const engine = await owner.readContract({ ...securityPool(), functionName: 'collateralCustody' })
		const claimLedger = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'claimLedger' })
		const collateralStateId = await owner.readContract({ abi: settlementArtifact.abi, address: engine, functionName: 'collateralStateIds', args: [universe] })
		const [question, frozen] = await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'question', args: [collateralStateId, fixture.base.questionId] })
		const reporterLedger = await owner.readContract({ ...securityPool(), functionName: 'reporters' })
		const [reporter, reporterFinal] = await owner.readContract({ abi: reporterArtifact.abi, address: reporterLedger, functionName: 'question', args: [universe, fixture.base.questionId] })
		const gameEnd = await readGame(game, 'getEscalationGameEndDate')
		const native = async (value: bigint | number) => (BigInt(value) === 0n ? 0n : owner.readContract({ ...(await forkCoordinatorOf(owner, securityPool().address)), functionName: 'nativeTimeForSecurityPoolTime', args: [universe, Number(value)] }))
		const liveAt = (timestamp: number) => owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'isLiveAtFork', args: [collateralStateId, fixture.base.questionId, timestamp] })
		const [, activeUnits, , clock] = await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [collateralStateId] })
		const [reserveCash, reserveUnits] = await owner.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'frozenStates', args: [frozen] })
		return {
			liveAt,
			clock: Number(clock),
			activeUnits,
			reserveCash,
			reserveUnits,
			deadline: Number(question.finalAfter),
			gameEnd,
			collateralStateEnd: BigInt(await native(question.finalAfter)),
			reporterEnd: BigInt(await native(reporter.finalAfter)),
			frozen,
			reporterFinal,
			supply: question.outcomeSupplyAttoShares,
		}
	}

	test('a last-second flip extends every schedule and the honest side can reply', async () => {
		const attacker = fixture.owner()
		const honest = fixture.other()
		await fixture.prepare()
		await fixture.mint(10n * unit)
		const parentEnd = await interruptLateGame()
		const child = await forkUnrelatedAndMaterializeYesChild()
		const initial = await schedules(child.game, child.universe)
		expect(initial.collateralStateEnd).toBe(initial.gameEnd)
		expect(initial.reporterEnd).toBe(initial.gameEnd)
		// Activation counts as the branch's first second of security pool time, so the curve resumes one second before it.
		expect(initial.gameEnd).toBe(child.activatedAt - 1n + parentEnd - child.forkTime)
		expect(await readGame(child.game, 'forkResumed')).toBe(true)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(NONE)
		await fundReplies(child)
		await landNextTransactionAt(initial.gameEnd)
		await depositRaw(attacker, child.pool, NO, 51n * unit)
		const flippedAt = await latestBlockTimestamp()
		const afterFlip = await schedules(child.game, child.universe)
		// Raising binding capital preserves a real reply interval in every ledger.
		expect(afterFlip.gameEnd).toBeGreaterThan(initial.gameEnd + DAY)
		expect(flippedAt).toBe(initial.gameEnd)
		expect(await readGame(child.game, 'getBindingCapitalAttoRep')).toBe(150n * unit)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(NONE)
		expect(afterFlip.collateralStateEnd).toBe(afterFlip.gameEnd)
		expect(afterFlip.reporterEnd).toBe(afterFlip.gameEnd)
		expect(afterFlip.frozen).toBe(0n)
		expect(afterFlip.reporterFinal).toBe(false)
		const reporterLedger = await honest.readContract({ ...securityPool(), functionName: 'reporters' })
		await depositRaw(honest, child.pool, YES, 77n * unit)
		const afterReply = await schedules(child.game, child.universe)
		expect(await readGame(child.game, 'getQuestionResolution')).toBe(NONE)
		expect(afterReply.gameEnd).toBeGreaterThanOrEqual(afterFlip.gameEnd)
		expect(afterReply.collateralStateEnd).toBe(afterReply.gameEnd)
		expect(afterReply.reporterEnd).toBe(afterReply.gameEnd)
		expect(afterReply.frozen).toBe(0n)
		expect(afterReply.reporterFinal).toBe(false)
		// A fork up to and including the deadline keeps the claim recoverable. One second later it is final.
		expect(await afterReply.liveAt(afterReply.deadline)).toBe(true)
		expect(await afterReply.liveAt(afterReply.deadline + 1)).toBe(false)
		await fixture.base.mockWindow.setTime(afterReply.gameEnd + 1n)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(BigInt(YES))
		await expect(honest.simulateContract({ abi: poolArtifact.abi, address: child.pool, functionName: 'depositWalletRepToEscalationGame', args: [YES, 500n * unit] })).rejects.toThrow('Invalid deposit preview')
		const shares = { abi: shareArtifact.abi, address: fixture.poolFor(fixture.base.questionId).shareToken }
		await writeContractAndWait(honest, () => honest.writeContract({ ...shares, functionName: 'migrate', args: [fixture.base.genesisUniverse, 1, [1n]] }))
		await writeContractAndWait(honest, () => honest.writeContract({ abi: poolArtifact.abi, address: child.pool, functionName: 'redeemShares', args: [0n, MAX_UINT256] }))
		const final = await schedules(child.game, child.universe)
		// The impaired child pays only burned shares. They left the active basket for a reserve first, and burning them all empties it.
		expect(afterReply.supply).toBeGreaterThan(0n)
		expect(final.supply).toBe(0n)
		expect(final.frozen).not.toBe(0n)
		expect([final.activeUnits, final.reserveCash, final.reserveUnits]).toEqual([0n, 0n, 0n])
		await writeContractAndWait(honest, () => honest.writeContract({ abi: reporterArtifact.abi, address: reporterLedger, functionName: 'checkpoint', args: [child.universe] }))
		expect((await schedules(child.game, child.universe)).reporterFinal).toBe(true)
	})

	test('a last-second flip leaves curve-based reply time when activation is five days late', async () => {
		const attacker = fixture.owner()
		const honest = fixture.other()
		const parentEnd = await interruptLateGame()
		const child = await forkUnrelatedAndMaterializeYesChild({ activationDelay: 5n * DAY })
		// Activation counts as the branch's first second of security pool time, so the curve resumes one second before it.
		const resumedAt = child.activatedAt - 1n
		expect(await readGame(child.game, 'forkResumed')).toBe(true)
		const initialEnd = await readGame(child.game, 'getEscalationGameEndDate')
		expect(initialEnd).toBe(resumedAt + parentEnd - child.forkTime)
		expect(initialEnd - resumedAt).toBeLessThan(600n)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(NONE)

		await fundReplies(child)
		await landNextTransactionAt(initialEnd)
		await depositRaw(attacker, child.pool, NO, 51n * unit)
		expect(await latestBlockTimestamp()).toBe(initialEnd)
		expect(await readGame(child.game, 'getBindingCapitalAttoRep')).toBe(150n * unit)
		const afterFlip = await readGame(child.game, 'getEscalationGameEndDate')
		expect(afterFlip).toBeGreaterThan(initialEnd + DAY)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(NONE)

		// Yes can actually execute its reply in the following block.
		await depositRaw(honest, child.pool, YES, 77n * unit)
		expect(await readGame(child.game, 'getQuestionResolution')).toBe(NONE)
		const finalEnd = await readGame(child.game, 'getEscalationGameEndDate')
		expect(finalEnd).toBeGreaterThanOrEqual(afterFlip)
		await fixture.base.mockWindow.setTime(finalEnd + 1n)
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(BigInt(YES))
		await expect(honest.simulateContract({ abi: poolArtifact.abi, address: child.pool, functionName: 'depositWalletRepToEscalationGame', args: [YES, 1_000n * unit] })).rejects.toThrow('Invalid deposit preview')
	})

	// #1954: the branch clock runs from activation, so a continuation materialized after its inherited deadline has
	// passed there must be final in the game, the claim ledger and the reporter ledger alike, at one deadline.
	test('a late materialization finalizes the game, claim ledger and reporter ledger at one deadline', async () => {
		const honest = fixture.other()
		await fixture.prepare()
		await fixture.mint(10n * unit)
		await interruptLateGame()
		const child = await forkUnrelatedAndMaterializeYesChild({ materializeDelay: 90n * DAY })
		const reporterLedger = await honest.readContract({ ...securityPool(), functionName: 'reporters' })
		await writeContractAndWait(honest, () => honest.writeContract({ abi: reporterArtifact.abi, address: reporterLedger, functionName: 'checkpoint', args: [child.universe] }))
		const late = await schedules(child.game, child.universe)
		expect(await readGame(child.game, 'forkResumed')).toBe(true)
		expect(late.collateralStateEnd).toBe(late.gameEnd)
		expect(late.reporterEnd).toBe(late.gameEnd)
		expect(late.gameEnd).toBeLessThan(await latestBlockTimestamp())
		expect(await readGame(child.game, 'getFinalQuestionResolution')).toBe(BigInt(YES))
		// Unpaid shares stay redeemable, but stop being live fork liabilities after the deadline.
		expect(late.supply).toBeGreaterThan(0n)
		// They leave the active basket at its current rate, still short of their funding target.
		expect(late.frozen).not.toBe(0n)
		expect(late.activeUnits).toBe(0n)
		expect(late.reserveUnits).toBeGreaterThan(0n)
		// Reserve units carry 1e9 fractional precision, and the source was funded at par.
		expect(late.reserveCash).toBeLessThan(late.reserveUnits / 10n ** 9n)
		// The ledger clock stops at a fork, so a clock past the deadline proves no fork preceded this reservation.
		expect(late.clock).toBeGreaterThan(late.deadline)
		expect(await late.liveAt(late.clock)).toBe(false)
		expect(await late.liveAt(late.deadline + 1)).toBe(false)
		expect(late.reporterFinal).toBe(true)
	})
})
