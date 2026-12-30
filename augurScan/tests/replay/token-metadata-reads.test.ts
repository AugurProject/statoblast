import { expect, test } from 'bun:test'
import { readRichListBalance } from '../../src/direct-observations.ts'
import { createPublicClient, decodeFunctionResult, getAddress, http, parseAbi, RpcError, toHex } from '../../src/ethereum.ts'
import { readTokenMetadata, tokenMetadataReadCandidates } from '../../src/indexer.ts'
import { isPrunedHistoricalStateError, readWithPrunedStateFallback } from '../../src/indexer-runtime.ts'
import { createRpcRequestQueue, RpcRequestMethodError, withRpcRequestQueue } from '../../src/rpc-request-queue.ts'
import type { TokenMetadata } from '../../src/types.ts'
import { ContractFunctionExecutionError } from '../support/provider-errors.ts'

const address = '0x1000000000000000000000000000000000000001' as const

const tokenMetadata: TokenMetadata = {
	address: '0x1000000000000000000000000000000000000001',
	readError: 'ERC-20 metadata unavailable',
	readBlock: 10n,
}

const metadataReadCandidates = (metadata: TokenMetadata | undefined, blockNumber: bigint, floor = 0n) => tokenMetadataReadCandidates([address], new Map(metadata === undefined ? [] : [[address, metadata]]), blockNumber, floor)

const metadataAbi = parseAbi(['function decimals() view returns (uint8)', 'function name() view returns (string)', 'function symbol() view returns (string)'])

const malformedMetadataResult = (functionName: 'name' | 'symbol', data: `0x${string}`): Error => {
	try {
		decodeFunctionResult({ abi: metadataAbi, functionName, data })
		throw new Error(`Malformed ${functionName} result unexpectedly decoded`)
	} catch (error) {
		if (!(error instanceof Error) || error.name !== 'AbiDecodingError') throw error
		return new ContractFunctionExecutionError(error)
	}
}

const malformedDecimalsResult = (): Error => {
	try {
		decodeFunctionResult({ abi: metadataAbi, functionName: 'decimals', data: toHex(256n, { size: 32 }) })
		throw new Error('Malformed decimals result unexpectedly decoded')
	} catch (error) {
		if (!(error instanceof Error) || error.name !== 'AbiDecodingError') throw error
		return error
	}
}

test('retains token metadata transport failures without inventing fallback fields', async () => {
	const transportFailure = new Error('provider unavailable')
	transportFailure.name = 'HttpRequestError'
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => {
				throw transportFailure
			},
			name: async () => 'Token',
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, readError: 'HttpRequestError', readBlock: 10n })
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => 18,
			name: async () => {
				throw transportFailure
			},
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, readError: 'HttpRequestError', readBlock: 10n })
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => 18,
			name: async () => {
				throw new RpcError('state at block #10 is pruned', { code: -32603, shortMessage: 'state at block #10 is pruned' })
			},
			symbol: async () => {
				throw transportFailure
			},
		}),
	).toEqual({ address, readError: 'Historical state pruned', readBlock: 10n })
})

test('retains independent native and token balance outcomes when one read fails', async () => {
	const native = await readRichListBalance({ owner: address, assetAddress: getAddress('0x0000000000000000000000000000000000000000'), assetKind: 'native' }, async () => 42n)
	const token = await readRichListBalance({ owner: address, assetAddress: address, assetKind: 'rep' }, async () => {
		const failure = new Error('provider unavailable')
		failure.name = 'HttpRequestError'
		throw failure
	})
	expect(native).toEqual({
		owner: address,
		assetAddress: getAddress('0x0000000000000000000000000000000000000000'),
		assetKind: 'native',
		readStatus: 'success',
		balance: 42n,
	})
	expect(token).toEqual({
		owner: address,
		assetAddress: address,
		assetKind: 'rep',
		readStatus: 'failed',
		readFailureReason: 'HttpRequestError',
	})
	const pruned = new RpcError('state at block #10 is pruned', { code: -32603, shortMessage: 'state at block #10 is pruned' })
	await expect(
		readRichListBalance(
			{ owner: address, assetAddress: address, assetKind: 'rep' },
			async () => {
				throw pruned
			},
			error => {
				throw error
			},
		),
	).rejects.toBe(pruned)
})

test('records a stable fallback for contracts that do not implement token metadata', async () => {
	const reverted = new Error('execution reverted')
	reverted.name = 'ContractFunctionRevertedError'
	const zeroData = new Error('returned no data')
	zeroData.name = 'ContractFunctionZeroDataError'

	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => {
				throw new Error('metadata wrapper', { cause: reverted })
			},
			name: async () => 'Token',
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, readError: 'ERC-20 metadata unavailable', readBlock: 10n })
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => 6,
			name: async () => {
				throw zeroData
			},
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, decimals: 6, symbol: 'TKN', readBlock: 10n })
})

test('records a distinct boundary signal when any historical metadata field is pruned', async () => {
	const pruned = new RpcRequestMethodError('eth_call', new RpcError('state at block #11000001 is pruned', { code: -32603, shortMessage: 'state at block #11000001 is pruned' }), '#1 http://reth:8545')
	for (const prunedField of ['decimals', 'name', 'symbol'] as const) {
		const metadata = await readTokenMetadata(address, 11_000_001n, {
			decimals: async () => {
				if (prunedField === 'decimals') throw pruned
				return 18
			},
			name: async () => {
				if (prunedField === 'name') throw pruned
				return 'Token'
			},
			symbol: async () => {
				if (prunedField === 'symbol') throw pruned
				return 'TKN'
			},
		})
		expect(metadata).toEqual({ address, readError: 'Historical state pruned', readBlock: 11_000_001n })
		expect(metadataReadCandidates(metadata, 11_000_025n, 11_000_026n)).toEqual([])
		expect(metadataReadCandidates(metadata, 11_000_026n, 11_000_026n)).toEqual([address])
	}
})

test('prioritizes pruned token metadata when a concurrent field fails ordinarily', async () => {
	const pruned = new RpcRequestMethodError('eth_call', new RpcError('state at block #11000001 is pruned', { code: -32603, shortMessage: 'state at block #11000001 is pruned' }), '#1 http://reth:8545')
	for (const prunedField of ['name', 'symbol'] as const) {
		const ordinary = new Error('temporary provider failure')
		ordinary.name = 'HttpRequestError'
		const field = async (name: 'name' | 'symbol'): Promise<string> => {
			if (name !== prunedField) throw ordinary
			await Promise.resolve()
			throw pruned
		}
		expect(
			await readTokenMetadata(address, 11_000_001n, {
				decimals: async () => 18,
				name: async () => await field('name'),
				symbol: async () => await field('symbol'),
			}),
		).toEqual({ address, readError: 'Historical state pruned', readBlock: 11_000_001n })
	}
})

test('retries an essential historical state read at the observed head only when state is pruned', async () => {
	const attemptedBlocks: bigint[] = []
	const result = await readWithPrunedStateFallback(11_000_001n, 12_000_000n, async blockNumber => {
		attemptedBlocks.push(blockNumber)
		if (blockNumber === 11_000_001n) throw new RpcRequestMethodError('eth_call', new RpcError('state at block #11000001 is pruned', { code: -32603, shortMessage: 'state at block #11000001 is pruned' }), '#1 http://reth:8545')
		return 'available'
	})
	expect(result).toEqual({ blockNumber: 12_000_000n, value: 'available' })
	expect(attemptedBlocks).toEqual([11_000_001n, 12_000_000n])
	expect(isPrunedHistoricalStateError(new Error('temporary provider failure'))).toBe(false)
})

test('updates a moving state floor before the next fallback-capable read', async () => {
	const attemptedBlocks: bigint[] = []
	let stateFloor = 10n
	const observedHead = 200n
	const read = async (requestedBlock: bigint): Promise<string> =>
		(
			await readWithPrunedStateFallback(
				requestedBlock < stateFloor ? observedHead : requestedBlock,
				observedHead,
				async blockNumber => {
					attemptedBlocks.push(blockNumber)
					if (blockNumber < 100n)
						throw new RpcRequestMethodError(
							'eth_call',
							new RpcError(`state at block #${blockNumber} is pruned`, {
								code: -32603,
								shortMessage: `state at block #${blockNumber} is pruned`,
							}),
							'#1 http://reth:8545',
						)
					return 'available'
				},
				async () => {
					stateFloor = 100n
				},
			)
		).value
	expect(await read(50n)).toBe('available')
	expect(await read(60n)).toBe('available')
	expect(attemptedBlocks).toEqual([50n, 200n, 200n])
})

test('does not move ordinary historical state failures to another block', async () => {
	const attemptedBlocks: bigint[] = []
	await expect(
		readWithPrunedStateFallback(11_000_001n, 12_000_000n, async blockNumber => {
			attemptedBlocks.push(blockNumber)
			throw new Error('temporary provider failure')
		}),
	).rejects.toThrow('temporary provider failure')
	expect(attemptedBlocks).toEqual([11_000_001n])
})

test('records metadata fallback from actual zero-data and revert RPC responses', async () => {
	for (const response of [Response.json({ id: 1, jsonrpc: '2.0', result: '0x' }), Response.json({ error: { code: 3, message: 'execution reverted' }, id: 1, jsonrpc: '2.0' })]) {
		const client = createPublicClient({
			transport: withRpcRequestQueue(
				http('https://rpc.example', {
					fetchFn: async () => response.clone(),
					retryCount: 0,
				}),
				createRpcRequestQueue(1),
			),
		})
		expect(
			await readTokenMetadata(address, 10n, {
				decimals: async () => {
					const result = await client.readContract({ address, abi: metadataAbi, functionName: 'decimals', blockNumber: 10n })
					if (typeof result !== 'bigint') throw new Error('Invalid decimals result')
					return Number(result)
				},
				name: async () => 'Token',
				symbol: async () => 'TKN',
			}),
		).toEqual({ address, readError: 'ERC-20 metadata unavailable', readBlock: 10n })
	}
})

test('records fallback metadata for malformed contract return bytes', async () => {
	const invalidDecimals = malformedDecimalsResult()
	const invalidString = (functionName: 'name' | 'symbol') => malformedMetadataResult(functionName, toHex(64n, { size: 32 }))
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => {
				throw invalidDecimals
			},
			name: async () => 'Token',
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, readError: 'ERC-20 metadata unavailable', readBlock: 10n })
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => 6,
			name: async () => {
				throw invalidString('name')
			},
			symbol: async () => 'TKN',
		}),
	).toEqual({ address, decimals: 6, symbol: 'TKN', readBlock: 10n })
	expect(
		await readTokenMetadata(address, 10n, {
			decimals: async () => 6,
			name: async () => 'Token',
			symbol: async () => {
				throw invalidString('symbol')
			},
		}),
	).toEqual({ address, decimals: 6, name: 'Token', readBlock: 10n })
})

test('retries failed token metadata reads with bounded block backoff', () => {
	expect(metadataReadCandidates(undefined, 1n)).toEqual([address])
	for (const blockNumber of [34n, 35n]) expect(metadataReadCandidates(tokenMetadata, blockNumber)).toEqual([])
	expect([34n, 35n].map(blockNumber => metadataReadCandidates({ ...tokenMetadata, readError: 'HttpRequestError' }, blockNumber))).toEqual([[], [address]])
	expect(metadataReadCandidates({ address: tokenMetadata.address, decimals: 6, readBlock: tokenMetadata.readBlock }, 100n)).toEqual([])
	expect(metadataReadCandidates(undefined, 41n, 42n)).toEqual([])
	expect(metadataReadCandidates(tokenMetadata, 41n, 42n)).toEqual([])
	expect(metadataReadCandidates(undefined, 42n, 42n)).toEqual([address])
})
