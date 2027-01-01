import { describe, expect, test } from 'bun:test'
import { createPublicClient, custom, decodeEventLog, encodeAbiParameters, encodeEventTopics, getAddress, keccak256, mainnet, parseAbiItem, toHex, type Abi, type AbiParameter, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, BLOCK_HASH, TX_HASH, getArrayEntry, createProvider, TOKEN_ADDRESS, TRANSFER_EVENT_ABI, getObjectEntry, createRawLog, getDecodedEntry } from '../../../tests/ethereumFixtures'

const LOG_TOPIC_A = `0x${'44'.repeat(32)}` satisfies Hex

const LOG_TOPIC_B = `0x${'55'.repeat(32)}` satisfies Hex

const LOG_TOPIC_C = `0x${'66'.repeat(32)}` satisfies Hex

describe('event topics and logs', () => {
	test('encodes indexed bytes of odd length', () => {
		const oddBytesEventAbi = [
			{
				inputs: [
					{ indexed: true, name: 'fixed', type: 'bytes1' },
					{ indexed: true, name: 'dynamic', type: 'bytes' },
				],
				name: 'OddBytes',
				type: 'event',
			},
		] as const
		expect(
			encodeEventTopics({
				abi: oddBytesEventAbi,
				args: {
					dynamic: '0x1',
					fixed: '0x1',
				},
				eventName: 'OddBytes',
			}),
		).toEqual(['0x8e116c9360bbe2babb572771bef9e7dc316ca38e5c8b8660288df9d109be14f2', `0x10${'00'.repeat(31)}`, '0x5fe7f977e71dba2ea1a68e21057beebb9be2ac30c6410aa38d4f3fbe41dcffd2'])
		expect(
			encodeEventTopics({
				abi: oddBytesEventAbi,
				args: ['0x12', '0x12'],
				eventName: 'OddBytes',
			}),
		).toEqual(['0x8e116c9360bbe2babb572771bef9e7dc316ca38e5c8b8660288df9d109be14f2', `0x12${'00'.repeat(31)}`, '0x5fa2358263196dbbf23d1ca7a509451f7a2f64c15837bfbb81298b1e3e24e4fa'])
		expect(() =>
			encodeEventTopics({
				abi: oddBytesEventAbi,
				args: {
					dynamic: '0x1',
					fixed: '0x123',
				},
				eventName: 'OddBytes',
			}),
		).toThrow('Wrong length: 1 len=1 exp=2')
	})

	test('encodes indexed arguments whether or not the unindexed ones are given', () => {
		const mixedIndexedEventAbi = [
			{
				inputs: [
					{ indexed: true, name: 'fixed', type: 'bytes1' },
					{ indexed: false, name: 'value', type: 'uint256' },
					{ indexed: true, name: 'dynamic', type: 'bytes' },
				],
				name: 'Mixed',
				type: 'event',
			},
		] as const
		const mixedIndexedTopics: (Hex | null)[] = ['0x14a2d594a2cb204ac32de7c5cd85d7edefbdcd1950db4ac196dfa859d6c00bb9', `0x10${'00'.repeat(31)}`, '0x5fe7f977e71dba2ea1a68e21057beebb9be2ac30c6410aa38d4f3fbe41dcffd2']
		expect(
			encodeEventTopics({
				abi: mixedIndexedEventAbi,
				args: ['0x1', '0x1'],
				eventName: 'Mixed',
			}),
		).toEqual(mixedIndexedTopics)
		expect(
			encodeEventTopics({
				abi: mixedIndexedEventAbi,
				args: ['0x1', 5n, '0x1'],
				eventName: 'Mixed',
			}),
		).toEqual(mixedIndexedTopics)
		expect(
			encodeEventTopics({
				abi: mixedIndexedEventAbi,
				args: {
					dynamic: '0x1',
					fixed: '0x1',
					value: 5n,
				},
				eventName: 'Mixed',
			}),
		).toEqual(mixedIndexedTopics)
	})

	test('leaves unfiltered indexed arguments as wildcards', () => {
		const partiallyFilteredEventAbi = [
			{
				inputs: [
					{ indexed: true, name: 'pool', type: 'address' },
					{ indexed: true, name: 'parent', type: 'address' },
					{ indexed: true, name: 'universeId', type: 'uint248' },
				],
				name: 'Deployment',
				type: 'event',
			},
		] as const
		expect(
			encodeEventTopics({
				abi: partiallyFilteredEventAbi,
				args: { universeId: 7n },
				eventName: 'Deployment',
			}),
		).toEqual([keccak256('Deployment(address,address,uint248)'), null, null, `0x${'00'.repeat(31)}07`])
	})

	test('event argument types match the named-object decoder shape', async () => {
		const topics = encodeEventTopics({
			abi: TRANSFER_EVENT_ABI,
			args: [OWNER_ADDRESS, RECIPIENT_ADDRESS, null],
			eventName: 'Transfer',
		}).filter((topic): topic is Hex => topic !== null)
		const data = encodeAbiParameters([{ name: 'value', type: 'uint256' }], [25n])
		const decodedEvent = decodeEventLog({
			abi: TRANSFER_EVENT_ABI,
			data,
			topics,
		})
		type DecodedArgsAreArray = typeof decodedEvent.args extends readonly unknown[] ? true : false
		const decodedArgsAreArray: DecodedArgsAreArray = false
		expect(decodedArgsAreArray).toBe(false)
		expect(Array.isArray(decodedEvent.args)).toBe(false)
		expect(decodedEvent.args.from).toBe(getAddress(OWNER_ADDRESS))
		expect(decodedEvent.args.to).toBe(getAddress(RECIPIENT_ADDRESS))
		expect(decodedEvent.args.value).toBe(25n)
		const widenedNamedAbi: Abi = TRANSFER_EVENT_ABI
		const widenedDecodedEvent = decodeEventLog({ abi: widenedNamedAbi, data, topics })
		const widenedNamedArgs: Readonly<Record<string, unknown>> | readonly unknown[] = widenedDecodedEvent.args
		expect(Array.isArray(widenedNamedArgs)).toBe(false)
		expect(Reflect.get(widenedNamedArgs, 'from')).toBe(getAddress(OWNER_ADDRESS))

		const client = createPublicClient({
			chain: mainnet,
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_getLogs') throw new Error(`Unexpected rpc method: ${method}`)
					return [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data,
							logIndex: '0x0',
							removed: false,
							topics,
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					]
				}, []),
			),
		})
		const [log] = await client.getLogs({ event: TRANSFER_EVENT_ABI[0] })
		if (log?.args === undefined) throw new Error('decoded event log args missing')
		type LogArgsAreArray = typeof log.args extends readonly unknown[] ? true : false
		const logArgsAreArray: LogArgsAreArray = false
		expect(logArgsAreArray).toBe(false)
		expect(Array.isArray(log.args)).toBe(false)
		expect(log.args.from).toBe(getAddress(OWNER_ADDRESS))
		expect(log.args.to).toBe(getAddress(RECIPIENT_ADDRESS))
		expect(log.args.value).toBe(25n)
		const widenedEvent: AbiParameter = TRANSFER_EVENT_ABI[0]
		const [widenedLog] = await client.getLogs({ event: widenedEvent })
		if (widenedLog?.args === undefined) throw new Error('widened decoded event log args missing')
		const widenedLogArgs: Readonly<Record<string, unknown>> | readonly unknown[] = widenedLog.args
		expect(Array.isArray(widenedLogArgs)).toBe(false)
	})

	test('zero-input events expose empty named argument objects', async () => {
		const event = [{ inputs: [], name: 'Finished', type: 'event' }] as const
		const topics = encodeEventTopics({ abi: event, eventName: 'Finished' }).filter((topic): topic is Hex => topic !== null)
		const decoded = decodeEventLog({ abi: event, data: '0x', topics })
		type DecodedArgsAreArray = typeof decoded.args extends readonly unknown[] ? true : false
		const decodedArgsAreArray: DecodedArgsAreArray = false
		expect(decodedArgsAreArray).toBe(false)
		expect(decoded.args).toEqual({})
		expect(Array.isArray(decoded.args)).toBe(false)

		const client = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_getLogs') throw new Error(`Unexpected rpc method: ${method}`)
					return [{ address: TOKEN_ADDRESS, blockHash: BLOCK_HASH, blockNumber: '0x1', data: '0x', logIndex: '0x0', removed: false, topics, transactionHash: TX_HASH, transactionIndex: '0x0' }]
				}, []),
			),
		})
		const [log] = await client.getLogs({ event: event[0] })
		if (log?.args === undefined) throw new Error('zero-input event log args missing')
		type LogArgsAreArray = typeof log.args extends readonly unknown[] ? true : false
		const logArgsAreArray: LogArgsAreArray = false
		expect(logArgsAreArray).toBe(false)
		expect(log.args).toEqual({})
		expect(Array.isArray(log.args)).toBe(false)
	})

	test('decodes anonymous events without treating their first indexed topic as a signature', () => {
		const anonymousEventAbi = [
			{
				anonymous: true,
				inputs: [
					{ indexed: true, name: 'owner', type: 'address' },
					{ name: 'amount', type: 'uint256' },
				],
				name: 'AnonymousDeposit',
				type: 'event',
			},
		] as const
		const topics = encodeEventTopics({
			abi: anonymousEventAbi,
			args: { amount: null, owner: OWNER_ADDRESS },
			eventName: 'AnonymousDeposit',
		}).filter((topic): topic is Hex => topic !== null)

		const decoded = decodeEventLog({
			abi: anonymousEventAbi,
			data: encodeAbiParameters([{ name: 'amount', type: 'uint256' }], [25n]),
			topics,
		})

		expect(decoded.eventName).toBe('AnonymousDeposit')
		expect(getDecodedEntry(decoded.args, 0, 'owner', 'anonymous event args')).toBe(getAddress(OWNER_ADDRESS))
		expect(getDecodedEntry(decoded.args, 1, 'amount', 'anonymous event args')).toBe(25n)

		let ambiguityError: unknown
		try {
			decodeEventLog({
				abi: [anonymousEventAbi[0], { ...anonymousEventAbi[0], name: 'AnonymousWithdrawal' }],
				data: encodeAbiParameters([{ name: 'amount', type: 'uint256' }], [25n]),
				topics,
			})
		} catch (error) {
			ambiguityError = error
		}
		expect(ambiguityError).toBeInstanceOf(Error)
		if (!(ambiguityError instanceof Error)) throw new Error('Expected anonymous event ambiguity error')
		expect(ambiguityError.name).toBe('AbiEventSignatureAmbiguousError')
	})

	test('widened partially named event inputs expose positional getLogs arguments', async () => {
		const partiallyNamedEvent = [
			{
				inputs: [{ name: 'named', type: 'uint256' }, { type: 'uint256' }],
				name: 'PartiallyNamed',
				type: 'event',
			},
		] as const
		const topics = encodeEventTopics({ abi: partiallyNamedEvent, eventName: 'PartiallyNamed' }).filter((topic): topic is Hex => topic !== null)
		const data = encodeAbiParameters(partiallyNamedEvent[0].inputs, [3n, 4n])
		const widenedEvent: AbiParameter = partiallyNamedEvent[0]
		const client = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method !== 'eth_getLogs') throw new Error(`Unexpected rpc method: ${method}`)
					return [{ address: TOKEN_ADDRESS, blockHash: BLOCK_HASH, blockNumber: '0x1', data, logIndex: '0x0', removed: false, topics, transactionHash: TX_HASH, transactionIndex: '0x0' }]
				}, []),
			),
		})

		const [log] = await client.getLogs({ event: widenedEvent })
		if (log?.args === undefined) throw new Error('widened partially named event log args missing')
		const widenedLogArgs: Readonly<Record<string, unknown>> | readonly unknown[] = log.args
		expect(Array.isArray(widenedLogArgs)).toBe(true)
	})

	for (const anonymous of [true, false]) {
		test(`encodes OR topic slots with anonymous=${anonymous}`, () => {
			const abi = [
				{
					type: 'event',
					name: 'Alternatives',
					anonymous,
					inputs: [
						{ name: 'first', type: 'uint256', indexed: true },
						{ name: 'data', type: 'uint256', indexed: false },
						{ name: 'last', type: 'uint256', indexed: true },
					],
				},
			] as const
			const one = toHex(1n, { size: 32 })
			const two = toHex(2n, { size: 32 })
			const signature = anonymous ? [] : [keccak256('Alternatives(uint256,uint256,uint256)')]
			for (const args of [{ first: [1n, 2n], last: null }, [[1n, 2n], null], [[1n, 2n], 99n, null]]) {
				expect(encodeEventTopics({ abi, eventName: 'Alternatives', args })).toEqual([...signature, [one, two], null])
			}
			expect(encodeEventTopics({ abi, eventName: 'Alternatives', args: { last: [1n, 2n] } })).toEqual([...signature, null, [one, two]])
			const single = [{ type: 'event', name: 'Single', anonymous, inputs: [{ name: 'value', type: 'uint256', indexed: true }] }] as const
			expect(encodeEventTopics({ abi: single, eventName: 'Single', args: { value: [1n, 2n] } })).toEqual([...(anonymous ? [] : [keccak256('Single(uint256)')]), [one, two]])
		})
	}

	for (const anonymous of [true, false]) {
		test(`keeps indexed ABI arrays and tuples scalar beside OR filters (anonymous=${anonymous})`, () => {
			const abi = [
				{
					type: 'event',
					name: 'Complex',
					anonymous,
					inputs: [
						{ name: 'values', type: 'uint256[]', indexed: true },
						{
							name: 'pair',
							type: 'tuple',
							indexed: true,
							components: [
								{ name: 'a', type: 'uint256' },
								{ name: 'b', type: 'uint256' },
							],
						},
						{ name: 'choice', type: 'uint256', indexed: true },
					],
				},
			] as const
			const scalar = encodeEventTopics({ abi, eventName: 'Complex', args: { values: [1n, 2n], pair: [3n, 4n], choice: 5n } })
			const alternatives = encodeEventTopics({ abi, eventName: 'Complex', args: { values: [1n, 2n], pair: [3n, 4n], choice: [5n, 6n] } })
			expect(alternatives.slice(0, -1)).toEqual(scalar.slice(0, -1))
			expect(alternatives.at(-1)).toEqual([toHex(5n, { size: 32 }), toHex(6n, { size: 32 })])
		})
	}

	test('getLogs encodes alternative indexed values as a JSON-RPC topic set', async () => {
		const id1 = `0x${'11'.repeat(32)}` satisfies Hex
		const id2 = `0x${'22'.repeat(32)}` satisfies Hex
		const event = parseAbiItem('event Swap(bytes32 indexed id,address indexed sender)')
		const calls: { method: string; params: unknown }[] = []
		const client = createPublicClient({
			transport: custom(
				createProvider(({ method }) => {
					if (method === 'eth_getLogs') return []
					throw new Error(`Unexpected method: ${method}`)
				}, calls),
			),
		})

		await client.getLogs({ event, args: { id: [id1, id2] } })
		const parameters = getArrayEntry(calls[0]?.params, 0, 'eth_getLogs params')
		const topics = getObjectEntry(parameters, 'topics', 'eth_getLogs filter')
		expect(topics).toEqual([encodeEventTopics({ abi: [event], eventName: 'Swap' })[0], [id1, id2], null])
	})

	for (const mismatch of [
		{ label: 'address', parameters: { address: TOKEN_ADDRESS }, response: { address: RECIPIENT_ADDRESS } },
		{ label: 'lower block bound', parameters: { fromBlock: 2n }, response: { blockNumber: '0x1' } },
		{ label: 'upper block bound', parameters: { toBlock: 0n }, response: { blockNumber: '0x1' } },
		{ label: 'required block metadata', parameters: { fromBlock: 1n }, response: { blockNumber: null } },
		{ label: 'single topic', parameters: { topics: [LOG_TOPIC_A] }, response: { topics: [LOG_TOPIC_B] } },
		{ label: 'alternative topics', parameters: { topics: [[LOG_TOPIC_A, LOG_TOPIC_B]] }, response: { topics: [LOG_TOPIC_C] } },
		{ label: 'wildcard topic positions', parameters: { topics: [null, null] }, response: { topics: [LOG_TOPIC_A] } },
		{ label: 'empty wildcard topic positions', parameters: { topics: [[], []] }, response: { topics: [LOG_TOPIC_A] } },
	] as const) {
		test(`getLogs rejects a provider result outside the requested ${mismatch.label} filter`, async () => {
			const client = createPublicClient({
				transport: custom(
					createProvider(
						() => [
							{
								address: TOKEN_ADDRESS,
								blockHash: BLOCK_HASH,
								blockNumber: '0x1',
								data: '0x',
								logIndex: '0x0',
								removed: false,
								topics: [LOG_TOPIC_A],
								transactionHash: TX_HASH,
								transactionIndex: '0x0',
								...mismatch.response,
							},
						],
						[],
					),
				),
			})

			await expect(client.getLogs(mismatch.parameters)).rejects.toThrow('RPC returned a log outside the requested filter')
		})
	}

	test('getLogs validates results against an immutable snapshot of nested topic alternatives', async () => {
		const requestedTopics = [[LOG_TOPIC_A, LOG_TOPIC_C], LOG_TOPIC_A]
		const client = createPublicClient({
			transport: custom(
				createProvider(({ params }) => {
					const filter = getArrayEntry(params, 0, 'eth_getLogs params')
					const topics = getObjectEntry(filter, 'topics', 'eth_getLogs filter')
					if (!Array.isArray(topics)) throw new Error('Expected mutable RPC topics')
					expect(topics).toEqual([[LOG_TOPIC_A, LOG_TOPIC_C], LOG_TOPIC_A])
					const alternatives = topics[0]
					if (!Array.isArray(alternatives)) throw new Error('Expected mutable RPC topic alternatives')
					alternatives.splice(0, alternatives.length, LOG_TOPIC_B)
					topics.splice(1, 1, LOG_TOPIC_B)
					return [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [LOG_TOPIC_B, LOG_TOPIC_B],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					]
				}, []),
			),
		})

		await expect(client.getLogs({ topics: requestedTopics })).rejects.toThrow('RPC returned a log outside the requested filter')
		expect(requestedTopics).toEqual([[LOG_TOPIC_A, LOG_TOPIC_C], LOG_TOPIC_A])
	})

	test('getLogs validates results against an immutable snapshot of block bounds', async () => {
		const parameters = { fromBlock: 2n }
		const client = createPublicClient({
			transport: custom(
				createProvider(({ params }) => {
					const filter = getArrayEntry(params, 0, 'eth_getLogs params')
					expect(getObjectEntry(filter, 'fromBlock', 'eth_getLogs filter')).toBe('0x2')
					parameters.fromBlock = 0n
					return [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					]
				}, []),
			),
		})

		await expect(client.getLogs(parameters)).rejects.toThrow('RPC returned a log outside the requested filter')
	})

	test('getLogs accepts results matching address arrays, block boundaries, wildcards, and alternative topics', async () => {
		const mixedCaseTopic = `0x${'AB'.repeat(32)}` satisfies Hex
		const normalizedTopic = `0x${'ab'.repeat(32)}` satisfies Hex
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() => [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [LOG_TOPIC_C, mixedCaseTopic, LOG_TOPIC_C],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					],
					[],
				),
			),
		})

		const logs = await client.getLogs({
			address: [RECIPIENT_ADDRESS, TOKEN_ADDRESS],
			fromBlock: 1n,
			toBlock: 1n,
			topics: [null, [LOG_TOPIC_A, mixedCaseTopic]],
		})
		expect(logs[0]?.topics).toEqual([LOG_TOPIC_C, normalizedTopic, LOG_TOPIC_C])
	})

	test('getLogs allows missing block metadata when no block range was requested', async () => {
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() => [
						{
							address: TOKEN_ADDRESS,
							blockHash: null,
							blockNumber: null,
							data: '0x',
							logIndex: null,
							removed: false,
							topics: [],
							transactionHash: null,
							transactionIndex: null,
						},
					],
					[],
				),
			),
		})

		const logs = await client.getLogs({ address: TOKEN_ADDRESS, topics: [] })
		expect(logs[0]?.blockNumber).toBeUndefined()
	})

	test('getLogs treats an empty address array as a wildcard', async () => {
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() => [
						{
							address: RECIPIENT_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					],
					[],
				),
			),
		})

		const logs = await client.getLogs({ address: [] })
		expect(logs[0]?.address.toLowerCase()).toBe(RECIPIENT_ADDRESS.toLowerCase())
	})

	test('getLogs treats an empty positional topic alternative as a wildcard', async () => {
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() => [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [LOG_TOPIC_A],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					],
					[],
				),
			),
		})

		const logs = await client.getLogs({ topics: [[]] })
		expect(logs[0]?.topics).toEqual([LOG_TOPIC_A])
	})

	test('public client rejects logs without the required topics array', async () => {
		const log = createRawLog()
		Reflect.deleteProperty(log, 'topics')
		const client = createPublicClient({ transport: custom(createProvider(() => [log], [])) })

		await expect(client.getLogs({})).rejects.toThrow('without topics')
	})

	test('public client preserves an omitted removed flag and rejects invalid flag values', async () => {
		const logWithoutRemoved = createRawLog()
		Reflect.deleteProperty(logWithoutRemoved, 'removed')
		let result: unknown = [logWithoutRemoved]
		const client = createPublicClient({ transport: custom(createProvider(() => result, [])) })

		expect((await client.getLogs({}))[0]?.removed).toBeUndefined()

		result = [createRawLog({ removed: '0x0' })]
		await expect(client.getLogs({})).rejects.toThrow('invalid removed flag')
	})

	for (const source of ['log query', 'transaction receipt'] as const) {
		test(`public client rejects a non-bytes32 topic from a ${source}`, async () => {
			const rawLog = {
				address: TOKEN_ADDRESS,
				blockHash: BLOCK_HASH,
				blockNumber: '0x1',
				data: '0x',
				logIndex: '0x0',
				removed: false,
				topics: ['0x12'],
				transactionHash: TX_HASH,
				transactionIndex: '0x0',
			}
			const client = createPublicClient({
				transport: custom(
					createProvider(
						() =>
							source === 'log query'
								? [rawLog]
								: {
										blockHash: BLOCK_HASH,
										blockNumber: '0x1',
										cumulativeGasUsed: '0x5208',
										from: OWNER_ADDRESS,
										gasUsed: '0x5208',
										logs: [rawLog],
										status: '0x1',
										to: RECIPIENT_ADDRESS,
										transactionHash: TX_HASH,
										transactionIndex: '0x0',
										type: '0x2',
									},
						[],
					),
				),
			})
			const result = source === 'log query' ? client.getLogs({}) : client.getTransactionReceipt({ hash: TX_HASH })

			await expect(result).rejects.toThrow('RPC returned an invalid hash')
		})
	}

	test('public client preserves valid mixed-case bytes32 log topics', async () => {
		const topic = `0x${'AB'.repeat(32)}` satisfies Hex
		const normalizedTopic = `0x${'ab'.repeat(32)}` satisfies Hex
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() => [
						{
							address: TOKEN_ADDRESS,
							blockHash: BLOCK_HASH,
							blockNumber: '0x1',
							data: '0x',
							logIndex: '0x0',
							removed: false,
							topics: [topic],
							transactionHash: TX_HASH,
							transactionIndex: '0x0',
						},
					],
					[],
				),
			),
		})

		const logs = await client.getLogs({})
		expect(logs[0]?.topics).toEqual([normalizedTopic])
	})
})
