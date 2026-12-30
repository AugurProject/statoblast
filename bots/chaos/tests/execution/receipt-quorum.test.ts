import { afterEach, describe, expect, test } from 'bun:test'
import { toHex } from '@zoltar/bot-shared/ethereum'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { assertRequestedTransactionHash } from '../../src/execution/execution-context.ts'
import { includedReceiptWithQuorum } from '../../src/execution/execution-receipts.ts'
import { sender, target, zeroAddress, releaseExecutionFixtures, trackedServerUrl, rpcRequest, receiptTransactionHash, receiptBlockHash, finalityBlockHash, receiptClockTimestamp, environment } from '../support/execution-fixture.ts'

afterEach(releaseExecutionFixtures)

function receiptRpcServer(anchorHead: bigint, receiptVisible: boolean, returnedTransactionHash = receiptTransactionHash, blockTimestamp = receiptClockTimestamp, finalizedHead = anchorHead, headAfterAnchor = anchorHead) {
	const requestedBlockTags: string[] = []
	const requestedMethods: string[] = []
	// The anchor is sampled before the receipt lookups, so a block may land in between.
	let head = anchorHead
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			if (!('method' in body) || typeof body.method !== 'string') {
				return new Response('Expected a JSON-RPC method', { status: 400 })
			}
			requestedMethods.push(body.method)
			const id = 'id' in body ? body.id : 1
			if (body.method === 'eth_chainId') {
				return Response.json({ id, jsonrpc: '2.0', result: '0x1' })
			}
			if (body.method === 'eth_getTransactionReceipt') {
				return Response.json({
					id,
					jsonrpc: '2.0',
					result: receiptVisible
						? {
								blockHash: receiptBlockHash,
								blockNumber: '0x64',
								contractAddress: null,
								cumulativeGasUsed: '0x5208',
								effectiveGasPrice: '0x1',
								from: sender,
								gasUsed: '0x5208',
								logs: [],
								logsBloom: `0x${'00'.repeat(256)}`,
								status: '0x1',
								to: target,
								transactionHash: returnedTransactionHash,
								transactionIndex: '0x0',
								type: '0x2',
							}
						: null,
				})
			}
			if (body.method === 'eth_blockNumber') {
				return Response.json({ id, jsonrpc: '2.0', result: toHex(head) })
			}
			if (body.method === 'eth_getBlockByNumber') {
				if (!('params' in body) || !Array.isArray(body.params) || typeof body.params[0] !== 'string') {
					return new Response('Expected a numeric block request', {
						status: 400,
					})
				}
				requestedBlockTags.push(body.params[0])
				const blockNumber = body.params[0] === 'finalized' ? finalizedHead : BigInt(body.params[0])
				head = headAfterAnchor
				if (blockNumber > head) return Response.json({ id, jsonrpc: '2.0', result: null })
				return Response.json({
					id,
					jsonrpc: '2.0',
					result: {
						baseFeePerGas: '0x1',
						difficulty: '0x0',
						extraData: '0x',
						gasLimit: '0x1c9c380',
						gasUsed: '0x5208',
						hash: blockNumber === 100n ? receiptBlockHash : finalityBlockHash,
						logsBloom: `0x${'00'.repeat(256)}`,
						miner: zeroAddress,
						mixHash: `0x${'00'.repeat(32)}`,
						nonce: '0x0000000000000000',
						number: toHex(blockNumber),
						parentHash: `0x${'44'.repeat(32)}`,
						receiptsRoot: `0x${'55'.repeat(32)}`,
						sha3Uncles: `0x${'66'.repeat(32)}`,
						size: '0x1',
						stateRoot: `0x${'77'.repeat(32)}`,
						timestamp: toHex(blockTimestamp),
						totalDifficulty: '0x0',
						transactions: [],
						transactionsRoot: `0x${'88'.repeat(32)}`,
						uncles: [],
					},
				})
			}
			return new Response(`Unexpected RPC method ${body.method}`, {
				status: 500,
			})
		},
	})
	return {
		requestedBlockTags,
		requestedMethods,
		url: trackedServerUrl(server),
	}
}

describe('transaction receipt quorum', () => {
	test('binds returned transaction objects to the exact requested hash', () => {
		const wrongHash = `0x${'99'.repeat(32)}` as const
		expect(() => assertRequestedTransactionHash(receiptTransactionHash, receiptTransactionHash, 'transaction lookup')).not.toThrow()
		expect(() => assertRequestedTransactionHash(wrongHash, receiptTransactionHash, 'transaction lookup')).toThrow(`returned transaction hash ${wrongHash}, expected ${receiptTransactionHash}`)
	})

	test('accepts two matching current receipts while ignoring a pre-receipt lagging reader', async () => {
		const first = receiptRpcServer(112n, true)
		const second = receiptRpcServer(112n, true)
		const lagging = receiptRpcServer(99n, false)

		const result = await includedReceiptWithQuorum(environment(first.url, second.url, lagging.url), receiptTransactionHash)

		expect(result.observed).toBe(true)
		expect(result.receipt?.transactionHash).toBe(receiptTransactionHash)
		expect(lagging.requestedMethods).toContain('eth_chainId')
		expect(lagging.requestedMethods).toContain('eth_blockNumber')
		expect(lagging.requestedMethods).not.toContain('eth_getTransactionReceipt')
		expect(lagging.requestedMethods).not.toContain('eth_getBlockByNumber')
	})

	test('reports a head that is never below the inclusion block when the receipt lands after the anchor', async () => {
		const first = receiptRpcServer(99n, true, receiptTransactionHash, receiptClockTimestamp, 99n, 100n)
		const second = receiptRpcServer(99n, true, receiptTransactionHash, receiptClockTimestamp, 99n, 100n)

		const result = await includedReceiptWithQuorum(environment(first.url, second.url), receiptTransactionHash)

		expect(result).toMatchObject({ head: 100n, includedBlock: 100n, observed: true, receipt: { transactionHash: receiptTransactionHash } })
	})

	test('accepts canonical inclusion without waiting for the finalized checkpoint', async () => {
		const first = receiptRpcServer(112n, true, receiptTransactionHash, receiptClockTimestamp, 99n)
		const second = receiptRpcServer(112n, true, receiptTransactionHash, receiptClockTimestamp, 99n)
		const result = await includedReceiptWithQuorum(environment(first.url, second.url), receiptTransactionHash)
		expect(result).toMatchObject({ head: 112n, includedBlock: 100n, observed: true, receipt: { transactionHash: receiptTransactionHash } })
		for (const rpc of [first, second]) expect(rpc.requestedBlockTags).not.toContain('finalized')
	})

	test('rejects a receipt quorum whose agreeing latest blocks have old timestamps', async () => {
		const first = receiptRpcServer(112n, true, receiptTransactionHash, 1n)
		const second = receiptRpcServer(112n, true, receiptTransactionHash, 1n)

		await expect(includedReceiptWithQuorum(environment(first.url, second.url), receiptTransactionHash)).rejects.toThrow('seconds old')
		for (const rpc of [first, second]) {
			expect(rpc.requestedMethods).toContain('eth_getBlockByNumber')
			expect(rpc.requestedMethods).not.toContain('eth_getTransactionReceipt')
		}
	})

	test('fails closed when a reader at the receipt block cannot find the receipt', async () => {
		const first = receiptRpcServer(112n, true)
		const second = receiptRpcServer(112n, true)
		const capableMissing = receiptRpcServer(112n, false)

		await expect(includedReceiptWithQuorum(environment(first.url, second.url, capableMissing.url), receiptTransactionHash)).rejects.toThrow('RPC disagreement for receipt')
	})

	test('classifies a lone receipt without quorum as degraded connectivity', async () => {
		const onlyReceipt = receiptRpcServer(112n, true)
		const firstLagging = receiptRpcServer(99n, false)
		const secondLagging = receiptRpcServer(99n, false)

		await expect(includedReceiptWithQuorum(environment(onlyReceipt.url, firstLagging.url, secondLagging.url), receiptTransactionHash)).rejects.toBeInstanceOf(ConnectivityDegradedError)
	})

	test('rejects receipt objects that are not bound to the requested transaction hash', async () => {
		const wrongHash = `0x${'99'.repeat(32)}` as const
		const first = receiptRpcServer(112n, true, wrongHash)
		const second = receiptRpcServer(112n, true, wrongHash)

		await expect(includedReceiptWithQuorum(environment(first.url, second.url), receiptTransactionHash)).rejects.toThrow(`RPC returned transaction receipt with a different hash: expected "${receiptTransactionHash}", received "${wrongHash}"`)
	})
})
