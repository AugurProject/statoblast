import type { Address, Hex } from '@zoltar/core-shared/evm/ethereum'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { isSolidityBytecodeCoverageEnabled } from '../../coverage/coverageConfig'
import type { AnvilWindowEthereum } from '../AnvilWindowEthereum'

export type SetupTransaction = { readonly from: Address; readonly to: Address; readonly data: Hex }

const TRANSACTIONS_PER_BLOCK = 64
/** Room for a full block of transactions at the harness's default gas limit. Anvil adds up the limits, not the gas used. */
const SHARED_BLOCK_GAS_LIMIT = '0x80000000'

const readStringField = (value: unknown, field: string) => {
	const content = isObjectRecord(value) ? value[field] : undefined
	if (typeof content !== 'string') throw new Error(`Anvil response has no ${field}`)
	return content
}

/**
 * Sends setup transactions many to a block and returns the gas they used. Anvil's cost per block grows with the state
 * it holds, so one block per transaction makes a dense fixture take minutes.
 *
 * Only for setup: transactions in one block share a timestamp. Transactions from one sender run in order, but the order
 * between senders is not defined, so put a transaction that needs another sender's result in a later call.
 */
export async function sendInSharedBlocks(ethereum: AnvilWindowEthereum, transactions: readonly SetupTransaction[]) {
	const receiptOf = async (hash: unknown) => await ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] })
	const gasUsedBy = (receipt: unknown) => BigInt(readStringField(receipt, 'gasUsed'))
	let gasUsed = 0n
	if (isSolidityBytecodeCoverageEnabled()) {
		// Coverage is collected per transaction by the ordinary request path.
		for (const transaction of transactions) gasUsed += gasUsedBy(await receiptOf(await ethereum.request({ method: 'eth_sendTransaction', params: [transaction] })))
		return gasUsed
	}
	const originalGasLimit = readStringField(await ethereum.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }), 'gasLimit')
	await ethereum.request({ method: 'evm_setBlockGasLimit', params: [SHARED_BLOCK_GAS_LIMIT] })
	await ethereum.request({ method: 'evm_setAutomine', params: [false] })
	try {
		for (let start = 0; start < transactions.length; start += TRANSACTIONS_PER_BLOCK) {
			const batch = transactions.slice(start, start + TRANSACTIONS_PER_BLOCK)
			const sent: { hash: unknown; transaction: SetupTransaction }[] = []
			for (const transaction of batch) sent.push({ hash: await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [transaction] }), transaction })
			const latest = BigInt(readStringField(await ethereum.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }), 'timestamp'))
			// Mines the block one second later, as a single transaction would, and keeps the harness clock in step.
			await ethereum.setTime(latest + 1n)
			for (const { hash, transaction } of sent) {
				const receipt = await receiptOf(hash)
				if (receipt === null) throw new Error(`Setup transaction was not mined: ${String(hash)}`)
				if (readStringField(receipt, 'status') !== '0x1') {
					// Replay the call to surface the contract's revert reason.
					await ethereum.request({ method: 'eth_call', params: [transaction, 'latest'] })
					throw new Error(`Setup transaction reverted: ${String(hash)}`)
				}
				gasUsed += gasUsedBy(receipt)
			}
		}
	} finally {
		// A failed batch must not leave transactions for the next test's blocks.
		await ethereum.request({ method: 'anvil_dropAllTransactions', params: [] })
		await ethereum.request({ method: 'evm_setAutomine', params: [true] })
		await ethereum.request({ method: 'evm_setBlockGasLimit', params: [originalGasLimit] })
	}
	return gasUsed
}
