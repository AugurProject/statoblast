/// <reference types="bun-types" />
import { zeroAddress, getAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { getWethAddress } from '@zoltar/ui-zoltar-shared/protocol/uniswapQuoter.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { confirmed, installOracleHookTests, loadFirstThen, oracleReport, OTHER_REPORTER, REPORT_ID, STATE_HASH, TOKEN1_ADDRESS, tokenAccess, WALLET_ADDRESS, type TestOpenOracleWriteClient, type TokenAccessReadResult } from './openOracleOperationsFixture.js'

describe('useOpenOracleOperations disputes', () => {
	const renderOracle = installOracleHookTests()

	test('dispute availability follows the live clock after the dispute delay passes', async () => {
		const loadedReport = oracleReport({
			currentReporter: OTHER_REPORTER,
			currentTime: 10n,
			disputeDelay: 1n,
			reportTimestamp: 10n,
			settlementTime: 100n,
		})
		await withFakeClock(async clock => {
			const oracle = await renderOracle({
				loadOpenOracleReportDetails: mock(async () => loadedReport),
			})

			await oracle.load()
			expect(oracle.state().openOracleDisputeSubmission?.inputBlockMessage?.message).toBe('This report is not ready to dispute.')

			// The hook re-renders shortly after the one-second dispute delay ends.
			await clock.advance(1100)
			expect(oracle.state().openOracleDisputeSubmission?.inputBlockMessage?.message).not.toBe('This report is not ready to dispute.')
		})
	})

	test('disputeReport blocks a stale token-access refresh after the selected report changes', async () => {
		const secondReportId = 2n
		const firstReportDetails = oracleReport({
			currentAmount1: 99n,
			currentReporter: WALLET_ADDRESS,
			reportTimestamp: 1n,
		})
		const secondReportDetails = oracleReport({
			currentAmount1: 200n,
			currentAmount2: 35n,
			currentReporter: WALLET_ADDRESS,
			exactToken1Report: 200n,
			reportId: secondReportId,
			reportTimestamp: 1n,
			stateHash: '0x2222222222222222222222222222222222222222222222222222222222222222',
		})
		const staleTokenAccess = createDeferred<TokenAccessReadResult[]>()
		let tokenAccessLoadCount = 0
		const disputeOracleReport = mock(async () => confirmed('dispute'))
		const readClient = {
			getBalance: mock(async () => 5n * 10n ** 18n),
			getBlockNumber: mock(async () => 123n),
			readContract: mock(async () => 18),
		}
		const oracle = await renderOracle({
			createConnectedReadClient: mock(() => readClient),
			disputeOracleReport,
			loadOpenOracleReportDetails: mock(async (_openOracleAddress: Address, reportId: bigint) => {
				if (reportId === REPORT_ID) return firstReportDetails
				if (reportId === secondReportId) return secondReportDetails
				throw new Error(`Unexpected report ${reportId.toString()}`)
			}),
			readOptionalMulticall: mock(async () => {
				tokenAccessLoadCount += 1
				if (tokenAccessLoadCount === 2) return await staleTokenAccess.promise
				return tokenAccess(200n, 35n, 200n, 35n)
			}),
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))

		await oracle.fillForm({ disputeNewAmount1: '100', disputeNewAmount2: '25', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		let disputePromise = Promise.resolve()
		await act(async () => {
			disputePromise = oracle.state().disputeReport()
		})

		await waitFor(() => expect(tokenAccessLoadCount).toBe(2))

		await oracle.fillForm({ reportId: secondReportId.toString() })

		await oracle.load(secondReportId)

		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId))

		await act(async () => {
			staleTokenAccess.resolve(tokenAccess(100n, 25n, 100n, 25n))
			await disputePromise
		})

		expect(oracle.state().openOracleForm.reportId).toBe(secondReportId.toString())
		expect(oracle.state().openOracleReportDetails?.reportId).toBe(secondReportId)
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
		expect(disputeOracleReport).not.toHaveBeenCalled()
	})

	test('disputeReport reloads token access after a successful write', async () => {
		const reportDetails = oracleReport({
			currentAmount1: 149n,
			currentReporter: WALLET_ADDRESS,
			initialReporter: WALLET_ADDRESS,
			reportTimestamp: 5n,
		})
		const readOptionalMulticall = mock(async () => tokenAccess(500n, 500n, 500n, 500n))
		const disputeOracleReport = mock(async () => confirmed('dispute'))
		const oracle = await renderOracle({
			disputeOracleReport,
			loadOpenOracleReportDetails: mock(async () => reportDetails),
			readOptionalMulticall,
		})

		await oracle.load()
		await waitFor(() => {
			expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID)
		})
		await waitFor(() => {
			expect(readOptionalMulticall).toHaveBeenCalledTimes(1)
		})

		await oracle.fillForm({ disputeNewAmount1: '150', disputeNewAmount2: '20', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		const tokenAccessLoadsBeforeDispute = readOptionalMulticall.mock.calls.length

		await act(() => oracle.state().disputeReport())

		expect(disputeOracleReport).toHaveBeenCalledTimes(1)
		expect(readOptionalMulticall.mock.calls.length).toBe(tokenAccessLoadsBeforeDispute + 2)
	})

	test('wrapDisputeWeth wraps exactly the WETH the dispute lacks, in one transaction', async () => {
		const walletEthBalanceAttoEth = 10n ** 20n
		const reportDetails = oracleReport({
			currentAmount1: 149n,
			currentReporter: WALLET_ADDRESS,
			initialReporter: WALLET_ADDRESS,
			reportTimestamp: 5n,
			token2: getWethAddress(),
		})
		const readOptionalMulticall = mock(async () => tokenAccess(500n, 500n, 500n, 0n))
		const wrapWeth = mock(async (_client: TestOpenOracleWriteClient, _amountAttoEth: bigint) => confirmed('wrapWeth'))
		const oracle = await renderOracle(
			{
				createConnectedReadClient: mock(() => ({
					getBalance: async () => walletEthBalanceAttoEth,
					getBlockNumber: async () => 0n,
					readContract: async () => 18,
				})),
				loadOpenOracleReportDetails: mock(async () => reportDetails),
				readOptionalMulticall,
				wrapWeth,
			},
			{ walletEthBalanceAttoEth },
		)

		await oracle.load()
		await waitFor(() => {
			expect(readOptionalMulticall).toHaveBeenCalledTimes(1)
		})
		await oracle.fillForm({ disputeNewAmount1: '150', disputeNewAmount2: '30', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		await act(() => oracle.state().wrapDisputeWeth())

		// The wallet holds no WETH, so the whole WETH payment is wrapped, re-derived from the refreshed report and balances.
		const wethPayment = oracle.state().openOracleDisputeSubmission?.token2ContributionAmount
		expect((wethPayment ?? 0n) > 0n).toBe(true)
		expect(wrapWeth).toHaveBeenCalledTimes(1)
		expect(wrapWeth.mock.calls[0]?.[1]).toBe(wethPayment)
	})

	test('disputeReport rejects a direction changed by the forced report reload before refreshing token access', async () => {
		const initialReportDetails = oracleReport({
			currentAmount1: 149n,
			currentAmount2: 25n,
			currentReporter: WALLET_ADDRESS,
			initialReporter: WALLET_ADDRESS,
			reportTimestamp: 5n,
		})
		const refreshedReportDetails = oracleReport({
			...initialReportDetails,
			currentAmount2: 10n,
		})
		const readOptionalMulticall = mock(async () => tokenAccess(500n, 500n, 500n, 500n))
		const disputeOracleReport = mock(async () => confirmed('dispute'))
		const oracle = await renderOracle({
			disputeOracleReport,
			loadOpenOracleReportDetails: loadFirstThen(initialReportDetails, refreshedReportDetails),
			readOptionalMulticall,
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.currentAmount2).toBe(initialReportDetails.currentAmount2))
		await waitFor(() => expect(readOptionalMulticall).toHaveBeenCalledTimes(1))

		await oracle.fillForm({ disputeNewAmount1: '150', disputeNewAmount2: '20', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		const tokenAccessLoadsBeforeDispute = readOptionalMulticall.mock.calls.length

		await act(() => oracle.state().disputeReport())

		expect(oracle.state().openOracleFeedback?.status.detail).toBe('The refreshed report changes this dispute to swap out WETH instead of REP. Review the refreshed report and try again.')
		expect(readOptionalMulticall).toHaveBeenCalledTimes(tokenAccessLoadsBeforeDispute)
		expect(disputeOracleReport).not.toHaveBeenCalled()
	})

	test('disputeReport submits the state hash from the forced report reload', async () => {
		const refreshedStateHash = '0x2222222222222222222222222222222222222222222222222222222222222222'
		const initialReportDetails = oracleReport({
			currentAmount1: 149n,
			currentAmount2: 25n,
			currentReporter: WALLET_ADDRESS,
			initialReporter: WALLET_ADDRESS,
			reportTimestamp: 5n,
			stateHash: STATE_HASH,
		})
		const refreshedReportDetails = oracleReport({
			...initialReportDetails,
			currentAmount2: 24n,
			stateHash: refreshedStateHash,
		})
		let submittedStateHash: string | undefined
		const disputeOracleReport = mock(async (_client: unknown, _openOracleAddress: Address, _reportId: bigint, _tokenToSwap: Address, _newAmount1: bigint, _newAmount2: bigint, _currentAmount2: bigint, stateHash: string) => {
			submittedStateHash = stateHash
			return confirmed('dispute')
		})
		const oracle = await renderOracle({
			disputeOracleReport,
			loadOpenOracleReportDetails: loadFirstThen(initialReportDetails, refreshedReportDetails),
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.stateHash).toBe(STATE_HASH))

		await oracle.fillForm({ disputeNewAmount1: '150', disputeNewAmount2: '20', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		await act(() => oracle.state().disputeReport())

		expect(disputeOracleReport).toHaveBeenCalledTimes(1)
		expect(submittedStateHash).toBe(refreshedStateHash)
	})

	for (const timeType of [true, false]) {
		test(`blocks a refreshed report one ${timeType ? 'second' : 'block'} before dispute expiry without sending`, async () => {
			const disputeOracleReport = mock(async () => confirmed('dispute'))
			let loadCount = 0
			const oracle = await renderOracle({
				disputeOracleReport,
				loadOpenOracleReportDetails: mock(async () => {
					loadCount += 1
					return oracleReport({ currentReporter: WALLET_ADDRESS, reportTimestamp: 1n, settlementTime: 100n, timeType, currentTime: loadCount === 1 ? 10n : 100n, currentBlockNumber: loadCount === 1 ? 10n : 100n })
				}),
			})
			await oracle.load()
			await oracle.fillForm({ disputeNewAmount1: '101', disputeNewAmount2: '20', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })
			await act(() => oracle.state().disputeReport())
			expect(disputeOracleReport).not.toHaveBeenCalled()
			expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
			expect(oracle.state().openOracleFeedback?.status.detail).toMatch(/ends too soon/)
		})
	}

	test('scales decimal dispute inputs before calling the protocol boundary', async () => {
		const tokenUnits = 10n ** 18n
		const reportDetails = oracleReport({
			currentAmount1: tokenUnits,
			currentAmount2: 5n * tokenUnits,
			currentReporter: getAddress('0x00000000000000000000000000000000000000cc'),
			escalationHalt: 2n * tokenUnits,
			initialReporter: zeroAddress,
			multiplier: 20_000n,
			reportTimestamp: 5n,
			token1Decimals: 18,
			token2Decimals: 18,
		})
		const readOptionalMulticall = mock(async () => tokenAccess(100n * tokenUnits, 100n * tokenUnits, 100n * tokenUnits, 100n * tokenUnits))
		const disputeOracleReport = mock(async (_client: unknown, _oracleAddress: Address, _reportId: bigint, _tokenToSwap: Address, newAmount1: bigint, newAmount2: bigint) => {
			expect(newAmount1).toBe(2n * tokenUnits)
			expect(newAmount2).toBe(75n * 10n ** 17n)
			return confirmed('dispute')
		})
		const oracle = await renderOracle({
			disputeOracleReport,
			loadOpenOracleReportDetails: mock(async () => reportDetails),
			readOptionalMulticall,
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))

		await oracle.fillForm({ disputeNewAmount1: '2', disputeNewAmount2: '7.5', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })
		await act(() => oracle.state().disputeReport())

		expect(disputeOracleReport).toHaveBeenCalledTimes(1)
	})

	test('disputeReport snapshots the submitted dispute inputs before token access refresh resolves', async () => {
		const editedStateHash = '0x3333333333333333333333333333333333333333333333333333333333333333'
		const staleTokenAccess = createDeferred<TokenAccessReadResult[]>()
		let tokenAccessLoadCount = 0
		const disputeOracleReport = mock(async (_client: unknown, _oracleAddress: Address, reportId: bigint, tokenToSwap: Address, amount1: bigint, amount2: bigint, currentAmount2: bigint, stateHash: string) => {
			expect(reportId).toBe(REPORT_ID)
			expect(tokenToSwap).toBe(TOKEN1_ADDRESS)
			expect(amount1).toBe(150n)
			expect(amount2).toBe(20n)
			expect(currentAmount2).toBe(25n)
			expect(stateHash).toBe(STATE_HASH)
			return confirmed('dispute')
		})
		const oracle = await renderOracle({
			createConnectedReadClient: mock(() => ({
				getBalance: async () => 0n,
				getBlockNumber: async () => 123n,
				readContract: async () => 18,
			})),
			disputeOracleReport,
			loadOpenOracleReportDetails: mock(async () =>
				oracleReport({
					currentAmount1: 149n,
					currentReporter: WALLET_ADDRESS,
					reportTimestamp: 1n,
				}),
			),
			readOptionalMulticall: mock(async () => {
				tokenAccessLoadCount += 1
				if (tokenAccessLoadCount === 2) return await staleTokenAccess.promise
				return tokenAccess(500n, 500n, 500n, 500n)
			}),
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))

		await oracle.fillForm({ disputeNewAmount1: '150', disputeNewAmount2: '20', reportId: REPORT_ID.toString(), stateHash: STATE_HASH })

		let disputePromise = Promise.resolve()
		await act(async () => {
			disputePromise = oracle.state().disputeReport()
		})

		await waitFor(() => expect(tokenAccessLoadCount).toBe(2))

		await oracle.fillForm({ disputeNewAmount1: '250', disputeNewAmount2: '45', stateHash: editedStateHash })

		await act(async () => {
			staleTokenAccess.resolve(tokenAccess(500n, 500n, 500n, 500n))
			await disputePromise
		})

		expect(disputeOracleReport).toHaveBeenCalledTimes(1)
		expect(oracle.state().openOracleFeedback?.status.tone).toBe('success')
	})

	test('starts dispute inputs at the required base amount and clears them when the report state changes', async () => {
		let loadedReport = oracleReport()
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async () => loadedReport),
		})

		await oracle.load()
		// Past the escalation halt the next dispute must post one more base unit than the current 100.
		expect(oracle.state().openOracleForm.disputeNewAmount1).toBe('101')
		expect(oracle.state().openOracleForm.disputeNewAmount2).toBe('')

		await oracle.fillForm({ disputeNewAmount2: '30' })
		await oracle.load()
		// Refreshing an unchanged report keeps what the user typed.
		expect(oracle.state().openOracleForm.disputeNewAmount2).toBe('30')

		loadedReport = oracleReport({ currentAmount1: 101n, currentAmount2: 30n, reportTimestamp: 5n })
		await oracle.load()
		// A dispute landed, so the amounts typed for the earlier state are replaced by the new requirement.
		expect(oracle.state().openOracleForm.disputeNewAmount1).toBe('102')
		expect(oracle.state().openOracleForm.disputeNewAmount2).toBe('')
	})
})
