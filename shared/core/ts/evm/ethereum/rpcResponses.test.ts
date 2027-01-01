import { describe, expect, test } from 'bun:test'
import { createPublicClient, createWalletClient, custom, mainnet, type Hash } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, RECEIPT_HASH, BLOCK_HASH, TX_HASH, createProvider, TOKEN_ADDRESS, createRawLog, createRawReceipt, createRawBlock } from '../../../tests/ethereumFixtures'

describe('RPC block, transaction, and receipt validation', () => {
	test('transaction receipt normalization rejects embedded logs without topics', async () => {
		const log = createRawLog()
		Reflect.deleteProperty(log, 'topics')
		const client = createPublicClient({ transport: custom(createProvider(() => createRawReceipt({ logs: [log] }), [])) })

		await expect(client.getTransactionReceipt({ hash: TX_HASH })).rejects.toThrow('without topics')
	})

	test('public client rejects malformed fixed-width rpc hashes', async () => {
		const calls: { method: string; params: unknown }[] = []
		const provider = createProvider(({ method }) => {
			if (method === 'eth_getBlockByNumber') {
				return {
					hash: '0x1',
					number: '0x1',
					parentHash: BLOCK_HASH,
					timestamp: '0x5',
					transactions: [],
				}
			}
			throw new Error(`Unexpected rpc method: ${method}`)
		}, calls)
		const client = createPublicClient({
			chain: mainnet,
			transport: custom(provider),
		})

		await expect(
			client.getBlock({
				blockNumber: 1n,
			}),
		).rejects.toThrow('RPC returned an invalid hash')
	})

	test('public client rejects incomplete rpc transactions instead of inventing required values', async () => {
		const completeTransaction = {
			from: OWNER_ADDRESS,
			gas: '0x5208',
			hash: TX_HASH,
			input: '0x1234',
			nonce: '0x7',
			to: RECIPIENT_ADDRESS,
			value: '0x5',
		}
		const requiredFields = {
			gas: 'gas',
			input: 'input data',
			nonce: 'nonce',
			to: 'to',
			value: 'value',
		} as const

		for (const [field, label] of Object.entries(requiredFields)) {
			const transaction = Object.fromEntries(Object.entries(completeTransaction).filter(([key]) => key !== field))
			const client = createPublicClient({
				transport: custom(createProvider(() => transaction, [])),
			})
			await expect(client.getTransaction({ hash: TX_HASH })).rejects.toThrow(`RPC returned a transaction without ${label}`)
		}
		for (const field of ['gas', 'input', 'nonce', 'value'] as const) {
			const client = createPublicClient({
				transport: custom(createProvider(() => ({ ...completeTransaction, [field]: null }), [])),
			})
			await expect(client.getTransaction({ hash: TX_HASH })).rejects.toThrow(`RPC returned a transaction without ${requiredFields[field]}`)
		}

		const dataOnlyTransaction = Object.fromEntries(Object.entries(completeTransaction).filter(([key]) => key !== 'input'))
		const client = createPublicClient({
			transport: custom(createProvider(() => ({ ...dataOnlyTransaction, data: '0x5678' }), [])),
		})
		expect((await client.getTransaction({ hash: TX_HASH })).input).toBe('0x5678')

		const contractCreationClient = createPublicClient({
			transport: custom(createProvider(() => ({ ...completeTransaction, to: null }), [])),
		})
		expect((await contractCreationClient.getTransaction({ hash: TX_HASH })).to).toBeNull()
	})

	for (const rpcData of ['code', 'call result', 'transaction input', 'log data'] as const) {
		test(`clients reject odd-length ${rpcData} returned by RPC`, async () => {
			const transport = custom(
				createProvider(() => {
					switch (rpcData) {
						case 'code':
						case 'call result':
							return '0x1'
						case 'transaction input':
							return {
								from: OWNER_ADDRESS,
								gas: '0x5208',
								gasPrice: '0x1',
								hash: TX_HASH,
								input: '0x1',
								nonce: '0x0',
								to: RECIPIENT_ADDRESS,
								transactionIndex: '0x0',
								type: '0x2',
								value: '0x0',
							}
						case 'log data':
							return [
								{
									address: TOKEN_ADDRESS,
									blockHash: BLOCK_HASH,
									blockNumber: '0x1',
									data: '0x1',
									logIndex: '0x0',
									removed: false,
									topics: [],
									transactionHash: TX_HASH,
									transactionIndex: '0x0',
								},
							]
						default:
							throw new Error('Unknown RPC data test case')
					}
				}, []),
			)
			const publicClient = createPublicClient({ transport })
			const walletClient = createWalletClient({ account: OWNER_ADDRESS, transport })
			const result = (() => {
				switch (rpcData) {
					case 'code':
						return publicClient.getCode({ address: TOKEN_ADDRESS })
					case 'call result':
						return walletClient.call({ to: TOKEN_ADDRESS })
					case 'transaction input':
						return publicClient.getTransaction({ hash: TX_HASH })
					case 'log data':
						return publicClient.getLogs({})
					default:
						throw new Error('Unknown RPC data test case')
				}
			})()

			await expect(result).rejects.toThrow('RPC returned an invalid hex value')
		})
	}

	test('clients preserve valid even-length and empty RPC data', async () => {
		const publicClient = createPublicClient({ transport: custom(createProvider(() => '0xABcd', [])) })
		const walletClient = createWalletClient({ account: OWNER_ADDRESS, transport: custom(createProvider(() => '0x', [])) })

		expect(await publicClient.getCode({ address: TOKEN_ADDRESS })).toBe('0xabcd')
		expect(await walletClient.call({ to: TOKEN_ADDRESS })).toEqual({ data: '0x' })
	})

	test('public client rejects receipt logs that are not bound to their receipt', async () => {
		const foreignBlockHash = `0x${'44'.repeat(32)}` satisfies Hash
		const foreignTransactionHash = `0x${'55'.repeat(32)}` satisfies Hash
		const validLog = {
			address: TOKEN_ADDRESS,
			blockHash: BLOCK_HASH,
			blockNumber: '0xa',
			data: '0x',
			logIndex: '0x0',
			removed: false,
			topics: [],
			transactionHash: RECEIPT_HASH,
			transactionIndex: '0x0',
		}
		let returnedLog: Record<string, unknown> = validLog
		const provider = createProvider(({ method }) => {
			if (method !== 'eth_getTransactionReceipt') throw new Error(`Unexpected rpc method: ${method}`)
			return {
				blockHash: BLOCK_HASH,
				blockNumber: '0xa',
				cumulativeGasUsed: '0x5208',
				effectiveGasPrice: '0x3',
				from: OWNER_ADDRESS,
				gasUsed: '0x5208',
				logs: [returnedLog],
				status: '0x1',
				to: RECIPIENT_ADDRESS,
				transactionHash: RECEIPT_HASH,
				transactionIndex: '0x0',
				type: '0x2',
			}
		}, [])
		const client = createPublicClient({ chain: mainnet, transport: custom(provider) })

		const receipt = await client.getTransactionReceipt({ hash: RECEIPT_HASH })
		expect(receipt.logs[0]).toMatchObject({
			blockHash: receipt.blockHash,
			blockNumber: receipt.blockNumber,
			transactionHash: receipt.transactionHash,
			transactionIndex: receipt.transactionIndex,
		})

		const mismatches = {
			blockHash: foreignBlockHash,
			blockNumber: '0xb',
			transactionHash: foreignTransactionHash,
			transactionIndex: '0x1',
		}
		for (const [field, mismatchedValue] of Object.entries(mismatches)) {
			for (const value of [mismatchedValue, undefined]) {
				returnedLog = { ...validLog, [field]: value }
				await expect(client.getTransactionReceipt({ hash: RECEIPT_HASH })).rejects.toThrow(`RPC returned a transaction receipt with a log whose ${field} does not match the receipt`)
			}
		}
	})

	test('public client rejects transactions in a block that are not bound to their block position', async () => {
		const foreignBlockHash = `0x${'55'.repeat(32)}` satisfies Hash
		const validTransaction = {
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
		}
		let returnedBlock: Record<string, unknown> = {
			hash: BLOCK_HASH,
			number: '0xa',
			parentHash: `0x${'44'.repeat(32)}`,
			timestamp: '0x5',
			transactions: [validTransaction],
		}
		const provider = createProvider(({ method }) => {
			if (method !== 'eth_getBlockByNumber') throw new Error(`Unexpected rpc method: ${method}`)
			return returnedBlock
		}, [])
		const client = createPublicClient({ chain: mainnet, transport: custom(provider) })

		const block = await client.getBlock({ blockNumber: 10n, includeTransactions: true })
		expect(block.transactions[0]).toMatchObject({
			blockHash: block.hash,
			blockNumber: block.number,
			transactionIndex: 0n,
		})

		const mismatches = {
			blockHash: foreignBlockHash,
			blockNumber: '0xb',
			transactionIndex: '0x1',
		}
		for (const [field, mismatchedValue] of Object.entries(mismatches)) {
			for (const value of [mismatchedValue, undefined]) {
				returnedBlock = { ...returnedBlock, transactions: [{ ...validTransaction, [field]: value }] }
				await expect(client.getBlock({ blockNumber: 10n, includeTransactions: true })).rejects.toThrow(`RPC returned a block with a transaction whose ${field} does not match the block`)
			}
		}

		returnedBlock = { hash: null, number: '0xa', parentHash: BLOCK_HASH, timestamp: '0x5', transactions: [validTransaction] }
		await expect(client.getBlock({ blockNumber: 10n, includeTransactions: true })).rejects.toThrow('RPC returned a non-pending block without a hash')
		returnedBlock = { hash: BLOCK_HASH, number: null, parentHash: BLOCK_HASH, timestamp: '0x5', transactions: [validTransaction] }
		await expect(client.getBlock({ blockNumber: 10n, includeTransactions: true })).rejects.toThrow('RPC returned a non-pending block without a number')

		returnedBlock = {
			hash: null,
			number: null,
			parentHash: BLOCK_HASH,
			timestamp: '0x5',
			transactions: [{ ...validTransaction, blockHash: null, blockNumber: null, transactionIndex: '0x0' }],
		}
		await expect(client.getBlock({ blockTag: 'pending', includeTransactions: true })).rejects.toThrow('RPC returned a pending block with a transaction containing block inclusion metadata')
		returnedBlock = { ...returnedBlock, transactions: [{ ...validTransaction, blockHash: null, blockNumber: null, transactionIndex: null }] }
		const pendingBlock = await client.getBlock({ blockTag: 'pending', includeTransactions: true })
		expect(pendingBlock.transactions[0]).toMatchObject({ blockHash: undefined, blockNumber: undefined, transactionIndex: undefined })
	})

	test('public client rejects transaction lookups whose response hash differs from the request', async () => {
		const provider = createProvider(({ method }) => {
			if (method === 'eth_getTransactionByHash') {
				return {
					blockHash: BLOCK_HASH,
					blockNumber: '0x1',
					from: OWNER_ADDRESS,
					gas: '0x5208',
					hash: TX_HASH,
					input: '0x',
					nonce: '0x0',
					to: RECIPIENT_ADDRESS,
					transactionIndex: '0x0',
					value: '0x0',
				}
			}
			if (method === 'eth_getTransactionReceipt') {
				return {
					blockHash: BLOCK_HASH,
					blockNumber: '0x1',
					cumulativeGasUsed: '0x5208',
					from: OWNER_ADDRESS,
					gasUsed: '0x5208',
					logs: [],
					status: '0x1',
					to: RECIPIENT_ADDRESS,
					transactionHash: TX_HASH,
					transactionIndex: '0x0',
				}
			}
			throw new Error(`Unexpected rpc method: ${method}`)
		}, [])
		const client = createPublicClient({ transport: custom(provider) })

		await expect(client.getTransaction({ hash: RECEIPT_HASH })).rejects.toThrow('different hash')
		await expect(client.getTransactionReceipt({ hash: RECEIPT_HASH })).rejects.toThrow('different hash')
	})

	test('public client rejects transaction receipts without required inclusion fields', async () => {
		const validReceipt = {
			blockHash: BLOCK_HASH,
			blockNumber: '0x1',
			cumulativeGasUsed: '0x5208',
			from: OWNER_ADDRESS,
			gasUsed: '0x5208',
			logs: [],
			status: '0x1',
			to: RECIPIENT_ADDRESS,
			transactionHash: RECEIPT_HASH,
			transactionIndex: '0x0',
		}
		const malformedReceipts = [
			{ expectedError: 'blockNumber', receipt: { ...validReceipt, blockNumber: undefined } },
			{ expectedError: 'cumulativeGasUsed', receipt: { ...validReceipt, cumulativeGasUsed: null } },
			{ expectedError: 'gasUsed', receipt: { ...validReceipt, gasUsed: undefined } },
			{ expectedError: 'logs', receipt: { ...validReceipt, logs: undefined } },
			{ expectedError: 'status', receipt: { ...validReceipt, status: undefined } },
			{ expectedError: 'status', receipt: { ...validReceipt, status: '0x2' } },
			{ expectedError: 'transactionIndex', receipt: { ...validReceipt, transactionIndex: null } },
		] as const

		for (const malformedReceipt of malformedReceipts) {
			const client = createPublicClient({
				transport: custom(
					createProvider(({ method }) => {
						if (method === 'eth_getTransactionReceipt') return malformedReceipt.receipt
						throw new Error(`Unexpected rpc method: ${method}`)
					}, []),
				),
			})

			await expect(client.getTransactionReceipt({ hash: RECEIPT_HASH })).rejects.toThrow(malformedReceipt.expectedError)
		}
	})

	test.each([
		['without a required timestamp', { timestamp: undefined }, 'without a timestamp'],
		['whose number differs from the requested height', { number: '0x2' }, 'does not match requested block 1'],
		['without a required transaction list', { transactions: undefined }, 'without transactions'],
	])('public client rejects blocks %s', async (_defect, defect, expectedError) => {
		const client = createPublicClient({ transport: custom(createProvider(() => createRawBlock({ transactions: [], ...defect }), [])) })

		await expect(client.getBlock({ blockNumber: 1n })).rejects.toThrow(expectedError)
	})
})
