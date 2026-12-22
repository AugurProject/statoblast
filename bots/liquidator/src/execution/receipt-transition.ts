import { applySecurityPoolFundingEffect } from '#state/security-pool-instructions'
import { decodeEventLog, decodeFunctionData, keccak256, parseTransaction, toHex, type TransactionReceipt } from '@zoltar/bot-shared/ethereum'
import { securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import { recordActivity, resolveRecoveredIntentJournal, saveDurableState, type PendingTransactionIntent, type RuntimeState } from '#state/operator-state'
import { reportOperationOutcomes } from './report-operation-outcomes.ts'
import { validateReceiptExpectation } from '#execution/receipt-validation'
import { FinalizedTakeoverExpired } from '#execution/execution-safety'

const TAKEOVER_REVERT_BUDGET_BLOCKS = 300n
const takenOverTopic = keccak256(toHex('CommitmentTakenOver(uint96,uint96,uint256,uint256)'))
type ReceiptLogs = { logs: readonly Pick<TransactionReceipt['logs'][number], 'address' | 'data' | 'topics'>[] }

/**
 * Every successful takeover moves commitment. A receipt without the matching `CommitmentTakenOver` log from the called
 * ledger is incomplete evidence, so it must not consume the funding journal.
 */
function requireTakeoverTransfer(intent: PendingTransactionIntent, receipt: ReceiptLogs) {
	const transaction = parseTransaction(intent.serializedTransaction)
	const ledger = transaction.to
	if (ledger === undefined || ledger === null || transaction.data === undefined) throw new Error('Missing security pool takeover call')
	const call = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: transaction.data })
	if (call.functionName === 'takeOverBatch') {
		const legs = call.args[0]
		const transfers = receipt.logs.filter(log => sameAddress(log.address, ledger) && log.topics[0] === takenOverTopic)
		// All signed batch legs require a positive reward.
		if (
			transfers.length !== legs.length ||
			!legs.every(({ positionId, request }, index) => {
				const log = transfers[index]
				if (log === undefined) return false
				const event = decodeEventLog({ abi: securityPoolUnderwriterLedgerAbi, data: log.data, topics: log.topics })
				return event.eventName === 'CommitmentTakenOver' && event.args.sourceId === positionId && event.args.commitment > 0n && event.args.commitment <= request.commitment && event.args.takeoverRewardAttoRep >= request.minimumReward
			})
		)
			throw new Error('Missing or inconsistent security pool batch transfer evidence')
		return
	}
	const sourceId = call.functionName === 'takeOverWithBounds' ? call.args[0] : undefined
	const transferred = receipt.logs.some(log => {
		if (!sameAddress(log.address, ledger) || log.topics[0] !== takenOverTopic) return false
		const event = decodeEventLog({ abi: securityPoolUnderwriterLedgerAbi, data: log.data, topics: log.topics })
		return event.eventName === 'CommitmentTakenOver' && (sourceId === undefined || event.args.sourceId === sourceId)
	})
	if (!transferred) throw new Error('Missing security pool takeover transfer evidence')
}

export function applySuccessfulSecurityPoolFunding(state: RuntimeState, intent: PendingTransactionIntent, receipt: ReceiptLogs) {
	const funding = intent.securityPoolFunding
	if (funding === undefined) return
	if (funding.operation === 'consume') requireTakeoverTransfer(intent, receipt)
	state.securityPoolFunding = applySecurityPoolFundingEffect(state.securityPoolFunding ?? {}, funding)
}

export function completeSecurityPoolInstruction(state: RuntimeState, intent: PendingTransactionIntent) {
	const instruction = intent.securityPoolInstruction
	if (instruction !== undefined) state.completedSecurityPoolInstructions = { ...state.completedSecurityPoolInstructions, [instruction.id]: instruction.fingerprint }
}

// Persist removal and activity together before publishing the in-memory transition.
// A failed disk write leaves the original intent retryable.
export async function resolveFinalizedReceipt(path: string, state: RuntimeState, intent: PendingTransactionIntent, receipt: TransactionReceipt, explainTakeoverExpiry?: () => Promise<string | undefined>) {
	if (!state.pendingTransactions.some(pending => pending.hash.toLowerCase() === intent.hash.toLowerCase())) return
	const outcome = validateReceiptExpectation(receipt, intent.receiptExpectation, intent)
	// A lost settlement race is proven by the report itself, so it does not count toward the takeover revert budget.
	const settlement = intent.reportOperations !== undefined
	const mayRescreen = settlement || state.lastExpiredTakeoverBlock === undefined || receipt.blockNumber >= state.lastExpiredTakeoverBlock + TAKEOVER_REVERT_BUDGET_BLOCKS
	const expiredReason = mayRescreen && outcome.type === 'terminal-failure' && intent.kind === 'liquidation' && intent.securityPoolInstruction === undefined ? await explainTakeoverExpiry?.().catch(() => undefined) : undefined
	const next = { ...state, activities: [...state.activities], pendingTransactions: [...state.pendingTransactions] }
	if (expiredReason !== undefined && !settlement) next.lastExpiredTakeoverBlock = receipt.blockNumber
	resolveRecoveredIntentJournal(next, intent.hash, receipt.status)
	// Funding deposited for a takeover stays journaled, and so returnable, until a takeover acquires the target.
	if (outcome.type === 'terminal-success') applySuccessfulSecurityPoolFunding(next, intent, receipt)
	// Consume reverted instructions too: retrying a deliberate financial action requires a new operator instruction.
	completeSecurityPoolInstruction(next, intent)
	const operations = outcome.type === 'terminal-success' ? reportOperationOutcomes(intent, receipt) : undefined
	let result: { message: string; status: 'confirmed' | 'failed' | 'info' } = operations ?? { message: `${intent.label}: completed`, status: 'confirmed' }
	if (outcome.type === 'terminal-failure') result = { message: `${intent.label} failed: ${outcome.reason}`, status: 'failed' }
	recordActivity(next, {
		hash: intent.hash,
		details: expiredReason === undefined || receipt.effectiveGasPrice === undefined ? expiredReason : `${expiredReason}. Gas cost ${receipt.gasUsed * receipt.effectiveGasPrice} attoETH.`,
		kind: intent.kind,
		...result,
	})
	await saveDurableState(path, next)
	state.securityPoolFunding = next.securityPoolFunding
	state.completedSecurityPoolInstructions = next.completedSecurityPoolInstructions
	state.lastExpiredTakeoverBlock = next.lastExpiredTakeoverBlock
	state.activities = next.activities
	state.pendingTransactions = next.pendingTransactions
	if (expiredReason !== undefined) throw new FinalizedTakeoverExpired(expiredReason)
	if (outcome.type === 'terminal-failure') throw new Error(`${intent.label} failed: ${outcome.reason}`)
}
