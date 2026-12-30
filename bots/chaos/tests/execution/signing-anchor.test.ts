import { afterEach, describe, expect, test } from 'bun:test'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { TransactionAwaitingRecovery, executeOperationPlan } from '../../src/execution/transaction-executor.ts'
import { loadDurableState } from '../../src/state/operator-state.ts'
import { releaseExecutionFixtures, executablePlan, executionRpcServer, signingEnvironment } from '../support/execution-fixture.ts'

afterEach(releaseExecutionFixtures)

async function postJournalExecutionFixture(postJournalHead: bigint) {
	const first = executionRpcServer()
	const second = executionRpcServer()
	const signing = await signingEnvironment([first.url, second.url], 'profile:post-journal-anchor')
	signing.environment.beforeBroadcast = async () => {
		first.setHead(postJournalHead)
		second.setHead(postJournalHead)
	}
	return { ...signing, first, second }
}

describe('transaction signing-anchor re-attestation', () => {
	test('does not sign when submission evidence expires during post-refresh nonce re-attestation', async () => {
		const { environment, first, second, signingAttempts, state } = await postJournalExecutionFixture(99n)
		let evidenceFresh = false
		const expireEvidence = (method: string) => {
			if (method === 'eth_getTransactionCount') evidenceFresh = false
		}
		environment.beforeSign = async () => {
			evidenceFresh = true
			first.setRequestHook(expireEvidence)
			second.setRequestHook(expireEvidence)
		}
		environment.assertSubmissionReady = () => {
			if (!evidenceFresh) throw new Error('Submission preflight completed with stale endpoint evidence')
		}

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toThrow('stale endpoint evidence')

		expect(signingAttempts()).toBe(0)
		expect(state.pendingTransactions).toHaveLength(0)
		for (const methods of [first.requestedMethods, second.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('does not submit when submission evidence expires during post-refresh anchor re-attestation', async () => {
		const { environment, first, second, signingAttempts, state } = await postJournalExecutionFixture(99n)
		let evidenceFresh = true
		const expireEvidence = (method: string) => {
			if (method === 'eth_getBlockByNumber') evidenceFresh = false
		}
		environment.beforeBroadcast = async () => {
			evidenceFresh = true
			first.setRequestHook(expireEvidence)
			second.setRequestHook(expireEvidence)
		}
		environment.assertSubmissionReady = () => {
			if (!evidenceFresh) throw new Error('Submission preflight completed with stale endpoint evidence')
		}

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toBeInstanceOf(TransactionAwaitingRecovery)

		expect(signingAttempts()).toBe(1)
		expect(state.pendingTransactions[0]?.status).toBe('signed')
		for (const methods of [first.requestedMethods, second.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('does not let a successful non-attester replace a failed signing-block attester', async () => {
		const first = executionRpcServer()
		const unavailableAttester = executionRpcServer({ ethCall: 'unavailable' })
		const laggingNonAttester = executionRpcServer({ head: 98n })
		const { environment, signingAttempts, state } = await signingEnvironment([first.url, unavailableAttester.url, laggingNonAttester.url], 'profile:strict-attesters')

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toBeInstanceOf(ConnectivityDegradedError)

		expect(state.pendingTransactions).toHaveLength(0)
		expect(signingAttempts()).toBe(0)
		expect(first.requestedMethods).toContain('eth_call')
		expect(unavailableAttester.requestedMethods).toContain('eth_call')
		expect(laggingNonAttester.requestedMethods).not.toContain('eth_call')
		for (const methods of [first.requestedMethods, unavailableAttester.requestedMethods, laggingNonAttester.requestedMethods]) {
			expect(methods).not.toContain('eth_estimateGas')
			expect(methods).not.toContain('eth_sendRawTransaction')
		}
	})

	test('does not sign when a newly caught-up reader changes the canonical attester set after simulation', async () => {
		const first = executionRpcServer()
		const second = executionRpcServer()
		const catchingUp = executionRpcServer({ head: 98n })
		first.setEthCallHook(() => catchingUp.setHead(99n))
		const { environment, signingAttempts, state } = await signingEnvironment([first.url, second.url, catchingUp.url], 'profile:changing-attesters')

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toThrow('attester set changed during pre-signing checks')
		expect(state.activities.find(activity => activity.message.startsWith('Operation preflight stopped:'))?.summary).toContain('attester set changed during pre-signing checks')

		expect(signingAttempts()).toBe(0)
		expect(state.pendingTransactions).toHaveLength(0)
		expect(catchingUp.requestedMethods).not.toContain('eth_call')
		for (const methods of [first.requestedMethods, second.requestedMethods, catchingUp.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('retains signed bytes when the canonical attester set changes before broadcast', async () => {
		const first = executionRpcServer()
		const second = executionRpcServer()
		const catchingUp = executionRpcServer({ head: 98n })
		const { environment, state, stateFile } = await signingEnvironment([first.url, second.url, catchingUp.url], 'profile:post-journal-changing-attesters')
		environment.beforeBroadcast = async () => catchingUp.setHead(99n)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toThrow('attester set changed after signed intent journaling')

		expect(state.pendingTransactions[0]?.status).toBe('signed')
		expect(state.workflows[0]?.status).toBe('waiting-transaction')
		const durable = await loadDurableState(stateFile, 1)
		expect(durable.pendingTransactions[0]?.status).toBe('signed')
		expect(catchingUp.requestedMethods).not.toContain('eth_call')
		for (const methods of [first.requestedMethods, second.requestedMethods, catchingUp.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('retains signed bytes without broadcasting when the canonical head advances during durable journaling', async () => {
		const { environment, first, second, state, stateFile } = await postJournalExecutionFixture(100n)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toBeInstanceOf(TransactionAwaitingRecovery)
		expect(state.pendingTransactions[0]?.status).toBe('signed')
		expect(state.workflows[0]?.status).toBe('waiting-transaction')
		const durable = await loadDurableState(stateFile, 1)
		expect(durable.pendingTransactions[0]?.status).toBe('signed')
		expect(durable.workflows[0]?.status).toBe('waiting-transaction')
		for (const methods of [first.requestedMethods, second.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('does not broadcast when durable journaling reaches the signed transport horizon', async () => {
		const { environment, first, second, state } = await postJournalExecutionFixture(124n)

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toThrow('signed submission window closed before broadcast')
		expect(state.pendingTransactions[0]?.maxBlockNumber).toBe(124n)
		expect(state.pendingTransactions[0]?.status).toBe('signed')
		for (const methods of [first.requestedMethods, second.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})

	test('does not broadcast when the pending nonce changes during durable journaling', async () => {
		const { environment, first, second, state } = await postJournalExecutionFixture(99n)
		environment.beforeBroadcast = async () => {
			first.setNonce(4n)
			second.setNonce(4n)
		}

		await expect(executeOperationPlan(environment, executablePlan())).rejects.toThrow('signer nonce 3 was consumed before broadcast')
		expect(state.pendingTransactions[0]?.status).toBe('signed')
		expect(state.workflows[0]?.status).toBe('waiting-transaction')
		for (const methods of [first.requestedMethods, second.requestedMethods]) expect(methods).not.toContain('eth_sendRawTransaction')
	})
})
