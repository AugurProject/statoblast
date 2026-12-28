import { afterEach, describe, expect, test } from 'bun:test'
import { createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import example from '../../config/operator.example.json'
import { parseSettings } from '../../src/config/settings.ts'
import type { ExecutionEnvironment } from '../../src/execution/execution-context.ts'
import { agreedLatestBlock, exactAttestedEthBalance } from '../../src/execution/execution-quorum.ts'
import { includedReceiptWithQuorum } from '../../src/execution/execution-receipts.ts'
import { canonicalAnchor } from '../../src/runtime/canonical-scan.ts'
import { initialRuntimeState } from '../../src/state/initial-state.ts'

const servers: Array<{ stop: (closeActiveConnections?: boolean) => void }> = []
const sender = '0x0000000000000000000000000000000000000001'
const transactionHash = `0x${'11'.repeat(32)}` as const
const blockHash = `0x${'22'.repeat(32)}` as const
const blockTimestamp = 2_000_000

afterEach(() => {
	for (const server of servers.splice(0)) server.stop(true)
})

type ReaderFailure = { method: string; error: { code: number; message: string } }
const refused = { code: -32001, message: 'project disabled' }
const reverted = { code: -32000, message: 'execution reverted' }

function reader(failure?: ReaderFailure, balance = '0x5') {
	const results = new Map<string, unknown>([
		['eth_chainId', '0x1'],
		['eth_blockNumber', '0x64'],
		['eth_getBalance', balance],
		['eth_getBlockByNumber', { baseFeePerGas: '0x1', hash: blockHash, number: '0x64', timestamp: `0x${blockTimestamp.toString(16)}`, transactions: [] }],
		['eth_getTransactionReceipt', { blockHash, blockNumber: '0x64', contractAddress: null, cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', from: sender, gasUsed: '0x5208', logs: [], status: '0x1', to: sender, transactionHash, transactionIndex: '0x0', type: '0x2' }],
	])
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(request) {
			const body: unknown = await request.json()
			if (typeof body !== 'object' || body === null) throw new Error('Expected a JSON-RPC request object')
			const id = Reflect.get(body, 'id')
			const method = Reflect.get(body, 'method')
			if (failure !== undefined && (failure.method === '*' || failure.method === method)) return Response.json({ id, jsonrpc: '2.0', error: failure.error })
			if (!results.has(method)) throw new Error(`Unexpected JSON-RPC method ${String(method)}`)
			return Response.json({ id, jsonrpc: '2.0', result: results.get(method) })
		},
	})
	servers.push(server)
	return `http://127.0.0.1:${String(server.port)}`
}

/** Two healthy readers and `third`, under quorum 2. */
function environmentWithThirdReader(third: string): ExecutionEnvironment {
	const readRpcUrl = reader()
	const quorumRpcUrls = [reader(), third]
	const settings = parseSettings(example)
	settings.network.chainId = 1
	settings.connectivity = { publicRpcUrls: [readRpcUrl], quorumRpcUrls, readRpcUrl, rpcQuorum: 2 }
	return { chain: mainnet, clock: () => blockTimestamp * 1_000, pool: createRpcEndpointPool([readRpcUrl, ...quorumRpcUrls]), sender, settings, state: initialRuntimeState(false, sender, 1) }
}

function attestersOf(environment: ExecutionEnvironment) {
	const connectivity = environment.settings.connectivity
	if (connectivity === undefined) throw new Error('Expected configured connectivity')
	return new Set([connectivity.readRpcUrl, ...connectivity.quorumRpcUrls])
}

describe('one of three chaos readers failing', () => {
	test.each(['*', 'eth_blockNumber', 'eth_getBlockByNumber'])('anchors scans and execution when it refuses %s', async method => {
		const environment = environmentWithThirdReader(reader({ method, error: refused }))
		expect((await canonicalAnchor(environment.settings, environment.pool, blockTimestamp * 1_000)).blockNumber).toBe(100n)
		const anchor = await agreedLatestBlock(environment, 'signing block')
		expect(anchor.number).toBe(100n)
		expect(anchor.attestingRpcUrls.size).toBe(2)
	})

	test.each(['eth_blockNumber', 'eth_getBlockByNumber'])('still refuses an anchor when it reverts %s', async method => {
		const environment = environmentWithThirdReader(reader({ method, error: reverted }))
		await expect(canonicalAnchor(environment.settings, environment.pool, blockTimestamp * 1_000)).rejects.toThrow('execution reverted')
		await expect(agreedLatestBlock(environment, 'signing block')).rejects.toThrow('execution reverted')
	})

	test('accepts an agreed receipt when it attested the block but refuses the receipt', async () => {
		const environment = environmentWithThirdReader(reader({ method: 'eth_getTransactionReceipt', error: refused }))
		expect(await includedReceiptWithQuorum(environment, transactionHash)).toMatchObject({ includedBlock: 100n, observed: true, receipt: { transactionHash } })
	})

	test('refuses a pre-signing check when it attested the block but refuses or contradicts the check', async () => {
		const refusing = environmentWithThirdReader(reader({ method: 'eth_getBalance', error: refused }))
		await expect(exactAttestedEthBalance(refusing, sender, { attestingRpcUrls: attestersOf(refusing), number: 100n })).rejects.toThrow('project disabled')
		const contradicting = environmentWithThirdReader(reader(undefined, '0x6'))
		await expect(exactAttestedEthBalance(contradicting, sender, { attestingRpcUrls: attestersOf(contradicting), number: 100n })).rejects.toThrow('RPC disagreement')
	})
})
