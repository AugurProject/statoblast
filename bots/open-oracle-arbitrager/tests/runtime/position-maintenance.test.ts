import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { loadConfiguration, type Configuration } from '#config/configuration'
import { parseOperatorSettings, saveOperatorSettings } from '#config/settings-store'
import { openOracleAbi } from '#contracts/abi'
import type { PositionRecord } from '#state/position-store'
import { createPublicClient, createWalletClient, decodeFunctionData, encodeAbiParameters, getAddress, keccak256, privateKeyToAccount, zeroAddress, type Hex } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import example from '../../config/operator.example.json'
import { maintainPositions } from '../../src/runtime/position-maintenance.ts'
import { operatorStateFixture } from '../support/operator-state.ts'
import { openPositionFixture } from '../support/position-record.ts'

const token = getAddress('0x0000000000000000000000000000000000000001')
const executor = getAddress('0x0000000000000000000000000000000000000004')
const amount = 10n ** 18n
const isHexString = (value: unknown): value is Hex => typeof value === 'string' && value.startsWith('0x')
const zeros = (bytes: number) => `0x${'00'.repeat(bytes)}`

type ShutdownPoint = 'never' | 'while-signing' | 'while-journaling'

function rpcBlock(blockNumber: bigint) {
	return {
		baseFeePerGas: '0x1',
		difficulty: '0x0',
		extraData: '0x',
		gasLimit: '0x1c9c380',
		gasUsed: '0x0',
		hash: `0x${blockNumber.toString(16).padStart(64, '1')}`,
		logsBloom: zeros(256),
		miner: zeroAddress,
		mixHash: zeros(32),
		nonce: zeros(8),
		number: `0x${blockNumber.toString(16)}`,
		parentHash: zeros(32),
		receiptsRoot: zeros(32),
		sha3Uncles: zeros(32),
		size: '0x1',
		stateRoot: zeros(32),
		timestamp: '0x66a1a000',
		totalDifficulty: '0x0',
		transactions: [],
		transactionsRoot: zeros(32),
		uncles: [],
	}
}

/** A local endpoint that acts as the public RPC and as the private relay, reporting every transaction it is asked to send. */
function startSubmissionEndpoint(onBroadcast: (transaction: Hex) => void) {
	return Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch: async request => {
			const { id, method, params } = await request.json()
			const respond = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result })
			const transaction: unknown = method === 'eth_sendRawTransaction' ? params[0] : params[0]?.txs?.[0]
			if (!isHexString(transaction)) return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unexpected method ${method}` } })
			const hash = keccak256(transaction)
			if (method === 'eth_callBundle') return respond({ bundleHash: keccak256(hash), results: [{ gasUsed: '0x5208', txHash: hash }], stateBlockNumber: params[0].stateBlockNumber, totalGasUsed: '0x5208' })
			onBroadcast(transaction)
			return respond(method === 'eth_sendBundle' ? { bundleHash: keccak256(hash) } : hash)
		},
	})
}

async function liveConfiguration(directory: string, mode: Configuration['submission']['mode'], submissionUrl: string): Promise<Configuration> {
	const settingsFile = join(directory, 'operator.json')
	await saveOperatorSettings(
		settingsFile,
		parseOperatorSettings({
			...example,
			network: 'mainnet',
			networkConfigured: true,
			connectivity: { publicRpcUrls: ['https://public.example/'], readRpcUrl: 'https://one.example/', quorumRpcUrls: ['https://two.example/'], rpcQuorum: 2 },
			runtime: { ...example.runtime, historyFile: join(directory, 'history.jsonl'), positionFile: join(directory, 'positions.json'), priceHistoryFile: join(directory, 'prices.jsonl') },
		}),
	)
	const loaded = await loadConfiguration(settingsFile)
	return {
		...loaded,
		execute: true,
		executor,
		pollMilliseconds: 50,
		connectivity: { ...loaded.connectivity, publicRpcUrls: [submissionUrl] },
		submission: { ...loaded.submission, mode, relayUrls: mode === 'private' ? [submissionUrl] : [] },
	}
}

/** Runs one maintenance pass at block 110 for a funded position whose report was settled at block 109, so only its withdrawal remains. */
async function maintainDuePosition(parameters: { mode: Configuration['submission']['mode']; paused: boolean; shutdownAt?: ShutdownPoint }) {
	const { mode, paused, shutdownAt = 'never' } = parameters
	const storedGame = openOracleAbi.find(item => item.type === 'function' && item.name === 'storedGame')
	const storedHelper = openOracleAbi.find(item => item.type === 'function' && item.name === 'storedHelper')
	if (storedGame === undefined || storedHelper === undefined) throw new Error('Missing report ABI')
	const directory = await mkdtemp(join(tmpdir(), 'position-maintenance-'))
	let head = 110n
	const broadcasts: Hex[] = []
	const endpoint = startSubmissionEndpoint(transaction => {
		broadcasts.push(transaction)
		head += 1n
	})
	try {
		const config = await liveConfiguration(directory, mode, endpoint.url.href)
		const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
		let shutdownRequested = false
		const reader = () =>
			createPublicClient({
				chain: mainnet,
				transport: custom({
					request: async ({ method, params }) => {
						if (method === 'eth_blockNumber') return `0x${head.toString(16)}`
						if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash') return null
						if (method === 'eth_getTransactionCount') return '0x0'
						if (!Array.isArray(params)) throw new Error('Missing parameters')
						if (method === 'eth_getBlockByNumber') return rpcBlock(String(params[0]).startsWith('0x') ? BigInt(params[0]) : head)
						if (method !== 'eth_call') throw new Error(`Unexpected method ${method}`)
						const data: unknown = params[0]?.data
						if (!isHexString(data)) throw new Error('Missing call data')
						if (data.startsWith('0x313ce567')) return encodeAbiParameters([{ type: 'uint8' }], [18])
						const { functionName } = decodeFunctionData({ abi: openOracleAbi, data })
						if (functionName === 'storedGame') return encodeAbiParameters(storedGame.outputs, [amount, 2n * amount, account.address, 100, 109, config.network.weth, 0, 10, 0n, zeroAddress, amount, token, 1, 0, 0, 100, executor, 0, 0, 0])
						if (functionName === 'storedHelper') return encodeAbiParameters(storedHelper.outputs, [account.address, 0n, 100])
						if (functionName === 'tokenHolder' || functionName === 'internalAllowance') return encodeAbiParameters([{ type: 'uint256' }], [3n * amount])
						throw new Error(`Unexpected call ${functionName}`)
					},
				}),
			})
		const client = reader()
		const wallet = createWalletClient({
			account: {
				...account,
				signTransaction: async (transaction: Parameters<typeof account.signTransaction>[0]) => {
					if (shutdownAt === 'while-signing') shutdownRequested = true
					return await account.signTransaction(transaction)
				},
			},
			chain: mainnet,
			transport: client.transport,
		})
		const position = openPositionFixture({ account: account.address, lockedToken: '2.5', reportAmount1: amount.toString(), reportAmount2: (2n * amount).toString(), reportDisputeBlockNumber: '90' })
		const runtime = { client, positions: [position], readClients: [client, reader()], wallet }
		const state = operatorStateFixture({ paused, positions: [position], status: paused ? 'paused' : 'running' })
		const saved: PositionRecord[] = []
		const scan: { nextError: string | undefined } = { nextError: undefined }
		await maintainPositions(
			runtime,
			{
				config,
				persistPosition: async updated => {
					saved.push(updated)
					runtime.positions = [updated]
					state.positions = [updated]
					if (shutdownAt === 'while-journaling') shutdownRequested = true
				},
				shutdown: { isRequested: () => shutdownRequested },
				state,
				trackTransaction: () => {},
			},
			scan,
			110n,
		)
		return { broadcasts, error: scan.nextError, position, saved }
	} finally {
		await endpoint.stop(true)
		await rm(directory, { recursive: true, force: true })
	}
}

const modes = ['public', 'private'] as const

test.each(modes.flatMap(mode => [false, true].map(paused => ({ mode, paused }))))('#2143 sends the $mode withdrawal of a due position when paused is $paused', async ({ mode, paused }) => {
	const { broadcasts, saved } = await maintainDuePosition({ mode, paused })
	expect(broadcasts).toHaveLength(1)
	const [transaction] = broadcasts
	if (transaction === undefined) throw new Error('Expected a withdrawal')
	expect(saved[0]).toMatchObject({ status: 'withdrawing', lifecycleTransactionHashes: [keccak256(transaction)] })
})

test.each(modes)('#2143 a shutdown before the %s withdrawal is journaled sends and records nothing', async mode => {
	const { broadcasts, error, saved } = await maintainDuePosition({ mode, paused: false, shutdownAt: 'while-signing' })
	expect(broadcasts).toHaveLength(0)
	expect(saved).toHaveLength(0)
	expect(error).toBeUndefined()
})

test.each(modes)('#2143 a shutdown while the %s withdrawal is journaled sends nothing and restores the open position', async mode => {
	const { broadcasts, error, position, saved } = await maintainDuePosition({ mode, paused: true, shutdownAt: 'while-journaling' })
	expect(broadcasts).toHaveLength(0)
	expect(saved.map(({ status }) => status)).toEqual(['withdrawing', 'open'])
	expect(saved.at(-1)).toEqual(position)
	expect(error).toBeUndefined()
})
