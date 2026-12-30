import { describe, expect, test } from 'bun:test'
import { decodeFunctionData, decodeFunctionResult, decodeEventLog, encodeAbiParameters, encodeDeployData, encodeEventTopics, encodeFunctionData, formatAbiItem, getAddress, parseAbiItem, parseAbiParameters, type Abi, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, TRANSFER_EVENT_ABI, TRANSFER_ABI, getDecodedEntry } from '../../../tests/ethereumFixtures'

const SUBMIT_REPORT_ABI = [
	{
		inputs: [
			{ name: 'reportId', type: 'uint256' },
			{ name: 'amount1', type: 'uint128' },
			{ name: 'amount2', type: 'uint128' },
			{ name: 'stateHash', type: 'bytes32' },
		],
		name: 'submitReport',
		type: 'function',
	},
	{
		inputs: [
			{ name: 'reportId', type: 'uint256' },
			{ name: 'amount1', type: 'uint128' },
			{ name: 'amount2', type: 'uint128' },
			{ name: 'stateHash', type: 'bytes32' },
			{ name: 'reporter', type: 'address' },
		],
		name: 'submitReport',
		type: 'function',
	},
]

const WITHDRAW_DEPOSIT_OVERLOAD_ABI = [
	{
		inputs: [
			{ name: 'depositIndex', type: 'uint256' },
			{ name: 'outcome', type: 'uint8' },
		],
		name: 'withdrawDeposit',
		type: 'function',
	},
	{
		inputs: [
			{
				components: [
					{ name: 'depositor', type: 'address' },
					{ name: 'amount', type: 'uint256' },
				],
				name: 'proof',
				type: 'tuple',
			},
			{ name: 'outcome', type: 'uint8' },
		],
		name: 'withdrawDeposit',
		type: 'function',
	},
] as const

describe('ABI encoding and decoding', () => {
	test('function calls round-trip through encoding and decoding', () => {
		const lowerCaseOwner = OWNER_ADDRESS.toLowerCase()
		const transferCall = encodeFunctionData({
			abi: TRANSFER_ABI,
			functionName: 'transfer',
			args: [lowerCaseOwner, 15n],
		})
		const decodedCall = decodeFunctionData({
			abi: TRANSFER_ABI,
			data: transferCall,
		})
		expect(decodedCall.functionName).toBe('transfer')
		expect(decodedCall.args).toEqual([getAddress(lowerCaseOwner), 15n])
		const arrayCallAbi = [
			{
				inputs: [{ name: 'values', type: 'uint256[]' }],
				name: 'setValues',
				outputs: [],
				type: 'function',
			},
		] as const
		expect(
			decodeFunctionData({
				abi: arrayCallAbi,
				data: encodeFunctionData({
					abi: arrayCallAbi,
					args: [[1n, 2n]],
					functionName: 'setValues',
				}),
			}).args,
		).toEqual([[1n, 2n]])
		const tupleArrayCallAbi = [
			{
				inputs: [
					{
						components: [
							{ name: 'amount', type: 'uint256' },
							{ name: 'recipient', type: 'address' },
						],
						name: 'items',
						type: 'tuple[]',
					},
				],
				name: 'setItems',
				outputs: [],
				type: 'function',
			},
		] as const
		expect(
			decodeFunctionData({
				abi: tupleArrayCallAbi,
				data: encodeFunctionData({
					abi: tupleArrayCallAbi,
					args: [[{ amount: 3n, recipient: lowerCaseOwner }]],
					functionName: 'setItems',
				}),
			}).args,
		).toEqual([[{ amount: 3n, recipient: getAddress(lowerCaseOwner) }]])
	})

	test('event topics and data decode into named arguments', () => {
		const eventTopics = encodeEventTopics({
			abi: TRANSFER_EVENT_ABI,
			eventName: 'Transfer',
			args: [OWNER_ADDRESS, RECIPIENT_ADDRESS, null],
		})
		const decodedEvent = decodeEventLog({
			abi: TRANSFER_EVENT_ABI,
			data: encodeAbiParameters([{ name: 'value', type: 'uint256' }], [25n]),
			topics: eventTopics.filter((topic): topic is Hex => topic !== null),
		})
		expect(decodedEvent.eventName).toBe('Transfer')
		expect(getDecodedEntry(decodedEvent.args, 0, 'from', 'decoded event args')).toBe(getAddress(OWNER_ADDRESS))
		expect(getDecodedEntry(decodedEvent.args, 1, 'to', 'decoded event args')).toBe(getAddress(RECIPIENT_ADDRESS))
		expect(getDecodedEntry(decodedEvent.args, 2, 'value', 'decoded event args')).toBe(25n)
	})

	test('deploy data appends the encoded constructor arguments to the bytecode', () => {
		const deploymentData = encodeDeployData({
			abi: [
				{
					inputs: [
						{ name: 'owner', type: 'address' },
						{ name: 'supply', type: 'uint256' },
					],
					type: 'constructor',
				},
			],
			args: [OWNER_ADDRESS, 7n],
			bytecode: '0x60006001',
		})
		expect(deploymentData).toBe(
			`0x60006001${encodeAbiParameters(
				[
					{ name: 'owner', type: 'address' },
					{ name: 'supply', type: 'uint256' },
				],
				[OWNER_ADDRESS, 7n],
			).slice(2)}`,
		)
		expect(
			encodeDeployData({
				abi: [],
				bytecode: '0x60006002',
			}),
		).toBe('0x60006002')
	})

	test('parses human-readable parameters, functions, and events', () => {
		expect(parseAbiParameters('address indexed from, uint256 amount')).toEqual([
			{ indexed: true, name: 'from', type: 'address' },
			{ name: 'amount', type: 'uint256' },
		])
		expect(parseAbiParameters('address depositor, (uint256 amount, bytes32 salt) proof')).toEqual([
			{ name: 'depositor', type: 'address' },
			{
				components: [
					{ name: 'amount', type: 'uint256' },
					{ name: 'salt', type: 'bytes32' },
				],
				name: 'proof',
				type: 'tuple',
			},
		])
		expect(parseAbiItem('function transfer(address to, uint256 amount)')).toEqual({
			inputs: [
				{ name: 'to', type: 'address' },
				{ name: 'amount', type: 'uint256' },
			],
			name: 'transfer',
			outputs: [],
			type: 'function',
		})
		expect(parseAbiItem('function balanceOf(address owner) view returns (uint256 balance)')).toEqual({
			inputs: [{ name: 'owner', type: 'address' }],
			name: 'balanceOf',
			outputs: [{ name: 'balance', type: 'uint256' }],
			stateMutability: 'view',
			type: 'function',
		})
		expect(parseAbiItem('function aliasTypes(uint value, byte flag) external view returns (uint result, byte raw)')).toEqual({
			inputs: [
				{ name: 'value', type: 'uint256' },
				{ name: 'flag', type: 'bytes1' },
			],
			name: 'aliasTypes',
			outputs: [
				{ name: 'result', type: 'uint256' },
				{ name: 'raw', type: 'bytes1' },
			],
			stateMutability: 'view',
			type: 'function',
		})
		expect(
			encodeFunctionData({
				abi: [parseAbiItem('function aliasTypes(uint value, byte flag) external view returns (uint result, byte raw)')],
				functionName: 'aliasTypes',
				args: [7n, '0xaa'],
			}),
		).toBe(
			encodeFunctionData({
				abi: [
					{
						inputs: [
							{ name: 'value', type: 'uint256' },
							{ name: 'flag', type: 'bytes1' },
						],
						name: 'aliasTypes',
						outputs: [
							{ name: 'result', type: 'uint256' },
							{ name: 'raw', type: 'bytes1' },
						],
						stateMutability: 'view',
						type: 'function',
					},
				],
				functionName: 'aliasTypes',
				args: [7n, '0xaa'],
			}),
		)
		expect(parseAbiItem('function withdrawDeposit((address depositor, uint256 amount) proof, uint8 outcome) nonpayable returns (uint256 amountToWithdrawAttoRep)')).toEqual({
			inputs: [
				{
					components: [
						{ name: 'depositor', type: 'address' },
						{ name: 'amount', type: 'uint256' },
					],
					name: 'proof',
					type: 'tuple',
				},
				{ name: 'outcome', type: 'uint8' },
			],
			name: 'withdrawDeposit',
			outputs: [{ name: 'amountToWithdrawAttoRep', type: 'uint256' }],
			stateMutability: 'nonpayable',
			type: 'function',
		})
		expect(parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)')).toEqual({
			inputs: [
				{ indexed: true, name: 'from', type: 'address' },
				{ indexed: true, name: 'to', type: 'address' },
				{ name: 'value', type: 'uint256' },
			],
			name: 'Transfer',
			type: 'event',
		})
	})

	test('ABI formatting preserves mutability and named tuple components', () => {
		expect(
			formatAbiItem({
				inputs: [
					{
						components: [
							{ name: 'amount', type: 'uint256' },
							{ name: 'owner', type: 'address' },
						],
						name: 'item',
						type: 'tuple',
					},
				],
				name: 'inspect',
				outputs: [
					{
						components: [
							{ name: 'ok', type: 'bool' },
							{ name: 'id', type: 'bytes32' },
						],
						name: 'result',
						type: 'tuple',
					},
				],
				stateMutability: 'view',
				type: 'function',
			}),
		).toBe('function inspect((uint256 amount, address owner) item) view returns ((bool ok, bytes32 id) result)')
		expect(formatAbiItem({ inputs: [{ name: 'amount', type: 'uint256' }], name: 'deposit', outputs: [], stateMutability: 'payable', type: 'function' })).toBe('function deposit(uint256 amount) payable')
	})

	test('named multi-output results support positional and property access', () => {
		const abi = [
			{
				inputs: [],
				name: 'universe',
				outputs: [
					{ name: 'forkTime', type: 'uint256' },
					{ name: 'reputationToken', type: 'address' },
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const result = decodeFunctionResult({
			abi,
			data: encodeAbiParameters(abi[0].outputs, [7n, OWNER_ADDRESS]),
			functionName: 'universe',
		})

		expect<unknown>(result).toEqual([7n, getAddress(OWNER_ADDRESS)])
		expect(result.forkTime).toBe(7n)
		expect(result.reputationToken).toBe(getAddress(OWNER_ADDRESS))
		expect(Object.keys(result)).toEqual(['0', '1'])
	})

	test('named multi-output results serialize as arrays', () => {
		const serializableAbi = [
			{
				inputs: [],
				name: 'serializable',
				outputs: [
					{ name: 'owner', type: 'address' },
					{ name: 'enabled', type: 'bool' },
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const serializableResult = decodeFunctionResult({
			abi: serializableAbi,
			data: encodeAbiParameters(serializableAbi[0].outputs, [OWNER_ADDRESS, true]),
			functionName: 'serializable',
		})
		expect(JSON.stringify(serializableResult)).toBe(`["${getAddress(OWNER_ADDRESS)}",true]`)
	})

	test('output names that match array members do not replace them', () => {
		const collisionAbi = [
			{
				inputs: [],
				name: 'collision',
				outputs: [
					{ name: 'length', type: 'uint256' },
					{ name: 'map', type: 'uint256' },
					{ name: 'pop', type: 'uint256' },
					{ name: 'safeName', type: 'uint256' },
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const collisionResult = decodeFunctionResult({
			abi: collisionAbi,
			data: encodeAbiParameters(collisionAbi[0].outputs, [1n, 2n, 3n, 4n]),
			functionName: 'collision',
		})
		type PopIsDecodedValue = typeof collisionResult extends { readonly pop: bigint } ? true : false
		const popIsDecodedValue: PopIsDecodedValue = false

		expect([...collisionResult]).toEqual([1n, 2n, 3n, 4n])
		expect(collisionResult.length).toBe(4)
		expect(collisionResult.map(value => value * 2n)).toEqual([2n, 4n, 6n, 8n])
		expect(typeof Reflect.get(collisionResult, 'pop')).toBe('function')
		expect(popIsDecodedValue).toBeFalse()
		expect(collisionResult.safeName).toBe(4n)
	})

	test('output names that match object prototype members or positions do not replace them', () => {
		const prototypeCollisionAbi = [
			{
				inputs: [],
				name: 'prototypeCollision',
				outputs: [
					{ name: 'safeName', type: 'address' },
					{ name: '__defineGetter__', type: 'uint256' },
					{ name: '0', type: 'uint256' },
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const prototypeCollisionResult = decodeFunctionResult({
			abi: prototypeCollisionAbi,
			data: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }], [OWNER_ADDRESS, 2n, 3n]),
			functionName: 'prototypeCollision',
		})
		type PrototypeGetterIsDecodedValue = typeof prototypeCollisionResult extends { readonly __defineGetter__: bigint } ? true : false
		type PositionalZeroIsDecodedValue = typeof prototypeCollisionResult extends { readonly '0': bigint } ? true : false
		const prototypeGetterIsDecodedValue: PrototypeGetterIsDecodedValue = false
		const positionalZeroIsDecodedValue: PositionalZeroIsDecodedValue = false

		expect([...prototypeCollisionResult]).toEqual([getAddress(OWNER_ADDRESS), 2n, 3n])
		expect(typeof Reflect.get(prototypeCollisionResult, '__defineGetter__')).toBe('function')
		expect(Reflect.get(prototypeCollisionResult, '0')).toBe(getAddress(OWNER_ADDRESS))
		expect(prototypeGetterIsDecodedValue).toBeFalse()
		expect(positionalZeroIsDecodedValue).toBeFalse()
		expect(prototypeCollisionResult.safeName).toBe(getAddress(OWNER_ADDRESS))
	})

	test('named tuples keep components whose names match array members', () => {
		const namedTupleAbi = [
			{
				inputs: [
					{
						components: [
							{ name: 'length', type: 'uint256' },
							{ name: 'normal', type: 'uint256' },
						],
						name: 'item',
						type: 'tuple',
					},
				],
				name: 'namedTuple',
				outputs: [
					{
						components: [
							{ name: 'length', type: 'uint256' },
							{ name: 'normal', type: 'uint256' },
						],
						name: 'items',
						type: 'tuple[]',
					},
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const encodedNamedTuple = encodeFunctionData({
			abi: namedTupleAbi,
			args: [{ length: 5n, normal: 6n }],
			functionName: 'namedTuple',
		})
		const decodedNamedTupleInput = getDecodedEntry(decodeFunctionData({ abi: namedTupleAbi, data: encodedNamedTuple }).args, 0, 'item', 'named tuple arguments')
		const decodedNamedTupleOutput = decodeFunctionResult({
			abi: namedTupleAbi,
			data: encodeAbiParameters([{ components: [{ type: 'uint256' }, { type: 'uint256' }], type: 'tuple[]' }], [[[7n, 8n]]]),
			functionName: 'namedTuple',
		})

		expect(getDecodedEntry(decodedNamedTupleInput, 0, 'length', 'named tuple input')).toBe(5n)
		expect(getDecodedEntry(decodedNamedTupleInput, 1, 'normal', 'named tuple input')).toBe(6n)
		expect(decodedNamedTupleOutput[0]?.length).toBe(7n)
		expect(decodedNamedTupleOutput[0]?.normal).toBe(8n)
	})

	test('numeric-looking output names stay accessible without replacing positions', () => {
		const numericNameAbi = [
			{
				inputs: [],
				name: 'numericNames',
				outputs: [
					{ name: '-1', type: 'address' },
					{ name: '1.5', type: 'uint256' },
					{ name: '01', type: 'uint256' },
					{ name: '0', type: 'uint256' },
				],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const numericNameResult = decodeFunctionResult({
			abi: numericNameAbi,
			data: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [OWNER_ADDRESS, 2n, 3n, 4n]),
			functionName: 'numericNames',
		})
		type NumericZeroIsDecodedValue = typeof numericNameResult extends { readonly '0': bigint } ? true : false
		const numericZeroIsDecodedValue: NumericZeroIsDecodedValue = false

		expect(numericNameResult['-1']).toBe(getAddress(OWNER_ADDRESS))
		expect(numericNameResult['1.5']).toBe(2n)
		expect(numericNameResult['01']).toBe(3n)
		expect(Reflect.get(numericNameResult, '0')).toBe(getAddress(OWNER_ADDRESS))
		expect(numericZeroIsDecodedValue).toBeFalse()
	})

	test('partially named outputs decode as a plain array', () => {
		const partiallyNamedAbi = [
			{
				inputs: [],
				name: 'partiallyNamed',
				outputs: [{ name: 'named', type: 'uint256' }, { type: 'uint256' }],
				stateMutability: 'view',
				type: 'function',
			},
		] as const
		const partiallyNamedResult = decodeFunctionResult({
			abi: partiallyNamedAbi,
			data: encodeAbiParameters(partiallyNamedAbi[0].outputs, [1n, 2n]),
			functionName: 'partiallyNamed',
		})
		type PartialNameIsDecodedAlias = typeof partiallyNamedResult extends { readonly named: bigint } ? true : false
		const partialNameIsDecodedAlias: PartialNameIsDecodedAlias = false

		expect([...partiallyNamedResult]).toEqual([1n, 2n])
		expect(Reflect.has(partiallyNamedResult, 'named')).toBeFalse()
		expect(partialNameIsDecodedAlias).toBeFalse()

		const partiallyNamedEvent = [
			{
				inputs: [{ name: 'named', type: 'uint256' }, { type: 'uint256' }],
				name: 'PartiallyNamed',
				type: 'event',
			},
		] as const
		const decodedPartiallyNamedEvent = decodeEventLog({
			abi: partiallyNamedEvent,
			data: encodeAbiParameters(partiallyNamedEvent[0].inputs, [3n, 4n]),
			topics: encodeEventTopics({ abi: partiallyNamedEvent, eventName: 'PartiallyNamed' }).filter((topic): topic is Hex => topic !== null),
		})

		expect([...decodedPartiallyNamedEvent.args]).toEqual([3n, 4n])
		expect(Reflect.has(decodedPartiallyNamedEvent.args, 'named')).toBeFalse()
		const widenedPartiallyNamedAbi: Abi = partiallyNamedEvent
		const widenedPartiallyNamedEvent = decodeEventLog({
			abi: widenedPartiallyNamedAbi,
			data: encodeAbiParameters(partiallyNamedEvent[0].inputs, [3n, 4n]),
			topics: encodeEventTopics({ abi: partiallyNamedEvent, eventName: 'PartiallyNamed' }).filter((topic): topic is Hex => topic !== null),
		})
		const widenedPartialArgs: Readonly<Record<string, unknown>> | readonly unknown[] = widenedPartiallyNamedEvent.args
		expect(Array.isArray(widenedPartialArgs)).toBe(true)
	})

	test('overloaded function selection resolves by signature and argument count', () => {
		const stateHash = `0x${'55'.repeat(32)}` satisfies Hex
		const fourArgumentCall = encodeFunctionData({
			abi: SUBMIT_REPORT_ABI,
			functionName: 'submitReport',
			args: [7n, 8n, 9n, stateHash],
		})
		const fiveArgumentCall = encodeFunctionData({
			abi: SUBMIT_REPORT_ABI,
			functionName: 'submitReport',
			args: [7n, 8n, 9n, stateHash, OWNER_ADDRESS],
		})

		expect(fourArgumentCall.slice(0, 10)).not.toBe(fiveArgumentCall.slice(0, 10))
		expect(
			decodeFunctionData({
				abi: SUBMIT_REPORT_ABI,
				data: fourArgumentCall,
			}).args,
		).toEqual([7n, 8n, 9n, stateHash])
		expect(
			decodeFunctionData({
				abi: SUBMIT_REPORT_ABI,
				data: fiveArgumentCall,
			}).args,
		).toEqual([7n, 8n, 9n, stateHash, getAddress(OWNER_ADDRESS)])
	})

	test('overloaded function selection resolves same-arity overloads by argument shape', () => {
		const proof = {
			amount: 9n,
			depositor: OWNER_ADDRESS,
		} as const
		const scalarCall = encodeFunctionData({
			abi: WITHDRAW_DEPOSIT_OVERLOAD_ABI,
			functionName: 'withdrawDeposit',
			args: [7n, 1],
		})
		const tupleCall = encodeFunctionData({
			abi: WITHDRAW_DEPOSIT_OVERLOAD_ABI,
			functionName: 'withdrawDeposit',
			args: [proof, 1],
		})

		expect(scalarCall).toBe(
			encodeFunctionData({
				abi: WITHDRAW_DEPOSIT_OVERLOAD_ABI,
				functionName: 'withdrawDeposit(uint256,uint8)',
				args: [7n, 1],
			}),
		)
		expect(tupleCall).toBe(
			encodeFunctionData({
				abi: WITHDRAW_DEPOSIT_OVERLOAD_ABI,
				functionName: 'withdrawDeposit((address,uint256),uint8)',
				args: [proof, 1],
			}),
		)
		expect(scalarCall.slice(0, 10)).not.toBe(tupleCall.slice(0, 10))
		const decodedTupleCall = decodeFunctionData({
			abi: WITHDRAW_DEPOSIT_OVERLOAD_ABI,
			data: tupleCall,
		})
		const decodedProof = getDecodedEntry(decodedTupleCall.args, 0, 'proof', 'decoded tuple call args')
		expect(decodedTupleCall.functionName).toBe('withdrawDeposit')
		expect(getDecodedEntry(decodedProof, 0, 'depositor', 'decoded proof')).toBe(getAddress(OWNER_ADDRESS))
		expect(getDecodedEntry(decodedProof, 1, 'amount', 'decoded proof')).toBe(9n)
		expect(getDecodedEntry(decodedTupleCall.args, 1, 'outcome', 'decoded tuple call args')).toBe(1n)
	})
})
