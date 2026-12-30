import { expect, test } from 'bun:test'
import { publicConnectivityError } from '../src/dashboard/connectivity-error.ts'
import { EndpointCheckFailure, type EndpointCheck } from '../src/monitoring/connectivity.ts'

const fallback = 'RPC connectivity checks failed.'

function failedCheck(value: Partial<EndpointCheck> & Pick<EndpointCheck, 'error' | 'kind' | 'target'>): EndpointCheck {
	return {
		chainId: undefined,
		checkedAt: '2026-09-01T00:00:00.000Z',
		status: 'failed',
		...value,
	}
}

test('explains private relay DNS failures without exposing RPC URL credentials', () => {
	const error = new EndpointCheckFailure('private relay unavailable', [
		failedCheck({
			error: 'RPC http://reth:8545 failed while calling eth_sendPrivateTransaction: getaddrinfo ENOTFOUND reth',
			kind: 'private-relay',
			target: 'http://reth:8545',
		}),
	])

	expect(publicConnectivityError(error, { fallback })).toBe('RPC http://reth:8545 failed while calling eth_sendPrivateTransaction: getaddrinfo ENOTFOUND reth The hostname reth must resolve from the bot process; Docker service names like reth only work when the bot shares that container network.')
})

test('returns the container-network hint for anvil using Bun transport failure text', () => {
	const failure = 'RPC http://anvil:8545 failed while calling eth_chainId: Unable to connect. Is the computer able to access the url?'
	const error = new EndpointCheckFailure(failure, [failedCheck({ error: failure, kind: 'read-rpc', target: 'http://anvil:8545' })])

	expect(publicConnectivityError(error, { fallback })).toBe(`${failure} The hostname anvil must resolve from the bot process; Docker service names like anvil only work when the bot shares that container network.`)
})

test('reports safe public submission HTTP status while redacting provider text', () => {
	const secret = 'provider-secret'
	const error = new EndpointCheckFailure('submission capability unavailable', [
		failedCheck({
			chainId: 1,
			error: `RPC https://submit.example failed while calling eth_sendRawTransaction: Endpoint did not prove eth_sendRawTransaction support: HTTP 503 RPC -32000: ${secret}`,
			kind: 'public-rpc',
			target: 'https://submit.example',
		}),
	])
	const message = publicConnectivityError(error, { fallback })

	expect(message).toBe('RPC https://submit.example returned HTTP 503 while calling eth_sendRawTransaction')
	expect(message).not.toContain(secret)
})

test('does not expose unrecognized endpoint failure details', () => {
	const secret = 'provider-secret'
	const error = new EndpointCheckFailure('read unavailable', [failedCheck({ error: `RPC https://read.example failed while calling eth_chainId: ${secret}`, kind: 'read-rpc', target: 'https://read.example' })])

	expect(publicConnectivityError(error, { fallback })).toBe('RPC https://read.example failed while calling eth_chainId. Review the endpoint and protected bot logs.')
})

test('normalizes direct and checked endpoint targets to credential-free origins', () => {
	const secret = 'provider-secret'
	const direct = new Error(`RPC https://operator:${secret}@rpc.example/private?key=${secret} failed while calling eth_chainId: connection refused`)
	const checked = new EndpointCheckFailure('read unavailable', [
		failedCheck({
			error: 'connection refused',
			kind: 'read-rpc',
			target: `https://rpc.example/private?key=${secret}`,
		}),
	])
	const mismatch = new Error(`https://rpc.example/private?key=${secret} returned chain 1; expected chain 11155111`)

	expect(publicConnectivityError(direct, { fallback })).toBe('RPC https://rpc.example failed while calling eth_chainId: connection refused')
	expect(publicConnectivityError(checked, { fallback })).toBe('RPC https://rpc.example failed while calling eth_chainId: connection refused')
	expect(publicConnectivityError(mismatch, { fallback })).toBe('https://rpc.example returned chain 1; expected chain 11155111')
})

test('merges identical failures of one endpoint that serves reads and submissions', () => {
	const failure = 'RPC http://reth:8545 failed while calling eth_chainId: Unable to connect. Is the computer able to access the url?'
	const error = new EndpointCheckFailure(`${failure}; ${failure}`, [failedCheck({ error: failure, kind: 'read-rpc', target: 'http://reth:8545' }), failedCheck({ error: failure, kind: 'public-rpc', target: 'http://reth:8545' })])

	expect(publicConnectivityError(error, { fallback })).toBe(`${failure} The hostname reth must resolve from the bot process; Docker service names like reth only work when the bot shares that container network.`)
})

test('hides a transport failure that carries provider text after the recognized cause', () => {
	const secret = 'project-secret'
	const failure = `RPC https://rpc.example failed while calling eth_chainId: connection refused; project id ${secret}`

	expect(publicConnectivityError(new EndpointCheckFailure(failure, [failedCheck({ error: failure, kind: 'read-rpc', target: 'https://rpc.example' })]), { fallback })).toBe('RPC https://rpc.example failed while calling eth_chainId. Review the endpoint and protected bot logs.')
})

test('names the failed phase of a public submission endpoint without provider text', () => {
	const submissionFailure = 'RPC https://submit.example failed while calling eth_sendRawTransaction: Endpoint did not prove eth_sendRawTransaction support: HTTP 200 RPC -32601: method not found'
	const chainFailure = 'RPC https://submit.example failed while calling eth_chainId: RPC -32000: unexpected upstream failure'
	const publicMessage = (error: string, chainId: number | undefined) => publicConnectivityError(new EndpointCheckFailure(error, [failedCheck({ chainId, error, failureDisposition: 'safety-paused', kind: 'public-rpc', target: 'https://submit.example' })]), { fallback })

	expect(publicMessage(submissionFailure, 11_155_111)).toBe("RPC https://submit.example failed while calling eth_sendRawTransaction. Review the endpoint's public transaction submission support and protected bot logs.")
	expect(publicMessage(chainFailure, undefined)).toBe('RPC https://submit.example failed while calling eth_chainId. Review the endpoint and protected bot logs.')
})

test('passes shared and bot-specific validation messages through verbatim and hides every other message', () => {
	const validationMessages = new Set(['RPC quorum 2 requires at least 2 healthy read endpoints'])
	for (const message of ['RPC URLs must not exceed 2048 characters', 'At most 8 read quorum RPC URLs are supported', ...validationMessages]) expect(publicConnectivityError(new Error(message), { fallback, validationMessages })).toBe(message)
	expect(publicConnectivityError(new Error('RPC quorum 2 requires at least 2 healthy read endpoints'), { fallback })).toBe(fallback)
})
