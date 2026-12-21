import { beforeEach, describe, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import assert from '../../testSupport/simulator/utils/assert'
import type { AnvilWindowEthereum } from '../../testSupport/simulator/AnvilWindowEthereum'
import { writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { DAY } from '../../testSupport/simulator/utils/constants'
import { QuestionOutcome } from '../../testSupport/simulator/types/types'
import { getBalances } from '../../testSupport/simulator/utils/contracts/escalationGame'
import { statoblast_escalation_EscalationGame_EscalationGame } from '../../types/contractArtifact'
import { FRESH_FORK_RESPONSE_PERIOD } from './carryHelpers'
import { useEscalationGameFixture } from './fixture'

type GameDeployment = { escalationGameAddress: Address; testQuestionLedgerAddress: Address }

// Settlement reserves what the winning deposits are owed and burns the rest from totals alone. No number of
// unclaimed deposits, however small, can delay it, make it dearer or leave it short.
describe('Escalation Game: aggregate settlement with tiny deposits', () => {
	const fixture = useEscalationGameFixture()
	const { reportBond, deployEscalationGameTestQuestionLedger, deployForkContinuationEscalationGame, resumeEscalationFromFork, depositOnOutcomeViaProofTestQuestionLedger, claimCarriedDepositViaTestQuestionLedger, claimLocalDepositViaTestQuestionLedger } = fixture
	const abi = statoblast_escalation_EscalationGame_EscalationGame.abi
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	beforeEach(() => {
		mockWindow = fixture.mockWindow
		client = fixture.client
	})

	const deposit = (game: GameDeployment, outcome: QuestionOutcome, amount: bigint) => depositOnOutcomeViaProofTestQuestionLedger(game.testQuestionLedgerAddress, client.account.address, outcome, amount)
	const continueFrom = async (source: GameDeployment) => {
		const child = await deployForkContinuationEscalationGame(-FRESH_FORK_RESPONSE_PERIOD, { source: source.escalationGameAddress })
		await resumeEscalationFromFork(child.escalationGameAddress)
		return child
	}
	const finalize = async (game: GameDeployment) => await mockWindow.setTime((await client.readContract({ abi, address: game.escalationGameAddress, functionName: 'getEscalationGameEndDate' })) + DAY)
	const custody = (game: GameDeployment) => client.readContract({ abi, address: game.escalationGameAddress, functionName: 'getDisputeBackingAttoRep' })
	const reserve = (game: GameDeployment) => client.readContract({ abi, address: game.escalationGameAddress, functionName: 'winningReserveAttoRep' })
	const settle = async (game: GameDeployment) => await client.getTransactionReceipt({ hash: await writeContractAndWait(client, () => client.writeContract({ abi, address: game.escalationGameAddress, functionName: 'settleGame' })) })

	/** A final continuation whose sides each total the same, split into `pieces` one-attoREP deposits plus the rest. */
	const settleSplitContinuation = async (pieces: number) => {
		const source = await deployEscalationGameTestQuestionLedger()
		await deposit(source, QuestionOutcome.Yes, 20n * reportBond)
		for (const outcome of [QuestionOutcome.No, QuestionOutcome.Yes]) {
			for (let index = 0; index < pieces; index++) await deposit(source, outcome, 1n)
			await deposit(source, outcome, 10n * reportBond - BigInt(pieces))
		}
		const child = await continueFrom(source)
		for (const outcome of [QuestionOutcome.No, QuestionOutcome.Yes]) {
			for (let index = 0; index < pieces; index++) await deposit(child, outcome, 1n)
			await deposit(child, outcome, 5n * reportBond - BigInt(pieces))
		}
		assert.deepStrictEqual(await getBalances(client, child.escalationGameAddress), { invalid: 0n, yes: 35n * reportBond, no: 15n * reportBond })
		await finalize(child)
		return { source, child, receipt: await settle(child) }
	}

	test('settling a continuation costs the same however many tiny deposits are unclaimed', async () => {
		const [few, many] = [await settleSplitContinuation(1), await settleSplitContinuation(20)]
		// Addresses and amounts in calldata and storage differ by at most a few nonzero bytes.
		const difference = many.receipt.gasUsed - few.receipt.gasUsed
		assert.ok((difference < 0n ? -difference : difference) < 100n, `settlement gas moved by ${difference}`)
		for (const { child } of [few, many]) {
			assert.strictEqual(await custody(child), 50n * reportBond)
			assert.strictEqual(await reserve(child), 50n * reportBond)
		}
	})

	test('every tiny winner of a repeatedly forked game is paid in full after the surplus is burned, in any order', async () => {
		const root = await deployEscalationGameTestQuestionLedger()
		// Uneven amounts make each claim round; a binding capital that is not a multiple of five leaves surplus dust.
		for (const [outcome, amount] of [
			[QuestionOutcome.Yes, 7n * reportBond + 3n],
			[QuestionOutcome.Yes, 1n],
			[QuestionOutcome.No, 9n * reportBond + 1n],
			[QuestionOutcome.Yes, 2n],
		] as const)
			await deposit(root, outcome, amount)
		const middle = await continueFrom(root)
		for (const [outcome, amount] of [
			[QuestionOutcome.No, 1n],
			[QuestionOutcome.Yes, 5n * reportBond + 7n],
			[QuestionOutcome.Invalid, 1n],
		] as const)
			await deposit(middle, outcome, amount)
		const last = await continueFrom(middle)
		for (const [outcome, amount] of [
			[QuestionOutcome.Yes, 1n],
			[QuestionOutcome.No, 2n * reportBond],
			[QuestionOutcome.Yes, 4n * reportBond + 5n],
			[QuestionOutcome.Invalid, 3n * reportBond],
		] as const)
			await deposit(last, outcome, amount)
		const balances = await getBalances(client, last.escalationGameAddress)
		assert.deepStrictEqual(balances, { invalid: 3n * reportBond + 1n, yes: 16n * reportBond + 19n, no: 11n * reportBond + 2n })
		const inCustody = balances.invalid + balances.yes + balances.no
		assert.strictEqual(await custody(last), inCustody)
		await finalize(last)

		const owed = balances.yes + (balances.no * 3n) / 5n + (balances.no * 2n) / 5n
		await settle(last)
		assert.strictEqual(await custody(last), owed, 'only the winner reserve stays')
		await assert.rejects(client.simulateContract({ abi, address: last.escalationGameAddress, functionName: 'sweepResidualRepToQuestionLedger' }), /No sweepable REP/)

		const carried = (origin: GameDeployment, index: bigint) => () => claimCarriedDepositViaTestQuestionLedger(last.testQuestionLedgerAddress, origin.escalationGameAddress, QuestionOutcome.Yes, index)
		const local = (index: bigint, outcome = QuestionOutcome.Yes) => claimLocalDepositViaTestQuestionLedger(last.testQuestionLedgerAddress, index, outcome)
		for (const claim of [() => local(1n), carried(root, 2n), carried(middle, 0n), () => local(0n), carried(root, 0n), carried(root, 1n)]) {
			// A losing claim in between pays nothing and takes nothing from the winners.
			const before = await custody(last)
			await local(0n, QuestionOutcome.No)
			assert.strictEqual(await custody(last), before)
			await claim()
			assert.strictEqual(await custody(last), await reserve(last), 'custody and reserve fall together')
		}
		assert.strictEqual(await custody(last), 0n, 'the claims spend the reserve exactly')
	})
})
