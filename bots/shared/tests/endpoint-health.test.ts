import { expect, test } from 'bun:test'
import { EndpointCheckFailure, updateConnectivityEndpointChecks, updateSubmissionEndpointChecks, type EndpointCheck } from '../src/monitoring/connectivity.ts'

const reader: EndpointCheck = { chainId: 1, checkedAt: '2026-09-01T00:00:00.000Z', error: undefined, kind: 'read-rpc', status: 'healthy', target: 'https://reader.example' }
const relay: EndpointCheck = { ...reader, kind: 'private-relay', target: 'https://relay.example' }

test('a late relay failure retains fresh reader results and rethrows the original check failure', async () => {
	const state = { endpointChecks: [relay] }
	const failedRelay: EndpointCheck = { ...relay, status: 'failed', error: 'wrong chain', failureDisposition: 'safety-paused' }
	const failure = new EndpointCheckFailure('wrong chain', [failedRelay])
	const update = updateSubmissionEndpointChecks(state, async () => {
		await updateConnectivityEndpointChecks(state, async () => [reader])
		throw failure
	})
	await expect(update).rejects.toBe(failure)
	expect(state.endpointChecks).toEqual([reader, failedRelay])
})

test('an unexpected check error leaves both groups untouched', async () => {
	const state = { endpointChecks: [reader, relay] }
	const failure = new Error('check interrupted')
	await expect(updateConnectivityEndpointChecks(state, () => Promise.reject(failure))).rejects.toBe(failure)
	expect(state.endpointChecks).toEqual([reader, relay])
})
