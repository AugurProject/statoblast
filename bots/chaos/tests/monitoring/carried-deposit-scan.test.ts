import { encodeAbiParameters, zeroAddress, type Address, type Hash } from '@zoltar/bot-shared/ethereum'
import { describe, expect, test } from 'bun:test'
import { scanCarriedDeposits } from '../../src/monitoring/carried-deposit-scan.ts'
import { escalationDepositId } from '../../src/operations/carry-types.ts'
import type { ChaosReadClient } from '../../src/monitoring/discovery-client.ts'

const address = (value: number): Address => `0x${value.toString(16).padStart(40, '0')}`
const wallet = address(1)
const pool = address(2)
const game = address(3)
const sourceGame = address(4)
const questionForker = address(5)
const anchorHash: Hash = `0x${'11'.repeat(32)}`

/** The wallet's 8 attoREP deposit covers 7 to 15 of a 15 attoREP winning side, where rounding makes it 1 attoREP more than a separately floored share. */
function createClient(haircutPaidByFork: boolean, payout = 12n) {
	const read = (request: { address: Address; functionName: string; args?: readonly unknown[] }) => {
		switch (request.functionName) {
			case 'questionLedger':
				return pool
			case 'forkContinuation':
				return request.address === game
			case 'sourceGame':
				return request.address === game ? sourceGame : zeroAddress
			case 'questionForker':
				return questionForker
			case 'getOutcomeState':
				return { balanceAttoRep: request.args?.[0] === 1 ? 15n : 10n }
			case 'getDepositCount':
				return request.args?.[0] === 1 ? 2n : 0n
			case 'getDeposits':
				return [
					{ depositor: address(9), amountAttoRep: 7n, cumulativeAmountAttoRep: 7n },
					{ depositor: wallet, amountAttoRep: 8n, cumulativeAmountAttoRep: 15n },
				]
			case 'isConsumed':
				return false
			case 'systemState':
				return 0
			case 'isEscalationResolved':
				return true
			case 'getFinalQuestionResolution':
			case 'getQuestionOutcome':
				return 1
			case 'getBindingCapitalAttoRep':
				return 10n
			case 'winnerHaircutPaidByFork':
				return haircutPaidByFork
			default:
				throw new Error(`Unexpected read ${request.functionName}`)
		}
	}
	const methods = {
		getBlock: async () => ({ number: 10n, hash: anchorHash }),
		readContract: async (request: Parameters<typeof read>[0]) => read(request),
		simulateContract: async (request: unknown) => {
			expect(request).toMatchObject({ address: game, account: wallet, functionName: 'claimDeposits', args: [[escalationDepositId(sourceGame, 1, 1n)]] })
			return { result: [payout] }
		},
	}
	return new Proxy({} as ChaosReadClient, {
		get(_target, property) {
			if (property === 'getBlock') return methods.getBlock
			if (property === 'readContract') return methods.readContract
			if (property === 'simulateContract') return methods.simulateContract
			throw new Error(`Unexpected client method ${String(property)}`)
		},
	})
}

const scan = (client: ChaosReadClient) => scanCarriedDeposits({ client, escalationGames: [{ pool, escalationGame: game }], wallet, questionForker, anchorBlockNumber: 10n, expectedAnchorHash: anchorHash, maximumItems: 100 })

describe('carried deposit scan', () => {
	test('derives the cumulative payout and burn the contract pays for a deposit that starts mid-curve', async () => {
		const { withdrawals } = await scan(createClient(false))
		expect(withdrawals).toHaveLength(1)
		expect(withdrawals[0]).toMatchObject({ depositIndex: '1', amountAttoRep: String(8n), amountToWithdrawAttoRep: String(12n), burnAmountAttoRep: String(3n), preflightExpectedResult: encodeAbiParameters([{ type: 'uint256[]' }], [[12n]]) })
	})

	test('expects no claim burn once the fork prepaid the haircut', async () => {
		const { withdrawals } = await scan(createClient(true))
		expect(withdrawals[0]).toMatchObject({ amountToWithdrawAttoRep: String(12n), burnAmountAttoRep: String(0n) })
	})

	test('rejects a simulated payout off the cumulative curve', async () => {
		await expect(scan(createClient(false, 11n))).rejects.toThrow('differs from derived economics')
	})
})
