import { describe, expect, test } from 'bun:test'
import { canonicalBlockHashWithQuorum } from '#execution/execution-orchestration'
import { currentBlockNumberWithQuorum } from '#execution/recovery-support'
import { createPublicClient, type Hex } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'

const endpoints = ['https://one.example', 'https://two.example', 'https://three.example']
const config = { connectivity: { publicRpcUrls: [], readRpcUrl: endpoints[0] ?? '' }, quorumRpcUrls: endpoints.slice(1), rpcQuorum: 2 as const }
const canonical = `0x${'aa'.repeat(32)}` as const
const sibling = `0x${'bb'.repeat(32)}` as const

/** A reader at `head` that knows no later block; `undefined` is a reader that is down. */
function reader(head: bigint | undefined, hash: Hex = canonical) {
	return createPublicClient({
		chain: mainnet,
		transport: custom({
			request: async ({ method, params }) => {
				if (head === undefined) throw new TypeError('fetch failed')
				if (method === 'eth_blockNumber') return `0x${head.toString(16)}`
				if (method !== 'eth_getBlockByNumber' || !Array.isArray(params)) throw new Error(`Unexpected method ${method}`)
				const number = BigInt(String(params[0]))
				return number > head ? null : { hash, number: `0x${number.toString(16)}`, timestamp: '0x1', transactions: [] }
			},
		}),
	})
}

describe('#2036: the head checked before a private submission', () => {
	const quoteBlock = 100n
	const submissionHead = (readers: readonly ReturnType<typeof reader>[]) => currentBlockNumberWithQuorum(readers, config, 'execution submission head')
	const parentHash = (readers: readonly ReturnType<typeof reader>[]) => canonicalBlockHashWithQuorum(readers, endpoints, 'execution submission', quoteBlock, config.rpcQuorum)

	test('treats a reader that is one block behind as lag', async () => {
		for (const readers of [
			[reader(100n), reader(99n), reader(100n)],
			[reader(99n), reader(100n), reader(100n)],
		]) {
			expect(await submissionHead(readers)).toBe(quoteBlock)
			expect(await parentHash(readers)).toBe(canonical)
		}
	})

	test('expires the quote once the quorum has moved on or has not reached it', async () => {
		expect(await submissionHead([reader(101n), reader(101n), reader(100n)])).toBe(101n)
		expect(await submissionHead([reader(100n), reader(99n), reader(99n)])).toBe(99n)
	})

	test('follows the newest reader when the quorum is one', async () => {
		const single = (readers: readonly ReturnType<typeof reader>[]) => currentBlockNumberWithQuorum(readers, { ...config, rpcQuorum: 1 }, 'execution submission head')
		expect(await single([reader(100n), reader(99n)])).toBe(quoteBlock)
		expect(await single([reader(100n), reader(101n)])).toBe(101n)
	})

	test('keeps working without one reader and fails closed without the quorum', async () => {
		expect(await submissionHead([reader(100n), reader(undefined), reader(100n)])).toBe(quoteBlock)
		await expect(submissionHead([reader(100n), reader(undefined), reader(undefined)])).rejects.toThrow('execution submission head')
	})

	test('still rejects a fork at the quote block', async () => {
		const forked = [reader(100n), reader(100n, sibling), reader(100n)]
		expect(await submissionHead(forked)).toBe(quoteBlock)
		await expect(parentHash(forked)).rejects.toThrow('RPC disagreement')
	})
})
