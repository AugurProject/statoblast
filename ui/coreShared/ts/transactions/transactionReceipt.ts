import type { Hash, ReplacementReason, TransactionReceipt } from '@zoltar/core-shared/evm/ethereum'
import type { WriteClient } from '../wallet/chainBackend.js'
import { createTransactionFailureError, transactionReceiptOutcome } from './transactionLifecycle.js'

export type SubmittedTransactionClient<TReceipt extends Pick<TransactionReceipt, 'status'> = TransactionReceipt> = {
	onTransactionSubmitted?: ((hash: Hash, status?: 'pending', replacedHash?: Hash) => void) | undefined
	waitForTransactionReceipt: (...args: Parameters<WriteClient['waitForTransactionReceipt']>) => Promise<TReceipt>
}

export type SubmittedTransactionReceiptOptions = {
	allowRevertedReceipt?: boolean
	onKnownReceipt?: () => void
	onTransactionReplaced?: (hash: Hash, reason: ReplacementReason) => void
}

export async function waitForSubmittedTransactionReceipt<TReceipt extends Pick<TransactionReceipt, 'status'>>(
	client: SubmittedTransactionClient<TReceipt>,
	hash: Hash,
	{ allowRevertedReceipt = false, onKnownReceipt, onTransactionReplaced }: SubmittedTransactionReceiptOptions = {},
): Promise<{ hash: Hash; receipt: TReceipt }> {
	let resolvedHash = hash
	let replacementReason: ReplacementReason | undefined
	const receipt = await client.waitForTransactionReceipt({
		hash,
		onReplaced: replacement => {
			const replacedHash = resolvedHash
			resolvedHash = replacement.transaction.hash
			replacementReason = replacement.reason
			client.onTransactionSubmitted?.(resolvedHash, 'pending', replacedHash)
			onTransactionReplaced?.(resolvedHash, replacement.reason)
		},
	})
	onKnownReceipt?.()
	const outcome = transactionReceiptOutcome(receipt.status, replacementReason)
	if (outcome.status === 'failed' && (outcome.failureKind !== 'reverted' || !allowRevertedReceipt)) throw createTransactionFailureError(outcome.failureKind, outcome.message)
	return {
		hash: resolvedHash,
		receipt,
	}
}
