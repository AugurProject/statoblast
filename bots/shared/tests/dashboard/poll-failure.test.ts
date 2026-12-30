import { describe, expect, test } from 'bun:test'
import { publicPollFailure } from '../../src/dashboard/public-failures.ts'

describe('public polling failure text', () => {
	test.each([',', ';', ')'])('redacts the complete RPC URL token when its path contains %s', delimiter => {
		const message = publicPollFailure(`RPC https://operator:protected@rpc.example/v3/key${delimiter}protected-tail request timed out`)
		expect(message).toContain('RPC https://rpc.example request timed out')
		expect(message).not.toContain('protected')
	})

	test('retains the safe cause while redacting credentials and filesystem paths', () => {
		const credentialFailure = publicPollFailure('RPC request timed out with token=protected-value')
		expect(credentialFailure).toContain('RPC request timed out with token=[redacted]')
		expect(credentialFailure).not.toContain('protected-value')
		const pathFailure = publicPollFailure('State persistence failed while reading /var/lib/zoltar/private.json')
		expect(pathFailure).toContain('State persistence failed while reading [protected path]')
		expect(pathFailure).not.toContain('/var/lib/zoltar/private.json')
		const websocketFailure = publicPollFailure('RPC wss://operator:protected-password@rpc.example/private failed')
		expect(websocketFailure).toContain('RPC [redacted URL] failed')
		expect(websocketFailure).not.toContain('protected-password')
		for (const url of ['https:operator:protected-password@rpc.example', 'ws:operator:protected-password@rpc.example']) {
			const urlFailure = publicPollFailure(`RPC ${url} failed`)
			expect(urlFailure).not.toContain('protected-password')
		}
		const delimiterPathFailure = publicPollFailure('State persistence failed at (detail)state/operator-relative-secret.json')
		expect(delimiterPathFailure).toContain('failed at [protected path]')
		expect(delimiterPathFailure).not.toContain('operator-relative-secret')
	})

	test('bounds long provider detail at a readable word boundary', () => {
		const message = publicPollFailure(`RPC https://rpc.example returned HTTP 400 while calling eth_getLogs: ${'provider response detail '.repeat(30)}`)
		expect(message).toContain('RPC https://rpc.example returned HTTP 400 while calling eth_getLogs')
		expect(message).toContain('detail… Automatic retry remains active.')
		expect(message).not.toContain('provid…')
		expect(message.length).toBeLessThan(450)
	})

	test('redacts standard authorization, JSON secret, and quoted filesystem formats', () => {
		const authorizationFailure = publicPollFailure('RPC request failed with Authorization: Basic protected-credential')
		expect(authorizationFailure).toContain('RPC request failed with Authorization: [redacted]')
		expect(authorizationFailure).not.toContain('protected-credential')
		const jsonFailure = publicPollFailure('RPC provider returned {"token":"protected value"} while reading the block')
		expect(jsonFailure).toContain('{"token":"[redacted]"}')
		expect(jsonFailure).not.toContain('protected value')
		for (const path of ['/var/lib/zoltar/private.json', 'C:\\zoltar\\private.json']) {
			const pathFailure = publicPollFailure(`State persistence failed: open '${path}'`)
			expect(pathFailure).toContain("State persistence failed: open '[protected path]'")
			expect(pathFailure).not.toContain(path)
		}
	})

	test('redacts credential fields, assigned paths, and complete quoted paths containing spaces', () => {
		const credentialsFailure = publicPollFailure('RPC request failed with credentials=protected-value')
		expect(credentialsFailure).toContain('credentials=[redacted]')
		expect(credentialsFailure).not.toContain('protected-value')
		const assignedPathFailure = publicPollFailure('State persistence failed with path=/var/lib/zoltar/private.json')
		expect(assignedPathFailure).toContain('path=[protected path]')
		expect(assignedPathFailure).not.toContain('/var/lib/zoltar/private.json')
		for (const path of ['/var/lib/zoltar/private state.json', '\\\\private-server\\zoltar\\private state.json']) {
			const pathFailure = publicPollFailure(`State persistence failed: open '${path}'`)
			expect(pathFailure).toContain("open '[protected path]'")
			expect(pathFailure).not.toContain('private state.json')
		}
		for (const path of ['.state/operator secrets.json', 'state/private.json']) {
			const pathFailure = publicPollFailure(`State persistence failed: open '${path}'`)
			expect(pathFailure).toContain("open '[protected path]'")
			expect(pathFailure).not.toContain(path)
		}
		const relativeAssignedPathFailure = publicPollFailure('State persistence failed with path=state/private.json')
		expect(relativeAssignedPathFailure).toContain('path=[protected path]')
		expect(relativeAssignedPathFailure).not.toContain('state/private.json')
		const unquotedRelativePathFailure = publicPollFailure('State persistence failed while reading state/operator-relative-secret.json')
		expect(unquotedRelativePathFailure).toContain('while reading [protected path]')
		expect(unquotedRelativePathFailure).not.toContain('operator-relative-secret')
		for (const path of ['state/operator-relative-secret', 'state/operator-relative-secret.sqlite', 'cache/operator-relative-secret.db:12']) {
			const pathFailure = publicPollFailure(`State persistence failed while reading ${path}`)
			expect(pathFailure).toContain('while reading [protected path]')
			expect(pathFailure).not.toContain('operator-relative-secret')
		}
	})

	test('redacts spaced and abbreviated credential labels', () => {
		const apiKeyFailure = publicPollFailure('RPC request failed with api key=protected-value')
		expect(apiKeyFailure).toContain('api key=[redacted]')
		expect(apiKeyFailure).not.toContain('protected-value')
		const authFailure = publicPollFailure('RPC provider returned {"auth":"Basic protected value"}')
		expect(authFailure).toContain('{"auth":"[redacted]"}')
		expect(authFailure).not.toContain('protected value')
	})

	test('redacts quoted credentials containing apostrophes and escaped quotes', () => {
		const apostropheFailure = publicPollFailure('RPC provider returned {"password":"protected\'tail value"}')
		expect(apostropheFailure).toContain('{"password":"[redacted]"}')
		expect(apostropheFailure).not.toContain("protected'tail value")
		const escapedQuoteFailure = publicPollFailure('RPC provider returned {"secret":"protected\\"tail value"}')
		expect(escapedQuoteFailure).toContain('{"secret":"[redacted]"}')
		expect(escapedQuoteFailure).not.toContain('protected')
	})

	test('translates internal chain terminology and retains automatic retry guidance for every poll category', () => {
		const reorganization = publicPollFailure('Canonical chain reorganized deeper than the configured overlap at block 100')
		expect(reorganization).toContain('tried to read blockchain data through an RPC endpoint')
		expect(reorganization).toContain('Blockchain history reorganized deeper than the configured overlap at block 100')
		expect(reorganization.toLowerCase()).not.toContain('canonical chain')
		for (const error of ['Confirmed dispute history is not durable', 'Risk policy limit rejected the opportunity']) expect(publicPollFailure(error)).toContain('Automatic retry remains active.')
	})

	test('uses whole domain words and deliberate precedence to describe the attempted action', () => {
		expect(publicPollFailure('Risk policy blocked the transaction')).toContain('tried to apply the active risk and execution limits')
		expect(publicPollFailure('Transaction receipt failed at block 100')).toContain('tried to submit or confirm a transaction')
		expect(publicPollFailure('Read RPC https://market.example/private failed')).toContain('tried to read blockchain data through an RPC endpoint')
		expect(publicPollFailure('RPC request failed with token=transaction')).toContain('tried to read blockchain data through an RPC endpoint')
	})

	test('retains the safe RPC origin and method in a polling failure', () => {
		const message = publicPollFailure('RPC https://rpc.example returned HTTP 400 while calling eth_getLogs')
		expect(message).toContain('RPC https://rpc.example returned HTTP 400 while calling eth_getLogs')
		expect(message.match(/eth_getLogs/g)).toHaveLength(1)
	})
})
