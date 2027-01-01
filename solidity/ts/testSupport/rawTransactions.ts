import { getAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import type { AnvilWindowEthereum } from './simulator/AnvilWindowEthereum'
import { waitForRawReceipt } from './waitForRawReceipt'

type Call = { from: Address; to?: Address | undefined; data: Hex; value?: bigint | undefined }

const requestFor = ({ from, to, data, value }: Call) => ({ from, ...(to === undefined ? {} : { to }), data, value: `0x${(value ?? 0n).toString(16)}`, gas: '0x1000000', gasPrice: '0x0' })

/**
 * Anvil publishes a receipt before it clears the mined transaction from its pool. A transaction sent in between can be
 * given the used nonce, or be queued behind the mined one forever. Sends here are serial, so an empty pool means Anvil is ready.
 */
async function waitForEmptyPool(ethereum: AnvilWindowEthereum) {
	const deadline = performance.now() + 10_000
	while (true) {
		const status = await ethereum.requestRaw({ method: 'txpool_status', params: [] })
		if (typeof status !== 'object' || status === null || !('pending' in status) || !('queued' in status)) throw new Error('Invalid txpool_status response')
		if (status.pending === '0x0' && status.queued === '0x0') return
		if (performance.now() >= deadline) throw new Error(`Anvil's transaction pool did not empty (${JSON.stringify(status)})`)
		await Bun.sleep(1)
	}
}

/**
 * Sends without the wallet client's 100 ms receipt polling and returns the created contract, if any. A failed receipt is
 * replayed for its reason; the receipt, not the replay, decides the outcome.
 */
export async function sendRaw(ethereum: AnvilWindowEthereum, call: Call): Promise<Address | undefined> {
	const request = requestFor(call)
	await waitForEmptyPool(ethereum)
	const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [request] })
	const receipt = await waitForRawReceipt(hash, () => ethereum.requestRaw({ method: 'eth_getTransactionReceipt', params: [hash] }))
	if (receipt.status === '0x1') return 'contractAddress' in receipt && typeof receipt.contractAddress === 'string' ? getAddress(receipt.contractAddress) : undefined
	await ethereum.requestRaw({ method: 'eth_call', params: [request, 'latest'] })
	throw new Error('reverted on chain (replay succeeds)')
}

/** Mines one call at exactly `timestamp`. Unlike `sendRaw`, bytecode coverage also traces the receipt and the replayed revert. */
export async function sendRawAt(ethereum: AnvilWindowEthereum, call: Call & { to: Address }, timestamp: bigint) {
	await ethereum.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${timestamp.toString(16)}`] })
	const request = requestFor(call)
	await waitForEmptyPool(ethereum)
	const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [request] })
	const receipt = await waitForRawReceipt(hash, () => ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] }))
	if (receipt.status === '0x1') return
	await ethereum.request({ method: 'eth_call', params: [request, 'latest'] })
	throw new Error('Transaction reverted without a replayable reason')
}
