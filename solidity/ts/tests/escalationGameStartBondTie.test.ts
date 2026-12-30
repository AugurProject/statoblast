import { describe, expect, test } from 'bun:test'
import { statoblast_questions_QuestionLedger_QuestionLedger as poolArtifact } from '../types/contractArtifact'
import { writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { approveToken } from '../testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../testSupport/simulator/utils/contracts/zoltar'
import { createE2E, NO, YES } from './forkLifecycleHarness'
import { useSecurityPoolFixture } from './statoblast/securityPoolFixture'

// A report that would tie the leader is trimmed by one attoREP. Only the first report has a
// minimum, so later reports of any size are accepted through the production question ledger.
describe('escalation game: reports after the first', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const e2e = createE2E(fixture)
	const pool = () => fixture.poolFor(fixture.base.questionId).questionLedger
	const deposit = (sender: WriteClient, outcome: number, amount: bigint) => writeContractAndWait(sender, () => sender.writeContract({ abi: poolArtifact.abi, address: pool(), functionName: 'depositWalletRepToEscalationGame', args: [outcome, amount] }))
	const setup = async () => {
		const rep = getRepTokenAddress(fixture.base.genesisUniverse)
		await fixture.base.mockWindow.setTime(fixture.base.questionData.endTime + 1n)
		for (const index of [0, 1]) await approveToken(e2e.account(index), rep, pool())
		const bond = await fixture.owner().readContract({ abi: poolArtifact.abi, address: pool(), functionName: 'initialEscalationGameDepositAttoRep' })
		return { first: e2e.account(0), second: e2e.account(1), bond }
	}

	test('one that would tie the leader is accepted one attoREP below it', async () => {
		const { first, second, bond } = await setup()
		await deposit(first, NO, 2n * bond)
		const game = e2e.game(await e2e.gameOf(pool()))
		await deposit(second, YES, bond)
		const [acceptedAmount, resultingBalance] = await fixture.owner().readContract({ ...game, functionName: 'previewDepositOnOutcome', args: [YES, bond] })
		expect(acceptedAmount).toBe(bond - 1n)
		expect(resultingBalance).toBe(2n * bond - 1n)
		await deposit(second, YES, bond)
		const balances = await e2e.balances(game.address)
		expect(balances[YES]).toBe(2n * bond - 1n)
		expect(balances[NO]).toBe(2n * bond)
		// The reporter can still top up past the leader.
		await deposit(second, YES, bond)
		expect((await e2e.balances(game.address))[YES]).toBe(3n * bond - 1n)
	})

	test('the configured response window is readable before the first report and matches the game clock', async () => {
		const { first, bond } = await setup()
		const responseWindow = await first.readContract({ abi: poolArtifact.abi, address: pool(), functionName: 'initialReportingResponseWindow' })
		const hash = await deposit(first, NO, 2n * bond)
		const receipt = await first.getTransactionReceipt({ hash })
		const block = await first.getBlock({ blockNumber: receipt.blockNumber })
		const game = e2e.game(await e2e.gameOf(pool()))
		const activation = await first.readContract({ ...game, functionName: 'startTime' })
		expect(responseWindow).toBeGreaterThan(0n)
		expect(activation).toBe(block.timestamp + responseWindow)
	})

	test('are accepted far below the start bond', async () => {
		const { first, second, bond } = await setup()
		await deposit(first, NO, 2n * bond)
		const game = e2e.game(await e2e.gameOf(pool()))
		await deposit(second, YES, 1n)
		await deposit(second, YES, bond - 2n)
		await deposit(first, NO, 1n)
		const balances = await e2e.balances(game.address)
		expect(balances[YES]).toBe(bond - 1n)
		expect(balances[NO]).toBe(2n * bond + 1n)
		await expect(deposit(second, YES, 0n)).rejects.toThrow('Invalid deposit preview')
	})
})
