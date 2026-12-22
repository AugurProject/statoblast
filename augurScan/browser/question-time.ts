import type { QuestionRecord } from './browser-types.ts'
import { counted } from './app-presentation.ts'
import { exactUnit, utcDateTime } from './format.ts'

export const questionStatus = (question: Pick<QuestionRecord, 'start_time' | 'end_time'>, nowMilliseconds = Date.now()): string => {
	const now = BigInt(Math.floor(nowMilliseconds / 1000))
	if (now < BigInt(question.start_time)) return 'Scheduled'
	if (now < BigInt(question.end_time)) return 'Open'
	return 'Ended'
}

/** A question start time; zero is the protocol's "start immediately", not the Unix epoch. */
export const questionStartLabel = (seconds: string): string => (BigInt(seconds) === 0n ? 'Immediately after creation' : questionDateLabel(seconds))

/** The answer type the Zoltar registry shows: a display range is scalar, one-tick Yes/No is binary, anything else (including a multi-tick Yes/No distribution) categorical. The question registry accepts a range only with the labels Lower and Upper. */
export const questionAnswerType = (question: Pick<QuestionRecord, 'outcome_options' | 'num_ticks' | 'display_value_min' | 'display_value_max'>): 'Binary' | 'Scalar' | 'Categorical' => {
	const outcomes = question.outcome_options
	if (BigInt(question.display_value_max) > BigInt(question.display_value_min)) return 'Scalar'
	if (question.num_ticks === '1' && outcomes.length === 2 && outcomes[0] === 'Yes' && outcomes[1] === 'No') return 'Binary'
	return 'Categorical'
}

/** What an answer can be: a scalar's display range, otherwise its named outcomes. The tick count is shown wherever an answer can split its weight. */
export const questionAnswerLabels = (question: Pick<QuestionRecord, 'outcome_options' | 'num_ticks' | 'display_value_min' | 'display_value_max' | 'answer_unit'>): string[] => {
	const ticks = counted(question.num_ticks, 'tick')
	if (questionAnswerType(question) === 'Scalar') return [`${exactUnit(question.display_value_min, 18, question.answer_unit)} → ${exactUnit(question.display_value_max, 18, question.answer_unit)}`, ticks]
	return ['Invalid', ...question.outcome_options, ...(question.num_ticks === '1' ? [] : [ticks])]
}

export const questionDateLabel = (seconds: string): string => {
	const milliseconds = BigInt(seconds) * 1000n
	if (milliseconds > 8_640_000_000_000_000n || milliseconds < -8_640_000_000_000_000n) return `Date out of range (${seconds} Unix seconds)`
	return utcDateTime(Number(milliseconds))
}
