import { statoblast_escalation_EscalationGame_EscalationGame, statoblast_questions_QuestionLedger_QuestionLedger, statoblast_securityPool_SecurityPool_SecurityPool, statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody } from '../../../../types/contractArtifact'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { SystemState } from '../../types/statoblastTypes'
import type { QuestionOutcome } from '../../types/types'
import { MAX_UINT256, HIGH_GAS_SIMULATOR_WRITE_GAS } from '../constants'
import { type ReadClient, type WriteClient, writeContractAndWait } from '../clients'
import { requireAddress, requireBigInt } from '../utilities'
import { depositIdOf } from './escalationGame'

function requireSystemState(value: unknown): SystemState {
	const state = requireBigInt(value, 'System state')
	switch (state) {
		case 0n:
			return SystemState.Operational
		case 1n:
			return SystemState.PoolForked
		case 2n:
			return SystemState.ForkMigration
		default:
			throw new Error(`Unexpected system state: ${state.toString()}`)
	}
}

/** A deposit to claim: its index in the ledger's own game, or the ancestor game that accepted it and its index there. */
type ClaimedDeposit = bigint | { originGame: Address; depositIndex: bigint }

const claimDepositsCall = async (client: ReadClient, questionLedger: Address, outcome: QuestionOutcome | number, deposits: readonly ClaimedDeposit[], gas?: bigint) => {
	const game = await getQuestionLedgersEscalationGame(client, questionLedger)
	const depositIds = deposits.map(deposit => (typeof deposit === 'bigint' ? depositIdOf(game, outcome, deposit) : depositIdOf(deposit.originGame, outcome, deposit.depositIndex)))
	return { abi: statoblast_escalation_EscalationGame_EscalationGame.abi, address: game, functionName: 'claimDeposits', args: [depositIds], ...(gas === undefined ? {} : { gas }) } as const
}

/** Submits a claim of `deposits` on `outcome` from the ledger's game; without `gas`, estimation reports a revert reason. */
export const submitDepositClaims = async (client: WriteClient, questionLedger: Address, outcome: QuestionOutcome | number, deposits: readonly ClaimedDeposit[], gas?: bigint) => await client.writeContract(await claimDepositsCall(client, questionLedger, outcome, deposits, gas))

/** Simulates a claim of `deposits` on `outcome` and returns the REP each one pays. */
export const simulateDepositClaims = async (client: WriteClient, questionLedger: Address, outcome: QuestionOutcome | number, deposits: readonly ClaimedDeposit[], gas?: bigint) => (await client.simulateContract(await claimDepositsCall(client, questionLedger, outcome, deposits, gas))).result

export const claimDeposits = async (client: WriteClient, questionLedger: Address, outcome: QuestionOutcome | number, deposits: readonly ClaimedDeposit[]) => await writeContractAndWait(client, () => submitDepositClaims(client, questionLedger, outcome, deposits, HIGH_GAS_SIMULATOR_WRITE_GAS))

export const mintCompleteSetShares = async (client: WriteClient, questionLedgerAddress: Address, shares: bigint) => {
	return await writeContractAndWait(client, () =>
		client.writeContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'mintCompleteSetShares',
			address: questionLedgerAddress,
			args: [client.account.address, shares],
			value: 0n,
			gas: HIGH_GAS_SIMULATOR_WRITE_GAS,
		}),
	)
}

export const redeemCompleteSet = async (client: WriteClient, questionLedgerAddress: Address, amountAttoShares: bigint) =>
	await writeContractAndWait(client, () =>
		client.writeContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'redeemCompleteSet',
			address: questionLedgerAddress,
			args: [amountAttoShares, 0n, MAX_UINT256],
			gas: HIGH_GAS_SIMULATOR_WRITE_GAS,
		}),
	)

/** The claim ledger's cash, supply and checkpoint time for the question of `questionLedgerAddress`. */
export const readQuestionSnapshot = async (client: ReadClient, questionLedgerAddress: Address, blockNumber?: bigint) => {
	const at = blockNumber === undefined ? {} : { blockNumber }
	const securityPool = await client.readContract({ abi: statoblast_questions_QuestionLedger_QuestionLedger.abi, functionName: 'securityPool', address: questionLedgerAddress, args: [], ...at })
	const custody = await client.readContract({ abi: statoblast_securityPool_SecurityPool_SecurityPool.abi, functionName: 'collateralCustody', address: securityPool, args: [], ...at })
	return await client.readContract({ abi: statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody.abi, functionName: 'snapshotQuestion', address: custody, args: [questionLedgerAddress], ...at })
}

export const getSettlementRawCollateral = async (client: ReadClient, questionLedgerAddress: Address): Promise<bigint> => (await readQuestionSnapshot(client, questionLedgerAddress)).questionCash

export const getShareTokenSupplyAttoShares = async (client: ReadClient, questionLedgerAddress: Address): Promise<bigint> => (await readQuestionSnapshot(client, questionLedgerAddress)).outcomeSupplyAttoShares

export const getSystemState = async (client: ReadClient, questionLedgerAddress: Address): Promise<SystemState> =>
	requireSystemState(
		await client.readContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'systemState',
			address: questionLedgerAddress,
			args: [],
		}),
	)

export const getQuestionLedgersEscalationGame = async (client: ReadClient, questionLedgerAddress: Address): Promise<Address> =>
	requireAddress(
		await client.readContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'escalationGame',
			address: questionLedgerAddress,
			args: [],
		}),
		'Question ledger escalation game',
	)

export const redeemShares = async (client: WriteClient, questionLedgerAddress: Address) =>
	await writeContractAndWait(client, () =>
		client.writeContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'redeemShares',
			address: questionLedgerAddress,
			args: [0n, MAX_UINT256],
			gas: HIGH_GAS_SIMULATOR_WRITE_GAS,
		}),
	)

export const getRepToken = async (client: ReadClient, questionLedgerAddress: Address): Promise<Address> =>
	requireAddress(
		await client.readContract({
			abi: statoblast_questions_QuestionLedger_QuestionLedger.abi,
			functionName: 'repToken',
			address: questionLedgerAddress,
			args: [],
		}),
		'REP token address',
	)
