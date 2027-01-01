import { describe, expect, test } from 'bun:test'
import { createPublicClient, custom, encodeAbiParameters, encodeFunctionData, http, mainnet, parseAbiItem } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, getArrayEntry, createProvider, TOKEN_ADDRESS, getObjectEntry, MULTICALL_ADDRESS, BALANCE_OF_ABI, SINGLE_OUTPUT_ABI } from '../../../tests/ethereumFixtures'

const MULTICALL3_ABI = [
	{
		inputs: [
			{
				components: [
					{ name: 'target', type: 'address' },
					{ name: 'allowFailure', type: 'bool' },
					{ name: 'callData', type: 'bytes' },
				],
				name: 'calls',
				type: 'tuple[]',
			},
		],
		name: 'aggregate3',
		outputs: [
			{
				components: [
					{ name: 'success', type: 'bool' },
					{ name: 'returnData', type: 'bytes' },
				],
				name: 'returnData',
				type: 'tuple[]',
			},
		],
		stateMutability: 'payable',
		type: 'function',
	},
] as const

describe('multicall', () => {
	test('public client multicall decodes success and failure entries', async () => {
		const calls: { method: string; params: unknown }[] = []
		const firstBalanceCall = encodeFunctionData({
			abi: BALANCE_OF_ABI,
			functionName: 'balanceOf',
			args: [OWNER_ADDRESS],
		})
		const secondBalanceCall = encodeFunctionData({
			abi: BALANCE_OF_ABI,
			functionName: 'balanceOf',
			args: [RECIPIENT_ADDRESS],
		})
		const aggregateData = encodeFunctionData({
			abi: MULTICALL3_ABI,
			functionName: 'aggregate3',
			args: [
				[
					{
						allowFailure: true,
						callData: firstBalanceCall,
						target: TOKEN_ADDRESS,
					},
					{
						allowFailure: true,
						callData: secondBalanceCall,
						target: TOKEN_ADDRESS,
					},
				],
			],
		})
		const provider = createProvider(({ method, params }) => {
			if (method !== 'eth_call') throw new Error(`Unexpected rpc method: ${method}`)
			const tx = getArrayEntry(params, 0, 'multicall params')
			expect(getArrayEntry(params, 1, 'multicall block tag')).toBe('0x2a')
			const data = getObjectEntry(tx, 'data', 'multicall transaction')
			expect(data).toBe(aggregateData)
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
				[
					[
						[true, encodeAbiParameters([{ type: 'uint256' }], [7n])],
						[false, '0x'],
					],
				],
			)
		}, calls)
		const client = createPublicClient({
			transport: custom(provider),
		})

		const result = await client.multicall({
			allowFailure: true,
			blockNumber: 42n,
			contracts: [
				{
					abi: BALANCE_OF_ABI,
					address: TOKEN_ADDRESS,
					args: [OWNER_ADDRESS],
					functionName: 'balanceOf',
				},
				{
					abi: BALANCE_OF_ABI,
					address: TOKEN_ADDRESS,
					args: [RECIPIENT_ADDRESS],
					functionName: 'balanceOf',
				},
			],
			multicallAddress: MULTICALL_ADDRESS,
		})

		expect(result).toHaveLength(2)
		expect(result[0]).toEqual({
			result: 7n,
			status: 'success',
		})
		expect(getObjectEntry(result[1], 'status', 'multicall failure')).toBe('failure')
		expect(calls).toHaveLength(1)
	})

	test('public client multicall isolates undecodable return data per entry when failures are allowed', async () => {
		const provider = createProvider(({ method }) => {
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
				[
					[
						[true, encodeAbiParameters([{ type: 'uint256' }], [7n])],
						[true, '0x01'],
						[true, encodeAbiParameters([{ type: 'uint256' }], [9n])],
					],
				],
			)
		}, [])
		const client = createPublicClient({ transport: custom(provider) })
		const contracts = [
			{ abi: BALANCE_OF_ABI, address: TOKEN_ADDRESS, args: [OWNER_ADDRESS], functionName: 'balanceOf' },
			{ abi: BALANCE_OF_ABI, address: TOKEN_ADDRESS, args: [RECIPIENT_ADDRESS], functionName: 'balanceOf' },
			{ abi: BALANCE_OF_ABI, address: TOKEN_ADDRESS, args: [MULTICALL_ADDRESS], functionName: 'balanceOf' },
		] as const

		const result = await client.multicall({ allowFailure: true, contracts, multicallAddress: MULTICALL_ADDRESS })
		expect(result).toHaveLength(3)
		expect(result[0]).toEqual({ result: 7n, status: 'success' })
		expect(getObjectEntry(result[1], 'status', 'undecodable multicall entry')).toBe('failure')
		expect(getObjectEntry(result[1], 'error', 'undecodable multicall entry')).toBeInstanceOf(Error)
		expect(result[2]).toEqual({ result: 9n, status: 'success' })

		await expect(client.multicall({ allowFailure: false, contracts, multicallAddress: MULTICALL_ADDRESS })).rejects.toThrow('Unable to decode balanceOf result')
	})

	for (const allowFailure of [true, false] as const) {
		test(`public client rejects truncated multicall responses when allowFailure is ${allowFailure.toString()}`, async () => {
			const provider = createProvider(({ method }) => {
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
					[[]],
				)
			}, [])
			const client = createPublicClient({ transport: custom(provider) })

			await expect(
				client.multicall({
					allowFailure,
					contracts: [
						{
							abi: BALANCE_OF_ABI,
							address: TOKEN_ADDRESS,
							args: [OWNER_ADDRESS],
							functionName: 'balanceOf',
						},
					],
					multicallAddress: MULTICALL_ADDRESS,
				}),
			).rejects.toThrow('Multicall returned 0 results for 1 calls')
		})
	}

	test('a multicall that allows failures still rejects when the request itself fails', async () => {
		// Per-call failure entries cover only calls the node ran. Callers rely on a failed request rejecting, with the
		// provider's error, to tell a provider problem from a failing call.
		const multicall = (respond: () => Response) =>
			createPublicClient({ chain: mainnet, transport: http('https://rpc.example.test', { fetchFn: async () => respond(), retryCount: 0, retryDelay: 0 }) }).multicall({
				allowFailure: true,
				contracts: [{ abi: [parseAbiItem('function balanceOf(address owner) view returns (uint256)')], address: TOKEN_ADDRESS, functionName: 'balanceOf', args: [TOKEN_ADDRESS] }],
				multicallAddress: MULTICALL_ADDRESS,
			})
		await expect(multicall(() => new Response('unavailable', { status: 503 }))).rejects.toMatchObject({ name: 'RpcError', code: 503 })
		await expect(multicall(() => Response.json({ error: { code: -32_000, message: 'out of gas' }, id: 1, jsonrpc: '2.0' }))).rejects.toMatchObject({ name: 'RpcError', code: -32_000, message: 'out of gas' })
	})

	test('multicall failures carry the decoded revert reason of the failed entry', async () => {
		const aggregateOutputs = [
			{
				components: [
					{ name: 'success', type: 'bool' },
					{ name: 'returnData', type: 'bytes' },
				],
				name: 'returnData',
				type: 'tuple[]',
			},
		] as const
		const reasonData = `0x08c379a0${encodeAbiParameters([{ type: 'string' }], ['pool not initialized']).slice(2)}`
		const client = createPublicClient({
			transport: custom(
				createProvider(
					() =>
						encodeAbiParameters(aggregateOutputs, [
							[
								[false, reasonData],
								[false, '0x'],
								[false, '0x4e487b71' + '11'.padStart(64, '0')],
								[true, encodeAbiParameters([{ type: 'uint256' }], [7n])],
							],
						]),
					[],
				),
			),
		})
		const contract = { abi: SINGLE_OUTPUT_ABI, address: TOKEN_ADDRESS, functionName: 'singleOutput' } as const
		const contracts = [contract, contract, contract, contract]
		const results = await client.multicall({ allowFailure: true, contracts, multicallAddress: MULTICALL_ADDRESS })
		expect(results.map(result => (result.status === 'failure' ? result.error.message : result.result))).toEqual(['Multicall contract call failed: execution reverted: pool not initialized', 'Multicall contract call failed: empty return data', `Multicall contract call failed: panic 0x${'11'.padStart(64, '0')}`, 7n])
		await expect(client.multicall({ allowFailure: false, contracts, multicallAddress: MULTICALL_ADDRESS })).rejects.toThrow('Multicall contract call failed: execution reverted: pool not initialized')
	})
})
