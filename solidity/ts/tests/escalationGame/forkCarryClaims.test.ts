import assert from '../../testSupport/simulator/utils/assert'
import { beforeEach, describe, test } from 'bun:test'
import { decodeEventLog, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import type { AnvilWindowEthereum } from '../../testSupport/simulator/AnvilWindowEthereum'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256, TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { getERC20Balance } from '../../testSupport/simulator/utils/utilities'
import { QuestionOutcome } from '../../testSupport/simulator/types/types'
import { depositIdOf, getActivationTime, getBalances, readCarryTotal, readIsDepositConsumed } from '../../testSupport/simulator/utils/contracts/escalationGame'
import { simulateDepositClaims, submitDepositClaims } from '../../testSupport/simulator/utils/contracts/questionLedger'
import { getRepTokenAddress } from '../../testSupport/simulator/utils/contracts/zoltar'
import { getWinningEscalationDepositClaimAmount } from '@zoltar/statoblast-shared/escalationGame/escalationMath'
import { statoblast_escalation_EscalationGame_EscalationGame, test_statoblast_EscalationGameProofTestQuestionLedger_EscalationGameProofTestQuestionLedger } from '../../types/contractArtifact'
import { isIgnorableLogDecodeError } from '../logDecodeErrors'
import { FRESH_FORK_RESPONSE_PERIOD, ESCALATION_DURATION } from './carryHelpers'
import { useEscalationGameFixture } from './fixture'

describe('Escalation Game: deposit lists and carried claims', () => {
	const fixture = useEscalationGameFixture()
	const {
		readGame,
		reportBond,
		recursiveResolutionTargetCost,
		advanceForkContinuationPastStart,
		resumeEscalationFromFork,
		depositOnOutcome,
		assertEscrowAccounting,
		claimCarriedDeposit,
		claimLocalDeposit,
		assertOutcomeCarryTotalsMatchComponents,
		deployEscalationGameTestQuestionLedger,
		deployForkContinuationEscalationGame,
	} = fixture
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	beforeEach(() => {
		mockWindow = fixture.mockWindow
		client = fixture.client
	})

	const readDeposits = async (game: Address, outcome: QuestionOutcome, start = 0n, count = MAX_UINT256) => await readGame(game, 'getDeposits', [outcome, start, count])
	const readDepositCount = async (game: Address, outcome: QuestionOutcome) => await readGame(game, 'getDepositCount', [outcome])
	const readDeposit = async (game: Address, outcome: QuestionOutcome, index: bigint) => await readGame(game, 'getDeposit', [outcome, index])

	// A child continuing `parent`, resumed and past its curve so `Yes` is final.
	const deployFinalChildOf = async (parent: Address) => {
		const child = await deployForkContinuationEscalationGame(0n, { source: parent })
		await advanceForkContinuationPastStart(child.escalationGameAddress, recursiveResolutionTargetCost)
		return child
	}

	test('each outcome keeps its accepted deposits in arrival order; consumption is tracked separately', async () => {
		const { escalationGameAddress, testQuestionLedgerAddress } = await deployEscalationGameTestQuestionLedger()
		const depositUnit = 2n * reportBond
		const hash = await depositOnOutcome(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, depositUnit)
		await depositOnOutcome(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 2n * depositUnit)
		await depositOnOutcome(testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 3n * depositUnit)
		await depositOnOutcome(testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, depositUnit)
		const depositEvent = (await client.waitForTransactionReceipt({ hash })).logs
			.map(log => {
				try {
					return decodeEventLog({ abi: statoblast_escalation_EscalationGame_EscalationGame.abi, data: log.data, topics: log.topics })
				} catch (error) {
					if (!isIgnorableLogDecodeError(error)) throw error
					return undefined
				}
			})
			.find(log => log?.eventName === 'DepositOnOutcome')
		if (depositEvent?.eventName !== 'DepositOnOutcome') throw new Error('DepositOnOutcome log missing')
		assert.strictEqual(depositEvent.args.depositIndex, 0n, 'the event names the index in the outcome deposit list')
		assert.strictEqual(await readDepositCount(escalationGameAddress, QuestionOutcome.Yes), 3n)
		assert.strictEqual(await readDepositCount(escalationGameAddress, QuestionOutcome.No), 1n)
		assert.strictEqual(await readDepositCount(escalationGameAddress, QuestionOutcome.None), 0n)
		assert.deepStrictEqual(await readDeposits(escalationGameAddress, QuestionOutcome.None), [])
		assert.deepStrictEqual(await readDeposits(escalationGameAddress, QuestionOutcome.Yes), [
			{ depositor: client.account.address, amountAttoRep: depositUnit, cumulativeAmountAttoRep: depositUnit },
			{ depositor: client.account.address, amountAttoRep: 2n * depositUnit, cumulativeAmountAttoRep: 3n * depositUnit },
			{ depositor: client.account.address, amountAttoRep: 3n * depositUnit, cumulativeAmountAttoRep: 6n * depositUnit },
		])
		assert.deepStrictEqual(await readDeposits(escalationGameAddress, QuestionOutcome.Yes, 1n, 1n), [{ depositor: client.account.address, amountAttoRep: 2n * depositUnit, cumulativeAmountAttoRep: 3n * depositUnit }])
		assert.deepStrictEqual(await readDeposits(escalationGameAddress, QuestionOutcome.Yes, 5n, 2n), [])
		await assert.rejects(readDeposit(escalationGameAddress, QuestionOutcome.Yes, 3n), /Bad deposit index/)
		await assertEscrowAccounting(escalationGameAddress, 7n * depositUnit)

		const activationTime = await getActivationTime(client, escalationGameAddress)
		await mockWindow.setTime(activationTime + ESCALATION_DURATION + 1n)
		await claimLocalDeposit(testQuestionLedgerAddress, 1n, QuestionOutcome.Yes)
		assert.strictEqual(await readIsDepositConsumed(client, escalationGameAddress, depositIdOf(escalationGameAddress, QuestionOutcome.Yes, 1n)), true)
		assert.strictEqual(await readIsDepositConsumed(client, escalationGameAddress, depositIdOf(escalationGameAddress, QuestionOutcome.Yes, 0n)), false)
		assert.strictEqual(await readIsDepositConsumed(client, escalationGameAddress, depositIdOf(escalationGameAddress, QuestionOutcome.No, 1n)), false)
		assert.strictEqual((await readDeposit(escalationGameAddress, QuestionOutcome.Yes, 1n)).amountAttoRep, 2n * depositUnit, 'a claim never edits the stored deposit')
		assert.strictEqual(await readCarryTotal(client, escalationGameAddress, QuestionOutcome.Yes), 4n * depositUnit, 'claiming the middle deposit removes only its principal')
		await assertOutcomeCarryTotalsMatchComponents(escalationGameAddress)
	})

	test('an empty fork carry installs and records its source game', async () => {
		const child = await deployForkContinuationEscalationGame(0n, { carryTotals: [0n, 0n, 0n] })
		assert.notStrictEqual(await readGame(child.escalationGameAddress, 'sourceGame'), zeroAddress, 'an empty carry still names its source')
		assert.strictEqual(await readGame(child.escalationGameAddress, 'sourceGame'), child.testQuestionLedgerAddress)
		assert.deepStrictEqual(await readGame(child.escalationGameAddress, 'getCarryTotalsAttoRep'), [0n, 0n, 0n])
	})

	test('a continuation claims each carried deposit by looking it up in its source game', async () => {
		const parent = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcome(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 2n * reportBond)
		await depositOnOutcome(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, reportBond)
		const child = await deployFinalChildOf(parent.escalationGameAddress)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), 3n * reportBond)

		for (const index of [0n, 1n]) {
			const depositId = depositIdOf(parent.escalationGameAddress, QuestionOutcome.Yes, index)
			assert.strictEqual(await readIsDepositConsumed(client, child.escalationGameAddress, depositId), false)
			await claimCarriedDeposit(child.testQuestionLedgerAddress, parent.escalationGameAddress, QuestionOutcome.Yes, index)
			assert.strictEqual(await readIsDepositConsumed(client, child.escalationGameAddress, depositId), true, 'the child records the carried claim')
			assert.strictEqual(await readIsDepositConsumed(client, parent.escalationGameAddress, depositId), false, 'the source game is never written')
		}
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), 0n)
		await assertOutcomeCarryTotalsMatchComponents(child.escalationGameAddress)
	})

	test('a carried deposit larger than the inherited total cannot consume unrelated local principal', async () => {
		// The stand-in source exports a smaller Yes total than the deposit it later reports at index 0.
		const child = await deployForkContinuationEscalationGame(-FRESH_FORK_RESPONSE_PERIOD, { carryTotals: [0n, reportBond, 0n] })
		await writeContractAndWait(client, () =>
			client.writeContract({
				abi: test_statoblast_EscalationGameProofTestQuestionLedger_EscalationGameProofTestQuestionLedger.abi,
				address: child.testQuestionLedgerAddress,
				functionName: 'setStubDeposit',
				args: [QuestionOutcome.Yes, { depositor: client.account.address, amountAttoRep: 3n * reportBond, cumulativeAmountAttoRep: 3n * reportBond }],
			}),
		)
		await resumeEscalationFromFork(child.escalationGameAddress)
		await depositOnOutcome(child.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 2n * reportBond)
		await advanceForkContinuationPastStart(child.escalationGameAddress, recursiveResolutionTargetCost)
		await assert.rejects(claimCarriedDeposit(child.testQuestionLedgerAddress, child.testQuestionLedgerAddress, QuestionOutcome.Yes, 0n), /Carried source low/)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), 3n * reportBond, 'rejection must preserve both inherited and local unresolved principal')
		await claimLocalDeposit(child.testQuestionLedgerAddress, 0n, QuestionOutcome.Yes)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), reportBond, 'the independently funded local deposit must still settle')
		await assertOutcomeCarryTotalsMatchComponents(child.escalationGameAddress)
	})

	test('carried claims reject double claims, bad indexes, foreign games, losing outcomes and claims before finality', async () => {
		const parent = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcome(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 2n * reportBond)
		await depositOnOutcome(parent.testQuestionLedgerAddress, client.account.address, QuestionOutcome.No, reportBond)
		const unrelated = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcome(unrelated.testQuestionLedgerAddress, client.account.address, QuestionOutcome.Yes, 2n * reportBond)

		const child = await deployForkContinuationEscalationGame(0n, { source: parent.escalationGameAddress })
		await assert.rejects(claimCarriedDeposit(child.testQuestionLedgerAddress, parent.escalationGameAddress, QuestionOutcome.Yes, 0n), /Question not final/)
		await advanceForkContinuationPastStart(child.escalationGameAddress, recursiveResolutionTargetCost)

		const claim = (origin: Address, outcome: QuestionOutcome, index: bigint) => claimCarriedDeposit(child.testQuestionLedgerAddress, origin, outcome, index)
		await assert.rejects(claim(parent.escalationGameAddress, QuestionOutcome.No, 0n), /Not winning outcome/)
		await assert.rejects(claim(parent.escalationGameAddress, QuestionOutcome.Yes, 1n), /Bad deposit index/)
		await assert.rejects(claim(unrelated.escalationGameAddress, QuestionOutcome.Yes, 0n), /Not a carried game/)
		// The game's own address names a local deposit, and it has none.
		await assert.rejects(claim(child.escalationGameAddress, QuestionOutcome.Yes, 0n), /Bad deposit index/)
		await assert.rejects(claim(zeroAddress, QuestionOutcome.Yes, 0n), /Not a carried game/)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), 2n * reportBond, 'a rejected claim must preserve the inherited carry total')
		await claim(parent.escalationGameAddress, QuestionOutcome.Yes, 0n)
		await assert.rejects(claim(parent.escalationGameAddress, QuestionOutcome.Yes, 0n), /Deposit settled/)
		assert.strictEqual(await readCarryTotal(client, child.escalationGameAddress, QuestionOutcome.Yes), 0n)
		assert.strictEqual(await readIsDepositConsumed(client, child.escalationGameAddress, depositIdOf(unrelated.escalationGameAddress, QuestionOutcome.Yes, 0n)), false)
	})

	test('one call by a stranger pays local and carried deposits of several owners exactly once each', async () => {
		const [rootOwner, childOwner, localOwner] = [addressString(TEST_ADDRESSES[1]), addressString(TEST_ADDRESSES[2]), addressString(TEST_ADDRESSES[3])]
		const stranger = createWriteClient(mockWindow, TEST_ADDRESSES[4])
		const root = await deployEscalationGameTestQuestionLedger()
		await depositOnOutcome(root.testQuestionLedgerAddress, rootOwner, QuestionOutcome.Yes, 2n * reportBond)
		await depositOnOutcome(root.testQuestionLedgerAddress, localOwner, QuestionOutcome.No, 2n * reportBond)
		const child = await deployForkContinuationEscalationGame(-FRESH_FORK_RESPONSE_PERIOD, { source: root.escalationGameAddress })
		await resumeEscalationFromFork(child.escalationGameAddress)
		await depositOnOutcome(child.testQuestionLedgerAddress, childOwner, QuestionOutcome.Yes, 3n * reportBond)
		const last = await deployForkContinuationEscalationGame(-FRESH_FORK_RESPONSE_PERIOD, { source: child.escalationGameAddress })
		await resumeEscalationFromFork(last.escalationGameAddress)
		await depositOnOutcome(last.testQuestionLedgerAddress, localOwner, QuestionOutcome.Yes, reportBond)
		await advanceForkContinuationPastStart(last.escalationGameAddress, 3n * reportBond)

		const ledger = last.testQuestionLedgerAddress
		// The same index in three games: this game's own deposit and one from each ancestor.
		const claims = [0n, { originGame: root.escalationGameAddress, depositIndex: 0n }, { originGame: child.escalationGameAddress, depositIndex: 0n }]
		const owners = [localOwner, rootOwner, childOwner]
		const { yes, no } = await getBalances(client, last.escalationGameAddress)
		// The game accepted one attoREP less on No, which would otherwise have tied Yes.
		assert.deepStrictEqual([yes, no], [6n * reportBond, 2n * reportBond - 1n])
		const expected = [
			[6n * reportBond, reportBond],
			[2n * reportBond, 2n * reportBond],
			[5n * reportBond, 3n * reportBond],
		].map(([cumulativeAmountAttoRep = 0n, depositAmountAttoRep = 0n]) => getWinningEscalationDepositClaimAmount({ bindingCapitalAttoRep: no, cumulativeAmountAttoRep, depositAmountAttoRep, winningOutcomeBalanceAttoRep: yes }))
		assert.deepStrictEqual(await simulateDepositClaims(stranger, ledger, QuestionOutcome.Yes, claims), expected)

		// One claim that cannot be paid reverts the whole batch.
		await assert.rejects(simulateDepositClaims(stranger, ledger, QuestionOutcome.Yes, [...claims, 0n]), /Deposit settled/)
		await assert.rejects(simulateDepositClaims(stranger, ledger, QuestionOutcome.No, [{ originGame: root.escalationGameAddress, depositIndex: 0n }]), /Not winning outcome/)

		const readWallets = async () => await Promise.all([...owners, stranger.account.address].map(async account => await getERC20Balance(client, getRepTokenAddress(0n), account)))
		const before = await readWallets()
		await writeContractAndWait(stranger, () => submitDepositClaims(stranger, ledger, QuestionOutcome.Yes, claims))
		const after = await readWallets()
		assert.deepStrictEqual(
			after.map((balance, index) => balance - (before[index] ?? 0n)),
			[...expected, 0n],
			'each owner receives its own payout and the caller receives nothing',
		)
		for (const claim of claims) await assert.rejects(submitDepositClaims(stranger, ledger, QuestionOutcome.Yes, [claim]), /Deposit settled/)
		await assertOutcomeCarryTotalsMatchComponents(last.escalationGameAddress)
	})
})
