import { retirementUniswapV3PositionAbi } from '../../src/contracts/retirement-abi.ts'
import type { DurableV3Position } from '../../src/state/retirement.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createRpcEndpointPool, createWalletClient, encodeAbiParameters, encodeFunctionData, getAddress, isHex, keccak256, privateKeyToAccount, toHex } from '@zoltar/bot-shared/ethereum'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import type { OperatorSettings } from '../../src/config/settings.ts'
import type { ExecutionEnvironment } from '../../src/execution/execution-context.ts'
import type { OperationPlan } from '../../src/operations/types.ts'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'

export const servers: Array<{ stop: (closeActiveConnections?: boolean) => void }> = []
export const directories: string[] = []
export const sender = getAddress('0x0000000000000000000000000000000000000001')
export const caller = getAddress('0x0000000000000000000000000000000000000002')
export const target = getAddress('0x0000000000000000000000000000000000000003')
export const zeroAddress = getAddress('0x0000000000000000000000000000000000000000')
export const migrationRepSplitSignature = 'MigrationRepSplit(address,uint256,uint256,uint256,uint256,uint256)'
export const migrationRepSplitTopic = keccak256(toHex(migrationRepSplitSignature))

/** Stops every fixture server and removes every fixture directory. Register it with `afterEach`. */
export async function releaseExecutionFixtures() {
	for (const server of servers.splice(0)) server.stop(true)
	await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
}

export function trackedServerUrl(server: { port?: number | undefined; stop: (closeActiveConnections?: boolean) => void }) {
	servers.push(server)
	if (server.port === undefined) throw new Error('RPC test server did not expose a port')
	return `http://127.0.0.1:${server.port.toString()}`
}

export function rpcRequest(value: unknown) {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error('Expected a JSON-RPC request object')
	}
	return value
}

export function settings(readRpcUrl: string, quorumRpcUrls: string[]): OperatorSettings {
	return {
		connectivity: {
			publicRpcUrls: [readRpcUrl],
			quorumRpcUrls,
			readRpcUrl,
			rpcQuorum: 2,
		},
		deployment: {
			multicall3: zeroAddress,
			openOracle: zeroAddress,
			questionData: zeroAddress,
			securityPoolFactory: zeroAddress,
			questionForker: zeroAddress,
			tradingFactory: zeroAddress,
			tradingRouter: zeroAddress,
			weth: zeroAddress,
			zoltar: zeroAddress,
		},
		discovery: {
			maxPools: 1,
			maxQuestions: 1,
			maxUniverses: 1,
		},
		network: { chainId: 1, explorerUrl: '', maximumBlockIntervalSeconds: 15, name: 'mainnet' },
		networkConfigured: true,
		paused: false,
		privateKey: undefined,
		runtime: {
			execute: true,
			pollMilliseconds: 1_000,
			once: false,
			protocolLogBlockSpan: 1,
			protocolStartBlock: 0n,
			stateFile: '.state/test.json',
			ui: false,
			uiHost: '127.0.0.1',
			uiPort: 4_193,
		},
		scheduler: { maximumDelaySeconds: 61, minimumDelaySeconds: 60 },
		strategy: {
			allowHighRiskOperations: true,
			allowIrreversibleOperations: false,
			initializeGenesisUniverse: false,
			selectableOperationAllowlist: [],
			enabledEcosystems: ['statoblast'],
			maximumEthPerOperationAttoEth: 1n,
			maximumGasCostAttoEth: 1n,
			maximumRepPerOperationAttoRep: 1n,
			minimumEthReserveAttoEth: 0n,
			minimumRepReserveAttoRep: 0n,
			workflowValidForBlocks: 64n,
		},
		submission: {
			minimumBundleRelaySuccesses: 1,
			mode: 'public',
			relayUrls: [],
		},
		version: 2,
	}
}

export const receiptTransactionHash = `0x${'11'.repeat(32)}` as const
export const receiptBlockHash = `0x${'22'.repeat(32)}` as const
export const finalityBlockHash = `0x${'33'.repeat(32)}` as const
export const receiptClockTimestamp = 2_000_000n

export function environment(firstUrl: string, secondUrl: string, ...additionalUrls: string[]): ExecutionEnvironment {
	const quorumRpcUrls = [secondUrl, ...additionalUrls]
	return {
		chain: mainnet,
		clock: () => Number(receiptClockTimestamp * 1_000n),
		pool: createRpcEndpointPool([firstUrl, ...quorumRpcUrls]),
		sender,
		settings: settings(firstUrl, quorumRpcUrls),
		state: initialRuntimeState(false, sender, 1),
	}
}

export function executablePlan(): OperationPlan {
	return {
		classification: 'selectable',
		createdAtBlock: '99',
		definitionId: 'statoblast.pool.checkpoint-collateral',
		ecosystem: 'statoblast',
		id: 'plan:post-journal-anchor',
		label: 'Checkpoint pool collateral',
		metadata: {},
		obligation: false,
		planningSeed: 1,
		postconditions: ['The transaction succeeds'],
		priority: 'random',
		risk: 'low',
		steps: [
			{
				data: '0x1234',
				evidence: [{ kind: 'receipt-success' }],
				gasLimit: '100000',
				id: 'checkpoint',
				label: 'Checkpoint collateral',
				preflightCalls: [],
				to: target,
				walletAssetDebits: [],
			},
		],
	}
}

export function canonicalLifecyclePlan(): OperationPlan {
	const base = executablePlan()
	const step = base.steps[0]
	const targetAttoRep = 100n.toString()
	if (step === undefined) throw new Error('Execution test plan is missing its step')
	return {
		...base,
		classification: 'lifecycle-obligation',
		definitionId: 'zoltar.migration.split',
		id: 'plan:migrate-rep-receipt',
		label: 'Fork workflow: migrate-rep',
		metadata: { outcome: '0', pool: target, targetAttoRep },
		obligation: true,
		priority: 'urgent',
		steps: [
			{
				...step,
				evidence: [
					{
						abi: 'event MigrationRepSplit(address indexed migrator, uint256 indexed universeId, uint256 outcomeIndex, uint256 indexed childUniverseId, uint256 amountAttoRep, uint256 childMigrationRepAmountAttoRep)',
						canonicalLifecycleConfirmation: true,
						emitter: target,
						equals: targetAttoRep,
						field: 'childMigrationRepAmountAttoRep',
						indexed: { universeId: '0', migrator: target },
						kind: 'decoded-event-field',
						signature: migrationRepSplitSignature,
						topic0: migrationRepSplitTopic,
					},
				],
				id: 'migrate-rep',
				label: 'migrate-rep',
			},
		],
	}
}

export function executionRpcServer(options: { balance?: bigint; ethCall?: 'success' | 'unavailable'; head?: bigint } = {}) {
	const requestedMethods: string[] = []
	let currentHead = options.head ?? 99n
	let currentNonce = 3n
	let ethCallHook: (() => void) | undefined
	let requestHook: ((method: string) => void) | undefined
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			if (!('method' in body) || typeof body.method !== 'string') return new Response('Expected a JSON-RPC method', { status: 400 })
			requestedMethods.push(body.method)
			requestHook?.(body.method)
			const id = 'id' in body ? body.id : 1
			switch (body.method) {
				case 'eth_chainId':
					return Response.json({ id, jsonrpc: '2.0', result: '0x1' })
				case 'eth_blockNumber':
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: toHex(currentHead),
					})
				case 'eth_getBalance':
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: toHex(options.balance ?? 10n ** 20n),
					})
				case 'eth_getTransactionCount':
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: toHex(currentNonce),
					})
				case 'eth_call':
					ethCallHook?.()
					return options.ethCall === 'unavailable' ? new Response('Temporary RPC outage', { status: 503 }) : Response.json({ id, jsonrpc: '2.0', result: '0x' })
				case 'eth_estimateGas':
					return Response.json({ id, jsonrpc: '2.0', result: '0x5208' })
				case 'eth_getTransactionReceipt':
					return Response.json({ id, jsonrpc: '2.0', result: null })
				case 'eth_sendRawTransaction': {
					const params = 'params' in body ? body.params : undefined
					const serializedTransaction = Array.isArray(params) ? params[0] : undefined
					if (typeof serializedTransaction !== 'string' || !isHex(serializedTransaction))
						return new Response('Expected a serialized transaction', {
							status: 400,
						})
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: keccak256(serializedTransaction),
					})
				}
				case 'eth_getBlockByNumber':
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: {
							baseFeePerGas: '0x1',
							difficulty: '0x0',
							extraData: '0x',
							gasLimit: '0x1c9c380',
							gasUsed: '0x0',
							hash: currentHead === 99n ? `0x${'99'.repeat(32)}` : `0x${'aa'.repeat(32)}`,
							logsBloom: `0x${'00'.repeat(256)}`,
							miner: zeroAddress,
							mixHash: `0x${'00'.repeat(32)}`,
							nonce: '0x0000000000000000',
							number: toHex(currentHead),
							parentHash: `0x${'44'.repeat(32)}`,
							receiptsRoot: `0x${'55'.repeat(32)}`,
							sha3Uncles: `0x${'66'.repeat(32)}`,
							size: '0x1',
							stateRoot: `0x${'77'.repeat(32)}`,
							timestamp: '0x1',
							totalDifficulty: '0x0',
							transactions: [],
							transactionsRoot: `0x${'88'.repeat(32)}`,
							uncles: [],
						},
					})
				default:
					return new Response(`Unexpected RPC method ${body.method}`, {
						status: 500,
					})
			}
		},
	})
	return {
		requestedMethods,
		setEthCallHook(value: () => void) {
			ethCallHook = value
		},
		setHead(value: bigint) {
			currentHead = value
		},
		setNonce(value: bigint) {
			currentNonce = value
		},
		setRequestHook(value: (method: string) => void) {
			requestHook = value
		},
		url: trackedServerUrl(server),
	}
}

export type FinalizedExecutionReceiptState = {
	v3?: { position: DurableV3Position; liquidity: bigint; tokensOwed0: bigint; tokensOwed1: bigint }
	nonce?: bigint
	canonicalReceiptHash?: `0x${string}`
	transactionHashes?: `0x${string}`[]
	finalizedBlock?: bigint | undefined
	head: bigint
	receiptVisible?: boolean | undefined
	logs: Array<{ address: typeof target; data: `0x${string}`; topics: `0x${string}`[] }>
	status?: '0x0' | '0x1' | undefined
	transactionHash?: `0x${string}` | undefined
}

export function finalizedExecutionRpcServer(state: FinalizedExecutionReceiptState) {
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			if (!('method' in body) || typeof body.method !== 'string') return new Response('Expected a JSON-RPC method', { status: 400 })
			const id = 'id' in body ? body.id : 1
			switch (body.method) {
				case 'eth_chainId':
					return Response.json({ id, jsonrpc: '2.0', result: '0x1' })
				case 'eth_blockNumber':
					return Response.json({ id, jsonrpc: '2.0', result: toHex(state.head) })
				case 'eth_getBalance':
					return Response.json({ id, jsonrpc: '2.0', result: toHex(10n ** 20n) })
				case 'eth_getTransactionCount':
					return Response.json({ id, jsonrpc: '2.0', result: toHex(state.nonce ?? 3n) })
				case 'eth_call': {
					const parameters = 'params' in body && Array.isArray(body.params) ? body.params : []
					const transaction = rpcRequest(parameters[0])
					const data = 'data' in transaction ? transaction.data : undefined
					const v3 = state.v3
					let result = '0x'
					if (v3 !== undefined) {
						const abi = retirementUniswapV3PositionAbi
						if (data === encodeFunctionData({ abi, functionName: 'token0' })) result = encodeAbiParameters([{ type: 'address' }], [v3.position.token0])
						if (data === encodeFunctionData({ abi, functionName: 'token1' })) result = encodeAbiParameters([{ type: 'address' }], [v3.position.token1])
						if (data === encodeFunctionData({ abi, functionName: 'fee' })) result = encodeAbiParameters([{ type: 'uint24' }], [v3.position.fee])
						if (data === encodeFunctionData({ abi, functionName: 'positions', args: [v3.position.positionKey] })) result = encodeAbiParameters([{ type: 'uint128' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint128' }, { type: 'uint128' }], [v3.liquidity, 0n, 0n, v3.tokensOwed0, v3.tokensOwed1])
					}
					return Response.json({ id, jsonrpc: '2.0', result })
				}
				case 'eth_estimateGas':
					return Response.json({ id, jsonrpc: '2.0', result: '0x5208' })
				case 'eth_sendRawTransaction': {
					const params = 'params' in body ? body.params : undefined
					const serializedTransaction = Array.isArray(params) ? params[0] : undefined
					if (typeof serializedTransaction !== 'string' || !isHex(serializedTransaction)) return new Response('Expected a serialized transaction', { status: 400 })
					state.transactionHash = keccak256(serializedTransaction)
					state.transactionHashes ??= []
					if (!state.transactionHashes.includes(state.transactionHash)) {
						state.transactionHashes.push(state.transactionHash)
						state.nonce = (state.nonce ?? 3n) + 1n
					}
					state.head = 112n
					return Response.json({ id, jsonrpc: '2.0', result: state.transactionHash })
				}
				case 'eth_getTransactionReceipt': {
					const parameters = 'params' in body && Array.isArray(body.params) ? body.params : []
					const requestedHash = state.transactionHashes?.find(hash => hash === parameters[0])
					return Response.json({
						id,
						jsonrpc: '2.0',
						result:
							requestedHash === undefined || state.receiptVisible === false
								? null
								: {
										blockHash: state.canonicalReceiptHash ?? receiptBlockHash,
										blockNumber: toHex(100n),
										contractAddress: null,
										cumulativeGasUsed: '0x5208',
										effectiveGasPrice: '0x1',
										from: sender,
										gasUsed: '0x5208',
										logs: state.logs.map((log, index) => ({
											...log,
											blockHash: state.canonicalReceiptHash ?? receiptBlockHash,
											blockNumber: toHex(100n),
											logIndex: toHex(index),
											removed: false,
											transactionHash: requestedHash,
											transactionIndex: '0x0',
										})),
										logsBloom: `0x${'00'.repeat(256)}`,
										status: state.status ?? '0x1',
										to: target,
										transactionHash: requestedHash,
										transactionIndex: '0x0',
										type: '0x2',
									},
					})
				}
				case 'eth_getBlockByNumber': {
					if (!('params' in body) || !Array.isArray(body.params) || typeof body.params[0] !== 'string') return new Response('Expected a numeric block request', { status: 400 })
					const blockNumber = body.params[0] === 'finalized' ? (state.finalizedBlock ?? 112n) : BigInt(body.params[0])
					return Response.json({
						id,
						jsonrpc: '2.0',
						result: {
							baseFeePerGas: '0x1',
							difficulty: '0x0',
							extraData: '0x',
							gasLimit: '0x1c9c380',
							gasUsed: '0x5208',
							hash: blockNumber === 100n ? (state.canonicalReceiptHash ?? receiptBlockHash) : finalityBlockHash,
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
							timestamp: toHex(receiptClockTimestamp),
							totalDifficulty: '0x0',
							transactions: [],
							transactionsRoot: `0x${'88'.repeat(32)}`,
							uncles: [],
						},
					})
				}
				default:
					return new Response(`Unexpected RPC method ${body.method}`, { status: 500 })
			}
		},
	})
	return trackedServerUrl(server)
}

/** A live signing environment over the given endpoints, with its durable state in a temporary file and its signatures counted. */
export async function signingEnvironment(rpcUrls: readonly [string, ...string[]], profileId: string, clock = () => 1_000) {
	const directory = await mkdtemp('/tmp/zoltar-chaos-execution-')
	directories.push(directory)
	const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
	const signTransaction = account.signTransaction
	let signingAttempts = 0
	account.signTransaction = async transaction => {
		signingAttempts += 1
		return await signTransaction(transaction)
	}
	const [readRpcUrl, ...quorumRpcUrls] = rpcUrls
	const configured = settings(readRpcUrl, quorumRpcUrls)
	const stateFile = join(directory, 'state.json')
	configured.runtime.stateFile = stateFile
	configured.strategy.maximumGasCostAttoEth = 10n ** 18n
	const pool = createRpcEndpointPool([...rpcUrls])
	const state = initialRuntimeState(false, account.address, 1, initialDurableState(1, false, profileId, account.address))
	const environment: ExecutionEnvironment = {
		chain: mainnet,
		clock,
		pool,
		sender: account.address,
		settings: configured,
		state,
		wallet: createWalletClient({ account, chain: mainnet, transport: pool.transport }),
	}
	return { environment, signingAttempts: () => signingAttempts, state, stateFile }
}

export async function finalizedExecutionFixture(logs: FinalizedExecutionReceiptState['logs'], status: FinalizedExecutionReceiptState['status'] = '0x1', finalizedBlock?: bigint, receiptVisible?: boolean) {
	const receiptState: FinalizedExecutionReceiptState = { finalizedBlock, head: 99n, logs, receiptVisible, status }
	const signing = await signingEnvironment([finalizedExecutionRpcServer(receiptState), finalizedExecutionRpcServer(receiptState)], 'profile:finalized-receipt', () => Number(receiptClockTimestamp * 1_000n))
	return { ...signing, receiptState }
}
