import { describe, expect, test } from 'bun:test'
import { DatabaseConsistencyError } from '../../src/database.ts'
import { queryAdaptiveLogRange } from '../../src/indexer.ts'
import { createRpcDiagnosticContext, indexerOperationFailureReason, isSplittableLogRangeError, ownershipFailureLogMessage, rpcFailureLogMessage, rpcIndexerFailureReason, rpcProviderLabel, safeIndexerFailure, safeIndexerFailureReason, withVerifiedProvider } from '../../src/indexer-runtime.ts'
import { RpcRequestError } from '../support/provider-errors.ts'

test('redacts arbitrary transport failures to a stable public message', () => {
	const secret = 'provider-key-sentinel'
	const message = safeIndexerFailure(new Error(`HTTP request failed at https://rpc.example/${secret}?token=${secret}`))

	expect(message).toBe('RPC request failed; retrying')
	expect(message).not.toContain(secret)
	expect(message).not.toContain('rpc.example')
})

test('reports safe transport diagnostics without exposing raw error messages', () => {
	const secret = 'provider-key-sentinel'
	const transportError = Object.assign(new Error(`HTTP request failed at https://rpc.example/${secret}?token=${secret}`), {
		code: 'HTTP_429',
		name: 'HttpRequestError',
		status: 429,
	})
	const error = new Error(`wrapped ${secret}`, { cause: transportError })
	error.name = 'ContractFunctionExecutionError'
	const reason = safeIndexerFailureReason(error)

	expect(reason).toBe('ContractFunctionExecutionError caused by HttpRequestError; HTTP 429; code HTTP_429; message: provider rate limit exceeded')
	expect(rpcFailureLogMessage('RPC request failed; retrying', '#1 https://rpc.example', reason)).toBe('RPC request failed; retrying (RPC: #1 https://rpc.example; reason: ContractFunctionExecutionError caused by HttpRequestError; HTTP 429; code HTTP_429; message: provider rate limit exceeded)')
	expect(reason).not.toContain(secret)
	expect(reason).not.toContain('rpc.example')
	expect(safeIndexerFailureReason(Object.assign(new Error(secret), { code: 'PROVIDER_KEY_SENTINEL', name: `${secret}Error` }))).toBe('UnknownError')
})

test('reports the concrete message and cause for generic transport errors', () => {
	const cause = Object.assign(new Error('connection timed out'), { code: 'ETIMEDOUT', name: 'ConnectTimeoutError' })
	const error = new TypeError('fetch failed', { cause })

	expect(rpcIndexerFailureReason(error)).toBe('TypeError: fetch failed caused by ConnectTimeoutError: connection timed out; code ETIMEDOUT')
	expect(rpcIndexerFailureReason({ code: 'ECONNREFUSED', message: 'provider connection refused' })).toBe('UnknownError: provider connection refused; code ECONNREFUSED')
	expect(rpcIndexerFailureReason(new Error('request failed', { cause: 'socket closed' }))).toBe('Error: request failed caused by UnknownError: socket closed')
	expect(rpcIndexerFailureReason(new Error('fetch failed', { cause: new TypeError('fetch failed') }))).toBe('Error: fetch failed caused by TypeError')
	expect(rpcIndexerFailureReason(new TypeError('fetch failed\n\u001b[31mconnection refused\u001b[0m'))).toBe('TypeError: fetch failed connection refused')
})

test('retains unknown-node diagnostics for provider RPC failures', () => {
	const secret = 'provider-key-sentinel'
	const error = Object.assign(new Error(`request failed at https://rpc.example/${secret}`), {
		name: 'UnknownNodeError',
		shortMessage: 'request rate exceeded',
	})

	const reason = safeIndexerFailureReason(error)
	expect(reason).toBe('UnknownNodeError; message: provider rate limit exceeded')
	expect(reason).not.toContain(secret)
	expect(reason).not.toContain('rpc.example')
})

test('identifies the active RPC number after provider failover', async () => {
	const failure = new RpcRequestError({
		body: { method: 'eth_getLogs' },
		error: { code: -32000, message: 'upstream rejected query' },
		url: 'https://rpc.example',
	})
	const firstProvider = {
		endpoint: '#1 https://rpc-one.example',
		getChainId: async () => 1,
		number: 1,
		read: async () => Promise.reject(new Error('offline')),
	}
	const secondProvider = { endpoint: '#2 https://rpc-two.example', getChainId: async () => 1, number: 2, read: async () => Promise.reject(failure) }
	const providers = [firstProvider, secondProvider]
	const diagnostics = createRpcDiagnosticContext(firstProvider)
	let rejected: unknown
	try {
		await withVerifiedProvider(
			providers,
			1,
			provider => provider.read(),
			() => false,
			provider => diagnostics.select(provider),
		)
	} catch (error) {
		rejected = error
	}

	expect(rejected).toBe(failure)
	expect(diagnostics.failureReason(rejected)).toBe('RPC #2: RpcRequestError: upstream rejected query; code -32000 (Server error)')
	expect(diagnostics.activeEndpoint()).toBe('#2 https://rpc-two.example')
})

test('does not attribute database or lease failures to the active RPC', () => {
	const databaseFailure = new Error('connection closed')
	databaseFailure.name = 'PostgresError'
	const leaseFailure = new Error('lease lost')

	expect(indexerOperationFailureReason(databaseFailure, 2, 'storage')).toBe('PostgresError')
	expect(indexerOperationFailureReason(leaseFailure, 2, 'storage')).toBe('Error')
	expect(indexerOperationFailureReason(leaseFailure, 2, 'storage')).not.toContain('RPC #2')
})

describe('provider messages are reduced to safe categories', () => {
	const secret = 'provider-key-sentinel'
	const rejectedRange = 'RpcRequestError; code -32600 (Invalid Request); message: provider rejected the requested block range'
	const withoutMessage = 'RpcRequestError; code -32600 (Invalid Request)'
	const backslash = String.fromCodePoint(92)

	// Every request body and endpoint also carries the secret, which no message may repeat.
	test.each([
		['a plain range limit', 'block range limit is 10 blocks', rejectedRange],
		['a token and an endpoint path', `invalid token=${secret} at https://rpc.example/${secret}`, withoutMessage],
		['quoted credentials', `credentials {"token":"${secret}", "client_secret":"${secret}"}; password = "provider key ${secret}"; endpoint wss://rpc.example/${secret}`, withoutMessage],
		['an escaped quote inside a password and an IPv6 endpoint', `password=first ${secret}; {"password":"safe${backslash}"${secret}"}; endpoint wss://[2001:db8::1]/${secret}`, withoutMessage],
		['an apostrophe inside a URL', `endpoint https://rpc.example/key'${secret} rejected the range`, withoutMessage],
		['bearer credentials beside a range limit', `Bearer "safe${backslash}"${secret}"; Bearer first\u001b ${secret}; block range limit is 10 blocks`, rejectedRange],
		['escaped JSON', String.raw`{\"token\":\"${secret}\"}`, withoutMessage],
		['escaped backticks', String.raw`\`token\`=\`${secret}\``, withoutMessage],
		['an escaped URL', String.raw`request https:\/\/rpc.example\/${secret} failed`, withoutMessage],
		['an echoed request body', String.raw`echoed body {\"params\":[\"${secret}\"]}`, withoutMessage],
		['control characters', 'range too wide\u001bEfor logs\u0085retry on a smaller range', rejectedRange],
	])('%s', (_name, message, expected) => {
		const failure = new RpcRequestError({ body: { method: 'eth_getLogs', params: [secret] }, error: { code: -32600, message }, url: `https://rpc.example/${secret}?token=${secret}` })
		expect(safeIndexerFailureReason(failure)).toBe(expected)
	})

	test.each([
		['query returned more than 10000 results', 'provider returned too many results', true],
		['query timed out', 'provider request timed out', true],
		['response size exceeded', 'provider response size limit exceeded', true],
		['rate limit exceeded', 'provider rate limit exceeded', false],
		['rate-limit exceeded', 'provider rate limit exceeded', false],
		['rate_limit.exceeded', 'provider rate limit exceeded', false],
		['rate\tlimit\u001bexceeded', 'provider rate limit exceeded', false],
		['rate​limit exceeded', 'provider rate limit exceeded', false],
	])('%j becomes "%s" (splittable: %p)', (details, expectedMessage, splittable) => {
		const failure = new RpcRequestError({ body: { method: 'eth_getLogs' }, error: { code: -32600, message: details }, url: 'https://rpc.example' })
		expect(safeIndexerFailureReason(failure)).toBe(`RpcRequestError; code -32600 (Invalid Request); message: ${expectedMessage}`)
		expect(isSplittableLogRangeError(failure)).toBe(splittable)
	})

	test('a numeric credential reported as an error code stays out of range warnings', async () => {
		const numericCredential = '123456'
		const failure = new RpcRequestError({
			body: { method: 'eth_getLogs' },
			error: { code: Number(numericCredential), message: `Bearer ${numericCredential}; block range limit is ${numericCredential} blocks` },
			url: 'https://rpc.example',
		})
		const warnings: string[] = []
		await queryAdaptiveLogRange(
			0n,
			1n,
			2,
			async (fromBlock, toBlock) => {
				if (fromBlock !== toBlock) throw failure
				return []
			},
			(failedFrom, failedTo, retryTo, error) => warnings.push(`RPC log range #${failedFrom}-#${failedTo} failed (${safeIndexerFailureReason(error)}); retrying #${failedFrom}-#${retryTo}`),
			isSplittableLogRangeError,
		)
		expect(warnings).toEqual(['RPC log range #0-#1 failed (RpcRequestError; message: provider rejected the requested block range); retrying #0-#0'])
	})
})

test('identifies RPC providers during failover without exposing credentials, paths, or credential subdomains', async () => {
	const secret = 'provider-key-sentinel'
	const providers = [`https://rpc-user:${secret}@rpc.example/first`, `https://rpc.example/${secret}?token=${secret}`, `https://${secret}.rpc.example/third`].map((rpcUrl, index) => ({
		endpoint: rpcProviderLabel(rpcUrl, index),
		getChainId: async () => 1,
		read: async () => Promise.reject(new Error('offline')),
	}))
	let attemptedEndpoint = ''
	await expect(
		withVerifiedProvider(
			providers,
			1,
			provider => provider.read(),
			() => false,
			provider => {
				attemptedEndpoint = provider.endpoint
			},
		),
	).rejects.toThrow('offline')
	const message = rpcFailureLogMessage('RPC request failed; retrying', attemptedEndpoint)

	expect(message).toBe('RPC request failed; retrying (RPC: #3 https://*.rpc.example)')
	expect(message).not.toContain(secret)
	expect(message).not.toContain('rpc-user')
})

test('reports database failures separately without leaking details', () => {
	const error = new Error('postgres://user:secret@database/augurscan')
	error.name = 'PostgresError'
	expect(safeIndexerFailure(error)).toBe('Database request failed; retrying')
})

test('formats ownership recovery failures without exposing arbitrary messages', () => {
	const secret = 'postgres://user:password@database/augurscan'
	expect(ownershipFailureLogMessage('sepolia', 'owned-run', Object.assign(new Error(secret), { name: `${secret}Error` }), 3, 40, 123)).toBe('[sepolia] indexer ownership failed; stage: owned-run; consecutive failures: 3; retry delay: 40ms; backend PID: 123; reason: UnknownError')
	expect(ownershipFailureLogMessage('sepolia', 'seed', Object.assign(new Error(secret), { name: 'DatabaseConsistencyError' }), 1, 10)).toBe('[sepolia] indexer ownership failed; stage: seed; consecutive failures: 1; retry delay: 10ms; backend PID: unavailable; reason: DatabaseConsistencyError')
	expect(ownershipFailureLogMessage('sepolia', 'seed', new DatabaseConsistencyError(secret), 1, 10)).toBe('[sepolia] indexer ownership failed; stage: seed; consecutive failures: 1; retry delay: 10ms; backend PID: unavailable; reason: DatabaseConsistencyError')
	const moved = new DatabaseConsistencyError('unsafe original message', {
		code: 'lease-backend-moved',
		expectedBackendPid: 41,
		observedBackendPid: 42,
	})
	expect(ownershipFailureLogMessage('sepolia', 'owned-run', new Error('wrapper secret', { cause: moved }), 1, 10)).toContain('Error caused by DatabaseConsistencyError: Indexer lease moved from PostgreSQL backend 41 to 42; use a direct connection or a session-mode pooler')
})
