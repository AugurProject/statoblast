import { describe, expect, test } from 'bun:test'
import { createPublicClient, createWalletClient, custom, http, keccak256, mainnet, parseAbiItem, privateKeyToAccount, requestRpc } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, RECEIPT_HASH, BLOCK_HASH, createProvider, TOKEN_ADDRESS, PRIVATE_KEY, MULTICALL_ADDRESS } from '../../../tests/ethereumFixtures'

describe('RPC transport', () => {
	test('raw RPC requests do not retry methods with unknown semantics', async () => {
		let attempts = 0
		const provider = createProvider(() => {
			attempts += 1
			throw { code: 429, message: 'rate limit exceeded' }
		}, [])

		await expect(requestRpc(custom(provider, { retryDelay: 0 }), { method: 'wallet_switchEthereumChain' })).rejects.toThrow('rate limit exceeded')
		expect(attempts).toBe(1)
	})

	test('HTTP transport retries rate limits for reads, receipt requests, and raw transaction broadcasts', async () => {
		expect(http('https://rpc.example.test').retryDelay).toBe(10_000)
		expect(http('https://rpc.example.test').requestTimeout).toBe(30_000)
		expect(() => http('https://rpc.example.test', { requestTimeout: 0 })).toThrow('RPC timeout must be a positive safe integer')
		const responses = [
			new Response(undefined, { status: 429 }),
			Response.json({ id: 1, jsonrpc: '2.0', result: '0x1234' }),
			new Response(undefined, { status: 429 }),
			Response.json({
				id: 1,
				jsonrpc: '2.0',
				result: {
					blockHash: BLOCK_HASH,
					blockNumber: '0x1',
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
				},
			}),
			new Response(undefined, { status: 429 }),
			Response.json({ error: { code: -32_000, message: 'already known' }, id: 1, jsonrpc: '2.0' }),
		]
		const originalFetch = globalThis.fetch
		const testFetch = async () => {
			const response = responses.shift()
			if (response === undefined) throw new Error('Unexpected HTTP RPC request')
			return response
		}
		testFetch.preconnect = originalFetch.preconnect
		globalThis.fetch = testFetch
		try {
			const client = createWalletClient({
				account: privateKeyToAccount(PRIVATE_KEY),
				chain: mainnet,
				transport: http('https://rpc.example.test', { retryDelay: 0 }),
			})

			expect(await client.getCode({ address: TOKEN_ADDRESS })).toBe('0x1234')
			expect(
				await client.waitForTransactionReceipt({
					hash: RECEIPT_HASH,
					pollingInterval: 0,
					timeout: 50,
				}),
			).toMatchObject({ transactionHash: RECEIPT_HASH })
			expect(await client.sendRawTransaction({ serializedTransaction: '0x1234' })).toBe(keccak256('0x1234'))
		} finally {
			globalThis.fetch = originalFetch
		}

		expect(responses).toHaveLength(0)
	})

	test('HTTP transport retries provider JSON-RPC rate-limit errors', async () => {
		const responses = [Response.json({ error: { code: -32_005, message: 'project ID request rate exceeded' }, id: 1, jsonrpc: '2.0' }), Response.json({ id: 1, jsonrpc: '2.0', result: '0x1234' })]
		const client = createPublicClient({
			chain: mainnet,
			transport: http('https://rpc.example.test', {
				fetchFn: async () => {
					const response = responses.shift()
					if (response === undefined) throw new Error('Unexpected HTTP RPC request')
					return response
				},
				retryDelay: 0,
			}),
		})

		expect(await client.getCode({ address: TOKEN_ADDRESS })).toBe('0x1234')
		expect(responses).toHaveLength(0)
	})

	test('a node error a wallet wraps as JSON-RPC data stays in the rejection', async () => {
		// MetaMask reports an upstream error as "Internal JSON-RPC error." with the node's own error as `data`; callers that
		// tell a failing call from a provider problem look for it there.
		const walletError = { code: -32_603, message: 'Internal JSON-RPC error.', data: { code: -32_000, message: 'out of gas' } }
		const client = createPublicClient({
			transport: custom(
				createProvider(() => {
					throw walletError
				}, []),
				{ retryCount: 0 },
			),
		})
		const rejection = client.multicall({
			allowFailure: true,
			contracts: [{ abi: [parseAbiItem('function balanceOf(address owner) view returns (uint256)')], address: TOKEN_ADDRESS, functionName: 'balanceOf', args: [TOKEN_ADDRESS] }],
			multicallAddress: MULTICALL_ADDRESS,
		})
		await expect(rejection).rejects.toMatchObject({ name: 'RpcError', code: -32_603, message: 'Internal JSON-RPC error.', cause: { data: { code: -32_000, message: 'out of gas' } } })
	})

	test('custom transport does not advertise an unenforced request timeout', () => {
		const transport = custom(createProvider(() => '0x', []))
		expect('requestTimeout' in transport).toBe(false)
	})

	test('HTTP transport rejects redirects before reaching another RPC endpoint', async () => {
		let targetRequests = 0
		const target = Bun.serve({
			port: 0,
			fetch: () => {
				targetRequests += 1
				return Response.json({ id: 1, jsonrpc: '2.0', result: '0x1234' })
			},
		})
		const redirect = Bun.serve({
			port: 0,
			fetch: () => Response.redirect(target.url, 307),
		})
		try {
			const client = createPublicClient({ transport: http(redirect.url.toString(), { retryCount: 0 }) })
			await expect(client.getCode({ address: TOKEN_ADDRESS })).rejects.toThrow('UnexpectedRedirect')
			expect(targetRequests).toBe(0)
		} finally {
			await redirect.stop(true)
			await target.stop(true)
		}
	})

	test('HTTP transport rejects malformed JSON-RPC envelopes and supplies a request timeout signal', async () => {
		const originalFetch = globalThis.fetch
		let requestSignal: AbortSignal | null | undefined
		const testFetch = async (_input: string | URL | Request, init?: RequestInit) => {
			requestSignal = init?.signal
			return Response.json({ id: 2, jsonrpc: '2.0', result: '0x1234' })
		}
		testFetch.preconnect = originalFetch.preconnect
		globalThis.fetch = testFetch
		try {
			const client = createPublicClient({ transport: http('https://rpc.example.test', { requestTimeout: 25 }) })
			await expect(client.getCode({ address: TOKEN_ADDRESS })).rejects.toThrow('Malformed JSON-RPC response')
			expect(requestSignal).toBeInstanceOf(AbortSignal)
		} finally {
			globalThis.fetch = originalFetch
		}
	})

	test('HTTP transport rejects JSON-RPC error objects without an integer code and string message', async () => {
		const originalFetch = globalThis.fetch
		try {
			for (const malformedError of [{}, { code: '-1', message: 'failed' }, { code: -1 }]) {
				const testFetch = async () => Response.json({ id: 1, jsonrpc: '2.0', error: malformedError })
				testFetch.preconnect = originalFetch.preconnect
				globalThis.fetch = testFetch
				const client = createPublicClient({ transport: http('https://rpc.example.test') })
				await expect(client.getCode({ address: TOKEN_ADDRESS })).rejects.toThrow('Malformed JSON-RPC error')
			}
		} finally {
			globalThis.fetch = originalFetch
		}
	})
})
