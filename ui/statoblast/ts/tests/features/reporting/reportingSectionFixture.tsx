import { createMarketDetails as marketDetailsFixture } from '@zoltar/ui-core-shared/tests/testUtils/marketFixtures.js'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import type { MarketDetails } from '@zoltar/ui-core-shared/types/contracts.js'
import type { ActiveReportingDetails, EscalationDeposit, ReportingDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import type { ReportingSectionProps } from '@zoltar/ui-statoblast-shared/features/oracleTypes.js'
import { ReportingSection } from '@zoltar/ui-statoblast-shared/features/reporting/components/ReportingSection.js'
import type { ReportingFormState } from '@zoltar/ui-statoblast-shared/types/app.js'
import { useState } from 'preact/hooks'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import type { ComponentChild } from 'preact'
import { ATTO_REP, rep, side } from './reportingSides.js'

export function settlementButtonLabel() {
	return within(document.body).getByRole('button', { name: /^Claim .* REP$/ }).textContent ?? ''
}

export function reportingButtonLabel(outcome: string) {
	return within(document.body).getByRole('button', { name: new RegExp(`^Report ${outcome} ·`) }).textContent ?? ''
}

export function getClosestSection(heading: HTMLElement | null) {
	if (heading === null) throw new Error('Expected heading to exist')
	const section = heading.closest('section')
	if (!(section instanceof HTMLElement)) throw new Error('Expected heading to be inside a section')
	return section
}

export function getReportOutcomeSection() {
	return getClosestSection(within(document.body).getByRole('heading', { name: 'Report an outcome' }))
}

function createMarketDetails(overrides: Partial<MarketDetails> = {}): MarketDetails {
	return marketDetailsFixture({
		endTime: 100n,
		...overrides,
	})
}

export function createDeposit(overrides: Partial<EscalationDeposit> = {}): EscalationDeposit {
	return {
		amountAttoRep: rep(1n),
		cumulativeAmountAttoRep: rep(1n),
		depositIndex: 0n,
		depositor: zeroAddress,
		...overrides,
	}
}

export function createReportingDetails(overrides: Partial<ActiveReportingDetails> = {}): ActiveReportingDetails {
	return {
		bindingCapital: rep(10n),
		settlementRawCollateral: 1n,
		currentRequiredBond: rep(20n),
		currentTime: 150n,
		escalationEndTime: 300n,
		escalationGameAddress: zeroAddress,
		forkThresholdAttoRep: rep(40n),
		hasReachedNonDecision: false,
		marketDetails: createMarketDetails(),
		nonDecisionThresholdAttoRep: rep(20n),
		questionOutcome: 'none',
		questionLedgerAddress: zeroAddress,
		sides: [side('invalid', rep(1n)), side('yes', rep(5n), { userDeposits: [createDeposit()] }), side('no', rep(8n))],
		activationTime: 120n,
		startBondAttoRep: rep(3n),
		status: 'active',
		systemState: 'operational',
		requiredSupportAttoRep: rep(20n),
		universeId: 1n,
		settlementState: 'locked',
		parentWithdrawalEnabled: false,
		viewerWalletRepBalanceAttoRep: 10n * ATTO_REP,
		viewerWalletRepAllowanceAttoRep: 10n * ATTO_REP,
		...overrides,
	}
}

export function createDynamicReportingDetails(overrides: Partial<ActiveReportingDetails> = {}): ActiveReportingDetails {
	const sides = overrides.sides ?? [side('invalid', rep(1n)), side('yes', rep(8n), { userDeposits: [createDeposit()] }), side('no', rep(3n))]
	const startBondAttoRep = overrides.startBondAttoRep ?? rep(1n)
	const nonDecisionThresholdAttoRep = overrides.nonDecisionThresholdAttoRep ?? rep(20n)
	const forkThresholdAttoRep = overrides.forkThresholdAttoRep ?? nonDecisionThresholdAttoRep * 2n
	const activationTime = overrides.activationTime ?? 120n
	const currentTime = overrides.currentTime ?? 150n
	// Binding capital is the second-largest side balance; the fixture end time only needs to sit past the current time.
	const bindingCapital = [...sides.map(side => side.balance)].sort((left, right) => Number(left - right))[1] ?? 0n
	const escalationEndTime = activationTime + 1_000n

	const baseDetails: ActiveReportingDetails = {
		bindingCapital,
		settlementRawCollateral: 1n,
		currentRequiredBond: rep(2n),
		currentTime,
		escalationEndTime,
		escalationGameAddress: zeroAddress,
		forkThresholdAttoRep,
		hasReachedNonDecision: false,
		marketDetails: createMarketDetails(),
		nonDecisionThresholdAttoRep,
		questionOutcome: 'none',
		questionLedgerAddress: zeroAddress,
		sides,
		startBondAttoRep,
		activationTime,
		status: 'active',
		systemState: 'operational',
		requiredSupportAttoRep: 0n,
		universeId: 1n,
		settlementState: 'locked',
		parentWithdrawalEnabled: false,
		viewerWalletRepBalanceAttoRep: 10n * ATTO_REP,
		viewerWalletRepAllowanceAttoRep: 10n * ATTO_REP,
	}

	return {
		...baseDetails,
		...overrides,
		bindingCapital,
		currentTime,
		escalationEndTime,
		forkThresholdAttoRep,
		nonDecisionThresholdAttoRep,
		sides,
		startBondAttoRep,
		activationTime,
	}
}

export function createNotStartedReportingDetails(overrides: Partial<Extract<ReportingDetails, { status: 'not-started' }>> = {}): ReportingDetails {
	return {
		settlementRawCollateral: 1n * ATTO_REP,
		currentTime: 150n,
		forkThresholdAttoRep: rep(100n),
		marketDetails: createMarketDetails(),
		nonDecisionThresholdAttoRep: rep(50n),
		questionOutcome: 'none',
		questionLedgerAddress: zeroAddress,
		startBondAttoRep: rep(3n),
		status: 'not-started',
		systemState: 'operational',
		universeId: 1n,
		settlementState: 'locked',
		parentWithdrawalEnabled: false,
		viewerWalletRepBalanceAttoRep: 10n * ATTO_REP,
		viewerWalletRepAllowanceAttoRep: 10n * ATTO_REP,
		...overrides,
	}
}

export function createReportingForm(overrides: Partial<ReportingFormState> = {}): ReportingFormState {
	return {
		reportAmount: '1',
		questionLedgerAddress: zeroAddress,
		selectedOutcome: undefined,
		...overrides,
	}
}

export function createProps(overrides: Partial<ReportingSectionProps> = {}): ReportingSectionProps {
	return {
		accountState: createAccountState(),
		currentTimestamp: 150n,
		loadingReportingDetails: false,
		onApproveReportingRep: () => undefined,
		onLoadReporting: () => undefined,
		onReportOutcome: () => undefined,
		onReportingFormChange: () => undefined,
		onWithdrawEscalation: (_outcome, _depositIndexes) => undefined,
		reportingActiveAction: undefined,
		reportingDetails: createReportingDetails(),
		reportingError: undefined,
		reportingForm: createReportingForm(),
		...overrides,
	}
}

function ReportingSectionHarness({ initialProps }: { initialProps?: Partial<ReportingSectionProps> }) {
	const [reportingForm, setReportingForm] = useState<ReportingFormState>(createReportingForm(initialProps?.reportingForm))

	return (
		<ReportingSection
			{...createProps(initialProps)}
			reportingForm={reportingForm}
			onReportingFormChange={changes => {
				initialProps?.onReportingFormChange?.(changes)
				setReportingForm(currentForm => ({
					...currentForm,
					...changes,
				}))
			}}
		/>
	)
}

export function requireButton(element: HTMLElement) {
	if (!(element instanceof HTMLButtonElement)) throw new Error('Expected a reporting action button')
	return element
}

export function amountInput() {
	const input = within(document.body).getByRole('textbox', { name: /^Report amount/ })
	if (!(input instanceof HTMLInputElement)) throw new Error('Report amount input is unavailable')
	return input
}

/** Installs a DOM per test and returns renderers whose output is unmounted afterwards. */
export function installReportingSectionTests() {
	const { trackRendered } = installDomTestLifecycle()
	const renderTracked = async (node: ComponentChild) => trackRendered(await renderIntoDocument(node))
	return {
		/** Keeps the report form state, so edits made in the section take effect. */
		renderInteractiveSection: async (initialProps: Partial<ReportingSectionProps> = {}) => await renderTracked(<ReportingSectionHarness initialProps={initialProps} />),
		renderReportingSection: async (overrides: Partial<ReportingSectionProps> = {}) => await renderTracked(<ReportingSection {...createProps(overrides)} />),
		renderTracked,
	}
}
