import { preflightOperationPreview } from '../../src/execution/operation-preview.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { toHex } from '@zoltar/bot-shared/ethereum'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { OperationRediscoveryRequired } from '../../src/execution/execution-context.ts'
import { assertFreshWalletAssetDebits, assertStepPreflightCalls } from '../../src/execution/execution-preflight.ts'
import type { OperationStep } from '../../src/operations/types.ts'
import { caller, target, releaseExecutionFixtures, trackedServerUrl, rpcRequest, environment, executablePlan, executionRpcServer } from '../support/execution-fixture.ts'

afterEach(releaseExecutionFixtures)

function step(): OperationStep {
	return {
		data: '0x1234',
		evidence: [{ kind: 'receipt-success' }],
		gasLimit: '100000',
		id: 'outer',
		label: 'Outer coordinator call',
		preflightCalls: [
			{
				caller,
				data: '0xabcd',
				expectedResult: '0x1234',
				label: 'Direct pool mutation',
				to: target,
				value: '7',
			},
		],
		to: target,
		walletAssetDebits: [],
	}
}

function rpcServer(requests: unknown[], result: () => 'revert' | 'success' | 'unavailable') {
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			requests.push(body)
			const id = 'id' in body ? body.id : 1
			const outcome = result()
			if (outcome === 'unavailable') return new Response('Temporary RPC outage', { status: 503 })
			return outcome === 'success'
				? Response.json({ id, jsonrpc: '2.0', result: '0x1234' })
				: Response.json({
						error: {
							code: 3,
							message: 'execution reverted: downstream failed',
						},
						id,
						jsonrpc: '2.0',
					})
		},
	})
	return trackedServerUrl(server)
}

function creditRpcServer(balance: bigint) {
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			const id = 'id' in body ? body.id : 1
			return Response.json({
				id,
				jsonrpc: '2.0',
				result: toHex(balance, { size: 32 }),
			})
		},
	})
	return trackedServerUrl(server)
}

function combinedRepBalanceRpcServer(balances: { credit: () => bigint; wallet: () => bigint }, options: { available?: (() => boolean) | undefined; requests?: unknown[] | undefined } = {}) {
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const body = rpcRequest(await request.json())
			options.requests?.push(body)
			if (options.available?.() === false) return new Response('Temporary RPC outage', { status: 503 })
			if (!('method' in body) || body.method !== 'eth_call' || !('params' in body) || !Array.isArray(body.params)) {
				return new Response('Expected an eth_call request', { status: 400 })
			}
			const transaction = rpcRequest(body.params[0])
			const to = 'to' in transaction && typeof transaction.to === 'string' ? transaction.to.toLowerCase() : undefined
			let balance: bigint
			if (to === caller.toLowerCase()) balance = balances.credit()
			else if (to === target.toLowerCase()) balance = balances.wallet()
			else return new Response(`Unexpected balance target ${String(to)}`, { status: 400 })
			return Response.json({
				id: 'id' in body ? body.id : 1,
				jsonrpc: '2.0',
				result: toHex(balance, { size: 32 }),
			})
		},
	})
	return trackedServerUrl(server)
}

function requestTransaction(request: unknown) {
	const body = rpcRequest(request)
	if (!('method' in body) || body.method !== 'eth_call') {
		throw new Error('Expected an eth_call request')
	}
	const params = 'params' in body ? body.params : undefined
	if (!Array.isArray(params) || params.length !== 2) {
		throw new Error('Expected exact eth_call parameters')
	}
	const transaction = rpcRequest(params[0])
	return { blockTag: params[1], transaction }
}

describe('transaction downstream preflights', () => {
	test('uses the exact caller, calldata, value, target, and anchored block on every quorum endpoint', async () => {
		const firstRequests: unknown[] = []
		const secondRequests: unknown[] = []
		const firstUrl = rpcServer(firstRequests, () => 'success')
		const secondUrl = rpcServer(secondRequests, () => 'success')

		await assertStepPreflightCalls(environment(firstUrl, secondUrl), step(), {
			attestingRpcUrls: new Set([firstUrl, secondUrl]),
			number: 123n,
		})

		for (const requests of [firstRequests, secondRequests]) {
			expect(requests).toHaveLength(1)
			const { blockTag, transaction } = requestTransaction(requests[0])
			expect(blockTag).toBe('0x7b')
			expect(transaction).toEqual({
				data: '0xabcd',
				from: caller.toLowerCase(),
				to: target.toLowerCase(),
				value: '0x7',
			})
		}
	})

	test('turns a downstream revert into unsigned canonical rediscovery', async () => {
		const firstUrl = rpcServer([], () => 'revert')
		const secondUrl = rpcServer([], () => 'revert')
		try {
			await assertStepPreflightCalls(environment(firstUrl, secondUrl), step(), {
				attestingRpcUrls: new Set([firstUrl, secondUrl]),
				number: 123n,
			})
			throw new Error('Expected downstream preflight to fail')
		} catch (error) {
			expect(error).toBeInstanceOf(OperationRediscoveryRequired)
			expect(error).toHaveProperty('message', expect.stringContaining('Direct pool mutation'))
		}
	})

	test('turns a changed downstream semantic result into unsigned canonical rediscovery', async () => {
		const firstUrl = rpcServer([], () => 'success')
		const secondUrl = rpcServer([], () => 'success')
		const changedStep = step()
		const preflight = changedStep.preflightCalls[0]
		if (preflight === undefined) throw new Error('Expected a downstream preflight')
		preflight.expectedResult = '0xabcd'
		try {
			await assertStepPreflightCalls(environment(firstUrl, secondUrl), changedStep, {
				attestingRpcUrls: new Set([firstUrl, secondUrl]),
				number: 123n,
			})
			throw new Error('Expected downstream preflight to require rediscovery')
		} catch (error) {
			expect(error).toBeInstanceOf(OperationRediscoveryRequired)
			expect(error).toHaveProperty('message', expect.stringContaining('different semantic result'))
		}
	})

	test('requires every canonical attester to complete an exact downstream preflight', async () => {
		const firstRequests: unknown[] = []
		const secondRequests: unknown[] = []
		const unavailableRequests: unknown[] = []
		const firstUrl = rpcServer(firstRequests, () => 'success')
		const secondUrl = rpcServer(secondRequests, () => 'success')
		const unavailableUrl = rpcServer(unavailableRequests, () => 'unavailable')

		await expect(
			assertStepPreflightCalls(environment(firstUrl, secondUrl, unavailableUrl), step(), {
				attestingRpcUrls: new Set([firstUrl, secondUrl, unavailableUrl]),
				number: 123n,
			}),
		).rejects.toBeInstanceOf(ConnectivityDegradedError)

		expect(firstRequests).toHaveLength(1)
		expect(secondRequests).toHaveLength(1)
		expect(unavailableRequests).toHaveLength(1)
	})

	test('fresh-checks internal OpenOracle credit and retains a one-atto buffer', async () => {
		const firstUrl = creditRpcServer(10n)
		const secondUrl = creditRpcServer(10n)
		const creditStep = step()
		creditStep.walletAssetDebits = [
			{
				amount: '9',
				asset: target,
				category: 'rep',
				kind: 'open-oracle-credit',
				openOracle: caller,
			},
		]
		const anchor = { attestingRpcUrls: new Set([firstUrl, secondUrl]), number: 123n }
		await expect(assertFreshWalletAssetDebits(environment(firstUrl, secondUrl), creditStep, anchor)).resolves.toBeUndefined()
		creditStep.walletAssetDebits[0] = {
			amount: '10',
			asset: target,
			category: 'rep',
			kind: 'open-oracle-credit',
			openOracle: caller,
		}
		await expect(assertFreshWalletAssetDebits(environment(firstUrl, secondUrl), creditStep, anchor)).rejects.toThrow('retained one-atto buffer')
	})

	test.each(['credit', 'wallet'] as const)('fresh-checks the combined wallet and OpenOracle REP reserve after a %s balance drop', async changedBalance => {
		let creditBalance = 51n
		let walletBalance = 60n
		const balances = {
			credit: () => creditBalance,
			wallet: () => walletBalance,
		}
		const firstUrl = combinedRepBalanceRpcServer(balances)
		const secondUrl = combinedRepBalanceRpcServer(balances)
		const currentEnvironment = environment(firstUrl, secondUrl)
		currentEnvironment.settings.strategy.minimumRepReserveAttoRep = 70n
		const anchor = { attestingRpcUrls: new Set([firstUrl, secondUrl]), number: 123n }
		const creditStep = step()
		creditStep.walletAssetDebits = [
			{
				amount: '40',
				asset: target,
				category: 'rep',
				kind: 'open-oracle-credit',
				openOracle: caller,
			},
		]

		await expect(assertFreshWalletAssetDebits(currentEnvironment, creditStep, anchor)).resolves.toBeUndefined()
		if (changedBalance === 'credit') creditBalance -= 1n
		else walletBalance -= 1n
		await expect(assertFreshWalletAssetDebits(currentEnvironment, creditStep, anchor)).rejects.toThrow('combined wallet and OpenOracle REP reserve')
	})

	test('does not substitute a nonattester when a canonical REP-balance reader is unavailable', async () => {
		const firstRequests: unknown[] = []
		const unavailableRequests: unknown[] = []
		const nonattesterRequests: unknown[] = []
		const balances = { credit: () => 1_000n, wallet: () => 1_000n }
		const firstUrl = combinedRepBalanceRpcServer(balances, { requests: firstRequests })
		const unavailableUrl = combinedRepBalanceRpcServer(balances, { available: () => false, requests: unavailableRequests })
		const nonattesterUrl = combinedRepBalanceRpcServer(balances, { requests: nonattesterRequests })
		const currentEnvironment = environment(firstUrl, unavailableUrl, nonattesterUrl)
		currentEnvironment.settings.strategy.minimumRepReserveAttoRep = 70n
		const creditStep = step()
		creditStep.walletAssetDebits = [
			{
				amount: '40',
				asset: target,
				category: 'rep',
				kind: 'open-oracle-credit',
				openOracle: caller,
			},
		]

		await expect(
			assertFreshWalletAssetDebits(currentEnvironment, creditStep, {
				attestingRpcUrls: new Set([firstUrl, unavailableUrl]),
				number: 123n,
			}),
		).rejects.toBeInstanceOf(ConnectivityDegradedError)
		expect(firstRequests).toHaveLength(1)
		expect(unavailableRequests).toHaveLength(1)
		expect(nonattesterRequests).toHaveLength(0)
	})
})

test('read-only preview applies the signing gas ceiling after successful RPC simulation', async () => {
	const first = executionRpcServer()
	const second = executionRpcServer()
	const current = environment(first.url, second.url)
	current.clock = () => 1_000
	const plan = executablePlan()
	await expect(preflightOperationPreview(current, plan)).rejects.toThrow('estimated gas ceiling exceeds strategy.maximumGasCostEth')
	await expect(preflightOperationPreview(current, plan)).rejects.toBeInstanceOf(OperationRediscoveryRequired)
	for (const server of [first, second]) {
		expect(server.requestedMethods).toContain('eth_call')
		expect(server.requestedMethods).toContain('eth_estimateGas')
		expect(server.requestedMethods).not.toContain('eth_sendRawTransaction')
	}
	expect(current.state.workflows).toHaveLength(0)
	expect(current.state.pendingTransactions).toHaveLength(0)
	current.settings.strategy.maximumGasCostAttoEth = 10n ** 18n
	await preflightOperationPreview(current, plan)
	expect(current.state.workflows).toHaveLength(0)
})
