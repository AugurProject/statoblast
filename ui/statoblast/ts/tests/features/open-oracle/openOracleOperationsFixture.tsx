import { getAddress, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { installActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { installFakeEnvironmentLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { renderHookWithProps } from '@zoltar/ui-core-shared/tests/testUtils/renderHook.js'
import { useOpenOracleOperations, type UseOpenOracleOperationsDependencies } from '@zoltar/ui-statoblast-shared/features/open-oracle/hooks/useOpenOracleOperations.js'
import type { OpenOracleCreateFormState, OpenOracleFormState } from '@zoltar/ui-statoblast-shared/types/app.js'
import type { OpenOracleReportDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { mock } from 'bun:test'
import { act } from 'preact/test-utils'

export type OracleState = ReturnType<typeof useOpenOracleOperations>
export type TestOpenOracleWriteClient = { kind: 'injected-write-client' }
type OracleDependencies = UseOpenOracleOperationsDependencies<TestOpenOracleWriteClient>
type OracleParameters = Parameters<typeof useOpenOracleOperations>[0]
export type TokenAccessReadResult = { error: Error; status: 'failure' } | { result: bigint; status: 'success' }

export const REPORT_ID = 1n
export const WALLET_ADDRESS = getAddress('0x00000000000000000000000000000000000000bb')
export const OTHER_REPORTER = getAddress('0x00000000000000000000000000000000000000dd')
export const TOKEN1_ADDRESS = getAddress('0x00000000000000000000000000000000000000c1')
export const TOKEN2_ADDRESS = getAddress('0x00000000000000000000000000000000000000c2')
export const STATE_HASH: `0x${string}` = '0x1111111111111111111111111111111111111111111111111111111111111111'

export function oracleReport(overrides: Partial<OpenOracleReportDetails> = {}): OpenOracleReportDetails {
	return {
		callbackContract: zeroAddress,
		callbackGasLimit: 0,
		trustedSettlementCallback: false,
		currentAmount1: 100n,
		currentAmount2: 25n,
		currentBlockNumber: 10n,
		currentReporter: zeroAddress,
		currentTime: 10n,
		disputeDelay: 1n,
		disputeOccurred: false,
		escalationHalt: 0n,
		exactToken1Report: 100n,

		feePercentage: 0n,
		initialReporter: zeroAddress,
		isDistributed: false,
		lastReportOppoTime: 0n,
		multiplier: 1n,
		numReports: 0n,
		openOracleAddress: getAddress('0x00000000000000000000000000000000000000aa'),
		price: 4n * 10n ** 30n,
		protocolFee: 0n,
		protocolFeeRecipient: zeroAddress,
		reportId: REPORT_ID,
		reportTimestamp: 0n,
		settlementTime: 100n,
		settlementTimestamp: 0n,
		settlerRewardAttoEth: 0n,
		stateHash: STATE_HASH,
		timeType: true,
		token1: TOKEN1_ADDRESS,
		token1Decimals: 0,
		token1Symbol: 'REP',
		token2: TOKEN2_ADDRESS,
		token2Decimals: 0,
		token2Symbol: 'WETH',
		trackDisputes: false,
		feesOnlyAtHalt: false,
		flexibleEscalation: false,
		...overrides,
	}
}

/** A report by someone else that is past its dispute delay and before its settlement time. */
export function disputableReport() {
	return oracleReport({ currentReporter: OTHER_REPORTER, reportTimestamp: 1n, settlementTime: 100n })
}

/** Allowances and balances as the hook's token-access multicall returns them. */
export function tokenAccess(token1Allowance: bigint, token2Allowance: bigint, token1Balance: bigint, token2Balance: bigint): TokenAccessReadResult[] {
	return [token1Allowance, token2Allowance, token1Balance, token2Balance].map(result => ({ result, status: 'success' }))
}

/** The result of a confirmed protocol write. */
export function confirmed<Action extends string>(action: Action) {
	return { action, hash: STATE_HASH }
}

/** A report loader that returns `first` once and `later` for every reload. */
export function loadFirstThen(first: OpenOracleReportDetails, later: OpenOracleReportDetails) {
	return mock(async () => later).mockImplementationOnce(async () => first)
}

function rejectsUnexpectedCall(name: string) {
	return async () => {
		throw new Error(`${name} should not be called in this test`)
	}
}

function createDependencies(overrides: Partial<OracleDependencies>): OracleDependencies {
	return {
		approveErc20: rejectsUnexpectedCall('approveErc20'),
		createConnectedReadClient: () => ({
			getBalance: async () => 0n,
			getBlockNumber: async () => 0n,
			readContract: async () => 18,
		}),
		createOpenOracleReportInstance: rejectsUnexpectedCall('createOpenOracleReportInstance'),
		createWalletWriteClient: () => ({ kind: 'injected-write-client' }),
		disputeOracleReport: rejectsUnexpectedCall('disputeOracleReport'),
		loadOpenOracleReportDetails: rejectsUnexpectedCall('loadOpenOracleReportDetails'),
		loadOpenOracleWithdrawableBalances: async () => ({ ethAttoEth: 0n, token1: 0n, token2: 0n }),
		readOptionalMulticall: async () => tokenAccess(100n, 25n, 100n, 25n),
		settleOracleReport: rejectsUnexpectedCall('settleOracleReport'),
		withdrawOpenOracleBalance: rejectsUnexpectedCall('withdrawOpenOracleBalance'),
		wrapWeth: rejectsUnexpectedCall('wrapWeth'),
		...overrides,
	}
}

/** Installs the hook-test lifecycle and returns the renderer for `useOpenOracleOperations`. */
export function installOracleHookTests() {
	const { trackCleanup } = installFakeEnvironmentLifecycle({ accountAddress: WALLET_ADDRESS, installActiveEnvironment: installActiveEnvironmentForTesting })

	/** Protocol calls a test does not provide reject. `onRender` sees every render, including states that never settle. */
	return async function renderOracle(dependencyOverrides: Partial<OracleDependencies> = {}, parameterOverrides: Partial<OracleParameters> = {}, onRender: (state: OracleState) => void = () => undefined) {
		const dependencies = createDependencies(dependencyOverrides)
		const initialParameters: OracleParameters = {
			accountAddress: WALLET_ADDRESS,
			enabled: true,
			onTransactionFinished: () => undefined,
			onTransactionPresented: () => undefined,
			onTransactionRequested: () => undefined,
			onTransactionSubmitted: () => undefined,
			refreshState: async () => undefined,
			...parameterOverrides,
		}
		const hook = await renderHookWithProps((parameters: OracleParameters) => {
			const state = useOpenOracleOperations(parameters, dependencies)
			onRender(state)
			return state
		}, initialParameters)
		trackCleanup(hook.cleanup)
		return {
			...hook,
			fillCreateForm: async (fields: Partial<OpenOracleCreateFormState>) => await act(() => hook.state().setOpenOracleCreateForm(current => ({ ...current, ...fields }))),
			fillForm: async (fields: Partial<OpenOracleFormState>) => await act(() => hook.state().setOpenOracleForm(current => ({ ...current, ...fields }))),
			load: async (reportId = REPORT_ID) => await act(() => hook.state().loadOracleReport(reportId.toString())),
		}
	}
}
