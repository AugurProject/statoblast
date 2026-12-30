import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { getDefaultOpenOracleCreateFormState, getDefaultOpenOracleFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import { deriveOpenOracleDisputeSubmissionDetails } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/openOracleDispute.js'
import { expect } from 'bun:test'
import type { ComponentChild } from 'preact'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'

export const TOKEN_UNITS = 10n ** 18n
export const REPORTER = '0x3000000000000000000000000000000000000000'

export type OpenOracleSectionTestProps = Parameters<typeof OpenOracleSection>[0]
type LoadOpenOracleCreateTokenMetadata = NonNullable<OpenOracleSectionTestProps['loadCreateTokenMetadata']>

export const TEST_TOKEN_SYMBOLS = { Base: 'REP', Quote: 'WETH' } as const
export const loadTestTokenMetadata: LoadOpenOracleCreateTokenMetadata = async (_address, label) => ({ decimals: 18, status: 'success', symbol: TEST_TOKEN_SYMBOLS[label] })

export function getDescriptionTexts(element: Element) {
	return (element.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent)
}

export function expectPoliteFieldError(message: string) {
	const error = within(document.body).getByText(message, { selector: 'p.field-error' })
	expect(error.getAttribute('role')).toBeNull()
	expect(error.parentElement?.getAttribute('aria-live')).toBe('polite')
	return error
}

export function createOpenOracleSectionProps(overrides: Partial<OpenOracleSectionTestProps> = {}): OpenOracleSectionTestProps {
	const openOracleCreateForm = overrides.openOracleCreateForm ?? getDefaultOpenOracleCreateFormState()
	const openOracleForm = overrides.openOracleForm ?? getDefaultOpenOracleFormState()
	const openOracleTokenAccessState = overrides.openOracleTokenAccessState ?? {
		token1Approval: { error: undefined, loading: false, value: 0n },
		token1Balance: undefined,
		token1BalanceError: undefined,
		token1Decimals: undefined,
		token2Approval: { error: undefined, loading: false, value: 0n },
		token2Balance: undefined,
		token2BalanceError: undefined,
		token2Decimals: undefined,
		tokenAccessLoadingInitial: false,
		tokenAccessRefreshing: false,
	}
	const openOracleReportDetails = overrides.openOracleReportDetails
	const openOracleDisputeSubmission =
		overrides.openOracleDisputeSubmission ??
		(openOracleReportDetails === undefined
			? undefined
			: deriveOpenOracleDisputeSubmissionDetails({
					approvedToken1Amount: openOracleTokenAccessState.token1Approval.value,
					approvedToken2Amount: openOracleTokenAccessState.token2Approval.value,
					disputeNewAmount1Input: openOracleForm.disputeNewAmount1,
					disputeNewAmount2Input: openOracleForm.disputeNewAmount2,
					reportDetails: openOracleReportDetails,
					token1AllowanceError: openOracleTokenAccessState.token1Approval.error,
					token1Balance: openOracleTokenAccessState.token1Balance,
					token1BalanceError: openOracleTokenAccessState.token1BalanceError,
					token1Decimals: openOracleTokenAccessState.token1Decimals ?? openOracleReportDetails.token1Decimals,
					token2AllowanceError: openOracleTokenAccessState.token2Approval.error,
					token2Balance: openOracleTokenAccessState.token2Balance,
					token2BalanceError: openOracleTokenAccessState.token2BalanceError,
					token2Decimals: openOracleTokenAccessState.token2Decimals ?? openOracleReportDetails.token2Decimals,
					walletEthBalanceAttoEth: undefined,
					wethAddress: undefined,
				}))

	return {
		activeView: 'create',
		accountState: createAccountState(),
		environmentReady: true,
		environmentRefreshKey: 0,
		loadCreateTokenMetadata: loadTestTokenMetadata,
		loadCreateFunding: async () => ({ balance: (1n << 256n) - 1n, allowance: (1n << 256n) - 1n }),
		loadingOpenOracleCreate: false,
		onActiveViewChange: () => undefined,
		onApproveToken1: () => undefined,
		onApproveToken2: () => undefined,
		onCancelOpenOracleWithdrawalBalanceCheck: () => undefined,
		onCreateOpenOracleGame: () => undefined,
		onDisputeReport: () => undefined,
		onLoadOracleReport: () => undefined,
		onOpenOracleCreateFormChange: () => undefined,
		onOpenOracleFormChange: () => undefined,
		onSettleReport: () => undefined,
		onWithdrawOpenOracleBalance: () => undefined,
		onWrapDisputeWeth: () => undefined,
		openOracleActiveAction: undefined,
		openOracleActiveWithdrawalBalance: undefined,
		openOracleCreateForm,
		openOracleError: undefined,
		openOracleForm,
		openOracleDisputeSubmission,
		openOracleReportLookupState: 'unknown',
		openOracleTokenAccessState,
		openOracleReportDetails,
		openOracleResult: undefined,
		openOracleWithdrawalBalanceChecking: false,
		openOracleWithdrawalReviewMessage: undefined,
		openOracleWithdrawableBalances: undefined,
		openOracleWithdrawableBalancesError: undefined,
		openOracleWithdrawableBalancesLoading: false,
		...overrides,
	}
}

/** Installs a DOM per test and returns renderers whose output is unmounted afterwards. */
export function installOpenOracleSectionTests() {
	const { trackRendered } = installDomTestLifecycle()
	const renderTracked = async (node: ComponentChild) => trackRendered(await renderIntoDocument(node))
	return {
		renderSection: async (overrides: Partial<OpenOracleSectionTestProps> = {}) => await renderTracked(<OpenOracleSection {...createOpenOracleSectionProps(overrides)} />),
		renderTracked,
	}
}
