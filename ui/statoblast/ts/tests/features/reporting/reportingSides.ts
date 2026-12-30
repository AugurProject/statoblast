import type { ActiveReportingDetails } from '@zoltar/ui-statoblast-shared/types/contracts.js'

export const ATTO_REP = 10n ** 18n

export function rep(value: bigint) {
	return value * ATTO_REP
}

type ReportingSide = ActiveReportingDetails['sides'][number]

const SIDE_LABELS = { invalid: 'Invalid', no: 'No', yes: 'Yes' } as const

export function side(key: ReportingSide['key'], balance: bigint, overrides: Partial<ReportingSide> = {}): ReportingSide {
	return { balance, deposits: [], importedUserDeposits: [], key, label: SIDE_LABELS[key], userDeposits: [], ...overrides }
}

/** The three sides with only balances; an omitted side holds nothing. */
export function sides({ invalid = 0n, yes = 0n, no = 0n }: Partial<Record<ReportingSide['key'], bigint>>): ActiveReportingDetails['sides'] {
	return [side('invalid', invalid), side('yes', yes), side('no', no)]
}
