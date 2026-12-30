/// <reference types="bun-types" />
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { withFakeClock } from '@zoltar/ui-core-shared/tests/testUtils/fakeClock.js'
import { createWalletActions, expectWalletFixDescribesAction } from '@zoltar/ui-core-shared/tests/testUtils/walletActions.js'
import { WalletActionsProvider } from '@zoltar/ui-core-shared/components/WalletActionFix.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import type { OpenOracleReportDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { ChainBlockNumberContext, ChainTimestampContext } from '@zoltar/ui-core-shared/wallet/chainTimestamp.js'
import { OpenOracleSection } from '../../../features/open-oracle/components/OpenOracleSection.js'
import { getDefaultOpenOracleFormState } from '@zoltar/ui-statoblast-shared/features/open-oracle/lib/formDefaults.js'
import { describe, expect, mock, test } from 'bun:test'
import { h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { createOpenOracleReportDetails } from './openOracleReportFixture.js'
import { createOpenOracleSectionProps, installOpenOracleSectionTests, REPORTER, TOKEN_UNITS } from './openOracleSectionFixture.js'

describe('OpenOracleSection settlement', () => {
	const { renderSection, renderTracked } = installOpenOracleSectionTests()

	test.each([
		{ name: 'an ordinary report', details: { settlerRewardAttoEth: TOKEN_UNITS }, expected: '1.00 ETH' },
		{ name: 'a shared feed report', details: { trustedSettlementCallback: true, settlerRewardAttoEth: 0n, feedSettlement: { bountyAttoEth: TOKEN_UNITS, paymentAttoEth: 25n * 10n ** 16n } }, expected: '0.25 ETH now, up to 1.00 ETH' },
		{ name: 'a shared feed report above its base-fee ceiling', details: { trustedSettlementCallback: true, settlerRewardAttoEth: 0n, feedSettlement: { bountyAttoEth: TOKEN_UNITS, paymentAttoEth: undefined } }, expected: 'Up to 1.00 ETH' },
		{ name: 'a shared feed report without a readable bounty', details: { trustedSettlementCallback: true, settlerRewardAttoEth: 0n }, expected: undefined },
	])('shows what settling $name pays', async ({ details, expected }) => {
		await renderSection({ activeView: 'selected-report', openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 100n, reportTimestamp: 100n, ...details }) })
		const label = within(document.body).queryByText('Settler reward')
		if (expected === undefined) expect(label).toBeNull()
		else expect(label?.parentElement?.textContent).toContain(expected)
	})

	for (const settled of [false, true]) {
		test(`updates price expiry while viewing a ${settled ? 'settled' : 'pending'} report`, async () => {
			await withFakeClock(async clock => {
				await renderSection({
					activeView: 'selected-report',
					openOracleReportDetails: createOpenOracleReportDetails({
						currentReporter: REPORTER,
						currentTime: 459n,
						reportTimestamp: 100n,
						settlementTime: 60n,
						coordinatorPriceValidUntilTimestamp: 460n,
						isDistributed: settled,
						settlementTimestamp: settled ? 200n : 0n,
					}),
				})
				expect(within(document.body).queryByText('Price expired')).toBeNull()
				await clock.advance(1000)
				expect(within(document.body).getByText('Price expired')).not.toBeNull()
			})
		})
	}

	for (const settled of [false, true]) {
		test(`warns about an expired pool price ${settled ? 'after' : 'before'} settlement`, async () => {
			await renderSection({
				activeView: 'selected-report',
				openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '7' },
				openOracleReportDetails: createOpenOracleReportDetails({
					currentReporter: REPORTER,
					currentTime: 460n,
					reportTimestamp: 100n,
					settlementTime: 60n,
					coordinatorPriceValidUntilTimestamp: 460n,
					isDistributed: settled,
					settlementTimestamp: settled ? 460n : 0n,
				}),
			})
			expect(within(document.body).getByText(settled ? 'Settled after price expired' : 'Price expired')).not.toBeNull()
			expect(document.body.textContent).toContain(settled ? 'Report a new price.' : 'Settlement will clear this report, but the security pool will reject its price.')
			if (!settled) expectTransactionButtonEnabled(document.body, 'Settle report')
		})
	}

	test('omits the empty report actions section for a settled report', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				isDistributed: true,
				reportTimestamp: 100n,
				settlementTimestamp: 161n,
			}),
		})

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('heading', { name: 'Report actions' })).toBeNull()
		expect(documentQueries.queryByRole('heading', { name: 'Report details' })).toBeNull()
		expect(document.body.querySelector('.sticky-object-context .badge')?.textContent).toBe('Settled')
		expect(document.body.querySelector('.lifecycle-stage-banner')).toBeNull()
		expect(documentQueries.queryByText('This report is already settled and no further write actions are available.')).toBeNull()
		expect(documentQueries.queryByText('This report is settled. No write actions are available.')).toBeNull()
		for (const disclosureTitle of ['Status', 'Settlement', 'Settlement add-ons']) {
			const summary = documentQueries.getByText(disclosureTitle, { selector: 'summary' })
			const disclosure = summary.closest('details')
			if (!(disclosure instanceof HTMLElement)) throw new Error(`Expected ${disclosureTitle} disclosure`)
			expect(within(disclosure).getAllByText(disclosureTitle)).toHaveLength(1)
		}
	})

	test('shows the live lifecycle stage in the status badge instead of a pending status', async () => {
		await renderSection({
			activeView: 'selected-report',
			openOracleReportDetails: createOpenOracleReportDetails({
				currentReporter: REPORTER,
				currentTime: 120n,
				disputeDelay: 10n,
				reportTimestamp: 100n,
				settlementTime: 60n,
			}),
		})

		// The badge already names the stage, so a banner repeating it without extra timing context is omitted.
		expect(document.body.querySelector('.sticky-object-context .badge')?.textContent).toBe('Dispute window closing')
		expect(within(document.body).queryByRole('heading', { name: 'Dispute window closing' })).toBeNull()
	})

	test('reads a report past its settlement time as ready to settle, and a dispute as a caution', async () => {
		const renderReport = (overrides: Partial<OpenOracleReportDetails>) =>
			h(
				OpenOracleSection,
				createOpenOracleSectionProps({
					activeView: 'selected-report',
					openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, disputeDelay: 10n, reportTimestamp: 100n, settlementTime: 60n, ...overrides }),
				}),
			)
		const renderedComponent = await renderTracked(renderReport({ currentTime: 200n }))
		const badge = () => document.body.querySelector('.sticky-object-context .badge')
		expect(badge()?.textContent).toBe('Ready to settle')
		expect(badge()?.classList.contains('ok')).toBe(true)

		await act(() => {
			render(renderReport({ currentTime: 120n, disputeOccurred: true }), renderedComponent.container)
		})
		expect(badge()?.textContent).toBe('Disputed')
		expect(badge()?.classList.contains('warning')).toBe(true)
		expect(badge()?.classList.contains('danger')).toBe(false)
		expect(within(document.body).getByRole('heading', { name: 'Dispute window open' })).not.toBeNull()

		await act(() => {
			render(renderReport({ currentTime: 105n }), renderedComponent.container)
		})
		expect(badge()?.textContent).toBe('Waiting for dispute window')
		// The banner adds when disputes open, so it stays beside the matching badge.
		expect(within(document.body).getByRole('heading', { name: 'Waiting for dispute window' })).not.toBeNull()
	})
	test('uses the exact shared live settlement timestamp to switch a selected report into settle mode', async () => {
		await renderTracked(
			<ChainTimestampContext.Provider value={160n}>
				<OpenOracleSection
					{...createOpenOracleSectionProps({
						activeView: 'selected-report',
						openOracleReportDetails: createOpenOracleReportDetails({
							currentBlockNumber: 100n,
							currentReporter: REPORTER,
							currentTime: 100n,
							disputeDelay: 10n,
							reportTimestamp: 100n,
							settlementTime: 60n,
							timeType: true,
						}),
					})}
				/>
			</ChainTimestampContext.Provider>,
		)

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('button', { name: 'Dispute & swap' })).toBeNull()
		expect(documentQueries.getByRole('button', { name: 'Settle report' })).not.toBeNull()
	})

	test('counts down to settlement on the chain clock and enables the report action at zero', async () => {
		await withFakeClock(async clock => {
			// The report's own time is already past the deadline, so only the chain clock gives this countdown.
			const reloads: string[] = []
			const settle = mock(() => undefined)
			await renderTracked(
				<ChainTimestampContext.Provider value={100n}>
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							activeView: 'selected-report',
							onLoadOracleReport: () => reloads.push('report'),
							onSettleReport: settle,
							openOracleForm: { ...getDefaultOpenOracleFormState(), reportId: '7' },
							openOracleReportDetails: createOpenOracleReportDetails({
								currentReporter: REPORTER,
								currentTime: 105n,
								disputeDelay: 0n,
								reportTimestamp: 100n,
								settlementTime: 2n,
								timeType: true,
							}),
							openOracleReportLookupState: 'ready',
						})}
					/>
				</ChainTimestampContext.Provider>,
			)
			const page = within(document.body)
			expect(page.getByText('Can settle in 2s')).not.toBeNull()
			expect(page.getByText('Dispute window closing')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
			await clock.advance(1000)
			expect(page.getByText('Can settle in 1s')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
			await clock.advance(1000)
			expect(page.queryByText('Can settle in 1s')).toBeNull()
			expect(page.getByText('Ready to settle')).not.toBeNull()
			expectTransactionButtonEnabled(document.body, 'Settle report')
			expect(reloads).toContain('report')
			await act(() => {
				fireEvent.click(page.getByRole('button', { name: 'Settle report' }))
			})
			expect(page.queryByRole('dialog')).toBeNull()
			expect(settle).toHaveBeenCalledTimes(1)
		})
	})

	test('starts a new settlement countdown when the deadline refresh finds a dispute', async () => {
		await withFakeClock(async clock => {
			function ReportHarness() {
				const [report, setReport] = useState(
					createOpenOracleReportDetails({
						currentReporter: REPORTER,
						currentTime: 100n,
						disputeDelay: 0n,
						reportTimestamp: 100n,
						settlementTime: 1n,
						timeType: true,
					}),
				)
				return (
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							activeView: 'selected-report',
							onLoadOracleReport: () => setReport(current => ({ ...current, currentTime: 101n, disputeOccurred: true, reportTimestamp: 101n, settlementTime: 60n })),
							openOracleReportDetails: report,
							openOracleReportLookupState: 'ready',
						})}
					/>
				)
			}
			await renderTracked(<ReportHarness />)
			const page = within(document.body)
			expect(page.getByText('Can settle in 1s')).not.toBeNull()
			await clock.advance(1000)
			expect(page.getByText('Can settle in 1m')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
		})
	})

	test('refreshes a report when chain time jumps directly to its deadline', async () => {
		await withFakeClock(async clock => {
			const reloads: string[] = []
			function ReportHarness() {
				const [report, setReport] = useState(createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 100n, disputeDelay: 0n, reportTimestamp: 100n, settlementTime: 60n, timeType: true }))
				return (
					<ChainTimestampContext.Provider value={160n}>
						<OpenOracleSection
							{...createOpenOracleSectionProps({
								activeView: 'selected-report',
								onLoadOracleReport: () => {
									reloads.push('report')
									setReport(current => ({ ...current, currentTime: 160n, disputeOccurred: true, reportTimestamp: 160n, settlementTime: 60n }))
								},
								openOracleReportDetails: report,
								openOracleReportLookupState: 'ready',
							})}
						/>
					</ChainTimestampContext.Provider>
				)
			}
			await renderTracked(<ReportHarness />)
			await clock.advance(1000)
			expect(reloads).toContain('report')
			expect(within(document.body).getByText('Can settle in 1m')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
		})
	})

	test('refreshes an overdue report once without polling away action errors', async () => {
		await withFakeClock(async clock => {
			const reloads: string[] = []
			function ReportHarness() {
				const [report, setReport] = useState(createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 160n, disputeDelay: 0n, reportTimestamp: 100n, settlementTime: 60n, timeType: true }))
				return (
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							activeView: 'selected-report',
							onLoadOracleReport: () => {
								reloads.push('report')
								setReport(current => ({ ...current, currentTime: current.currentTime + 1n }))
							},
							openOracleReportDetails: report,
							openOracleReportLookupState: 'ready',
						})}
					/>
				)
			}
			await renderTracked(<ReportHarness />)
			await clock.advance(400)
			expect(reloads).toEqual(['report'])
			await clock.advance(5500)
			expect(reloads).toEqual(['report'])
		})
	})

	test('keeps the settlement countdown moving across the hour', async () => {
		await withFakeClock(async clock => {
			await renderSection({
				activeView: 'selected-report',
				openOracleReportDetails: createOpenOracleReportDetails({
					currentReporter: REPORTER,
					currentTime: 100n,
					disputeDelay: 0n,
					reportTimestamp: 100n,
					settlementTime: 3602n,
					timeType: true,
				}),
			})
			const page = within(document.body)
			expect(page.getByText('Can settle in 1h')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
			await clock.advance(3000)
			expect(page.getByText('Can settle in 59m')).not.toBeNull()
			expectTransactionButtonDisabled(document.body, 'Settle report')
		})
	})

	test('uses the exact shared live settlement block to switch a selected report into settle mode', async () => {
		await renderTracked(
			<ChainBlockNumberContext.Provider value={160n}>
				<OpenOracleSection
					{...createOpenOracleSectionProps({
						activeView: 'selected-report',
						openOracleReportDetails: createOpenOracleReportDetails({
							currentBlockNumber: 100n,
							currentReporter: REPORTER,
							currentTime: 100n,
							disputeDelay: 10n,
							reportTimestamp: 100n,
							settlementTime: 60n,
							timeType: false,
						}),
					})}
				/>
			</ChainBlockNumberContext.Provider>,
		)

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('button', { name: 'Dispute & swap' })).toBeNull()
		expect(documentQueries.getByRole('button', { name: 'Settle report' })).not.toBeNull()
	})

	for (const [account, fixLabel] of [
		[createAccountState({ address: undefined }), 'Connect wallet'],
		[createAccountState({ chainId: '0x1' }), 'Switch to Sepolia'],
	] as const) {
		test(`offers ${fixLabel} directly on oracle settlement`, async () => {
			const { calls, walletActions } = createWalletActions()
			const settled = mock(() => undefined)
			await renderTracked(
				<WalletActionsProvider walletActions={walletActions}>
					<OpenOracleSection
						{...createOpenOracleSectionProps({
							accountState: account,
							activeView: 'selected-report',
							onSettleReport: settled,
							openOracleReportDetails: createOpenOracleReportDetails({ currentReporter: REPORTER, currentTime: 200n, reportTimestamp: 100n, settlementTime: 2n, timeType: true }),
						})}
					/>
				</WalletActionsProvider>,
			)
			fireEvent.click(expectWalletFixDescribesAction(document.body, 'Settle report', fixLabel))
			expect(settled).toHaveBeenCalledTimes(0)
			expect(calls).toEqual([fixLabel === 'Connect wallet' ? 'connect' : 'switch'])
		})
	}
})
