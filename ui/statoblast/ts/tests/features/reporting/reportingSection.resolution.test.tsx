/// <reference types="bun-types" />
import { fireEvent, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { describe, expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { settlementButtonLabel, createReportingDetails, installReportingSectionTests } from './reportingSectionFixture.js'

describe('ReportingSection claims and forks', () => {
	const { renderReportingSection } = installReportingSectionTests()

	test('removes stale settlement guidance and fork progress after all deposits are cleared', async () => {
		const details = createReportingDetails({ questionOutcome: 'no', parentWithdrawalEnabled: true, settlementState: 'resolved' })
		details.sides = details.sides.map(side => ({ ...side, userDeposits: [], importedUserDeposits: [] }))
		await renderReportingSection({ reportingDetails: details, currentTimestamp: details.currentTime })
		expect(document.body.textContent).not.toContain('Claim winning deposits below.')
		expect(document.body.textContent).not.toContain('Progress to fork')
		expect(document.body.textContent).not.toContain('A fork requires two sides')
	})

	test('replaces the resolved report form with a claim after the response deadline', async () => {
		await renderReportingSection({ currentTimestamp: 1000n, reportingDetails: createReportingDetails({ questionOutcome: 'yes', parentWithdrawalEnabled: true, settlementState: 'resolved' }) })
		const queries = within(document.body)
		const table = document.body.querySelector('table[aria-label="Claim your REP"]')
		if (table === null) throw new Error('Expected the claim table')
		const claims = within(table)
		expect(claims.getByRole('checkbox', { name: 'Deposit #0 · Yes' })).toHaveProperty('checked', true)
		expect(table.querySelector('.statoblast-claim-winning-value .currency-value')?.getAttribute('title')).toBe('2.2 REP')
		expectTransactionButtonEnabled(document.body, 'Claim 2.20 REP')
		expect(queries.queryByRole('textbox', { name: /^Report amount/ })).toBeNull()
		expect(queries.queryByRole('radio')).toBeNull()
	})

	test.each([false, true])('losing deposits show their status without a transaction action (continuation: %s)', async forkContinuation => {
		const details = createReportingDetails({ questionOutcome: 'no', parentWithdrawalEnabled: true, settlementState: 'resolved', forkContinuation })
		details.sides = details.sides.map(side => ({ ...side, deposits: side.userDeposits }))
		await renderReportingSection({ reportingDetails: details })
		expect(within(document.body).queryByRole('button', { name: /^Claim .* REP$/ })).toBeNull()
		expect(document.body.textContent).toContain('Lost, no action needed')
	})

	test('blocks a winning claim on the wrong network', async () => {
		const calls: bigint[][] = []
		await renderReportingSection({
			accountState: createAccountState({ chainId: '0x1' }),
			reportingDetails: createReportingDetails({ questionOutcome: 'yes', settlementState: 'resolved', parentWithdrawalEnabled: true }),
			onWithdrawEscalation: (_outcome, indexes = []) => calls.push(indexes),
		})
		const label = settlementButtonLabel()
		expectTransactionButtonDisabled(document.body, label)
		await act(() => fireEvent.click(within(document.body).getByRole('button', { name: label })))
		expect(calls).toEqual([])
	})

	test('offers the fork instead of the report form when non-decision precedes timeout', async () => {
		await renderReportingSection({
			currentTimestamp: 301n,
			reportingDetails: createReportingDetails({ currentTime: 301n, escalationEndTime: 300n, hasReachedNonDecision: true }),
			onTriggerZoltarFork: () => undefined,
		})
		const queries = within(document.body)
		expect(queries.queryByRole('textbox', { name: /^Report amount/ })).toBeNull()
		expectTransactionButtonEnabled(document.body, 'Trigger universe fork')
	})

	test('disables triggering a fork from a fixed inherited game', async () => {
		await renderReportingSection({ onTriggerZoltarFork: () => undefined, reportingDetails: createReportingDetails({ hasReachedNonDecision: true, canTriggerOwnFork: false }) })
		expectTransactionButtonDisabled(document.body, 'Trigger universe fork')
	})

	test('shows a Trigger universe fork action when non-decision blocks escalation deposits', async () => {
		let triggerZoltarForkCalls = 0
		await renderReportingSection({
			onTriggerZoltarFork: () => {
				triggerZoltarForkCalls += 1
			},
			reportingDetails: createReportingDetails({
				hasReachedNonDecision: true,
			}),
		})

		const documentQueries = within(document.body)
		await act(() => fireEvent.click(documentQueries.getByRole('button', { name: 'Trigger universe fork' })))

		expect(triggerZoltarForkCalls).toBe(1)
	})

	test('keeps only Open Fork tab visible after a fork-triggered pool has already entered its fork workflow', async () => {
		await renderReportingSection({
			forkAlreadyTriggered: true,
			onOpenForkWorkflow: () => undefined,
			onTriggerZoltarFork: () => undefined,
			reportingDetails: createReportingDetails({
				hasReachedNonDecision: true,
			}),
		})

		const documentQueries = within(document.body)
		expect(documentQueries.queryByRole('button', { name: 'Trigger universe fork' })).toBeNull()
		expect(documentQueries.getByRole('button', { name: 'Open Fork tab' })).not.toBeNull()
		expect(documentQueries.queryByRole('textbox', { name: /^Report amount/ })).toBeNull()
	})

	test('shows a Trigger universe fork action when non-decision blocks reporting', async () => {
		let triggerZoltarForkCalls = 0
		await renderReportingSection({
			onTriggerZoltarFork: () => {
				triggerZoltarForkCalls += 1
			},
			reportingDetails: createReportingDetails({
				hasReachedNonDecision: true,
			}),
			triggerZoltarForkAvailability: {
				disabled: false,
				reason: undefined,
			},
		})

		const documentQueries = within(document.body)
		expectTransactionButtonEnabled(document.body, 'Trigger universe fork')

		await act(() => fireEvent.click(documentQueries.getByRole('button', { name: 'Trigger universe fork' })))

		expect(triggerZoltarForkCalls).toBe(1)
	})

	test('keeps a caller-disabled Trigger universe fork reason', async () => {
		await renderReportingSection({
			onTriggerZoltarFork: () => undefined,
			reportingDetails: createReportingDetails({
				hasReachedNonDecision: true,
			}),
			triggerZoltarForkAvailability: {
				disabled: true,
				reason: 'Caller blocks the fork',
			},
		})

		expectTransactionButtonDisabled(document.body, 'Trigger universe fork', 'Caller blocks the fork')
	})
})
