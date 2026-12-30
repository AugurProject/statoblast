import { describe, expect, test } from 'bun:test'
import { createPublicClient, createWalletClient, custom, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, mainnet, parseTransaction, privateKeyToAccount, publicActions, recoverTransactionAddress, type Hex } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, RECEIPT_HASH, TX_HASH, getArrayEntry, createProvider, TOKEN_ADDRESS, OWNER_CHECK_ABI, getObjectEntry, PRIVATE_KEY, ACCOUNT_ADDRESS, TRANSFER_ABI } from '../../../tests/ethereumFixtures'

function requireHex(value: unknown, context: string): Hex {
	if (typeof value !== 'string') throw new Error(`${context} must be hex`)
	return value as Hex
}

describe('wallet client', () => {
	test('chained wallet client extensions keep earlier extensions and receive the extended client', () => {
		const client = createWalletClient({ account: OWNER_ADDRESS, transport: custom(createProvider(() => undefined, [])) })
		const extended = client
			.extend(base => ({ first: () => base.account.address }))
			.extend(withFirst => ({ second: () => withFirst.first() }))
			.extend(publicActions)
			.extend(withActions => ({ third: () => `${withActions.second()}!` }))

		expect(extended.first()).toBe(getAddress(OWNER_ADDRESS))
		expect(extended.second()).toBe(getAddress(OWNER_ADDRESS))
		expect(extended.third()).toBe(`${getAddress(OWNER_ADDRESS)}!`)
		expect(typeof extended.simulateContract).toBe('function')
		expect(typeof extended.writeContract).toBe('function')
		expect(extended.account.address).toBe(getAddress(OWNER_ADDRESS))
	})

	test('wallet client uses rpc sendTransaction for json-rpc accounts and raw signing for local accounts', async () => {
		const remoteCalls: { method: string; params: unknown }[] = []
		const remoteProvider = createProvider(({ method, params }) => {
			if (method !== 'eth_sendTransaction') throw new Error(`Unexpected rpc method: ${method}`)
			const tx = getArrayEntry(params, 0, 'remote send params')
			expect(getObjectEntry(tx, 'from', 'remote tx')).toBe(getAddress(OWNER_ADDRESS))
			expect(getObjectEntry(tx, 'to', 'remote tx')).toBe(RECIPIENT_ADDRESS)
			expect(getObjectEntry(tx, 'value', 'remote tx')).toBe('0x5')
			return TX_HASH
		}, remoteCalls)
		const remoteClient = createWalletClient({
			account: OWNER_ADDRESS,
			chain: mainnet,
			transport: custom(remoteProvider),
		})
		expect(
			await remoteClient.sendTransaction({
				amount: 5n,
				to: RECIPIENT_ADDRESS,
			}),
		).toBe(TX_HASH)
		expect(remoteCalls).toHaveLength(1)

		const localCalls: { method: string; params: unknown }[] = []
		let capturedRawTransaction: Hex | undefined
		const localProvider = createProvider(({ method, params }) => {
			if (method !== 'eth_sendRawTransaction') throw new Error(`Unexpected rpc method: ${method}`)
			capturedRawTransaction = requireHex(getArrayEntry(params, 0, 'raw send params'), 'serialized transaction')
			return keccak256(capturedRawTransaction)
		}, localCalls)
		const localClient = createWalletClient({
			account: privateKeyToAccount(PRIVATE_KEY),
			chain: mainnet,
			transport: custom(localProvider),
		})
		const localHash = await localClient.sendTransaction({
			data: encodeFunctionData({
				abi: TRANSFER_ABI,
				functionName: 'transfer',
				args: [RECIPIENT_ADDRESS, 9n],
			}),
			gas: 100_000n,
			maxFeePerGas: 20n,
			maxPriorityFeePerGas: 3n,
			nonce: 0n,
			to: TOKEN_ADDRESS,
		})
		if (capturedRawTransaction === undefined) throw new Error('raw transaction was not captured')
		expect(localHash).toBe(keccak256(capturedRawTransaction))

		const parsedRawTransaction = parseTransaction(capturedRawTransaction)
		expect(parsedRawTransaction.to).toBe(getAddress(TOKEN_ADDRESS))
		expect(parsedRawTransaction.value).toBe(0n)
		expect(parsedRawTransaction.data).toBe(
			encodeFunctionData({
				abi: TRANSFER_ABI,
				functionName: 'transfer',
				args: [RECIPIENT_ADDRESS, 9n],
			}),
		)
		expect(await recoverTransactionAddress({ serializedTransaction: capturedRawTransaction })).toBe(ACCOUNT_ADDRESS)
		expect(localCalls).toHaveLength(1)
	})

	test('wallet client rejects a broadcast hash for a different raw transaction', async () => {
		const provider = createProvider(({ method }) => {
			if (method !== 'eth_sendRawTransaction') throw new Error(`Unexpected rpc method: ${method}`)
			return RECEIPT_HASH
		}, [])
		const client = createWalletClient({
			account: OWNER_ADDRESS,
			chain: mainnet,
			transport: custom(provider),
		})

		await expect(client.sendRawTransaction({ serializedTransaction: '0x1234' })).rejects.toThrow('does not match submitted transaction')
	})

	test('local wallet clients prepare omitted nonce, gas, and fee fields before signing', async () => {
		const calls: { method: string; params: unknown }[] = []
		let capturedRawTransaction: Hex | undefined
		const provider = createProvider(({ method, params }) => {
			if (method === 'eth_estimateGas') {
				const transaction = getArrayEntry(params, 0, 'gas estimate params')
				expect(getObjectEntry(transaction, 'from', 'gas estimate transaction')).toBe(ACCOUNT_ADDRESS)
				expect(getObjectEntry(transaction, 'to', 'gas estimate transaction')).toBe(RECIPIENT_ADDRESS)
				return '0x186a0'
			}
			if (method === 'eth_getTransactionCount') {
				expect(getArrayEntry(params, 0, 'transaction count params')).toBe(ACCOUNT_ADDRESS)
				expect(getArrayEntry(params, 1, 'transaction count params')).toBe('pending')
				return '0x7'
			}
			if (method === 'eth_gasPrice') return '0x9'
			if (method === 'eth_sendRawTransaction') {
				capturedRawTransaction = requireHex(getArrayEntry(params, 0, 'raw send params'), 'serialized transaction')
				return keccak256(capturedRawTransaction)
			}
			throw new Error(`Unexpected rpc method: ${method}`)
		}, calls)
		const client = createWalletClient({
			account: privateKeyToAccount(PRIVATE_KEY),
			chain: mainnet,
			transport: custom(provider),
		})

		const transactionHash = await client.sendTransaction({ to: RECIPIENT_ADDRESS, value: 5n })
		if (capturedRawTransaction === undefined) throw new Error('raw transaction was not captured')
		expect(transactionHash).toBe(keccak256(capturedRawTransaction))
		expect(parseTransaction(capturedRawTransaction)).toMatchObject({
			chainId: 1n,
			gas: 100_000n,
			gasPrice: 9n,
			nonce: 7n,
			to: getAddress(RECIPIENT_ADDRESS),
			value: 5n,
		})
		expect(calls.map(call => call.method)).toEqual(['eth_estimateGas', 'eth_getTransactionCount', 'eth_gasPrice', 'eth_sendRawTransaction'])
	})

	test('local transaction signers reject network-dependent fields that were not prepared', async () => {
		const account = privateKeyToAccount(PRIVATE_KEY)
		if (account.signTransaction === undefined) throw new Error('local signer missing')

		await expect(account.signTransaction({ maxFeePerGas: 20n, to: RECIPIENT_ADDRESS })).rejects.toThrow('requires chainId, gas, and nonce')
		await expect(account.signTransaction({ chainId: 1, gas: 21_000n, maxFeePerGas: 20n, nonce: 0n, to: RECIPIENT_ADDRESS })).rejects.toThrow('requires maxFeePerGas and maxPriorityFeePerGas')
	})

	test('wallet client never retries rpc-managed transaction submissions', async () => {
		let attempts = 0
		const provider = createProvider(({ method }) => {
			if (method !== 'eth_sendTransaction') throw new Error(`Unexpected rpc method: ${method}`)
			attempts += 1
			throw { code: 429, message: 'rate limit exceeded' }
		}, [])
		const client = createWalletClient({
			account: OWNER_ADDRESS,
			chain: mainnet,
			transport: custom(provider, { retryDelay: 0 }),
		})

		await expect(client.sendTransaction({ to: RECIPIENT_ADDRESS })).rejects.toThrow('rate limit exceeded')
		expect(attempts).toBe(1)
	})

	for (const extended of [false, true]) {
		test(`wallet client defaults simulations and gas estimates to its configured account (extended=${extended})`, async () => {
			const calls: { method: string; params: unknown }[] = []
			const client = createWalletClient({
				account: OWNER_ADDRESS,
				chain: mainnet,
				transport: custom(
					createProvider(({ method, params }) => {
						const transaction = getArrayEntry(params, 0, 'wallet request')
						expect(getObjectEntry(transaction, 'from', 'wallet transaction')).toBe(getAddress(OWNER_ADDRESS))
						if (method === 'eth_call') return encodeAbiParameters([{ type: 'uint256' }], [3n])
						if (method === 'eth_estimateGas') return '0x5208'
						throw new Error(`Unexpected rpc method: ${method}`)
					}, calls),
				),
			})
			const wallet = extended ? client.extend(publicActions) : client
			const ownerCheck = { abi: OWNER_CHECK_ABI, address: TOKEN_ADDRESS, args: [RECIPIENT_ADDRESS], functionName: 'ownerCheck' } as const

			expect((await wallet.simulateContract(ownerCheck)).result).toBe(3n)
			expect(await wallet.estimateContractGas(ownerCheck)).toBe(21_000n)
			expect(calls.map(call => call.method)).toEqual(['eth_call', 'eth_estimateGas'])
		})
	}

	for (const extended of [false, true]) {
		test(`wallet raw estimates and reads preserve default and explicit accounts (extended=${extended})`, async () => {
			let expectedAccount = OWNER_ADDRESS
			const client = createWalletClient({
				account: OWNER_ADDRESS,
				transport: custom(
					createProvider(({ method, params }) => {
						const transaction = getArrayEntry(params, 0, 'wallet request')
						expect(getObjectEntry(transaction, 'from', 'wallet transaction')).toBe(getAddress(expectedAccount))
						return method === 'eth_estimateGas' ? '0x5208' : encodeAbiParameters([{ type: 'uint256' }], [3n])
					}, []),
				),
			})
			const wallet = extended ? client.extend(publicActions) : client
			expect(await wallet.estimateGas({ to: TOKEN_ADDRESS })).toBe(21_000n)
			expect(await wallet.readContract({ abi: OWNER_CHECK_ABI, address: TOKEN_ADDRESS, args: [RECIPIENT_ADDRESS], functionName: 'ownerCheck' })).toBe(3n)
			expectedAccount = RECIPIENT_ADDRESS
			expect(await wallet.estimateGas({ account: RECIPIENT_ADDRESS, to: TOKEN_ADDRESS })).toBe(21_000n)
			expect(await wallet.readContract({ account: RECIPIENT_ADDRESS, abi: OWNER_CHECK_ABI, address: TOKEN_ADDRESS, args: [RECIPIENT_ADDRESS], functionName: 'ownerCheck' })).toBe(3n)
		})
	}

	test('wallet call pins simulation to the requested block while preserving the default latest selector', async () => {
		const blocks: unknown[] = []
		const wallet = createWalletClient({
			transport: custom({
				request: async ({ method, params }) => {
					if (method !== 'eth_call' || !Array.isArray(params)) throw new Error('Unexpected simulation request')
					blocks.push(params[1])
					return '0x'
				},
			}),
		})
		await wallet.call({ to: TOKEN_ADDRESS, blockNumber: 42n })
		await wallet.call({ to: TOKEN_ADDRESS })
		expect(blocks).toEqual(['0x2a', 'latest'])
	})

	test('fee preflight balance overrides change only the sender ETH balance and remain opt-in', async () => {
		const requests: unknown[] = []
		const transport = custom({
			request: async ({ method, params }) => {
				requests.push({ method, params })
				return method === 'eth_estimateGas' ? '0x5208' : '0x'
			},
		})
		const wallet = createWalletClient({ account: OWNER_ADDRESS, transport })
		const sender = wallet.account.address
		await wallet.call({ to: TOKEN_ADDRESS, blockNumber: 42n, maxFeePerGas: 10n, maxPriorityFeePerGas: 2n, balanceOverride: 1000n })
		await wallet.estimateGas({ to: TOKEN_ADDRESS, blockNumber: 42n, maxFeePerGas: 10n, maxPriorityFeePerGas: 2n, balanceOverride: 1000n })
		await wallet.call({ to: TOKEN_ADDRESS })
		expect(requests).toEqual([
			{ method: 'eth_call', params: [{ from: sender, to: TOKEN_ADDRESS, maxFeePerGas: '0xa', maxPriorityFeePerGas: '0x2' }, '0x2a', { [sender]: { balance: '0x3e8' } }] },
			{ method: 'eth_estimateGas', params: [{ from: sender, to: TOKEN_ADDRESS, maxFeePerGas: '0xa', maxPriorityFeePerGas: '0x2' }, '0x2a', { [sender]: { balance: '0x3e8' } }] },
			{ method: 'eth_call', params: [{ from: sender, to: TOKEN_ADDRESS }, 'latest'] },
		])
		await expect(createPublicClient({ transport }).estimateGas({ to: TOKEN_ADDRESS, balanceOverride: 1000n })).rejects.toThrow('Choose a simulation wallet before overriding its balance')
		expect(requests).toHaveLength(3)
	})
})
