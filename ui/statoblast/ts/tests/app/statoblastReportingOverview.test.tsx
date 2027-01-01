import { expect, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { createMarketDetails } from '@zoltar/ui-core-shared/tests/testUtils/marketFixtures.js'
import { within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import type { ActiveReportingDetails, EscalationSide } from '@zoltar/ui-statoblast-shared/types/contracts.js'
import { computeEscalationAttritionCostAttoRep, computeEscalationFinalityElapsed } from '@zoltar/statoblast-shared/escalationGame/escalationMath'
import { getLeaderShortReply, getShortReplyAfterReport } from '@zoltar/ui-statoblast-shared/features/reporting/lib/reporting.js'
import { decodeReportingOverview, reportingOverview, StatoblastReportingOverview } from '../../app/components/StatoblastReportingOverview.js'

const lifecycle = installDomTestLifecycle()
const rep = (amount: bigint) => amount * 10n ** 18n
const yesDeposit = { amountAttoRep: rep(3n), cumulativeAmountAttoRep: rep(3n), depositIndex: 0n, depositor: zeroAddress }

function side(key: 'yes' | 'no' | 'invalid', balance: bigint, saved = false): EscalationSide {
	const label = { yes: 'Yes', no: 'No', invalid: 'Invalid' }[key]
	const deposits = saved ? [yesDeposit] : []
	return { key, label, balance, deposits, userDeposits: deposits, importedUserDeposits: [] }
}

function details(overrides: Partial<ActiveReportingDetails> = {}): ActiveReportingDetails {
	return {
		status: 'active',
		activationTime: 120n,
		bindingCapital: 0n,
		currentRequiredBond: rep(1n),
		currentTime: 150n,
		escalationEndTime: 300n,
		escalationGameAddress: zeroAddress,
		forkThresholdAttoRep: rep(200n),
		hasReachedNonDecision: false,
		marketDetails: createMarketDetails({ endTime: 100n }),
		nonDecisionThresholdAttoRep: rep(100n),
		parentWithdrawalEnabled: false,
		questionLedgerAddress: zeroAddress,
		questionOutcome: 'none',
		settlementState: 'locked',
		sides: [side('yes', rep(3n), true), side('no', rep(8n)), side('invalid', 0n)],
		startBondAttoRep: rep(1n),
		systemState: 'operational',
		requiredSupportAttoRep: rep(1n),
		universeId: 0n,
		...overrides,
	}
}

test('the reporting banner explains the consequence of falling behind and marks verified saved deposits', async () => {
	const view = reportingOverview(details(), Date.now())
	const leadActions: [string, bigint][] = []
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={150n} autoRefresh={false} onTakeLead={(side, amount) => leadActions.push([side, amount])} />))
	const { getByLabelText, getByRole, getByText } = within(result.container)
	expect(getByText("You're behind on Yes")).toBeDefined()
	expect(result.container.textContent).toMatch(/If Yes is still behind when the window ends, your 3(?:\.00)?\s+REP is lost\./)
	expect(getByText(/Behind,/)).toBeDefined()
	expect(getByLabelText('Deposit saved on this device')).toBeDefined()
	expect(result.container.querySelector('details')?.open).toBe(false)
	expect(getByText('How reporting works')).toBeDefined()
	await act(() => getByRole('button', { name: /^Report.*on Yes/ }).click())
	expect(leadActions).toEqual([['Yes', rep(5n) + 1n]])
})

test('stake found on chain without a located deposit is not marked saved', async () => {
	const view = reportingOverview(details({ sides: [{ ...side('yes', rep(3n)), localPrincipalAttoRep: rep(3n) }, side('no', rep(8n))] }), Date.now())
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={150n} autoRefresh={false} />))
	expect(within(result.container).getByText("You're behind on Yes")).toBeDefined()
	expect(Boolean(within(result.container).queryByRole('img', { name: 'Deposit saved on this device' }))).toBe(false)
})

test('a forked parent with a live response window points to recovery instead of offering another report', async () => {
	const view = decodeReportingOverview(reportingOverview(details({ settlementState: 'migration-required' }), Date.now()))
	if (view === undefined) throw new Error('Expected the Reporting snapshot to round-trip')
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={150n} autoRefresh={false} onTakeLead={() => undefined} />))
	const queries = within(result.container)
	expect(Boolean(queries.queryByRole('button', { name: /^Report.*on Yes/ }))).toBe(false)
	expect(queries.getByText(/Set up the child questions in the Fork tab/)).toBeDefined()
})

test('the reporting banner distinguishes open without reports, an empty game and tied outcomes', async () => {
	const notStarted = reportingOverview({ ...details(), status: 'not-started' }, Date.now())
	const noReports = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={notStarted} now={150n} autoRefresh={false} />))
	expect(noReports.container.textContent).toMatch(/No reports yet\. The first report needs at least 1\.30\s+REP/)
	const empty = reportingOverview(details({ sides: [side('yes', 0n), side('no', 0n), side('invalid', 0n)] }), Date.now())
	const emptyGame = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={empty} now={150n} autoRefresh={false} />))
	expect(within(emptyGame.container).getByText('No REP staked on any outcome')).toBeDefined()
	const tied = reportingOverview(details({ sides: [side('yes', rep(3n), true), side('no', rep(3n)), side('invalid', 0n)] }), Date.now())
	const tiedGame = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={tied} now={150n} autoRefresh={false} />))
	expect(within(tiedGame.container).getByText('Tied')).toBeDefined()
	expect(tiedGame.container.textContent).toContain('it stays open until one outcome leads')
})

test('a cached resolved banner shows the verified payout and takes precedence over fork and deadline states', async () => {
	const selected = details({ settlementState: 'resolved', questionOutcome: 'yes', parentWithdrawalEnabled: true, hasReachedNonDecision: true })
	expect(reportingOverview(selected, 0).ends).toBe(300n)
	expect(reportingOverview(details({ hasReachedNonDecision: true }), 0).ends).toBeUndefined()
	const view = decodeReportingOverview(reportingOverview(selected, Date.now() - 120_000))
	if (view === undefined) throw new Error('Expected the Reporting snapshot to round-trip')
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={301n} autoRefresh={false} checkingDeadline />))
	expect(within(result.container).getByText('Resolved as Yes')).toBeDefined()
	expect(result.container.textContent).toMatch(/Claim 3(?:\.00)?\s+REP from your Yes deposits/)
	expect(within(result.container).getByText('as of 2 min ago')).toBeDefined()
})

test('the resolved banner links to Shares and respects the collateral decimals', async () => {
	const view = reportingOverview(details({ settlementState: 'resolved', questionOutcome: 'yes' }), Date.now())
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={301n} autoRefresh={false} winningShares={{ amount: 2_500_000n, decimals: 6, href: '#/test/shares' }} />))
	expect(result.container.textContent).toContain('2.50 Yes shares can also be redeemed on Shares.')
	expect(within(result.container).getByRole('link', { name: 'Shares' }).getAttribute('href')).toBe('#/test/shares')
})

const REPLY_DAY = 86_400n
const curve = { bond: rep(1n), threshold: rep(100n) }
const curveSeconds = (amount: bigint) => computeEscalationFinalityElapsed(curve.bond, curve.threshold, amount)
/** The smallest Yes stake with 24 hours to reply once No, at `runnerUp`, overtakes it at the deadline. */
const comfortableStake = (runnerUp: bigint) => computeEscalationAttritionCostAttoRep(curve.bond, curve.threshold, curveSeconds(runnerUp) + REPLY_DAY)

/** An open game where `yes` REP faces `no` REP, with the deadline the contract would report. */
function contest(yes: bigint, no: bigint, overrides: Partial<ActiveReportingDetails> = {}) {
	return details({ sides: [side('yes', yes), side('no', no), side('invalid', 0n)], escalationEndTime: 120n + curveSeconds(yes < no ? yes : no), ...overrides })
}

async function renderReplyWarning(selected: ActiveReportingDetails, { now = 150n, ...props }: { now?: bigint; checkingDeadline?: boolean; formWarnsAboutReply?: boolean } = {}) {
	const view = decodeReportingOverview(reportingOverview(selected, Date.now()))
	if (view === undefined) throw new Error('Expected the Reporting snapshot to round-trip')
	const result = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={view} now={now} autoRefresh={false} {...props} />))
	const warnings = [...result.container.querySelectorAll('[data-message-tone="warning"]')]
	return { warnings, text: result.container.textContent ?? '' }
}

test('a thin lead warns on the leading side with the time to reply and the top-up for 24 hours', async () => {
	const { warnings, text } = await renderReplyWarning(contest(rep(5n) + rep(1n) / 20n, rep(5n)))
	expect(warnings).toHaveLength(1)
	expect(warnings[0]?.closest('li')?.querySelector('strong')?.textContent).toBe('Yes')
	expect(warnings[0]?.textContent).toMatch(/^Less than 24h to respond\. Add ≈ 0\.\d+\s+REP.* for 24h\.$/)
	expect(text).toMatch(/Time to reply if overtaken at the deadline 2h \d+m/)
})

test('a lead of one attoREP warns that nobody could answer a last-second challenge, whoever is behind', async () => {
	const yesLeads = await renderReplyWarning(contest(rep(5n) + 1n, rep(5n)))
	expect(yesLeads.warnings[0]?.textContent).toMatch(/^A last-second challenge could win before you can reply\. Add .*REP.* for 24h\.$/)
	const noLeads = await renderReplyWarning(contest(rep(5n), rep(5n) + 1n))
	expect(noLeads.warnings).toHaveLength(1)
	expect(noLeads.warnings[0]?.closest('li')?.querySelector('strong')?.textContent).toBe('No')
})

test('the warning ends exactly where the leading side has 24 hours to reply', async () => {
	const enough = comfortableStake(rep(5n))
	expect(curveSeconds(enough) - curveSeconds(rep(5n))).toBe(REPLY_DAY)
	expect(curveSeconds(enough - 1n) - curveSeconds(rep(5n))).toBe(REPLY_DAY - 1n)
	expect((await renderReplyWarning(contest(enough, rep(5n)))).warnings).toHaveLength(0)
	expect((await renderReplyWarning(contest(enough - 1n, rep(5n)))).warnings).toHaveLength(1)
	expect((await renderReplyWarning(contest(rep(8n), rep(5n)))).warnings).toHaveLength(0)
})

test('a lead that cannot reach 24 hours below the non-decision threshold warns without a top-up', async () => {
	const { warnings } = await renderReplyWarning(contest(rep(99n) + 1n, rep(99n)))
	expect(warnings).toHaveLength(1)
	expect(warnings[0]?.textContent).toBe('A last-second challenge could win before you can reply.')
	// A full side can no longer be overtaken; the other side can only force non-decision.
	expect((await renderReplyWarning(contest(rep(100n), rep(99n)))).warnings).toHaveLength(0)
})

test('only an open game with one leading outcome warns about a thin lead', async () => {
	const thin = [rep(5n) + 1n, rep(5n)] as const
	expect((await renderReplyWarning(contest(...thin))).warnings).toHaveLength(1)
	const silent = {
		tied: contest(rep(5n), rep(5n)),
		'no reports': contest(0n, 0n),
		'non-decision': contest(rep(100n), rep(100n), { hasReachedNonDecision: true }),
		'forked parent': contest(...thin, { settlementState: 'migration-required' }),
		resolved: contest(...thin, { settlementState: 'resolved', questionOutcome: 'yes' }),
	}
	for (const [state, selected] of Object.entries(silent)) expect([state, (await renderReplyWarning(selected)).warnings.length]).toEqual([state, 0])
	const live = contest(...thin)
	expect((await renderReplyWarning(live, { now: live.escalationEndTime })).warnings).toHaveLength(1)
	expect((await renderReplyWarning(live, { now: live.escalationEndTime + 1n })).warnings).toHaveLength(0)
	expect((await renderReplyWarning(live, { checkingDeadline: true })).warnings).toHaveLength(0)
	const notStarted = lifecycle.trackRendered(await renderIntoDocument(<StatoblastReportingOverview view={reportingOverview({ ...details(), status: 'not-started' }, Date.now())} now={150n} autoRefresh={false} />))
	expect(notStarted.container.querySelector('[data-message-tone="warning"]')).toBeNull()
})

test('the overview leaves the warning to the report form while the form shows its own', async () => {
	const thin = contest(rep(5n) + 1n, rep(5n))
	expect((await renderReplyWarning(thin, { formWarnsAboutReply: true })).warnings).toHaveLength(0)
	expect(getShortReplyAfterReport(thin, 'yes', 1n)).toBeDefined()
	expect(getShortReplyAfterReport(thin, 'yes', undefined)).toBeUndefined()
	const topUp = getLeaderShortReply(thin)?.topUpAttoRep
	if (topUp === undefined) throw new Error('Expected a top-up for the thin lead')
	// The overview's top-up is the amount the form accepts without a warning.
	expect(getShortReplyAfterReport(thin, 'yes', topUp)).toBeUndefined()
	expect(getShortReplyAfterReport(thin, 'yes', topUp - 1n)?.topUpAttoRep).toBe(1n)
})
