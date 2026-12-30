import { expect, test } from 'bun:test'
import { RpcError } from '../../src/ethereum.ts'
import { queryAdaptiveLogRange, rpcLogQueryGroups } from '../../src/indexer.ts'
import { ChainConfigurationError, findEarliestAvailableLogProvider, findEarliestAvailableStateBlock, isPermanentHistoricalLogError, isSplittableLogRangeError, queryCanonicalLogRange, runNetworkLifecycle, safeIndexerFailureReason, withVerifiedProvider } from '../../src/indexer-runtime.ts'
import { RpcRequestMethodError } from '../../src/rpc-request-queue.ts'
import { BaseError, HttpRequestError, RpcRequestError, TimeoutError } from '../support/provider-errors.ts'

const address = '0x1000000000000000000000000000000000000001' as const

test('splits oversized inclusive log ranges without gaps or duplicate boundary blocks', async () => {
	const attempts: Array<readonly [bigint, bigint]> = []
	const query = async (fromBlock: bigint, toBlock: bigint): Promise<readonly bigint[]> => {
		attempts.push([fromBlock, toBlock])
		if (toBlock - fromBlock + 1n > 26n) throw new Error('query returned more than 10000 results')
		return [fromBlock, toBlock]
	}

	const first = await queryAdaptiveLogRange(0n, 200n, 101, query)
	expect(first).toEqual({ fromBlock: 0n, toBlock: 25n, items: [0n, 25n] })
	expect(attempts).toEqual([
		[0n, 100n],
		[0n, 50n],
		[0n, 25n],
	])

	const second = await queryAdaptiveLogRange(first.toBlock + 1n, 200n, 101, query)
	expect(second.fromBlock).toBe(26n)
	expect(second.toBlock).toBe(51n)
	expect(attempts.slice(3)).toEqual([
		[26n, 126n],
		[26n, 76n],
		[26n, 51n],
	])
})

test('starts with 100,000 blocks and halves provider-rejected ranges without skipping the remainder', async () => {
	const attempts: Array<readonly [bigint, bigint]> = []
	const query = async (fromBlock: bigint, toBlock: bigint): Promise<readonly bigint[]> => {
		attempts.push([fromBlock, toBlock])
		if (toBlock - fromBlock + 1n > 25_000n) throw new Error('block range limit is 25000 blocks')
		return [fromBlock, toBlock]
	}
	const first = await queryAdaptiveLogRange(10n, 200_000n, 100_000, query, undefined, isSplittableLogRangeError)
	expect(first).toEqual({ fromBlock: 10n, toBlock: 25_009n, items: [10n, 25_009n] })
	expect(attempts).toEqual([
		[10n, 100_009n],
		[10n, 50_009n],
		[10n, 25_009n],
	])
	const next = await queryAdaptiveLogRange(first.toBlock + 1n, 200_000n, 100_000, query, undefined, isSplittableLogRangeError)
	expect(next.fromBlock).toBe(25_010n)
	expect(next.toBlock).toBe(50_009n)
})

test('does not hide an RPC failure when even one block cannot be queried', async () => {
	const attempts: Array<readonly [bigint, bigint]> = []
	await expect(
		queryAdaptiveLogRange(9n, 9n, 100, async (fromBlock, toBlock) => {
			attempts.push([fromBlock, toBlock])
			throw new Error('RPC unavailable')
		}),
	).rejects.toThrow('RPC unavailable')
	expect(attempts).toEqual([[9n, 9n]])
})

test('splits provider result-limit failures but preserves unrelated failures for failover', () => {
	expect(isSplittableLogRangeError(new Error('query returned more than 10000 results'))).toBe(true)
	expect(isSplittableLogRangeError({ cause: { code: -32005, message: 'limit exceeded' } })).toBe(true)
	expect(isSplittableLogRangeError(new Error('401 Unauthorized'))).toBe(false)
	expect(isSplittableLogRangeError(new Error('connection reset'))).toBe(false)
})

test('locates the earliest retrievable log block without retrying the pruned range', async () => {
	const attempts: bigint[] = []
	const available = await findEarliestAvailableLogProvider(
		['reth'],
		10n,
		async () => 100n,
		async (_provider, blockNumber) => {
			attempts.push(blockNumber)
			if (blockNumber < 42n) throw new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#1 http://reth:8545')
		},
	)
	expect(available).toEqual({ provider: 'reth', startBlock: 42n })
	expect(attempts.length).toBeLessThanOrEqual(9)
})

test('locates the earliest retrievable historical state block', async () => {
	const attempts: bigint[] = []
	const availableStart = await findEarliestAvailableStateBlock(10n, 100n, async blockNumber => {
		attempts.push(blockNumber)
		if (blockNumber < 42n)
			throw new RpcRequestMethodError(
				'eth_getBalance',
				new RpcError(`state at block #${blockNumber} is pruned`, {
					code: -32603,
					shortMessage: `state at block #${blockNumber} is pruned`,
				}),
				'#1 http://reth:8545',
			)
	})
	expect(availableStart).toBe(42n)
	expect(attempts[0]).toBe(10n)
	expect(attempts).toContain(100n)
	expect(attempts.filter(block => block === 10n)).toHaveLength(1)
	const knownUnavailableAttempts: bigint[] = []
	expect(
		await findEarliestAvailableStateBlock(
			10n,
			100n,
			async blockNumber => {
				knownUnavailableAttempts.push(blockNumber)
				if (blockNumber < 42n) throw new RpcError(`state at block #${blockNumber} is pruned`, { code: -32603 })
			},
			true,
		),
	).toBe(42n)
	expect(knownUnavailableAttempts).not.toContain(10n)
})

test('does not mistake an unavailable head or unrelated failure for a state boundary', async () => {
	const pruned = new RpcError('state at block #100 is pruned', { code: -32603, shortMessage: 'state at block #100 is pruned' })
	await expect(findEarliestAvailableStateBlock(10n, 100n, async () => Promise.reject(pruned))).rejects.toBeInstanceOf(ChainConfigurationError)
	const unrelated = new Error('temporary provider failure')
	await expect(findEarliestAvailableStateBlock(10n, 100n, async () => Promise.reject(unrelated))).rejects.toBe(unrelated)
})

test('only treats pruned eth_getLogs history as a recoverable availability boundary', () => {
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#1 http://reth:8545')
	expect(isPermanentHistoricalLogError(prunedLogs)).toBe(true)
	expect(isSplittableLogRangeError(prunedLogs)).toBe(false)
	expect(isPermanentHistoricalLogError(new RpcRequestMethodError('eth_getCode', new RpcError('pruned history unavailable', { code: 4444 }), '#1 http://reth:8545'))).toBe(false)
	expect(isPermanentHistoricalLogError(new RpcRequestMethodError('eth_getLogs', new RpcError('temporary failure'), '#1 http://reth:8545'))).toBe(false)
})

test('chooses the earliest complete log boundary across providers', async () => {
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#1 http://reth:8545')
	const providers = [
		{ id: 'earlier', floor: 42n },
		{ id: 'later', floor: 75n },
	]
	const availability = await findEarliestAvailableLogProvider(
		providers,
		10n,
		async () => 100n,
		async (provider, blockNumber) => {
			if (blockNumber < provider.floor) throw prunedLogs
		},
		() => {},
	)
	const earlierProvider = providers[0]
	if (earlierProvider === undefined) throw new Error('Expected an earlier provider fixture')
	expect(availability).toEqual({ provider: earlierProvider, startBlock: 42n })
})

test('keeps the existing coverage floor when a recovered provider can serve it', async () => {
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#2 http://reth:8545')
	const providers = [
		{ id: 'temporarily unavailable during polling', floor: 10n },
		{ id: 'pruned', floor: 75n },
	]
	const availability = await findEarliestAvailableLogProvider(
		providers,
		10n,
		async () => 100n,
		async (provider, blockNumber) => {
			if (blockNumber < provider.floor) throw prunedLogs
		},
		() => {},
	)
	const recoveredProvider = providers[0]
	if (recoveredProvider === undefined) throw new Error('Expected a recovered provider fixture')
	expect(availability).toEqual({ provider: recoveredProvider, startBlock: 10n })
})

test('excludes wrong-chain providers from log boundary discovery', async () => {
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#2 http://reth:8545')
	const providers = [
		{ chainId: 2, floor: 10n },
		{ chainId: 1, floor: 42n },
	]
	const failures: Array<{ error: unknown; provider: (typeof providers)[number] }> = []
	const availability = await findEarliestAvailableLogProvider(
		providers,
		10n,
		async provider => {
			if (provider.chainId !== 1) throw new ChainConfigurationError('RPC chain mismatch')
			return 100n
		},
		async (provider, blockNumber) => {
			if (blockNumber < provider.floor) throw prunedLogs
		},
		(provider, error) => failures.push({ error, provider }),
	)
	const correctProvider = providers[1]
	if (correctProvider === undefined) throw new Error('Expected a correct-chain provider fixture')
	expect(availability).toEqual({ provider: correctProvider, startBlock: 42n })
	expect(failures).toHaveLength(1)
	expect(failures[0]?.provider).toBe(providers[0])
	expect(failures[0]?.error).toBeInstanceOf(ChainConfigurationError)
})

test('does not hide unexpected provider failures during log boundary discovery', async () => {
	const unexpectedFailure = new Error('unexpected provider failure')
	await expect(
		findEarliestAvailableLogProvider(
			[{ id: 'broken' }, { id: 'unused' }],
			10n,
			async provider => {
				if (provider.id === 'broken') throw unexpectedFailure
				return 100n
			},
			async () => {},
		),
	).rejects.toBe(unexpectedFailure)
})

test('recovers pruned log coverage without recording a lifecycle failure', async () => {
	const controller = new AbortController()
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#1 http://reth:8545')
	let polls = 0
	let recoveries = 0
	let failures = 0
	let recoveredStart: bigint | undefined
	await runNetworkLifecycle({
		verify: async () => {},
		poll: async () => {
			polls++
			throw prunedLogs
		},
		recover: async error => {
			expect(error).toBe(prunedLogs)
			recoveries++
			const providers = [{ floor: 42n }, { floor: 75n }]
			const availability = await findEarliestAvailableLogProvider(
				providers,
				10n,
				async () => 100n,
				async (provider, blockNumber) => {
					if (blockNumber < provider.floor) throw prunedLogs
				},
				() => {},
			)
			recoveredStart = availability?.startBlock
			controller.abort()
			return availability !== undefined
		},
		failure: async () => {
			failures++
		},
		intervalMs: 1,
		signal: controller.signal,
	})
	expect({ polls, recoveries, failures, recoveredStart }).toEqual({ polls: 1, recoveries: 1, failures: 0, recoveredStart: 42n })
})

test('recovers when any failed provider reports pruned logs regardless of failure order', async () => {
	const prunedLogs = new RpcRequestMethodError('eth_getLogs', new RpcError('pruned history unavailable', { code: 4444, shortMessage: 'pruned history unavailable' }), '#1 http://reth:8545')
	for (const errors of [
		[prunedLogs, new Error('timeout')],
		[new Error('timeout'), prunedLogs],
	]) {
		const controller = new AbortController()
		let sawPrunedLogs = false
		let failures = 0
		await runNetworkLifecycle({
			verify: async () => {},
			poll: async () => {
				sawPrunedLogs = false
				await withVerifiedProvider(
					errors.map(error => ({ getChainId: async () => 1, read: async () => Promise.reject(error) })),
					1,
					provider => provider.read(),
					() => false,
					() => {},
					undefined,
					(_provider, error) => {
						if (isPermanentHistoricalLogError(error)) sawPrunedLogs = true
					},
				)
				return false
			},
			recover: async error => {
				if (!isPermanentHistoricalLogError(error) && !sawPrunedLogs) return false
				controller.abort()
				return true
			},
			failure: async () => {
				failures++
			},
			intervalMs: 1,
			signal: controller.signal,
		})
		expect(failures).toBe(0)
	}
})

test('uses the same provider category for range splitting and diagnostics', async () => {
	const plainTimeout = new Error('query timed out')
	expect(isSplittableLogRangeError(plainTimeout)).toBe(true)
	expect(safeIndexerFailureReason(plainTimeout)).toBe('Error; message: provider request timed out')
	const httpRateLimit = new HttpRequestError({ details: 'request quota exceeded', status: 429, url: 'https://rpc.example' })
	expect(isSplittableLogRangeError(httpRateLimit)).toBe(false)
	expect(safeIndexerFailureReason(httpRateLimit)).toBe('HttpRequestError; HTTP 429; message: provider rate limit exceeded')

	// The status decides, even when the text reads like a range error that a smaller request would fix.
	for (const details of ['rate limit exceeded', 'Too Many Requests', 'block range is too wide']) expect(isSplittableLogRangeError(new HttpRequestError({ details, status: 429, url: 'https://rpc.example' }))).toBe(false)

	const structuredRangeFailure = new RpcRequestError({
		body: { method: 'eth_getLogs', params: ['response-size'] },
		error: { code: -32600, message: 'block range is too wide' },
		url: 'https://rpc.example/rate-limit/',
	})
	expect(isSplittableLogRangeError(structuredRangeFailure)).toBe(true)
	expect(safeIndexerFailureReason(structuredRangeFailure)).toBe('RpcRequestError; code -32600 (Invalid Request); message: provider rejected the requested block range')
	const unrelatedStructuredFailure = new RpcRequestError({
		body: { method: 'eth_getLogs', params: ['request timed out'] },
		error: { code: -32600, message: 'upstream rejected query' },
		url: 'https://rpc.example/response-size/',
	})
	expect(isSplittableLogRangeError(unrelatedStructuredFailure)).toBe(false)
	expect(safeIndexerFailureReason(unrelatedStructuredFailure)).toBe('RpcRequestError; code -32600 (Invalid Request)')
	const conflictingCause = new Error('request rate exceeded', { cause: structuredRangeFailure })
	expect(isSplittableLogRangeError(conflictingCause)).toBe(false)
	expect(safeIndexerFailureReason(conflictingCause)).toBe('Error caused by RpcRequestError; code -32600 (Invalid Request); message: provider rate limit exceeded')

	for (const details of ['more than 10 requests per second', 'request limit exceeded', 'please reduce your request rate']) {
		const attempts: Array<readonly [bigint, bigint]> = []
		const failure = new RpcRequestError({ body: { method: 'eth_getLogs' }, error: { code: -32600, message: details }, url: 'https://rpc.example' })
		await expect(
			queryAdaptiveLogRange(
				0n,
				100n,
				101,
				async (fromBlock, toBlock) => {
					attempts.push([fromBlock, toBlock])
					throw failure
				},
				undefined,
				isSplittableLogRangeError,
			),
		).rejects.toBe(failure)
		expect(attempts).toEqual([[0n, 100n]])
		expect(safeIndexerFailureReason(failure)).toBe('RpcRequestError; code -32600 (Invalid Request); message: provider rate limit exceeded')
	}

	for (const [details, expectedMessage] of [
		['response too large', 'provider response size limit exceeded'],
		['request timed out', 'provider request timed out'],
	] as const) {
		const attempts: Array<readonly [bigint, bigint]> = []
		const failure = new RpcRequestError({ body: { method: 'eth_getLogs' }, error: { code: -32600, message: details }, url: 'https://rpc.example' })
		await queryAdaptiveLogRange(
			0n,
			100n,
			101,
			async (fromBlock, toBlock) => {
				attempts.push([fromBlock, toBlock])
				if (toBlock - fromBlock + 1n > 26n) throw failure
				return []
			},
			undefined,
			isSplittableLogRangeError,
		)
		expect(attempts).toEqual([
			[0n, 100n],
			[0n, 50n],
			[0n, 25n],
		])
		expect(safeIndexerFailureReason(failure)).toBe(`RpcRequestError; code -32600 (Invalid Request); message: ${expectedMessage}`)
	}
})

test('rejects an empty log range when its canonical endpoint changes before commit', async () => {
	const oldHash = `0x${'1'.repeat(64)}` as const
	const replacementHash = `0x${'2'.repeat(64)}` as const
	const hashes = [oldHash, replacementHash]
	let commits = 0
	let failure: unknown
	try {
		await queryCanonicalLogRange(
			100n,
			async () => {
				const hash = hashes.shift()
				if (hash === undefined) throw new Error('Unexpected endpoint hash read')
				return hash
			},
			async () => [],
		)
		commits++
	} catch (error) {
		failure = error
	}
	expect(String(failure)).toContain('changed while querying logs through block 100')
	expect(commits).toBe(0)
})

test('splits timeout and oversized-response failures at exact inclusive boundaries', async () => {
	const oversizedFailure = new BaseError('HTTP response body exceeded the size limit and contained provider-key-sentinel.', {
		name: 'ResponseBodyTooLargeError',
	})
	const failures = [new TimeoutError({ body: { method: 'eth_getLogs' }, url: 'https://rpc.example' }), oversizedFailure]
	for (const failure of failures) {
		const attempts: Array<readonly [bigint, bigint]> = []
		const warnings: string[] = []
		const result = await queryAdaptiveLogRange(
			0n,
			100n,
			101,
			async (fromBlock, toBlock) => {
				attempts.push([fromBlock, toBlock])
				if (toBlock - fromBlock + 1n > 26n) throw failure
				return [fromBlock, toBlock]
			},
			(failedFrom, failedTo, retryTo, error) => warnings.push(`RPC log range #${failedFrom}-#${failedTo} failed (${safeIndexerFailureReason(error)}); retrying #${failedFrom}-#${retryTo}`),
			isSplittableLogRangeError,
		)
		expect(result).toEqual({ fromBlock: 0n, toBlock: 25n, items: [0n, 25n] })
		expect(attempts).toEqual([
			[0n, 100n],
			[0n, 50n],
			[0n, 25n],
		])
		if (failure === oversizedFailure) {
			expect(safeIndexerFailureReason(failure)).toBe('ResponseBodyTooLargeError; message: provider response size limit exceeded')
			expect(warnings).toEqual(['RPC log range #0-#100 failed (ResponseBodyTooLargeError; message: provider response size limit exceeded); retrying #0-#50', 'RPC log range #0-#50 failed (ResponseBodyTooLargeError; message: provider response size limit exceeded); retrying #0-#25'])
			expect(warnings.join(' ')).not.toContain('provider-key-sentinel')
		}
	}
})

test('does not bisect an unrelated provider failure', async () => {
	const attempts: Array<readonly [bigint, bigint]> = []
	await expect(
		queryAdaptiveLogRange(
			0n,
			100n,
			101,
			async (fromBlock, toBlock) => {
				attempts.push([fromBlock, toBlock])
				throw new Error('401 Unauthorized')
			},
			undefined,
			isSplittableLogRangeError,
		),
	).rejects.toThrow('401 Unauthorized')
	expect(attempts).toEqual([[0n, 100n]])
})

test('keeps RPC log address filters within public-provider limits', () => {
	expect(
		rpcLogQueryGroups([
			{ address, fromBlock: 10n, startBlock: 10n },
			{ address: '0x2000000000000000000000000000000000000002', fromBlock: 20n, startBlock: 20n },
		]),
	).toEqual([
		{ addresses: [address], fromBlock: 10n },
		{ addresses: ['0x2000000000000000000000000000000000000002'], fromBlock: 20n },
	])
})
