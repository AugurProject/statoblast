import { TransactionLookupNotFoundError } from '@zoltar/core-shared/evm/ethereum'
import type { Hex, TransactionReceipt } from '../ethereum.ts'

type TransactionReceiptReader = {
	getTransactionReceipt: (parameters: { hash: Hex }) => Promise<TransactionReceipt>
}

/**
 * Recognizes a "receipt not found" lookup failure from viem (by error name) or from an RPC or
 * wrapper that only preserves the message, such as `Transaction receipt with hash ... could not be found`.
 */
export function isReceiptNotFound(error: unknown) {
	if (error instanceof TransactionLookupNotFoundError) return error.kind === 'receipt'
	if (!(error instanceof Error)) return false
	if (error.name === 'TransactionReceiptNotFoundError') return true
	const message = error.message.toLowerCase()
	return message.includes('could not be found') || (message.includes('transaction receipt') && message.includes('not found'))
}

export async function readReceiptOrMissing(reader: TransactionReceiptReader, hash: Hex) {
	try {
		return await reader.getTransactionReceipt({ hash })
	} catch (error) {
		if (isReceiptNotFound(error)) return undefined
		throw error
	}
}

export function receiptEvidence(receipt: TransactionReceipt) {
	return {
		blockHash: receipt.blockHash,
		blockNumber: receipt.blockNumber,
		hash: receipt.transactionHash,
		logs: receipt.logs.map(log => ({
			address: log.address,
			data: log.data,
			topics: log.topics,
		})),
		status: receipt.status,
	}
}
