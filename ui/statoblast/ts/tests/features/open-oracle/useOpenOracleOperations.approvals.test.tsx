/// <reference types="bun-types" />
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { confirmed, disputableReport, installOracleHookTests, loadFirstThen, oracleReport, OTHER_REPORTER, REPORT_ID, tokenAccess, type TestOpenOracleWriteClient, type TokenAccessReadResult } from './openOracleOperationsFixture.js'

type OpenOracleApprovalTestCase = {
	action: 'approveToken1' | 'approveToken2'
	allowanceKey: 'token1Approval' | 'token2Approval'
	changedContributionMessage: string
	currentUnderwritingLimitRawCollateral: bigint
	disputeForm: { disputeNewAmount1: string; disputeNewAmount2: string }
	requiredAmount: bigint
	token: 'token1' | 'token2'
	tokenLabel: 'base token' | 'quote token'
	tokenSymbol: 'REP' | 'WETH'
	underRequiredAmount: bigint
}

const OPEN_ORACLE_APPROVAL_TEST_CASES = [
	{
		action: 'approveToken1',
		allowanceKey: 'token1Approval',
		changedContributionMessage: 'The required REP approval changed',
		currentUnderwritingLimitRawCollateral: 100n,
		disputeForm: { disputeNewAmount1: '101', disputeNewAmount2: '25' },
		requiredAmount: 201n,
		token: 'token1',
		tokenLabel: 'base token',
		tokenSymbol: 'REP',
		underRequiredAmount: 150n,
	},
	{
		action: 'approveToken2',
		allowanceKey: 'token2Approval',
		changedContributionMessage: 'The required WETH approval changed',
		currentUnderwritingLimitRawCollateral: 25n,
		disputeForm: { disputeNewAmount1: '101', disputeNewAmount2: '26' },
		requiredAmount: 51n,
		token: 'token2',
		tokenLabel: 'quote token',
		tokenSymbol: 'WETH',
		underRequiredAmount: 30n,
	},
] satisfies ReadonlyArray<OpenOracleApprovalTestCase>

function allowanceReads({ token1Allowance = 100n, token2Allowance = 25n, unavailableToken }: { token1Allowance?: bigint; token2Allowance?: bigint; unavailableToken?: 'token1' | 'token2' | undefined } = {}): TokenAccessReadResult[] {
	const createAllowanceResult = (token: 'token1' | 'token2', allowance: bigint): TokenAccessReadResult => (token === unavailableToken ? { error: new Error(`${token} allowance RPC unavailable`), status: 'failure' } : { result: allowance, status: 'success' })
	return [createAllowanceResult('token1', token1Allowance), createAllowanceResult('token2', token2Allowance), { result: 1_000n, status: 'success' }, { result: 1_000n, status: 'success' }]
}

describe('useOpenOracleOperations dispute approvals', () => {
	const renderOracle = installOracleHookTests()

	for (const nativeSide of ['token1', 'token2'] as const) {
		test(`loads native ${nativeSide} balance without ERC-20 reads or an approval requirement`, async () => {
			const report = oracleReport({ [nativeSide]: zeroAddress })
			const readOptionalMulticall = mock(async (contracts: readonly unknown[]) => {
				for (const contract of contracts) {
					if (typeof contract !== 'object' || contract === null || !('address' in contract)) throw new Error('Missing token address')
					expect(contract.address).not.toBe(zeroAddress)
				}
				return contracts.map(() => ({ result: 1_000n, status: 'success' as const }))
			})
			const oracle = await renderOracle({
				loadOpenOracleReportDetails: async () => report,
				readOptionalMulticall,
				createConnectedReadClient: () => ({ getBalance: async () => 500n, getBlockNumber: async () => 0n, readContract: async () => 18 }),
			})
			await oracle.load()
			await waitFor(() => expect(nativeSide === 'token1' ? oracle.state().openOracleTokenAccessState.token1Balance : oracle.state().openOracleTokenAccessState.token2Balance).toBe(500n))
			const access = oracle.state().openOracleTokenAccessState
			expect(nativeSide === 'token1' ? access.token1Balance : access.token2Balance).toBe(500n)
			expect(nativeSide === 'token1' ? access.token1Approval.value : access.token2Approval.value).toBe(2n ** 256n - 1n)
		})
	}

	test('approveToken1 and approveToken2 reject stale loaded details after the selected report changes', async () => {
		const secondReportId = 2n
		const firstReportDetails = oracleReport()
		let tokenAccessLoadCount = 0
		const approveErc20 = mock(async () => confirmed('approveToken1'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails: mock(async (_openOracleAddress: Address, reportId: bigint) => {
				if (reportId === REPORT_ID) return firstReportDetails
				if (reportId === secondReportId) return oracleReport({ reportId: secondReportId })
				throw new Error(`Unexpected report ${reportId.toString()}`)
			}),
			readOptionalMulticall: mock(async () => {
				tokenAccessLoadCount += 1
				return tokenAccess(100n, 25n, 100n, 25n)
			}),
		})

		await oracle.load()
		await waitFor(() => expect(oracle.state().openOracleReportDetails?.reportId).toBe(REPORT_ID))
		expect(tokenAccessLoadCount).toBe(1)

		await oracle.fillForm({ reportId: secondReportId.toString() })

		await act(() => oracle.state().approveToken1())

		expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
		expect(approveErc20).not.toHaveBeenCalled()
		expect(tokenAccessLoadCount).toBe(1)

		await act(() => oracle.state().approveToken2())

		expect(oracle.state().openOracleFeedback?.status.tone).toBe('error')
		expect(approveErc20).not.toHaveBeenCalled()
		expect(tokenAccessLoadCount).toBe(1)
	})

	test('approval preflight blocks a report that settled after it was loaded', async () => {
		const loadedReport = disputableReport()
		const settledReport = oracleReport({
			...loadedReport,
			isDistributed: true,
		})
		const loadOpenOracleReportDetails = loadFirstThen(loadedReport, settledReport)
		const approveErc20 = mock(async () => confirmed('approveToken1'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails,
		})

		await act(async () => {
			await oracle.state().loadOracleReport(REPORT_ID.toString())
			await oracle.state().approveToken1(1n)
		})

		expect(approveErc20).not.toHaveBeenCalled()
		expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(2)
		expect(oracle.state().openOracleFeedback?.status.detail).toContain('only available while disputing')
	})

	test('approval preflight derives the required amount from refreshed report details', async () => {
		const loadedReport = disputableReport()
		const refreshedReport = oracleReport({
			...loadedReport,
			feePercentage: 1_000_000n,
		})
		const approveErc20 = mock(async (_client: TestOpenOracleWriteClient, _tokenAddress: Address, _spenderAddress: Address, _amount: bigint, _action: 'approveToken1' | 'approveToken2') => confirmed('approveToken1'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails: loadFirstThen(loadedReport, refreshedReport),
		})

		await oracle.load()
		await oracle.fillForm({ disputeNewAmount1: '101', disputeNewAmount2: '25' })
		await act(() => oracle.state().approveToken1())

		expect(approveErc20).toHaveBeenCalledTimes(1)
		expect(approveErc20.mock.calls[0]?.[3]).toBe(211n)
	})

	test('approval preflight blocks a refreshed dispute direction change even when the contribution is unchanged', async () => {
		const loadedReport = disputableReport()
		const refreshedReport = oracleReport({
			...loadedReport,
			currentAmount2: 24n,
		})
		const loadOpenOracleReportDetails = loadFirstThen(loadedReport, refreshedReport)
		const approveErc20 = mock(async () => confirmed('approveToken1'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails,
		})

		await oracle.load()
		await oracle.fillForm({ disputeNewAmount1: '101', disputeNewAmount2: '25' })
		await act(() => oracle.state().approveToken1(201n))

		expect(approveErc20).not.toHaveBeenCalled()
		expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(2)
		expect(oracle.state().openOracleFeedback?.status.detail).toContain('The refreshed report changes this dispute to swap out WETH instead of REP')
	})

	for (const approvalCase of OPEN_ORACLE_APPROVAL_TEST_CASES) {
		test(`approval preflight blocks unavailable refreshed ${approvalCase.tokenLabel} allowance`, async () => {
			const reportDetails = disputableReport()
			let tokenAccessLoadCount = 0
			const approveErc20 = mock(async () => confirmed(approvalCase.action))
			const oracle = await renderOracle({
				approveErc20,
				loadOpenOracleReportDetails: mock(async () => reportDetails),
				readOptionalMulticall: mock(async () => {
					tokenAccessLoadCount += 1
					return allowanceReads({
						unavailableToken: tokenAccessLoadCount === 1 ? undefined : approvalCase.token,
					})
				}),
			})

			await oracle.load()
			await waitFor(() => expect(oracle.state().openOracleTokenAccessState[approvalCase.allowanceKey].value).toBe(approvalCase.currentUnderwritingLimitRawCollateral))
			await oracle.fillForm(approvalCase.disputeForm)
			await act(() => oracle.state()[approvalCase.action]())

			expect(approveErc20).not.toHaveBeenCalled()
			expect(tokenAccessLoadCount).toBe(2)
			expect(oracle.state().openOracleFeedback?.status.detail).toContain(`Unable to verify ${approvalCase.tokenSymbol} approval before submitting this approval`)
			expect(oracle.state().openOracleFeedback?.status.detail).toContain('allowance RPC unavailable')
		})

		test(`approval preflight blocks a changed explicit ${approvalCase.tokenLabel} contribution`, async () => {
			const loadedReport = disputableReport()
			const refreshedReport = oracleReport({
				...loadedReport,
				feePercentage: 1_000_000n,
			})
			const loadOpenOracleReportDetails = loadFirstThen(loadedReport, refreshedReport)
			const approveErc20 = mock(async () => confirmed(approvalCase.action))
			const oracle = await renderOracle({
				approveErc20,
				loadOpenOracleReportDetails,
			})

			await oracle.load()
			await oracle.fillForm(approvalCase.disputeForm)
			await act(() => oracle.state()[approvalCase.action](approvalCase.requiredAmount))

			expect(approveErc20).not.toHaveBeenCalled()
			expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(2)
			expect(oracle.state().openOracleFeedback?.status.detail).toContain(approvalCase.changedContributionMessage)
		})

		test(`approval preflight blocks a refreshed ${approvalCase.tokenLabel} allowance that became sufficient`, async () => {
			const reportDetails = disputableReport()
			let tokenAccessLoadCount = 0
			const approveErc20 = mock(async () => confirmed(approvalCase.action))
			const oracle = await renderOracle({
				approveErc20,
				loadOpenOracleReportDetails: mock(async () => reportDetails),
				readOptionalMulticall: mock(async () => {
					tokenAccessLoadCount += 1
					return allowanceReads({
						token1Allowance: approvalCase.token === 'token1' && tokenAccessLoadCount > 1 ? approvalCase.requiredAmount : 100n,
						token2Allowance: approvalCase.token === 'token2' && tokenAccessLoadCount > 1 ? approvalCase.requiredAmount : 25n,
					})
				}),
			})

			await oracle.load()
			await waitFor(() => expect(oracle.state().openOracleTokenAccessState[approvalCase.allowanceKey].value).toBe(approvalCase.currentUnderwritingLimitRawCollateral))
			await oracle.fillForm(approvalCase.disputeForm)
			await act(() => oracle.state()[approvalCase.action](approvalCase.requiredAmount))

			expect(approveErc20).not.toHaveBeenCalled()
			expect(tokenAccessLoadCount).toBe(2)
			expect(oracle.state().openOracleFeedback?.status.detail).toContain('already sufficient')
		})

		for (const rejectionCase of [
			{
				amount: approvalCase.currentUnderwritingLimitRawCollateral,
				expectedMessage: `The ${approvalCase.tokenSymbol} approval must increase the current allowance`,
				name: 'non-increasing explicit approval',
			},
			{
				amount: approvalCase.underRequiredAmount,
				expectedMessage: undefined,
				name: 'under-required explicit approval',
			},
		]) {
			test(`approval preflight handles ${rejectionCase.name} for the ${approvalCase.tokenLabel}`, async () => {
				const reportDetails = disputableReport()
				const approveErc20 = mock(async () => confirmed(approvalCase.action))
				const dependencies = {
					approveErc20,
					disputeOracleReport: mock(async () => {
						throw new Error('Unexpected dispute')
					}),
					loadOpenOracleReportDetails: mock(async () => reportDetails),
				}
				const oracle = await renderOracle(dependencies)

				await oracle.load()
				await waitFor(() => expect(oracle.state().openOracleTokenAccessState[approvalCase.allowanceKey].value).toBe(approvalCase.currentUnderwritingLimitRawCollateral))
				await oracle.fillForm(approvalCase.disputeForm)
				await act(() => oracle.state()[approvalCase.action](rejectionCase.amount))

				if (rejectionCase.expectedMessage === undefined) {
					expect(approveErc20).toHaveBeenCalledTimes(1)
					expect(approveErc20).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), rejectionCase.amount, approvalCase.action)
					expect(dependencies.disputeOracleReport).not.toHaveBeenCalled()
					expect(oracle.state().openOracleDisputeSubmission?.canSubmit).toBe(false)
				} else {
					expect(approveErc20).not.toHaveBeenCalled()
					expect(oracle.state().openOracleFeedback?.status.detail).toContain(rejectionCase.expectedMessage)
				}
			})
		}
	}

	test('approval preflight blocks a quote token approval that is no longer required after refresh', async () => {
		const loadedReport = oracleReport({
			currentAmount2: 25n,
			currentReporter: OTHER_REPORTER,
			escalationHalt: 200n,
			multiplier: 200n,
			reportTimestamp: 1n,
			settlementTime: 100n,
		})
		const refreshedReport = oracleReport({
			...loadedReport,
			currentAmount2: 30n,
		})
		const loadOpenOracleReportDetails = loadFirstThen(loadedReport, refreshedReport)
		const approveErc20 = mock(async () => confirmed('approveToken2'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails,
		})

		await oracle.load()
		await oracle.fillForm({ disputeNewAmount1: '200', disputeNewAmount2: '30' })
		await act(() => oracle.state().approveToken2())

		expect(approveErc20).not.toHaveBeenCalled()
		expect(loadOpenOracleReportDetails).toHaveBeenCalledTimes(2)
		expect(oracle.state().openOracleFeedback?.status.detail).toContain('No WETH approval is required for the refreshed report')
	})

	test('dispute approval raises an existing allowance in one approval', async () => {
		const approveErc20 = mock(async (_client: TestOpenOracleWriteClient, _tokenAddress: Address, _spenderAddress: Address, _amount: bigint, _action: 'approveToken1' | 'approveToken2') => confirmed('approveToken2'))
		const oracle = await renderOracle({
			approveErc20,
			loadOpenOracleReportDetails: mock(async () => disputableReport()),
		})

		await oracle.load()
		await oracle.fillForm({ disputeNewAmount1: '101', disputeNewAmount2: '26' })
		// The wallet already approved 25, and the dispute needs 51.
		await act(() => oracle.state().approveToken2(51n))

		expect(approveErc20).toHaveBeenCalledTimes(1)
		expect(approveErc20.mock.calls[0]?.[3]).toBe(51n)
	})

	test('approval failures use base and quote token terminology', async () => {
		const oracle = await renderOracle({
			loadOpenOracleReportDetails: mock(async () => disputableReport()),
		})

		await act(async () => {
			await oracle.state().loadOracleReport(REPORT_ID.toString())
			await oracle.state().approveToken1(1n)
		})
		expect(oracle.state().openOracleFeedback?.status.title).toBe('Base token approval failed')

		await act(() => oracle.state().approveToken2(1n))
		expect(oracle.state().openOracleFeedback?.status.title).toBe('Quote token approval failed')
	})
})
