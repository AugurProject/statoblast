import { describe, expect, test } from 'bun:test'
import { TransactionLookupNotFoundError } from '@zoltar/core-shared/evm/ethereum'
import type { Hex, TransactionReceipt } from '../src/ethereum.ts'
import { isReceiptNotFound, readReceiptOrMissing } from '../src/execution/receipt-quorum.ts'

const hash: Hex = `0x${'ab'.repeat(32)}`

function receipt(blockNumber: bigint): TransactionReceipt {
	return {
		blockHash: `0x${'cd'.repeat(32)}`,
		blockNumber,
		contractAddress: undefined,
		cumulativeGasUsed: 21_000n,
		effectiveGasPrice: 1n,
		from: `0x${'11'.repeat(20)}`,
		gasUsed: 21_000n,
		logs: [],
		logsBloom: `0x${'00'.repeat(256)}`,
		status: 'success',
		to: `0x${'22'.repeat(20)}`,
		transactionHash: hash,
		transactionIndex: 0n,
		type: 'eip1559',
	}
}

function notFound() {
	const error = new Error(`Transaction receipt with hash "${hash}" could not be found. The Transaction may not be processed on a chain yet.`)
	error.name = 'TransactionReceiptNotFoundError'
	return error
}

const reader = (lookup: () => Promise<TransactionReceipt>) => ({ getTransactionReceipt: lookup })

describe('receipt lookup', () => {
	test('recognizes every receipt-not-found shape the bots encounter', () => {
		const named = new Error('lookup failed')
		named.name = 'TransactionReceiptNotFoundError'
		expect(isReceiptNotFound(named)).toBe(true)
		expect(isReceiptNotFound(new TransactionLookupNotFoundError('receipt', hash))).toBe(true)
		expect(isReceiptNotFound(new TransactionLookupNotFoundError('transaction', hash))).toBe(false)
		expect(isReceiptNotFound(notFound())).toBe(true)
		expect(isReceiptNotFound(new Error('Transaction receipt not found'))).toBe(true)
		expect(isReceiptNotFound(new Error('Transaction with hash "0x01" could not be found.'))).toBe(true)
		expect(isReceiptNotFound(new Error('connection refused'))).toBe(false)
		expect(isReceiptNotFound('could not be found')).toBe(false)
	})

	test('reads a missing receipt as undefined and rethrows other lookup failures', async () => {
		expect(
			await readReceiptOrMissing(
				reader(async () => receipt(1n)),
				hash,
			),
		).toEqual(receipt(1n))
		expect(
			await readReceiptOrMissing(
				reader(async () => Promise.reject(notFound())),
				hash,
			),
		).toBeUndefined()
		await expect(
			readReceiptOrMissing(
				reader(async () => Promise.reject(new Error('connection refused'))),
				hash,
			),
		).rejects.toThrow('connection refused')
	})
})
