import { isDistribution } from '../../../protocol/helpers.js'
import { formatDistribution, maxAnswer } from '@zoltar/zoltar-shared/questions/constantSum'
import { DistributionPicker } from './DistributionPicker.js'
import type { ComponentChildren } from 'preact'
import type { ScalarQuestionDetails } from '@zoltar/zoltar-shared/questions/scalarOutcome'
import { ScalarOutcomePicker } from '@zoltar/ui-core-shared/components/ScalarOutcomePicker.js'
import * as commonCopy from '@zoltar/ui-core-shared/copy/common.js'
import { formatScalarOutcomeLabel, getScalarOutcomeIndex } from '@zoltar/ui-core-shared/lib/scalarOutcome.js'
import * as copy from '../../../copy/universeNavigation.js'

export type RankedQuestion = ScalarQuestionDetails & { outcomeLabels?: readonly string[] | undefined }

export function resolveScalarUniverseSelection(question: RankedQuestion, tickInput: string, invalid: boolean) {
	if (invalid) return { outcomeIndex: 0n, label: commonCopy.invalid }
	// No outcome resolves from an empty or out-of-range value; callers must not name a universe after the `None` label.
	if (!/^\d+$/.test(tickInput)) return { outcomeIndex: undefined, label: commonCopy.none }
	const tick = BigInt(tickInput)
	if (question.outcomeLabels && isDistribution(question)) {
		const answer = tick + 1n
		if (answer > maxAnswer(question.numTicks, question.outcomeLabels.length)) return { outcomeIndex: undefined, label: commonCopy.none }
		return { outcomeIndex: answer, label: formatDistribution(question.outcomeLabels, question.numTicks, answer) }
	}
	if (tick > question.numTicks) return { outcomeIndex: undefined, label: commonCopy.none }
	return { outcomeIndex: getScalarOutcomeIndex(question, tick), label: formatScalarOutcomeLabel(question, tick) }
}

/** Controlled scalar selector shared by universe traversal and REP migration. */
export function UniverseScalarPicker({
	question,
	tickInput,
	invalid,
	onTickChange,
	onInvalidChange,
	disabled = false,
	pickerLabel = copy.selectScalarOutcome,
	action,
}: {
	question: RankedQuestion
	tickInput: string
	invalid: boolean
	onTickChange: (tick: string) => void
	onInvalidChange: (invalid: boolean) => void
	pickerLabel?: string
	disabled?: boolean
	action?: ComponentChildren
}) {
	const { label, outcomeIndex } = resolveScalarUniverseSelection(question, tickInput, invalid)
	if (question.outcomeLabels && isDistribution(question))
		return (
			<>
				<DistributionPicker
					labels={question.outcomeLabels}
					ticks={question.numTicks}
					answer={outcomeIndex}
					disabled={disabled}
					onChange={answer => {
						onInvalidChange(answer === 0n)
						onTickChange(answer === undefined || answer === 0n ? '' : (answer - 1n).toString())
					}}
				/>
				{action}
			</>
		)
	return (
		<ScalarOutcomePicker
			details={{ ...question, minValueLabel: formatScalarOutcomeLabel(question, 0n), maxValueLabel: formatScalarOutcomeLabel(question, question.numTicks) }}
			disabled={disabled}
			isInvalid={invalid}
			label={pickerLabel}
			onInvalidChange={onInvalidChange}
			onSelectedTickChange={onTickChange}
			selectedOutcomeLabel={label}
			selectedTick={tickInput}
			action={action}
		/>
	)
}
