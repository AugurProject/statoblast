import type { ReportingOutcomeKey } from '@zoltar/ui-core-shared/types/contracts.js'
import type { EscalationSide, ReportingDetails } from '../../../types/contracts.js'
import { getEscalationPhase, getStrictLeadingEscalationOutcome, isPoolQuestionFinalized, REPORT_REPLY_DAY, reportingReplyWindow } from './reportingDomain.js'
import { assertNever } from '@zoltar/ui-core-shared/lib/assert.js'

const REPORTING_OUTCOME_OPTIONS: { key: ReportingOutcomeKey; label: string }[] = [
	{ key: 'invalid', label: 'Invalid' },
	{ key: 'yes', label: 'Yes' },
	{ key: 'no', label: 'No' },
]

export const REPORTING_OUTCOME_DROPDOWN_OPTIONS = REPORTING_OUTCOME_OPTIONS.map(option => ({
	value: option.key,
	label: option.label,
}))

// Zero balances resolve as Invalid after timeout, but have no live leader.
export function getDisplayedLeadingEscalationOutcome(sides: EscalationSide[]) {
	return sides.some(side => side.balance > 0n) ? getStrictLeadingEscalationOutcome(sides) : undefined
}

export type ShortReply = {
	seconds: bigint
	/** REP that would raise the reply time to 24 hours; undefined when only reaching the non-decision threshold could. */
	topUpAttoRep: bigint | undefined
}

function shortReply(reply: ReturnType<typeof reportingReplyWindow>, seconds: bigint | undefined, amount: bigint): ShortReply | undefined {
	if (seconds === undefined || seconds >= REPORT_REPLY_DAY) return undefined
	return { seconds, topUpAttoRep: reply?.day === undefined ? undefined : reply.day - amount }
}

/** Set when reporting `amount` on `outcome` would leave that side less than 24 hours to reply to a change of lead at the deadline. */
export function getShortReplyAfterReport(details: ReportingDetails | undefined, outcome: ReportingOutcomeKey | undefined, amount: bigint | undefined) {
	if (amount === undefined) return undefined
	const reply = reportingReplyWindow(details, outcome)
	return shortReply(reply, reply?.preview(amount)?.seconds, amount)
}

/** Set when the side that leads now has less than 24 hours to reply to a change of lead at the deadline. */
export function getLeaderShortReply(details: ReportingDetails) {
	if (details.status !== 'active') return undefined
	const reply = reportingReplyWindow(details, getDisplayedLeadingEscalationOutcome(details.sides))
	return shortReply(reply, reply?.currentSeconds, 0n)
}

export function getReportingOutcomeLabel(outcome: ReportingOutcomeKey | 'none') {
	switch (outcome) {
		case 'invalid':
			return 'Invalid'
		case 'yes':
			return 'Yes'
		case 'no':
			return 'No'
		case 'none':
			return 'Unresolved'
		default:
			return assertNever(outcome)
	}
}

export function hasReportingOpened(endTime: bigint, currentTimestamp: bigint | undefined) {
	if (currentTimestamp === undefined) return undefined
	return currentTimestamp >= endTime
}

export type ReportingStage = 'preOpen' | 'notStarted' | 'activeLocked' | 'activeWithdrawable' | 'resolved' | 'forkTriggered' | 'timedOut'

export function deriveReportingStage({ reportingDetails, reportingReady }: { reportingDetails: ReportingDetails | undefined; reportingReady: boolean | undefined }): ReportingStage | undefined {
	if (reportingReady === false) return 'preOpen'
	if (reportingDetails === undefined) return undefined
	if (isPoolQuestionFinalized(reportingDetails)) return 'resolved'
	if (reportingDetails.status === 'not-started') return 'notStarted'

	const escalationPhase = getEscalationPhase(reportingDetails)
	switch (escalationPhase) {
		case 'Resolved':
			return 'resolved'
		case 'Fork Triggered':
			return 'forkTriggered'
		case 'Timed Out':
			return 'timedOut'
		case 'Pending Start':
		case 'Active':
			if (reportingDetails.settlementState === 'migration-required') return 'forkTriggered'
			return reportingDetails.parentWithdrawalEnabled ? 'activeWithdrawable' : 'activeLocked'
		default:
			return assertNever(escalationPhase)
	}
}

export function isReportingOutcomeEnabled(stage: ReportingStage | undefined) {
	return stage === 'notStarted' || stage === 'activeLocked' || stage === 'activeWithdrawable'
}

export function isWithdrawEscalationEnabled(stage: ReportingStage | undefined) {
	return stage === 'activeWithdrawable' || stage === 'resolved'
}
