/// <reference types="bun-types" />
import { getAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { confirmed, installOracleHookTests, TOKEN1_ADDRESS, TOKEN2_ADDRESS } from './openOracleOperationsFixture.js'

const COMPLETE_CREATE_FORM = {
	disputeDelay: '0',
	exactToken1Report: '10',
	initialToken2Amount: '5',
	settlementTime: '1',
	token1Address: TOKEN1_ADDRESS,
	token2Address: TOKEN2_ADDRESS,
}

describe('useOpenOracleOperations report creation', () => {
	const renderOracle = installOracleHookTests()

	test('createOpenOracleGame snapshots the submitted create form before decimals resolve', async () => {
		const token1Decimals = createDeferred<number>()
		const createOpenOracleReportInstance = mock(async (_client: unknown, submission: { exactToken1Report: bigint; initialToken2Amount: bigint; token1Address: Address; token2Address: Address }) => {
			expect(submission.exactToken1Report).toBe(10n * 10n ** 18n)
			expect(submission.initialToken2Amount).toBe(5n * 10n ** 18n)
			expect(submission.token1Address).toBe(TOKEN1_ADDRESS)
			expect(submission.token2Address).toBe(TOKEN2_ADDRESS)
			return confirmed('createReportInstance')
		})
		const oracle = await renderOracle({
			createConnectedReadClient: mock(() => ({
				getBalance: mock(async () => 5n * 10n ** 18n),
				getBlockNumber: mock(async () => 123n),
				readContract: mock(async () => await token1Decimals.promise),
			})),
			createOpenOracleReportInstance,
		})

		await oracle.fillCreateForm(COMPLETE_CREATE_FORM)

		let createPromise = Promise.resolve()
		await act(async () => {
			createPromise = oracle.state().createOpenOracleGame()
		})

		await oracle.fillCreateForm({ exactToken1Report: '20' })

		await act(async () => {
			token1Decimals.resolve(18)
			await createPromise
		})

		expect(createOpenOracleReportInstance).toHaveBeenCalledTimes(1)
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('success')
	})

	test('does not attach a stale token contract error after its address changes', async () => {
		const editedToken1Address = getAddress('0x00000000000000000000000000000000000000d1')
		const token1Decimals = createDeferred<number>()
		const token2Decimals = createDeferred<number>()
		const onTransactionRequested = mock(() => undefined)
		const createOpenOracleReportInstance = mock(async () => {
			throw new Error('createOpenOracleReportInstance should not be called')
		})
		const oracle = await renderOracle(
			{
				createConnectedReadClient: mock(() => ({
					getBalance: mock(async () => 5n * 10n ** 18n),
					getBlockNumber: mock(async () => 123n),
					readContract: mock(async parameters => await (parameters.address === TOKEN1_ADDRESS ? token1Decimals.promise : token2Decimals.promise)),
				})),
				createOpenOracleReportInstance,
			},
			{ onTransactionRequested },
		)

		await oracle.fillCreateForm(COMPLETE_CREATE_FORM)

		let createPromise = Promise.resolve()
		await act(async () => {
			createPromise = oracle.state().createOpenOracleGame()
		})
		await oracle.fillCreateForm({ token1Address: editedToken1Address })
		await act(async () => {
			token1Decimals.reject(new Error('base token contract function returned no data'))
			token2Decimals.reject(new Error('quote token contract function returned no data'))
			await createPromise
		})

		expect(oracle.state().openOracleCreateFieldErrors).toEqual({
			token2Address: 'Quote token address is not a readable ERC-20 contract.',
		})
		expect(onTransactionRequested).not.toHaveBeenCalled()
		expect(createOpenOracleReportInstance).not.toHaveBeenCalled()
	})

	test('createOpenOracleGame reports invalid decimals with user-facing token terminology', async () => {
		const oracle = await renderOracle({
			createConnectedReadClient: mock(() => ({
				getBalance: mock(async () => 5n * 10n ** 18n),
				getBlockNumber: mock(async () => 123n),
				readContract: mock(async () => 256),
			})),
		})

		await act(async () => {
			oracle.state().setOpenOracleCreateForm(current => ({
				...current,
				disputeDelay: '0',
				exactToken1Report: '10',
				initialToken2Amount: '5',
				settlementTime: '1',
				token1Address: TOKEN1_ADDRESS,
				token2Address: TOKEN2_ADDRESS,
			}))
			await oracle.state().createOpenOracleGame()
		})

		expect(oracle.state().openOracleCreateFieldErrors.token1Address).toBe('Base token address is not a readable ERC-20 contract.')
		expect(oracle.state().openOracleFeedback).toBeUndefined()
	})

	test('keeps unreadable token contract preflight out of the transaction workflow', async () => {
		const onTransactionRequested = mock(() => undefined)
		const createOpenOracleReportInstance = mock(async () => {
			throw new Error('createOpenOracleReportInstance should not be called')
		})
		const oracle = await renderOracle(
			{
				createConnectedReadClient: mock(() => ({
					getBalance: mock(async () => 5n * 10n ** 18n),
					getBlockNumber: mock(async () => 123n),
					readContract: mock(async parameters => {
						if (parameters.address === TOKEN1_ADDRESS) throw new Error('contract function returned no data')
						return 18
					}),
				})),
				createOpenOracleReportInstance,
			},
			{ onTransactionRequested },
		)

		await act(async () => {
			oracle.state().setOpenOracleCreateForm(current => ({
				...current,
				disputeDelay: '0',
				exactToken1Report: '10',
				initialToken2Amount: '5',
				settlementTime: '1',
				token1Address: TOKEN1_ADDRESS,
				token2Address: TOKEN2_ADDRESS,
			}))
			await oracle.state().createOpenOracleGame()
		})

		expect(oracle.state().openOracleCreateFieldErrors).toEqual({
			token1Address: 'Base token address is not a readable ERC-20 contract.',
		})
		expect(onTransactionRequested).not.toHaveBeenCalled()
		expect(createOpenOracleReportInstance).not.toHaveBeenCalled()
	})

	test('rethrows unexpected token contract preflight failures', async () => {
		const unexpectedError = new TypeError('unexpected token dependency failure')
		const oracle = await renderOracle({
			createConnectedReadClient: mock(() => ({
				getBalance: mock(async () => 5n * 10n ** 18n),
				getBlockNumber: mock(async () => 123n),
				readContract: mock(async () => {
					throw unexpectedError
				}),
			})),
		})

		await oracle.fillCreateForm(COMPLETE_CREATE_FORM)

		await expect(
			act(async () => {
				await oracle.state().createOpenOracleGame()
			}),
		).rejects.toBe(unexpectedError)
		expect(oracle.state().openOracleCreateFieldErrors).toEqual({})
	})
})
