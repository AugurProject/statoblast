import { winningPayout } from '../../../augurScan/src/claim-payout'
import { beforeEach, describe, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import assert from '../testSupport/simulator/utils/assert'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import type { WriteClient } from '../testSupport/simulator/utils/clients'
import { DAY } from '../testSupport/simulator/utils/constants'
import { getActivationTime, getBalances, getEscalationGameDeposits, readCarryTotal } from '../testSupport/simulator/utils/contracts/escalationGame'
import { QuestionOutcome } from '../testSupport/simulator/types/types'
import { test_statoblast_EscalationGameMathHarness_EscalationGameMathHarness as mathHarnessArtifact, statoblast_escalation_EscalationGame_EscalationGame, test_statoblast_EscalationGameProofTestQuestionLedger_EscalationGameProofTestQuestionLedger as escalationGameProofTestPoolArtifact } from '../types/contractArtifact'
import { computeEscalationCurveAttoRep, computeEscalationFinalityElapsed, ESCALATION_DURATION, getWinningEscalationDepositClaim, getWinningEscalationDepositClaimAmount, projectEscalationDeposit, projectEscalationEndTime } from '@zoltar/statoblast-shared/escalationGame/escalationMath'
import { requireContractAddress } from './escalationGame/carryHelpers'
import { useEscalationGameFixture } from './escalationGame/fixture'

describe('Escalation math parity', () => {
	const fixture = useEscalationGameFixture()
	const { reportBond, nonDecisionThresholdAttoRep, recursiveResolutionTargetCost, deployEscalationGameWithProofPool, deployEscalationGameTestQuestionLedger, deployForkContinuationEscalationGame, depositOnOutcomeViaTestQuestionLedger, claimCarriedDepositViaTestQuestionLedger, advanceForkContinuationPastStart } = fixture
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	const readBindingCapital = async (escalationGame: `0x${string}`) =>
		await client.readContract({
			abi: statoblast_escalation_EscalationGame_EscalationGame.abi,
			address: escalationGame,
			functionName: 'getBindingCapitalAttoRep',
			args: [],
		})

	const readEscalationEndDate = async (escalationGame: `0x${string}`) =>
		await client.readContract({
			abi: statoblast_escalation_EscalationGame_EscalationGame.abi,
			address: escalationGame,
			functionName: 'getEscalationGameEndDate',
			args: [],
		})

	const readPreviewDepositOnOutcome = async (escalationGame: `0x${string}`, outcome: QuestionOutcome, amountAttoRep: bigint) =>
		await client.readContract({
			abi: statoblast_escalation_EscalationGame_EscalationGame.abi,
			address: escalationGame,
			functionName: 'previewDepositOnOutcome',
			args: [outcome, amountAttoRep],
		})

	const startEscalationFromFork = async (escalationGameAddress: Address, elapsedAtFork: bigint) => await fixture.startEscalationFromFork(escalationGameAddress, reportBond, nonDecisionThresholdAttoRep, elapsedAtFork)

	beforeEach(() => {
		mockWindow = fixture.mockWindow
		client = fixture.client
	})

	test('a continuation keeps its source start time, including activation delay still pending', async () => {
		const { escalationGameAddress, testQuestionLedgerAddress } = await deployEscalationGameWithProofPool()
		await startEscalationFromFork(escalationGameAddress, -3n * DAY)
		const sourceStart = await client.readContract({ abi: escalationGameProofTestPoolArtifact.abi, address: testQuestionLedgerAddress, functionName: 'startTime' })
		assert.strictEqual(await client.readContract({ abi: statoblast_escalation_EscalationGame_EscalationGame.abi, address: escalationGameAddress, functionName: 'startTime' }), sourceStart)
		assert.strictEqual(await client.readContract({ abi: statoblast_escalation_EscalationGame_EscalationGame.abi, address: escalationGameAddress, functionName: 'requiredSupportAttoRep' }), 0n)
	})

	test('scanner and shared payouts match the Solidity escalation math', async () => {
		const hash = await client.sendTransaction({ data: `0x${mathHarnessArtifact.evm.bytecode.object}` })
		const receipt = await client.waitForTransactionReceipt({ hash })
		const mathHarness = requireContractAddress(receipt.contractAddress, 'Escalation math harness')
		const abi = mathHarnessArtifact.abi
		for (const [amount, cumulative, binding, winningBalance] of [
			[33n, 75n, 100n, 160n],
			[8n, 15n, 10n, 15n],
			[77n, 160n, 100n, 160n],
			[1n, 1000n, 0n, 1000n],
			[7n * 10n ** 18n + 1n, 19n * 10n ** 18n + 3n, 11n * 10n ** 18n, 20n * 10n ** 18n],
		] as const) {
			const expected = await client.readContract({ abi, address: mathHarness, functionName: 'computeWinningWithdrawal', args: [amount, cumulative, binding, winningBalance] })
			const scanner = winningPayout({ amount, cumulative, binding, winningBalance })
			assert.strictEqual(scanner.payout, expected.amountToWithdrawAttoRep)
			assert.strictEqual(scanner.burn, expected.burnAmountAttoRep)
			assert.deepStrictEqual(getWinningEscalationDepositClaim({ depositAmountAttoRep: amount, cumulativeAmountAttoRep: cumulative, bindingCapitalAttoRep: binding, winningOutcomeBalanceAttoRep: winningBalance }), { payoutAttoRep: expected.amountToWithdrawAttoRep, haircutAttoRep: expected.burnAmountAttoRep })
		}
	})

	test('shared finality cutoffs match deployed forward-curve deadlines', async () => {
		for (const binding of [reportBond, 7n * reportBond, 11n * reportBond, nonDecisionThresholdAttoRep - 1n]) {
			const { escalationGameAddress: game, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
			await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, binding + reportBond)
			await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, binding)
			assert.strictEqual(await readBindingCapital(game), binding)
			const elapsed = computeEscalationFinalityElapsed(reportBond, nonDecisionThresholdAttoRep, binding)
			assert.strictEqual(await readEscalationEndDate(game), (await getActivationTime(client, game)) + elapsed)
			const curve = (time: bigint) => client.readContract({ abi: statoblast_escalation_EscalationGame_EscalationGame.abi, address: game, functionName: 'computeIterativeAttritionCostAttoRep', args: [time] })
			assert.ok((await curve(elapsed)) <= binding, 'the scheduled second must remain unresolved')
			assert.ok((await curve(elapsed + 1n)) > binding, 'the next second must strictly cross binding capital')
		}
	})

	test('the shared projection and the contract preview agree on offers around every limit below the start bond', async () => {
		const { escalationGameAddress: game, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, nonDecisionThresholdAttoRep - 1n)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, 1n)
		const balances = await getBalances(client, game)
		for (const [outcome, key, amount, acceptedAmount] of [
			[QuestionOutcome.Yes, 'yes', 0n, undefined],
			[QuestionOutcome.Yes, 'yes', 1n, 1n],
			// Only one attoREP of room is left on Yes.
			[QuestionOutcome.Yes, 'yes', reportBond, 1n],
			[QuestionOutcome.No, 'no', 1n, 1n],
			[QuestionOutcome.Invalid, 'invalid', 1n, 1n],
			[QuestionOutcome.No, 'no', reportBond - 1n, reportBond - 1n],
		] as const) {
			const projection = projectEscalationDeposit({ amountAttoRep: amount, balancesAttoRep: [balances.invalid, balances.yes, balances.no], nonDecisionThresholdAttoRep, outcome: key, startBondAttoRep: reportBond })
			assert.strictEqual(projection?.acceptedAmountAttoRep, acceptedAmount)
			if (acceptedAmount === undefined) await assert.rejects(readPreviewDepositOnOutcome(game, outcome, amount), /Invalid deposit preview/)
			else assert.strictEqual((await readPreviewDepositOnOutcome(game, outcome, amount))[0], acceptedAmount)
		}
	})

	test('shared deposit projection matches previewDepositOnOutcome and projected end time', async () => {
		const { escalationGameAddress: escalationGame, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 9n * reportBond)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, 6n * reportBond)

		const balances = await getBalances(client, escalationGame)
		const requestedAmount = 8n * reportBond
		const projection = projectEscalationDeposit({
			amountAttoRep: requestedAmount,
			balancesAttoRep: [balances.invalid, balances.yes, balances.no],
			nonDecisionThresholdAttoRep,
			outcome: 'invalid',
			startBondAttoRep: reportBond,
		})
		assert.ok(projection !== undefined, 'shared projection should accept this deposit')
		if (projection === undefined) return

		const [acceptedAmount, resultingCumulativeAmount] = await readPreviewDepositOnOutcome(escalationGame, QuestionOutcome.Invalid, requestedAmount)
		assert.strictEqual(acceptedAmount, projection.acceptedAmountAttoRep, 'accepted amount should match previewDepositOnOutcome')
		assert.strictEqual(resultingCumulativeAmount, projection.projectedBalancesAttoRep[0], 'projected invalid balance should match preview cumulative amount')

		const activationTime = await getActivationTime(client, escalationGame)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Invalid, acceptedAmount)
		const expectedEndTime = activationTime + computeEscalationFinalityElapsed(reportBond, nonDecisionThresholdAttoRep, await readBindingCapital(escalationGame))
		assert.strictEqual(await readEscalationEndDate(escalationGame), expectedEndTime, 'shared projected end time should match the contract after the same deposit')
	})

	test('shared projection matches the curve deadline after a change of leader and a below-curve deposit', async () => {
		const { escalationGameAddress: escalationGame, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 9n * reportBond)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, 6n * reportBond)
		const activationTime = await getActivationTime(client, escalationGame)
		const project = (balances: Awaited<ReturnType<typeof getBalances>>, outcome: 'invalid' | 'no', amountAttoRep: bigint) => projectEscalationDeposit({ amountAttoRep, balancesAttoRep: [balances.invalid, balances.yes, balances.no], nonDecisionThresholdAttoRep, outcome, startBondAttoRep: reportBond })

		// No takes the lead shortly before the curve deadline its own stake set.
		await mockWindow.setTime((await readEscalationEndDate(escalationGame)) - 100n)
		const leadProjection = project(await getBalances(client, escalationGame), 'no', 4n * reportBond)
		assert.ok(leadProjection !== undefined)
		if (leadProjection === undefined) return
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, 4n * reportBond)
		const projectedEndTime = projectEscalationEndTime({ activationTime, balancesAttoRep: leadProjection.projectedBalancesAttoRep, nonDecisionThresholdAttoRep, startBondAttoRep: reportBond })
		assert.strictEqual(projectedEndTime, activationTime + computeEscalationFinalityElapsed(reportBond, nonDecisionThresholdAttoRep, 9n * reportBond), 'the deadline is the curve crossing of the new binding capital')
		assert.strictEqual(await readEscalationEndDate(escalationGame), projectedEndTime, 'shared projected end time should match the contract after a change of leader')

		// Before that deadline a start-bond deposit far below the curve is accepted.
		await mockWindow.setTime(projectedEndTime - 60n)
		const balances = await getBalances(client, escalationGame)
		assert.ok(computeEscalationCurveAttoRep(reportBond, nonDecisionThresholdAttoRep, projectedEndTime - 60n - activationTime) > 2n * reportBond)
		const smallProjection = project(balances, 'invalid', reportBond)
		assert.ok(smallProjection !== undefined, 'shared projection should accept a start-bond deposit while the game is open')
		const [acceptedAmount, resultingCumulativeAmount] = await readPreviewDepositOnOutcome(escalationGame, QuestionOutcome.Invalid, reportBond)
		assert.strictEqual(acceptedAmount, smallProjection?.acceptedAmountAttoRep)
		assert.strictEqual(resultingCumulativeAmount, smallProjection?.projectedBalancesAttoRep[0])
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Invalid, reportBond)
		assert.strictEqual(await readEscalationEndDate(escalationGame), projectEscalationEndTime({ activationTime, balancesAttoRep: [reportBond, balances.yes, balances.no], nonDecisionThresholdAttoRep, startBondAttoRep: reportBond }))

		// Once the curve passes binding capital the game accepts no deposit.
		await mockWindow.setTime(projectedEndTime + 1n)
		await assert.rejects(readPreviewDepositOnOutcome(escalationGame, QuestionOutcome.Invalid, 8n * reportBond), /Invalid deposit preview/)
	})

	test('shared winning-withdrawal math matches local claimLocalDeposit', async () => {
		const { escalationGameAddress, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 5n * reportBond)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 5n * reportBond)
		await depositOnOutcomeViaTestQuestionLedger(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, 10n * reportBond)

		const activationTime = await getActivationTime(client, escalationGameAddress)
		await mockWindow.setTime(activationTime + ESCALATION_DURATION + 1n)

		const [firstWinningDeposit] = await getEscalationGameDeposits(client, escalationGameAddress, QuestionOutcome.Yes)
		assert.ok(firstWinningDeposit !== undefined, 'expected a winning deposit to claim')
		if (firstWinningDeposit === undefined) return

		const balances = await getBalances(client, escalationGameAddress)
		const sharedWithdrawal = getWinningEscalationDepositClaimAmount({
			bindingCapitalAttoRep: await readBindingCapital(escalationGameAddress),
			cumulativeAmountAttoRep: firstWinningDeposit.cumulativeAmountAttoRep,
			depositAmountAttoRep: firstWinningDeposit.amountAttoRep,
			winningOutcomeBalanceAttoRep: balances.yes,
		})
		const preview = await client.simulateContract({
			abi: escalationGameProofTestPoolArtifact.abi,
			address: testQuestionLedgerAddress,
			functionName: 'claimLocalDeposit',
			args: [0n, QuestionOutcome.Yes],
		})
		const [, claimedAmount, originalDepositAmountAttoRep] = preview.result
		assert.strictEqual(originalDepositAmountAttoRep, firstWinningDeposit.amountAttoRep, 'claim preview should preserve the original winning principal size')
		assert.strictEqual(sharedWithdrawal, claimedAmount, 'shared model should match the contract winning-withdrawal amount')
	})

	test('shared winning-withdrawal math matches carried claim settlement at the reward-cap boundary', async () => {
		const parent = await deployEscalationGameTestQuestionLedger()
		const firstWinningDepositAmount = 2n * reportBond
		const secondWinningDepositAmount = 2n * reportBond
		const losingDepositAmount = 2n * reportBond

		await depositOnOutcomeViaTestQuestionLedger(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, firstWinningDepositAmount)
		await depositOnOutcomeViaTestQuestionLedger(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, secondWinningDepositAmount)
		await depositOnOutcomeViaTestQuestionLedger(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, losingDepositAmount)

		const child = await deployForkContinuationEscalationGame(0n, { source: parent.escalationGameAddress })
		const childBindingCapital = await readBindingCapital(child.escalationGameAddress)
		assert.strictEqual(childBindingCapital, losingDepositAmount, 'child fork should inherit the parent binding-capital depth')
		await advanceForkContinuationPastStart(child.escalationGameAddress, recursiveResolutionTargetCost)

		const secondDeposit = await client.readContract({ abi: statoblast_escalation_EscalationGame_EscalationGame.abi, address: parent.escalationGameAddress, functionName: 'getDeposit', args: [QuestionOutcome.Yes, 1n] })
		const childBalances = await getBalances(client, child.escalationGameAddress)
		const sharedWithdrawal = getWinningEscalationDepositClaimAmount({
			bindingCapitalAttoRep: childBindingCapital,
			depositAmountAttoRep: secondDeposit.amountAttoRep,
			cumulativeAmountAttoRep: secondDeposit.cumulativeAmountAttoRep,
			winningOutcomeBalanceAttoRep: childBalances.yes,
		})
		const preview = await client.simulateContract({
			abi: escalationGameProofTestPoolArtifact.abi,
			address: child.testQuestionLedgerAddress,
			functionName: 'claimCarriedDeposit',
			args: [parent.escalationGameAddress, QuestionOutcome.Yes, 1n],
		})
		const [, claimedAmount, originalDepositAmountAttoRep] = preview.result
		assert.strictEqual(originalDepositAmountAttoRep, secondDeposit.amountAttoRep, 'claim preview should preserve the original imported winning principal size')
		assert.strictEqual(sharedWithdrawal, claimedAmount, 'shared model should match carried claim settlement')

		await claimCarriedDepositViaTestQuestionLedger(child.testQuestionLedgerAddress, parent.escalationGameAddress, QuestionOutcome.Yes, 1n)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), firstWinningDepositAmount, 'withdrawing the later carried deposit should leave only the first winning imported principal unresolved')
	})
})
