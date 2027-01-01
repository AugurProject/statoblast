import { describe, expect, test } from 'bun:test'
import { createPublicClient, custom, decodeFunctionResult, encodeAbiParameters, encodeEventTopics, encodeFunctionData, getAddress, mainnet, parseAbiItem, type Abi, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, RECEIPT_HASH, BLOCK_HASH, TX_HASH, getArrayEntry, createProvider, TOKEN_ADDRESS, TRANSFER_EVENT_ABI, OWNER_CHECK_ABI, getObjectEntry, MULTICALL_ADDRESS, BALANCE_OF_ABI, SINGLE_OUTPUT_ABI, getDecodedEntry } from '../../../tests/ethereumFixtures'

const NO_OUTPUT_ABI = [
	{
		inputs: [],
		name: 'noOutput',
		outputs: [],
		stateMutability: 'view',
		type: 'function',
	},
] as const

describe('public client reads', () => {
	test('public client normalizes rpc reads, blocks, logs, and receipt polling', async () => {
		const calls: { method: string; params: unknown }[] = []
		const balanceOfData = encodeFunctionData({
			abi: BALANCE_OF_ABI,
			functionName: 'balanceOf',
			args: [OWNER_ADDRESS],
		})
		const transferTopics = encodeEventTopics({
			abi: TRANSFER_EVENT_ABI,
			eventName: 'Transfer',
			args: [OWNER_ADDRESS, RECIPIENT_ADDRESS, null],
		}).filter((topic): topic is Hex => topic !== null)
		let receiptPolls = 0
		const provider = createProvider(({ method, params }) => {
			if (method === 'eth_call') {
				const tx = getArrayEntry(params, 0, 'eth_call params')
				const data = getObjectEntry(tx, 'data', 'eth_call transaction')
				if (data === balanceOfData) return encodeAbiParameters([{ type: 'uint256' }], [42n])
				throw new Error(`Unexpected call data: ${String(data)}`)
			}
			if (method === 'eth_estimateGas') return '0x5208'
			if (method === 'eth_getBlockByNumber') {
				expect(getArrayEntry(params, 0, 'block params')).toBe('0xa')
				expect(getArrayEntry(params, 1, 'block params')).toBe(true)
				return {
					baseFeePerGas: '0x2',
					hash: BLOCK_HASH,
					number: '0xa',
					parentHash: `0x${'44'.repeat(32)}`,
					timestamp: '0x5',
					transactions: [
						{
							blockHash: BLOCK_HASH,
							blockNumber: '0xa',
							from: OWNER_ADDRESS,
							gas: '0x5208',
							hash: TX_HASH,
							input: '0x',
							nonce: '0x0',
							to: RECIPIENT_ADDRESS,
							transactionIndex: '0x0',
							type: '0x2',
							value: '0x5',
						},
					],
				}
			}
			if (method === 'eth_getLogs') {
				return [
					{
						address: TOKEN_ADDRESS,
						blockHash: BLOCK_HASH,
						blockNumber: '0x1',
						data: encodeAbiParameters([{ type: 'uint256' }], [5n]),
						logIndex: '0x0',
						removed: false,
						topics: transferTopics,
						transactionHash: TX_HASH,
						transactionIndex: '0x0',
					},
				]
			}
			if (method === 'eth_getTransactionReceipt') {
				receiptPolls += 1
				if (receiptPolls === 1) return null
				return {
					blockHash: BLOCK_HASH,
					blockNumber: '0xa',
					cumulativeGasUsed: '0x5208',
					effectiveGasPrice: '0x3',
					from: OWNER_ADDRESS,
					gasUsed: '0x5208',
					logs: [],
					status: '0x1',
					to: RECIPIENT_ADDRESS,
					transactionHash: RECEIPT_HASH,
					transactionIndex: '0x0',
					type: '0x2',
				}
			}
			throw new Error(`Unexpected rpc method: ${method}`)
		}, calls)
		const client = createPublicClient({
			chain: mainnet,
			transport: custom(provider),
		})

		expect(
			await client.readContract({
				abi: BALANCE_OF_ABI,
				address: TOKEN_ADDRESS,
				functionName: 'balanceOf',
				args: [OWNER_ADDRESS],
			}),
		).toBe(42n)
		expect(
			(
				await client.simulateContract({
					abi: BALANCE_OF_ABI,
					address: TOKEN_ADDRESS,
					functionName: 'balanceOf',
					args: [OWNER_ADDRESS],
				})
			).result,
		).toBe(42n)
		expect(
			await client.estimateContractGas({
				abi: BALANCE_OF_ABI,
				address: TOKEN_ADDRESS,
				functionName: 'balanceOf',
				args: [OWNER_ADDRESS],
			}),
		).toBe(21_000n)

		const block = await client.getBlock({
			blockNumber: 10n,
			includeTransactions: true,
		})
		expect(block.number).toBe(10n)
		expect(block.transactions).toHaveLength(1)
		expect(getObjectEntry(block.transactions[0], 'gas', 'block transaction')).toBe(21_000n)

		const transferEvent = TRANSFER_EVENT_ABI[0]
		if (transferEvent === undefined) throw new Error('transfer event ABI missing')
		const logs = await client.getLogs({
			address: TOKEN_ADDRESS,
			event: transferEvent,
			fromBlock: 1n,
			toBlock: 1n,
		})
		expect(logs).toHaveLength(1)
		expect(getObjectEntry(logs[0], 'eventName', 'decoded log')).toBe('Transfer')
		const logArgs = getObjectEntry(logs[0], 'args', 'decoded log')
		expect(getDecodedEntry(logArgs, 0, 'from', 'decoded log args')).toBe(getAddress(OWNER_ADDRESS))
		expect(getDecodedEntry(logArgs, 1, 'to', 'decoded log args')).toBe(getAddress(RECIPIENT_ADDRESS))
		expect(getDecodedEntry(logArgs, 2, 'value', 'decoded log args')).toBe(5n)
		const signatureTopic = transferTopics[0]
		const ownerTopic = transferTopics[1]
		if (signatureTopic === undefined || ownerTopic === undefined) throw new Error('transfer topics missing')
		const rawTopicFilter = [[signatureTopic], ownerTopic] as const
		const rawLogs = await client.getLogs({
			address: TOKEN_ADDRESS,
			fromBlock: 1n,
			toBlock: 1n,
			topics: rawTopicFilter,
		})
		expect(rawLogs).toHaveLength(1)
		expect(rawLogs[0]?.topics).toEqual(transferTopics)
		const rawLogsCall = calls.filter(call => call.method === 'eth_getLogs').at(-1)
		const rawLogsFilter = getArrayEntry(rawLogsCall?.params, 0, 'raw eth_getLogs params')
		expect(getObjectEntry(rawLogsFilter, 'topics', 'raw eth_getLogs filter')).toEqual(rawTopicFilter)
		await expect(client.getLogs({ address: TOKEN_ADDRESS, event: transferEvent, topics: rawTopicFilter })).rejects.toThrow('getLogs accepts either an event or raw topics, not both')

		const receipt = await client.waitForTransactionReceipt({
			hash: RECEIPT_HASH,
			pollingInterval: 0,
			timeout: 50,
		})
		expect(receipt.status).toBe('success')
		expect(receipt.effectiveGasPrice).toBe(3n)
		expect(receipt.contractAddress).toBeUndefined()
		expect(receiptPolls).toBe(2)
		expect(calls.map(call => call.method)).toContain('eth_getLogs')
	})

	test('widened ABI calls preserve undefined for no-output functions', async () => {
		const widenedAbi: Abi = NO_OUTPUT_ABI
		const client = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
					return '0x'
				}, []),
			),
		})
		const readResult = await client.readContract({ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'noOutput' })
		type WidenedReadAllowsUndefined = undefined extends typeof readResult ? true : false
		const widenedReadAllowsUndefined: WidenedReadAllowsUndefined = true
		expect(widenedReadAllowsUndefined).toBe(true)
		expect(readResult).toBeUndefined()

		const simulation = await client.simulateContract({ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'noOutput' })
		type WidenedSimulationAllowsUndefined = undefined extends typeof simulation.result ? true : false
		const widenedSimulationAllowsUndefined: WidenedSimulationAllowsUndefined = true
		expect(widenedSimulationAllowsUndefined).toBe(true)
		expect(simulation.result).toBeUndefined()

		const decodedResult = decodeFunctionResult({ abi: widenedAbi, data: '0x', functionName: 'noOutput' })
		type WidenedDecodedResultAllowsUndefined = undefined extends typeof decodedResult ? true : false
		const widenedDecodedResultAllowsUndefined: WidenedDecodedResultAllowsUndefined = true
		expect(widenedDecodedResultAllowsUndefined).toBe(true)
		expect(decodedResult).toBeUndefined()

		const multicallClient = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
					return encodeAbiParameters(
						[
							{
								components: [
									{ name: 'success', type: 'bool' },
									{ name: 'returnData', type: 'bytes' },
								],
								name: 'returnData',
								type: 'tuple[]',
							},
						],
						[[[true, '0x']]],
					)
				}, []),
			),
		})
		const multicallResult = await multicallClient.multicall({
			allowFailure: false,
			contracts: [{ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'noOutput' }],
			multicallAddress: MULTICALL_ADDRESS,
		})
		type WidenedMulticallAllowsUndefined = undefined extends (typeof multicallResult)[number] ? true : false
		const widenedMulticallAllowsUndefined: WidenedMulticallAllowsUndefined = true
		expect(widenedMulticallAllowsUndefined).toBe(true)
		expect(multicallResult[0]).toBeUndefined()
	})

	test('widened ABI calls preserve scalar values for single-output functions', async () => {
		const widenedAbi: Abi = SINGLE_OUTPUT_ABI
		const singleOutputData = encodeAbiParameters([{ type: 'uint256' }], [7n])
		const client = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
					return singleOutputData
				}, []),
			),
		})
		const readResult = await client.readContract({ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'singleOutput' })
		type WidenedReadAllowsBigint = bigint extends typeof readResult ? true : false
		const widenedReadAllowsBigint: WidenedReadAllowsBigint = true
		expect(widenedReadAllowsBigint).toBe(true)
		expect(readResult).toBe(7n)

		const simulation = await client.simulateContract({ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'singleOutput' })
		type WidenedSimulationAllowsBigint = bigint extends typeof simulation.result ? true : false
		const widenedSimulationAllowsBigint: WidenedSimulationAllowsBigint = true
		expect(widenedSimulationAllowsBigint).toBe(true)
		expect(simulation.result).toBe(7n)

		const decodedResult = decodeFunctionResult({ abi: widenedAbi, data: singleOutputData, functionName: 'singleOutput' })
		type WidenedDecodedResultAllowsBigint = bigint extends typeof decodedResult ? true : false
		const widenedDecodedResultAllowsBigint: WidenedDecodedResultAllowsBigint = true
		expect(widenedDecodedResultAllowsBigint).toBe(true)
		expect(decodedResult).toBe(7n)

		const multicallClient = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
					return encodeAbiParameters(
						[
							{
								components: [
									{ name: 'success', type: 'bool' },
									{ name: 'returnData', type: 'bytes' },
								],
								name: 'returnData',
								type: 'tuple[]',
							},
						],
						[[[true, singleOutputData]]],
					)
				}, []),
			),
		})
		const multicallResult = await multicallClient.multicall({
			allowFailure: false,
			contracts: [{ abi: widenedAbi, address: TOKEN_ADDRESS, functionName: 'singleOutput' }],
			multicallAddress: MULTICALL_ADDRESS,
		})
		type WidenedMulticallAllowsBigint = bigint extends (typeof multicallResult)[number] ? true : false
		const widenedMulticallAllowsBigint: WidenedMulticallAllowsBigint = true
		expect(widenedMulticallAllowsBigint).toBe(true)
		expect(multicallResult[0]).toBe(7n)
	})

	test('simulateContract forwards account and call overrides into eth_call', async () => {
		const calls: { method: string; params: unknown }[] = []
		const expectedData = encodeFunctionData({
			abi: OWNER_CHECK_ABI,
			functionName: 'ownerCheck',
			args: [RECIPIENT_ADDRESS],
		})
		const provider = createProvider(({ method, params }) => {
			if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
			expect(getArrayEntry(params, 1, 'simulate block tag')).toBe('0x2a')
			const transaction = getArrayEntry(params, 0, 'simulate params')
			expect(getObjectEntry(transaction, 'from', 'simulate transaction')).toBe(getAddress(OWNER_ADDRESS))
			expect(getObjectEntry(transaction, 'data', 'simulate transaction')).toBe(expectedData)
			expect(getObjectEntry(transaction, 'gas', 'simulate transaction')).toBe('0x5208')
			expect(getObjectEntry(transaction, 'value', 'simulate transaction')).toBe('0x7')
			return encodeAbiParameters([{ type: 'uint256' }], [1n])
		}, calls)
		const client = createPublicClient({
			chain: mainnet,
			transport: custom(provider),
		})

		expect(
			(
				await client.simulateContract({
					abi: OWNER_CHECK_ABI,
					account: OWNER_ADDRESS,
					address: TOKEN_ADDRESS,
					args: [RECIPIENT_ADDRESS],
					blockNumber: 42n,
					functionName: 'ownerCheck',
					gas: 21_000n,
					value: 7n,
				})
			).result,
		).toBe(1n)
		expect(calls).toHaveLength(1)
	})

	test('simulateContract supports canonical block-hash selectors', async () => {
		const calls: { method: string; params: unknown }[] = []
		const provider = createProvider(({ method, params }) => {
			if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
			const blockSelector = getArrayEntry(params, 1, 'simulate params')
			expect(getObjectEntry(blockSelector, 'blockHash', 'simulate block selector')).toBe(BLOCK_HASH)
			expect(getObjectEntry(blockSelector, 'requireCanonical', 'simulate block selector')).toBe(true)
			return encodeAbiParameters([{ type: 'uint256' }], [1n])
		}, calls)
		const client = createPublicClient({ chain: mainnet, transport: custom(provider) })

		const simulation = await client.simulateContract({ abi: OWNER_CHECK_ABI, address: TOKEN_ADDRESS, args: [RECIPIENT_ADDRESS], functionName: 'ownerCheck', blockHash: BLOCK_HASH })

		expect(simulation.result).toBe(1n)
		expect(calls).toHaveLength(1)
	})

	test('chained public client extensions keep earlier extensions and receive the extended client', () => {
		const client = createPublicClient({ transport: custom(createProvider(() => undefined, [])) })
		const seenByFirst: object[] = []
		const seenBySecond: object[] = []
		const extended = client
			.extend(base => {
				seenByFirst.push(base)
				return { first: () => 'first' as const }
			})
			.extend(withFirst => {
				seenBySecond.push(withFirst)
				return { second: () => withFirst.first() }
			})
			.extend(withBoth => ({ third: () => `${withBoth.first()}+${withBoth.second()}` as const }))

		expect(seenByFirst).toHaveLength(1)
		expect(seenBySecond).toHaveLength(1)
		expect(seenBySecond[0]).toHaveProperty('first')
		expect(seenBySecond[0]).toHaveProperty('extend')
		expect(extended.first()).toBe('first')
		expect(extended.second()).toBe('first')
		expect(extended.third()).toBe('first+first')
		expect(typeof extended.getBlockNumber).toBe('function')
		expect(typeof extended.extend).toBe('function')
	})

	test('public reads reject conflicting block selectors before RPC dispatch', async () => {
		const client = createPublicClient({
			transport: custom(
				createProvider(() => {
					throw new Error('Unexpected RPC dispatch')
				}, []),
			),
		})
		const parameters = { address: TOKEN_ADDRESS, blockNumber: 1n, blockTag: 'latest' } as const
		for (const read of [client.getBalance, client.getCode, client.getBytecode, client.getTransactionCount]) {
			await expect(read(parameters)).rejects.toThrow('only one block selector')
		}
		await expect(client.getBlock(parameters)).rejects.toThrow('only one block selector')
	})

	test('public client exposes raw gas estimation, gas price, and pending nonce RPCs', async () => {
		const calls: { method: string; params: unknown }[] = []
		const client = createPublicClient({
			transport: custom(
				createProvider(({ method, params }) => {
					if (method === 'eth_estimateGas') {
						const transaction = getArrayEntry(params, 0, 'estimate gas params')
						expect(getObjectEntry(transaction, 'from', 'estimate gas transaction')).toBe(getAddress(OWNER_ADDRESS))
						expect(getObjectEntry(transaction, 'to', 'estimate gas transaction')).toBe(RECIPIENT_ADDRESS)
						expect(getObjectEntry(transaction, 'value', 'estimate gas transaction')).toBe('0x5')
						return '0x10000'
					}
					if (method === 'eth_gasPrice') return '0x3b9aca00'
					if (method === 'eth_getTransactionCount') {
						expect(getArrayEntry(params, 0, 'transaction count params')).toBe(getAddress(OWNER_ADDRESS))
						expect(getArrayEntry(params, 1, 'transaction count params')).toBe('pending')
						return '0x7'
					}
					throw new Error(`Unexpected rpc method: ${method}`)
				}, calls),
			),
		})

		expect(await client.estimateGas({ account: OWNER_ADDRESS, to: RECIPIENT_ADDRESS, value: 5n })).toBe(65_536n)
		expect(await client.getGasPrice()).toBe(1_000_000_000n)
		expect(await client.getTransactionCount({ address: OWNER_ADDRESS, blockTag: 'pending' })).toBe(7n)
		expect(calls.map(call => call.method)).toEqual(['eth_estimateGas', 'eth_gasPrice', 'eth_getTransactionCount'])
	})

	test('public client rejects missing required rpc quantities', async () => {
		const client = createPublicClient({ transport: custom(createProvider(() => null, [])) })

		await expect(
			client.estimateContractGas({
				abi: BALANCE_OF_ABI,
				address: TOKEN_ADDRESS,
				args: [OWNER_ADDRESS],
				functionName: 'balanceOf',
			}),
		).rejects.toThrow('missing required gas estimate')
		await expect(client.estimateGas({ account: OWNER_ADDRESS, to: RECIPIENT_ADDRESS })).rejects.toThrow('missing required gas estimate')
		await expect(client.getBalance({ address: OWNER_ADDRESS })).rejects.toThrow('missing required balance')
		await expect(client.getBlockNumber()).rejects.toThrow('missing required block number')
		await expect(client.getChainId()).rejects.toThrow('missing required chain ID')
		await expect(client.getGasPrice()).rejects.toThrow('missing required gas price')
		await expect(client.getTransactionCount({ address: OWNER_ADDRESS })).rejects.toThrow('missing required transaction count')
	})

	for (const malformed of [
		{ kind: 'balance', label: 'negative decimal string', value: '-1' },
		{ kind: 'blockNumber', label: 'decimal string', value: '123' },
		{ kind: 'gasPrice', label: 'unsafe number', value: Number.MAX_SAFE_INTEGER + 1 },
		{ kind: 'transactionCount', label: 'negative bigint', value: -1n },
		{ kind: 'chainId', label: 'leading-zero hex string', value: '0x01' },
	] as const) {
		test(`public client rejects a present ${malformed.label} RPC quantity`, async () => {
			const client = createPublicClient({ transport: custom(createProvider(() => malformed.value, [])) })
			const result = (() => {
				switch (malformed.kind) {
					case 'balance':
						return client.getBalance({ address: OWNER_ADDRESS })
					case 'blockNumber':
						return client.getBlockNumber()
					case 'gasPrice':
						return client.getGasPrice()
					case 'transactionCount':
						return client.getTransactionCount({ address: OWNER_ADDRESS })
					case 'chainId':
						return client.getChainId()
					default:
						throw new Error('Unknown RPC quantity test case')
				}
			})()

			await expect(result).rejects.toThrow('RPC returned an invalid bigint value')
		})
	}

	for (const accepted of [
		{ expected: 42n, kind: 'balance', label: 'safe integer', value: 42 },
		{ expected: 7n, kind: 'blockNumber', label: 'nonnegative bigint', value: 7n },
		{ expected: 0n, kind: 'gasPrice', label: 'canonical zero quantity', value: '0x0' },
		{ expected: 10, kind: 'chainId', label: 'uppercase-digit hex quantity', value: '0xA' },
	] as const) {
		test(`public client accepts ${accepted.label} RPC quantity input`, async () => {
			const client = createPublicClient({ transport: custom(createProvider(() => accepted.value, [])) })
			const result = await (() => {
				switch (accepted.kind) {
					case 'balance':
						return client.getBalance({ address: OWNER_ADDRESS })
					case 'blockNumber':
						return client.getBlockNumber()
					case 'gasPrice':
						return client.getGasPrice()
					case 'chainId':
						return client.getChainId()
					default:
						throw new Error('Unknown RPC quantity test case')
				}
			})()

			expect(result).toBe(accepted.expected)
		})
	}

	test('gas estimation forwards an optional pinned block without changing default request semantics', async () => {
		const requests: unknown[] = []
		const client = createPublicClient({
			transport: custom({
				request: async ({ method, params }) => {
					if (method !== 'eth_estimateGas') throw new Error('Unexpected RPC method')
					requests.push(params)
					return '0x5208'
				},
			}),
		})
		const abi = [parseAbiItem('function value() view returns (uint256)')]
		await client.estimateGas({ to: TOKEN_ADDRESS, blockNumber: 42n })
		await client.estimateContractGas({ address: TOKEN_ADDRESS, abi, functionName: 'value', blockNumber: 43n })
		await client.estimateGas({ to: TOKEN_ADDRESS })
		await client.estimateContractGas({ address: TOKEN_ADDRESS, abi, functionName: 'value' })
		expect(requests.map(parameters => (Array.isArray(parameters) ? parameters.slice(1) : parameters))).toEqual([['0x2a'], ['0x2b'], [], []])
	})
})
