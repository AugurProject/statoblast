/// <reference types="bun-types" />

import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { getAddress, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import { TransactionActionButton, TransactionActionButtonLockProvider } from '@zoltar/ui-core-shared/components/TransactionActionButton.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { getLocalEntityScope } from '@zoltar/ui-core-shared/hooks/useLocalEntities.js'
import { readFavoriteEntries, resetLocalEntityStoreForTesting, setEntityFavorite } from '@zoltar/ui-core-shared/lib/localEntityStore.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { fireEvent, within, waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import type { OpenOracleReportDetails, OpenOracleReportSummary, OpenOracleReportSummaryPage } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { renderSelectedReportActionSection } from '../../../features/open-oracle/components/OpenOracleReportContent.js'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'
import { getDefaultOpenOracleCreateFormState, getDefaultOpenOracleFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import type { OpenOracleDisputeSubmissionDetails } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/openOracle.js'
import { deriveOpenOracleDisputeSubmissionDetails } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/openOracleDispute.js'
import { openOracleReportDownloadStore } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/reportBrowse.js'
import type { OpenOracleSectionProps } from '@zoltar/ui-statoblast-shared/features/oracleTypes.js'
import type { AccountState } from '@zoltar/ui-zoltar-shared/types/app.js'
import type { OpenOracleFormState } from '@zoltar/ui-statoblast-shared/types/app.js'
import { getWethAddress } from '@zoltar/ui-zoltar-shared/protocol/uniswapQuoter.js'
import { describe, expect, mock, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { createAccountState as createEmptyAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { isObjectRecord } from '@zoltar/core-shared/validation/guards'
import { createOpenOracleReportDetails } from './openOracleReportFixture.js'
import { createOpenOracleSectionProps as createSectionProps, TOKEN_UNITS } from './openOracleSectionFixture.js'

type VNodeLike = {
	props: Record<string, unknown>
	type: unknown
}

const REPORTER = getAddress('0x3000000000000000000000000000000000000000')

function isVNodeLike(value: unknown): value is VNodeLike {
	return isObjectRecord(value) && 'type' in value && 'props' in value && isObjectRecord(value['props'])
}

function visitTree(node: unknown, visitor: (vnode: VNodeLike) => void) {
	if (Array.isArray(node)) {
		for (const child of node) {
			visitTree(child, visitor)
		}
		return
	}

	if (!isVNodeLike(node)) return

	visitor(node)
	visitTree(node.props['children'], visitor)
}

function getTextContent(node: unknown): string {
	if (typeof node === 'string' || typeof node === 'number') return String(node)
	if (Array.isArray(node)) return node.map(child => getTextContent(child)).join('')
	if (!isVNodeLike(node)) return ''
	if (node.type === UserMessage) return getTextContent(node.props['detail'])
	return getTextContent(node.props['children'])
}

function getButtonLikeLabel(vnode: VNodeLike) {
	if (vnode.type === 'button') return getTextContent(vnode.props['children']).trim()
	if (vnode.type !== TransactionActionButton) return undefined
	const idleLabel = vnode.props['idleLabel']
	return typeof idleLabel === 'string' ? idleLabel.trim() : undefined
}

function getButtonDisabled(vnode: VNodeLike) {
	if (vnode.type === 'button') return vnode.props['disabled'] === true
	if (vnode.type !== TransactionActionButton) return undefined
	const availability = vnode.props['availability']
	if (!isObjectRecord(availability)) return undefined
	return availability['disabled'] === true
}

function getButtonDisabledReason(vnode: VNodeLike) {
	if (vnode.type === 'button') {
		const title = vnode.props['title']
		return typeof title === 'string' ? title : undefined
	}
	if (vnode.type !== TransactionActionButton) return undefined
	const availability = vnode.props['availability']
	if (!isObjectRecord(availability)) return undefined
	const reason = availability['reason']
	return typeof reason === 'string' ? reason : undefined
}

function findButton(node: unknown, label: string) {
	let matchingButton: VNodeLike | undefined
	visitTree(node, vnode => {
		if (matchingButton !== undefined) return
		if (getButtonLikeLabel(vnode) === label) matchingButton = vnode
	})
	return matchingButton
}

function requireButton(node: unknown, label: string) {
	const button = findButton(node, label)
	if (button === undefined) throw new Error(`Expected the ${label} button to render`)
	return button
}

function getSectionTitles(node: unknown) {
	const titles: string[] = []
	visitTree(node, vnode => {
		if (vnode.type !== SectionBlock) return
		const title = vnode.props['title']
		if (typeof title === 'string') titles.push(title)
	})
	return titles
}

function createAccountState(overrides: Partial<AccountState> = {}): AccountState {
	return createEmptyAccountState({ ethBalanceAttoEth: 10n * 10n ** 18n, wethBalanceAttoEth: 5n * 10n ** 18n, ...overrides })
}

function createOpenOracleForm(overrides: Partial<OpenOracleFormState> = {}): OpenOracleFormState {
	return {
		...getDefaultOpenOracleFormState(),
		reportId: '7',
		stateHash: '0x1234000000000000000000000000000000000000000000000000000000000000',
		...overrides,
	}
}

function createOpenOracleTokenAccessState(overrides: Partial<OpenOracleSectionProps['openOracleTokenAccessState']> = {}): OpenOracleSectionProps['openOracleTokenAccessState'] {
	return {
		token1Approval: {
			error: undefined,
			loading: false,
			value: 0n,
		},
		token1Balance: 100n * 10n ** 18n,
		token1BalanceError: undefined,
		token1Decimals: 18,
		token2Approval: {
			error: undefined,
			loading: false,
			value: 0n,
		},
		token2Balance: 100n * 10n ** 18n,
		token2BalanceError: undefined,
		token2Decimals: 18,
		tokenAccessLoadingInitial: false,
		tokenAccessRefreshing: false,
		...overrides,
	}
}

function createOpenOracleSectionProps(overrides: Partial<OpenOracleSectionProps> = {}) {
	return createSectionProps({ accountState: createAccountState(), activeView: 'browse', openOracleForm: createOpenOracleForm(), openOracleTokenAccessState: createOpenOracleTokenAccessState(), ...overrides })
}

async function flushAsyncWork() {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0))
	})
}

function createReportSummary(reportId: bigint, overrides: Partial<OpenOracleReportSummary> = {}): OpenOracleReportSummary {
	return {
		currentAmount1: 10n ** 18n,
		currentAmount2: 2n * 10n ** 18n,
		currentReporter: REPORTER,
		disputeOccurred: false,
		exactToken1Report: 10n ** 18n,
		isDistributed: false,
		price: 2n * 10n ** 30n,
		reportId,
		reportTimestamp: 123n,
		settlementTimestamp: 0n,
		timeType: true,
		token1: getAddress('0x2000000000000000000000000000000000000000'),
		token1Decimals: 18,
		token1Symbol: 'REPv2',
		token2: getAddress('0x4000000000000000000000000000000000000000'),
		token2Decimals: 18,
		token2Symbol: 'WETH',
		...overrides,
	}
}

function createReportPage(pageIndex: number, reportCount: bigint, reports: OpenOracleReportSummary[]): OpenOracleReportSummaryPage {
	return { nextReportId: reportCount + 1n, pageIndex, pageSize: 10, reportCount, reports }
}

function seedFavoriteReports(reports: readonly OpenOracleReportSummary[]) {
	const scope = getLocalEntityScope('openoracle', 'oracleReport')
	openOracleReportDownloadStore.record(
		scope,
		reports.map(report => ({ data: report, id: report.reportId.toString() })),
	)
	for (const report of reports) setEntityFavorite(scope, report.reportId.toString(), true)
}

const { trackRendered } = installDomTestLifecycle({ beforeTest: resetLocalEntityStoreForTesting, afterTest: resetLocalEntityStoreForTesting })

/** Renders the section; `seed` fills the browser store first. */
async function renderSection(overrides: Partial<OpenOracleSectionProps> = {}, seed?: () => void) {
	seed?.()
	return trackRendered(await renderIntoDocument(<OpenOracleSection {...createOpenOracleSectionProps(overrides)} />))
}

function getRenderedReportTitles() {
	return [...document.querySelectorAll('.comparison-record h3')].map(heading => heading.textContent)
}

async function clickButton(name: string) {
	await act(() => {
		fireEvent.click(within(document.body).getByRole('button', { name }))
	})
	await flushAsyncWork()
}

async function typeSearch(value: string) {
	const input = within(document.body).getByLabelText('Search reports')
	if (!(input instanceof window.HTMLInputElement)) throw new Error('Expected report search input')
	input.value = value
	await act(() => {
		input.dispatchEvent(new window.Event('input', { bubbles: true }))
	})
}

async function selectStatus(value: string) {
	const select = within(document.body).getByLabelText('Status')
	if (!(select instanceof window.HTMLSelectElement)) throw new Error('Expected status select')
	select.value = value
	await act(() => {
		select.dispatchEvent(new window.Event('change', { bubbles: true }))
	})
}

function createOpenOracleDisputeSubmission({
	openOracleForm = createOpenOracleForm(),
	openOracleTokenAccessState = createOpenOracleTokenAccessState(),
	openOracleReportDetails = createOpenOracleReportDetails({
		currentReporter: REPORTER,
		currentTime: 200n,
		disputeDelay: 10n,
		reportTimestamp: 100n,
	}),
	walletEthBalanceAttoEth,
	wethAddress,
}: {
	openOracleForm?: OpenOracleFormState
	openOracleTokenAccessState?: OpenOracleSectionProps['openOracleTokenAccessState']
	openOracleReportDetails?: OpenOracleReportDetails
	walletEthBalanceAttoEth?: bigint | undefined
	wethAddress?: Address | undefined
} = {}): OpenOracleDisputeSubmissionDetails {
	return deriveOpenOracleDisputeSubmissionDetails({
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
		walletEthBalanceAttoEth,
		wethAddress,
	})
}

type ReportActionSectionOptions = {
	accountState?: AccountState
	isOnActiveAppChain?: boolean
	openOracleActiveAction?: OpenOracleSectionProps['openOracleActiveAction']
	openOracleForm?: OpenOracleFormState
	openOracleReportDetails?: OpenOracleReportDetails
}

function renderReportActionSection(
	{ accountState = createAccountState(), isOnActiveAppChain = true, openOracleActiveAction, openOracleForm = createOpenOracleForm(), openOracleReportDetails }: Required<Pick<ReportActionSectionOptions, 'openOracleReportDetails'>> & ReportActionSectionOptions,
	openOracleTokenAccessState: OpenOracleSectionProps['openOracleTokenAccessState'],
	disputeSubmission: OpenOracleDisputeSubmissionDetails | undefined,
) {
	return renderSelectedReportActionSection({
		disputeSubmission,
		isConnected: accountState.address !== undefined,
		isOnActiveAppChain,
		onApproveToken1: () => undefined,
		onApproveToken2: () => undefined,
		onDisputeReport: () => undefined,
		onOpenOracleFormChange: () => undefined,
		onWrapDisputeWeth: () => undefined,
		openOracleActiveAction,
		openOracleForm,
		openOracleTokenAccessState,
		openOracleReportDetails,
		token1Symbol: openOracleReportDetails.token1Symbol,
		token2Symbol: openOracleReportDetails.token2Symbol,
	})
}

function renderDisputeActionSection({
	openOracleForm = createOpenOracleForm(),
	openOracleTokenAccessState = createOpenOracleTokenAccessState(),
	openOracleReportDetails = createOpenOracleReportDetails({
		currentReporter: REPORTER,
		reportTimestamp: 100n,
	}),
	walletEthBalanceAttoEth,
	wethAddress,
	...options
}: ReportActionSectionOptions & { openOracleTokenAccessState?: OpenOracleSectionProps['openOracleTokenAccessState']; walletEthBalanceAttoEth?: bigint | undefined; wethAddress?: Address | undefined } = {}) {
	const disputeSubmission = createOpenOracleDisputeSubmission({ openOracleForm, openOracleTokenAccessState, openOracleReportDetails, walletEthBalanceAttoEth, wethAddress })
	return renderReportActionSection({ ...options, openOracleForm, openOracleReportDetails }, openOracleTokenAccessState, disputeSubmission)
}

/** A report in its dispute window with 10 REPv2 / 5 WETH reported and no fees. */
function createDisputableReportDetails(overrides: Partial<OpenOracleReportDetails> = {}) {
	return createOpenOracleReportDetails({
		currentAmount1: 10n * TOKEN_UNITS,
		currentAmount2: 5n * TOKEN_UNITS,
		currentReporter: REPORTER,
		currentTime: 200n,
		disputeDelay: 10n,
		escalationHalt: 20n * TOKEN_UNITS,
		feePercentage: 0n,
		multiplier: 20_000n,
		protocolFee: 0n,
		reportTimestamp: 100n,
		settlementTime: 200n,
		...overrides,
	})
}

function createApprovedTokenAccessState(approvedAmount: bigint, overrides: Partial<OpenOracleSectionProps['openOracleTokenAccessState']> = {}) {
	const approval = { error: undefined, loading: false, value: approvedAmount }
	return createOpenOracleTokenAccessState({ token1Approval: approval, token2Approval: approval, ...overrides })
}

void describe('OpenOracleSection', () => {
	test('allows token approval when the wallet can pay gas but is short of the settler reward', async () => {
		const approve = mock(() => undefined)
		const props = createOpenOracleSectionProps({
			activeView: 'create',
			accountState: createAccountState({ ethBalanceAttoEth: 10n ** 15n }),
			openOracleCreateForm: { ...getDefaultOpenOracleCreateFormState(), token1Address: '0x2000000000000000000000000000000000000000', token2Address: '0x3000000000000000000000000000000000000000', exactToken1Report: '1', initialToken2Amount: '1', settlerRewardEthAmount: '0.1' },
		})
		trackRendered(await renderIntoDocument(<OpenOracleSection {...props} loadCreateTokenMetadata={async (_address, kind) => ({ status: 'success', decimals: 18, symbol: kind === 'Base' ? 'REP' : 'WETH' })} loadCreateFunding={async () => ({ balance: 10n ** 20n, allowance: 0n })} onApproveCreateToken={approve} />))
		await waitFor(() => {
			const approvalButtons = within(document.body).getAllByRole('button', { name: /^Approve / })
			expect(approvalButtons).toHaveLength(2)
			expect(approvalButtons.every(button => button.getAttribute('aria-disabled') !== 'true' && !button.hasAttribute('disabled'))).toBe(true)
		})
		expectTransactionButtonDisabled(document.body, 'Create standalone OpenOracle report')
	})

	test.each([
		{ pendingReportId: '7', locked: true },
		{ pendingReportId: '8', locked: false },
	])('uses the canonical scope for a leading-zero ID with pending report $pendingReportId', async ({ pendingReportId, locked }) => {
		const onSettleReport = mock(() => undefined)
		const rendered = trackRendered(
			await renderIntoDocument(
				<TransactionActionButtonLockProvider lock={{ lockedScopes: [[`open-oracle-report:${pendingReportId}`]], promptOpen: false }}>
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							activeView: 'selected-report',
							onSettleReport,
							openOracleForm: createOpenOracleForm({ reportId: '07' }),
							openOracleReportLookupState: 'ready',
							openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 161n, reportTimestamp: 100n, settlementTime: 60n }),
						})}
					/>
				</TransactionActionButtonLockProvider>,
			),
		)
		if (locked) {
			expectTransactionButtonDisabled(rendered.container, 'Settle report')
		} else {
			expectTransactionButtonEnabled(rendered.container, 'Settle report')
		}
		fireEvent.click(within(rendered.container).getByRole('button', { name: 'Settle report' }))
		expect(onSettleReport).toHaveBeenCalledTimes(locked ? 0 : 1)
	})

	test('announces a create failure exactly once', async () => {
		const rendered = await renderSection({ activeView: 'create', openOracleError: 'Create request failed' })
		expect([...rendered.container.querySelectorAll('[role="alert"]')].filter(node => node.textContent?.includes('Create request failed'))).toHaveLength(1)
	})

	void test('renders block-based report clocks as blocks instead of timestamps', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentBlockNumber: 300n,
				currentReporter: REPORTER,
				reportTimestamp: 123n,
				settlementTimestamp: 234n,
				timeType: false,
			}),
			openOracleReportLookupState: 'ready',
		})

		const documentQueries = within(document.body)
		expect(documentQueries.getByText('Report block')).not.toBeNull()
		expect(documentQueries.getByText('Settlement block')).not.toBeNull()
		expect(documentQueries.getByText('Block 123')).not.toBeNull()
		expect(documentQueries.getByText('Block 234')).not.toBeNull()
	})

	void test('names the canonical WETH as ETH in report price directions but keeps the token symbol for token actions', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				price: 3n * 10n ** 30n,
				reportTimestamp: 100n,
				token1: getWethAddress(),
				token1Symbol: 'WETH',
				token2: getAddress('0x2000000000000000000000000000000000000000'),
				token2Symbol: 'REP',
			}),
			openOracleReportLookupState: 'ready',
		})

		const text = document.body.textContent ?? ''
		expect(text).toContain('REP per ETH')
		expect(text).not.toContain('per WETH')
		expect(text).toContain('WETH / REP')
	})

	void test('keeps the symbol of a non-canonical token named WETH in report price directions', async () => {
		await renderSection({}, () => seedFavoriteReports([createReportSummary(1n, { token1: getAddress('0x5000000000000000000000000000000000000000'), token1Symbol: 'WETH', token2Symbol: 'REP' })]))
		expect(document.body.textContent).toContain('REP per WETH')
	})

	void test('renders block-based favorite summary clocks as blocks', async () => {
		await renderSection({}, () => seedFavoriteReports([createReportSummary(1n, { settlementTimestamp: 234n, timeType: false })]))
		const documentQueries = within(document.body)
		const searchInput = documentQueries.getByLabelText('Search reports')
		if (!(searchInput instanceof window.HTMLInputElement)) throw new Error('Expected report search input')
		expect(searchInput.placeholder).toBe('Report ID, token, or address')
		expect(documentQueries.getByText('Report block')).not.toBeNull()
		expect(documentQueries.getByText('Settlement block')).not.toBeNull()
		expect(documentQueries.getByText('Block 123')).not.toBeNull()
		expect(documentQueries.getByText('Block 234')).not.toBeNull()
	})

	void test('opens on favorite reports from the browser cache without reading OpenOracle', async () => {
		let browseLoadAttempts = 0
		await renderSection(
			{
				loadBrowseReports: async pageIndex => {
					browseLoadAttempts += 1
					return createReportPage(pageIndex, 0n, [])
				},
			},
			() => {
				const scope = getLocalEntityScope('openoracle', 'oracleReport')
				openOracleReportDownloadStore.record(
					scope,
					[createReportSummary(4n), createReportSummary(3n)].map(report => ({ data: report, id: report.reportId.toString() })),
				)
				setEntityFavorite(scope, '3', true)
			},
		)
		expect(browseLoadAttempts).toBe(0)
		expect(getRenderedReportTitles()).toEqual(['REPv2 / WETH · report #3'])
		expect(within(document.body).getByRole('button', { name: 'Favorite: REPv2 / WETH · report #3' }).getAttribute('aria-pressed')).toBe('true')
		expect(within(document.body).getByText('Favorites (1)')).not.toBeNull()
		expect(document.body.textContent).not.toMatch(/Downloaded|Discover/)
		expect(within(document.body).queryByRole('button', { name: 'Show downloaded reports' })).toBeNull()
		expect(browseLoadAttempts).toBe(0)
	})

	void test('searches and filters every favorite report without scanning', async () => {
		const reports = Array.from({ length: 12 }, (_, index) => {
			const reportId = BigInt(12 - index)
			if (reportId === 5n) return createReportSummary(reportId, { token1Symbol: 'DAI' })
			if (reportId === 2n) return createReportSummary(reportId, { isDistributed: true })
			return createReportSummary(reportId)
		})
		await renderSection({}, () => seedFavoriteReports(reports))
		const documentQueries = within(document.body)
		expect(getRenderedReportTitles()).toHaveLength(12)
		await typeSearch('dai')
		expect(getRenderedReportTitles()).toEqual(['DAI / WETH · report #5'])
		expect(documentQueries.getByText('1 of 12 reports shown.')).not.toBeNull()
		await typeSearch('no such token')
		expect(documentQueries.queryByText(/reports shown/)).toBeNull()
		expect(documentQueries.getByText('No favorite reports match the current search and status filters.')).not.toBeNull()
		await typeSearch('')
		await selectStatus('settled')
		expect(getRenderedReportTitles()).toEqual(['REPv2 / WETH · report #2'])
		expect(readFavoriteEntries(getLocalEntityScope('openoracle', 'oracleReport'))).toHaveLength(12)
	})

	void test('opens a cached report ID from empty favorites without a downloaded shortcut', async () => {
		const onLoadOracleReport = mock(async (_reportId?: string) => undefined)
		await renderSection({ onLoadOracleReport }, () => {
			openOracleReportDownloadStore.record(getLocalEntityScope('openoracle', 'oracleReport'), [{ data: createReportSummary(4n), id: '4' }])
		})
		expect(within(document.body).getByText('No favorite reports yet')).not.toBeNull()
		expect(document.body.textContent).not.toMatch(/Downloaded|Discover/)
		await typeSearch('#4')
		await clickButton('Open report #4')
		expect(onLoadOracleReport).toHaveBeenCalledWith('4')
	})

	void test('removes an unstarred report from favorites while keeping its cached summary', async () => {
		await renderSection({}, () => seedFavoriteReports([createReportSummary(3n)]))
		await clickButton('Favorite: REPv2 / WETH · report #3')
		expect(getRenderedReportTitles()).toEqual([])
		expect(within(document.body).getByText('Favorites (0)')).not.toBeNull()
		const scope = getLocalEntityScope('openoracle', 'oracleReport')
		expect(readFavoriteEntries(scope)).toEqual([])
		expect(openOracleReportDownloadStore.read(scope).map(entry => entry.id)).toEqual(['3'])
	})

	void test('offers to open a report ID that is not downloaded', async () => {
		const onOpenOracleFormChange = mock((_update: Partial<OpenOracleFormState>) => undefined)
		const onActiveViewChange = mock((_view: string) => undefined)
		const onLoadOracleReport = mock((_reportId: string | undefined) => undefined)
		await renderSection({ onActiveViewChange, onLoadOracleReport, onOpenOracleFormChange })
		await typeSearch('#42')
		await clickButton('Open report #42')
		expect(onOpenOracleFormChange).toHaveBeenCalledWith({ reportId: '42' })
		expect(onLoadOracleReport).toHaveBeenCalledWith('42')
		expect(onActiveViewChange).not.toHaveBeenCalled()
	})

	void test('keeps favorites available before the environment is ready without scanning', async () => {
		const loadBrowseReports = mock(async () => createReportPage(0, 0n, []))
		await renderSection({ environmentReady: false, loadBrowseReports }, () => seedFavoriteReports([createReportSummary(3n)]))
		expect(getRenderedReportTitles()).toEqual(['REPv2 / WETH · report #3'])
		expect(document.body.textContent).not.toMatch(/Downloaded|Discover/)
		expect(loadBrowseReports).not.toHaveBeenCalled()
	})

	void test('keeps the confirmed report accessible and alerts after two missing downloads', async () => {
		await withFakeClock(async ({ advance }) => {
			const loadBrowseReports = mock(async () => createReportPage(0, 8n, [createReportSummary(8n)]))
			const browse = await renderSection({ activeView: 'create', loadBrowseReports, openOracleResult: { action: 'createReportInstance', reportId: 9n, hash: '0x1234000000000000000000000000000000000000000000000000000000000000' } })
			const alerts: unknown[] = []
			window.addEventListener('zoltar:flow-alert', event => {
				if (event instanceof CustomEvent) alerts.push(event.detail)
			})
			await advance(0)
			expect(browse.container.textContent).toContain('missing from your downloaded reports')
			expect(browse.container.textContent).toContain('Open report #9')
			expect(alerts).toEqual([])
			await advance(5000)
			expect(loadBrowseReports).toHaveBeenCalledTimes(2)
			expect(alerts).toEqual(['created_oracle_report_missing'])
		})
	})

	void test('a stalled report download alerts at one minute without losing the receipt', async () => {
		await withFakeClock(async ({ advance }) => {
			const browse = await renderSection({ activeView: 'create', loadBrowseReports: async () => await new Promise<never>(() => {}), openOracleResult: { action: 'createReportInstance', reportId: 9n, hash: '0x1234000000000000000000000000000000000000000000000000000000000000' } })
			const alert = mock(() => undefined)
			window.addEventListener('zoltar:flow-alert', alert)
			await advance(59999)
			expect(alert).not.toHaveBeenCalled()
			await advance(1)
			expect(alert).toHaveBeenCalledTimes(1)
			expect(browse.container.textContent).toContain('missing from your downloaded reports')
			expect(browse.container.textContent).toContain('Open report #9')
		})
	})

	void test('a rejected page clears its warning if the retry downloads the confirmed ID', async () => {
		await withFakeClock(async ({ advance }) => {
			let calls = 0
			const browse = await renderSection({
				activeView: 'create',
				loadBrowseReports: async () => {
					if (++calls === 1) throw new Error('Offline')
					return createReportPage(0, 9n, [createReportSummary(9n)])
				},
				openOracleResult: { action: 'createReportInstance', reportId: 9n, hash: '0x1234000000000000000000000000000000000000000000000000000000000000' },
			})
			const alert = mock(() => undefined)
			window.addEventListener('zoltar:flow-alert', alert)
			await advance(0)
			expect(browse.container.textContent).toContain('missing from your downloaded reports')
			await advance(5000)
			await advance(60000)
			expect(browse.container.textContent).not.toContain('missing from your downloaded reports')
			expect(alert).not.toHaveBeenCalled()
		})
	})

	void test('adds a newly created report to the downloaded reports without favoriting it', async () => {
		await renderSection({
			activeView: 'create',
			loadBrowseReports: async pageIndex => createReportPage(pageIndex, 9n, [createReportSummary(9n)]),
			openOracleResult: { action: 'createReportInstance', hash: '0x1234000000000000000000000000000000000000000000000000000000000000' },
		})
		await flushAsyncWork()
		const scope = getLocalEntityScope('openoracle', 'oracleReport')
		expect(openOracleReportDownloadStore.read(scope).map(entry => entry.id)).toEqual(['9'])
		expect(readFavoriteEntries(scope)).toEqual([])
	})

	void test('favorites an opened report once and keeps an un-star after the report refreshes', async () => {
		const openedReport = createOpenOracleReportDetails({ currentReporter: REPORTER, reportTimestamp: 100n })
		const selectedProps = { activeView: 'selected-report' as const, openOracleReportDetails: openedReport, openOracleReportLookupState: 'ready' as const }
		const browse = await renderSection(selectedProps)
		const scope = getLocalEntityScope('openoracle', 'oracleReport')
		const star = within(document.body).getByRole('button', { name: 'Favorite: Report #7' })
		expect(star.getAttribute('aria-pressed')).toBe('true')
		expect(readFavoriteEntries(scope).map(entry => entry.id)).toEqual(['7'])
		await act(() => {
			fireEvent.click(star)
		})
		expect(readFavoriteEntries(scope)).toEqual([])
		// A refresh keeps the loaded details while the lookup is loading, then replaces them.
		await act(() => {
			render(<OpenOracleSection {...createOpenOracleSectionProps({ ...selectedProps, openOracleReportLookupState: 'loading' })} />, browse.container)
		})
		await act(() => {
			render(<OpenOracleSection {...createOpenOracleSectionProps({ ...selectedProps, openOracleReportDetails: { ...openedReport, currentAmount1: 5n } })} />, browse.container)
		})
		expect(readFavoriteEntries(scope)).toEqual([])
		expect(openOracleReportDownloadStore.read(scope).map(entry => entry.data.currentAmount1)).toEqual([5n])
		await act(() => {
			render(<OpenOracleSection {...createOpenOracleSectionProps()} />, browse.container)
		})
		expect(within(document.body).getByText('No favorite reports yet')).not.toBeNull()
		expect(within(document.body).queryByRole('button', { name: 'Show downloaded reports' })).toBeNull()
		expect(getRenderedReportTitles()).toEqual([])
	})

	void test('disables dispute before dispute delay and disables settle before settlement time', () => {
		const section = renderDisputeActionSection({
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				currentTime: 109n,
				disputeDelay: 10n,
				reportTimestamp: 100n,
				settlementTime: 60n,
			}),
		})

		const disputeButton = requireButton(section, 'Dispute & swap')

		expect(getButtonDisabled(disputeButton)).toBe(true)
		expect(findButton(section, 'Settle report #7')).toBeUndefined()
		expect(getButtonDisabledReason(disputeButton)).toBe('This report is not ready to dispute.')
		expect(getTextContent(section).includes('Blocked:')).toBe(false)
		expect(getSectionTitles(section)).toContain('Current report state')
		expect(getSectionTitles(section)).not.toContain('Dispute Report')
	})

	void test('renders dispute approval controls and blocks submit until required approvals are present', () => {
		const section = renderDisputeActionSection({
			openOracleForm: createOpenOracleForm({ disputeNewAmount1: '20', disputeNewAmount2: '7' }),
			openOracleTokenAccessState: createApprovedTokenAccessState(0n),
			openOracleReportDetails: createDisputableReportDetails(),
		})

		expect(getSectionTitles(section)).toContain('REPv2 approval')
		expect(getSectionTitles(section)).toContain('WETH approval')
		expect(getTextContent(section)).toContain('REPv2 approval required')
		expect(getButtonDisabled(requireButton(section, 'Dispute & swap'))).toBe(true)
	})

	void test('derives the swapped token from the proposed price instead of asking for it', () => {
		const disputeSubmission = createOpenOracleDisputeSubmission({
			openOracleForm: createOpenOracleForm({ disputeNewAmount2: '3' }),
			openOracleReportDetails: createDisputableReportDetails(),
			openOracleTokenAccessState: createApprovedTokenAccessState(100n * TOKEN_UNITS),
		})
		// A lower price swaps out the base token: the disputer posts 20 REPv2 plus the 10 REPv2 it buys out and gets 2 WETH back.
		expect(disputeSubmission.swapTokenKey).toBe('token1')
		expect(disputeSubmission.newAmount1).toBe(20n * TOKEN_UNITS)
		expect(disputeSubmission.token1ContributionAmount).toBe(30n * TOKEN_UNITS)
		expect(disputeSubmission.token2ContributionAmount).toBe(0n)
		expect(disputeSubmission.token2CreditAmount).toBe(2n * TOKEN_UNITS)
		expect(disputeSubmission.proposedPrice).toBe(15n * 10n ** 28n)
		expect(disputeSubmission.canSubmit).toBe(true)

		const higherPrice = createOpenOracleDisputeSubmission({
			openOracleForm: createOpenOracleForm({ disputeNewAmount2: '30' }),
			openOracleReportDetails: createDisputableReportDetails(),
			openOracleTokenAccessState: createApprovedTokenAccessState(100n * TOKEN_UNITS),
		})
		expect(higherPrice.swapTokenKey).toBe('token2')
		expect(higherPrice.token1ContributionAmount).toBe(10n * TOKEN_UNITS)
		expect(higherPrice.token2ContributionAmount).toBe(35n * TOKEN_UNITS)
	})

	void test('shows a wrap step before the approvals, sized to the WETH the dispute lacks', () => {
		const report = createDisputableReportDetails()
		const options = {
			openOracleForm: createOpenOracleForm({ disputeNewAmount2: '30' }),
			openOracleReportDetails: report,
			openOracleTokenAccessState: createApprovedTokenAccessState(0n, { token2Balance: 5n * TOKEN_UNITS }),
			walletEthBalanceAttoEth: 100n * TOKEN_UNITS,
			wethAddress: report.token2,
		}
		// The dispute pays 35 WETH and the wallet holds 5, so 30 ETH is wrapped first.
		const section = renderDisputeActionSection(options)
		const titles = getSectionTitles(section)
		expect(titles.indexOf('Wrap ETH')).toBeGreaterThan(-1)
		expect(titles.indexOf('Wrap ETH')).toBeLessThan(titles.indexOf('REPv2 approval'))
		const wrapButton = requireButton(section, 'Wrap 30.00 ETH')
		expect(getButtonDisabled(wrapButton)).toBe(false)
		expect(getButtonDisabledReason(requireButton(section, 'Dispute & swap'))).toBe('Wrap 30.00 ETH to WETH first.')

		const covered = renderDisputeActionSection({ ...options, openOracleTokenAccessState: createApprovedTokenAccessState(0n) })
		const coveredWrapButton = requireButton(covered, 'Wrap ETH')
		expect(getButtonDisabled(coveredWrapButton)).toBe(true)
		expect(getButtonDisabledReason(coveredWrapButton)).toBe('Not needed. Your WETH covers this dispute.')

		const ethShort = renderDisputeActionSection({ ...options, walletEthBalanceAttoEth: 10n * TOKEN_UNITS })
		expect(getButtonDisabledReason(requireButton(ethShort, 'Wrap 30.00 ETH'))).toBe('Insufficient ETH to wrap. Need 30 ETH, wallet has 10 ETH.')
		expect(getButtonDisabledReason(requireButton(ethShort, 'Dispute & swap'))).toContain('Insufficient WETH balance')

		const invalidAmounts = renderDisputeActionSection({ ...options, openOracleForm: createOpenOracleForm({ disputeNewAmount2: '' }) })
		expect(getButtonDisabledReason(requireButton(invalidAmounts, 'Wrap ETH'))).toBe('Enter valid dispute amounts before wrapping ETH.')

		const noWeth = renderDisputeActionSection({ ...options, wethAddress: undefined })
		expect(getSectionTitles(noWeth)).not.toContain('Wrap ETH')
	})

	void test('keeps dispute approval steps in place while the amounts are invalid', () => {
		const section = renderDisputeActionSection({
			openOracleForm: createOpenOracleForm({ disputeNewAmount2: '' }),
			openOracleReportDetails: createDisputableReportDetails(),
		})

		expect(getSectionTitles(section)).toContain('Dispute summary')
		expect(getSectionTitles(section)).toContain('REPv2 approval')
		expect(getSectionTitles(section)).toContain('WETH approval')
		expect(getTextContent(section)).toContain('Enter the new amounts to preview what you pay and receive.')
		expect(getButtonDisabled(requireButton(section, 'Dispute & swap'))).toBe(true)
	})

	void test('accepts human-readable token decimals for dispute amounts', () => {
		const disputeSubmission = createOpenOracleDisputeSubmission({
			openOracleForm: createOpenOracleForm({ disputeNewAmount1: '2', disputeNewAmount2: '7.5' }),
			openOracleReportDetails: createDisputableReportDetails({ currentAmount1: TOKEN_UNITS, escalationHalt: 2n * TOKEN_UNITS }),
			openOracleTokenAccessState: createApprovedTokenAccessState(100n * TOKEN_UNITS),
		})

		expect(disputeSubmission.expectedNewAmount1).toBe(2n * TOKEN_UNITS)
		expect(disputeSubmission.canSubmit).toBe(true)
		expect(disputeSubmission.blockMessage).toBeUndefined()
	})

	void test('renders dispute balance blockers when the wallet lacks the required swap contribution', () => {
		const section = renderDisputeActionSection({
			openOracleForm: createOpenOracleForm({ disputeNewAmount1: '20', disputeNewAmount2: '7' }),
			openOracleTokenAccessState: createApprovedTokenAccessState(100n * TOKEN_UNITS, { token2Balance: TOKEN_UNITS }),
			openOracleReportDetails: createDisputableReportDetails(),
		})

		expect(getTextContent(section)).toContain('Insufficient WETH balance for this dispute. Need 2, wallet has 1.')
		expect(getButtonDisabledReason(requireButton(section, 'Dispute & swap'))).toBe('Insufficient WETH balance for this dispute. Need 2, wallet has 1.')
	})

	void test('keeps create and selected-report actions disabled off Sepolia with recovery guidance', () => {
		const disputeSection = renderDisputeActionSection({ isOnActiveAppChain: false })
		const disputeButton = requireButton(disputeSection, 'Dispute & swap')
		expect(getButtonDisabled(disputeButton)).toBe(true)
		expect(getButtonDisabledReason(disputeButton)).toBe('Switch to Sepolia.')
		expect(disputeButton.props['showDisabledReason']).toBe(false)
		expect(disputeButton.props['disabledReasonElementId']).toContain('open-oracle-dispute-approval-guard-')
	})

	void test('keeps downstream selected-report blocker copy hidden off Sepolia', () => {
		const invalidDisputeSection = renderDisputeActionSection({
			isOnActiveAppChain: false,
			openOracleForm: createOpenOracleForm({ reportId: '' }),
		})
		const disputeButton = requireButton(invalidDisputeSection, 'Dispute & swap')
		expect(getButtonDisabled(disputeButton)).toBe(true)
		expect(getButtonDisabledReason(disputeButton)).toBe('Switch to Sepolia.')
		expect(getTextContent(invalidDisputeSection)).not.toContain('Load a report first.')
	})

	void test('keeps disconnected-wallet reasons for selected-report actions', () => {
		const disconnectedAccount = createAccountState({ address: undefined })

		const disputeSection = renderDisputeActionSection({ accountState: disconnectedAccount })
		const disputeButton = requireButton(disputeSection, 'Dispute & swap')
		expect(getButtonDisabled(disputeButton)).toBe(true)
		expect(getButtonDisabledReason(disputeButton)).toBe('Connect a wallet before disputing the report.')
	})
})

test('native report credit has one ETH row and withdrawal action (#1696)', async () => {
	const rendered = await renderSection({
		activeView: 'selected-report',
		openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, reportTimestamp: 100n, settlementTimestamp: 160n, token1: zeroAddress, token1Symbol: 'ETH', token1Decimals: 18, isDistributed: true }),
		openOracleWithdrawableBalances: { ethAttoEth: TOKEN_UNITS, token1: TOKEN_UNITS, token2: 0n },
	})
	expect(within(rendered.container).getAllByRole('button', { name: 'Withdraw ETH' })).toHaveLength(1)
})
