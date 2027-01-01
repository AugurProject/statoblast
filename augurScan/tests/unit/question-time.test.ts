import { expect, test } from 'bun:test'
import { questionAnswerLabels, questionAnswerType, questionDateLabel, questionStartLabel, questionStatus } from '../../browser/question-time.ts'

test('formats representable question dates and retains exact out-of-range values', () => {
	expect(questionDateLabel('1767225600')).toBe('2026-01-01 00:00:00 UTC')
	expect(questionDateLabel('253402300800')).toBe('10000-01-01 00:00:00 UTC')
	expect(questionDateLabel('8640000000000')).toBe('275760-09-13 00:00:00 UTC')
	for (const seconds of ['8640000000001', '281474976710655']) expect(questionDateLabel(seconds)).toBe(`Date out of range (${seconds} Unix seconds)`)
})

test('a zero start time means the question started at creation, not the Unix epoch', () => {
	expect(questionStartLabel('0')).toBe('Immediately after creation')
	expect(questionStartLabel('1767225600')).toBe('2026-01-01 00:00:00 UTC')
})

test('classifies answer types like the Zoltar registry', () => {
	const named = { num_ticks: '1', display_value_min: '0', display_value_max: '0' }
	expect(questionAnswerType({ ...named, outcome_options: ['Yes', 'No'] })).toBe('Binary')
	expect(questionAnswerType({ ...named, outcome_options: ['Red', 'Blue'] })).toBe('Categorical')
	expect(questionAnswerType({ ...named, outcome_options: ['No', 'Yes'] })).toBe('Categorical')
	expect(questionAnswerType({ ...named, outcome_options: ['Yes', 'No'], num_ticks: '100' })).toBe('Categorical')
	expect(questionAnswerType({ ...named, outcome_options: ['Lower', 'Upper'] })).toBe('Categorical')
	expect(questionAnswerType({ outcome_options: ['Lower', 'Upper'], num_ticks: '100', display_value_min: '0', display_value_max: '100000000000000000000' })).toBe('Scalar')
	expect(questionAnswerType({ outcome_options: ['Lower', 'Upper'], num_ticks: '1', display_value_min: '5', display_value_max: '10' })).toBe('Scalar')
})

test('shows a range for scalar questions and the tick count for named questions that can split', () => {
	const named = { outcome_options: ['Yes', 'No'], display_value_min: '0', display_value_max: '0', answer_unit: '' }
	expect(questionAnswerLabels({ ...named, num_ticks: '1' })).toEqual(['Invalid', 'Yes', 'No'])
	expect(questionAnswerLabels({ ...named, num_ticks: '1000' })).toEqual(['Invalid', 'Yes', 'No', '1,000 ticks'])
	const scalar = { outcome_options: ['Lower', 'Upper'], display_value_min: '0', display_value_max: '100000000000000000000', answer_unit: 'USD' }
	expect(questionAnswerLabels({ ...scalar, num_ticks: '100' })).toEqual(['0 USD → 100 USD', '100 ticks'])
	expect(questionAnswerLabels({ ...scalar, num_ticks: '1' })).toEqual(['0 USD → 100 USD', '1 tick'])
})

test('compares question status in seconds including exact boundaries and distant dates', () => {
	expect(questionStatus({ start_time: '10', end_time: '20' }, 9999)).toBe('Scheduled')
	expect(questionStatus({ start_time: '10', end_time: '20' }, 10000)).toBe('Open')
	expect(questionStatus({ start_time: '10', end_time: '20' }, 20000)).toBe('Ended')
	expect(questionStatus({ start_time: '281474976710655', end_time: '281474976710655' }, 20000)).toBe('Scheduled')
	expect(questionStatus({ start_time: '0', end_time: '281474976710655' }, 20000)).toBe('Open')
})
