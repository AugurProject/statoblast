import { hasSubmissionWindow } from '@zoltar/ui-core-shared/transactions/submissionTiming.js'
import * as reportingCopy from '../copy/reporting.js'

export function getReportingSubmissionTimingGuard(details: { currentTime: bigint; escalationEndTime: bigint; hasReachedNonDecision?: boolean } | undefined) {
	if (details === undefined) return undefined
	// An undecided dispute takes no more reports, and its end date says nothing about that.
	return details.hasReachedNonDecision !== true && hasSubmissionWindow(details.currentTime, details.escalationEndTime) ? undefined : reportingCopy.responseWindowEndsTooSoon
}
