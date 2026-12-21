import { MAX_TICKS } from './constantSum.js'

export { MAX_TICKS }

export type ScalarQuestionDetails = Readonly<{
	answerUnit: string
	displayValueMax: bigint
	displayValueMin: bigint
	numTicks: bigint
}>

export type ScalarOutcomeIndexDescriptor =
	| { kind: 'invalid' }
	| { kind: 'malformed' }
	| {
			kind: 'tick'
			tickIndex: bigint
	  }

const SCALAR_DECIMAL_PLACES = 18
const SCALAR_DECIMAL_BASE = 10n ** BigInt(SCALAR_DECIMAL_PLACES)
const SCALAR_TOTAL_BITS = 256n
export const MAX_PRECISE_SCALAR_TICK_COUNT = BigInt(Number.MAX_SAFE_INTEGER)

function validateTickIndex(question: ScalarQuestionDetails, tickIndex: bigint) {
	if (question.numTicks <= 0n) throw new Error('Scalar question numTicks must be positive')
	if (question.numTicks > MAX_TICKS) throw new Error('The number of scalar ticks is out of range.')
	if (tickIndex < 0n || tickIndex > question.numTicks) throw new Error('Tick index is out of range')
}

export function clampScalarTickIndex(tickIndex: bigint, numTicks: bigint) {
	if (numTicks <= 0n) throw new Error('Scalar question numTicks must be positive')
	if (tickIndex < 0n) return 0n
	if (tickIndex > numTicks) return numTicks
	return tickIndex
}

export function formatScalarDisplayValue(value: bigint) {
	const isNegative = value < 0n
	const absoluteValue = isNegative ? -value : value
	const integerPart = absoluteValue / SCALAR_DECIMAL_BASE
	const fractionalPart = absoluteValue % SCALAR_DECIMAL_BASE
	if (fractionalPart === 0n) return `${isNegative ? '-' : ''}${integerPart.toString()}`
	const fractionalString = fractionalPart.toString().padStart(SCALAR_DECIMAL_PLACES, '0').replace(/0+$/, '')
	return `${isNegative ? '-' : ''}${integerPart.toString()}.${fractionalString}`
}

export function getScalarOutcomeIndex(question: ScalarQuestionDetails, tickIndex: bigint) {
	validateTickIndex(question, tickIndex)
	return tickIndex + 1n
}

export function getScalarDisplayValue(question: ScalarQuestionDetails, tickIndex: bigint) {
	validateTickIndex(question, tickIndex)
	const scalarRange = question.displayValueMax - question.displayValueMin
	if (scalarRange <= 0n) throw new Error('Scalar question display range must be positive')
	return question.displayValueMin + (tickIndex * scalarRange) / question.numTicks
}

export function getScalarTickIndexForDisplayValue(question: ScalarQuestionDetails, displayValue: bigint) {
	if (question.numTicks <= 0n) throw new Error('Scalar question numTicks must be positive')
	const scalarRange = question.displayValueMax - question.displayValueMin
	if (scalarRange <= 0n) throw new Error('Scalar question display range must be positive')
	if (displayValue < question.displayValueMin || displayValue > question.displayValueMax) return undefined

	const offset = displayValue - question.displayValueMin
	const candidateTick = offset === 0n ? 0n : (offset * question.numTicks + scalarRange - 1n) / scalarRange
	if (candidateTick > question.numTicks) return undefined
	return getScalarDisplayValue(question, candidateTick) === displayValue ? candidateTick : undefined
}

/**
 * Ticks closer together than one 18-decimal display unit can floor to the
 * same value. Such inexact ticks are named by their index, matching
 * `ScalarOutcomes.getScalarOutcomeName`, so distinct answers never share a label.
 */
function formatScalarTickAnnotation(question: ScalarQuestionDetails, tickIndex: bigint) {
	const scalarRange = question.displayValueMax - question.displayValueMin
	if (scalarRange >= question.numTicks || (tickIndex * scalarRange) % question.numTicks === 0n) return ''
	return ` (tick ${tickIndex.toString()} of ${question.numTicks.toString()})`
}

export function formatScalarOutcomeLabel(question: ScalarQuestionDetails, tickIndex: bigint) {
	const scalarValue = getScalarDisplayValue(question, tickIndex)
	const formattedValue = formatScalarDisplayValue(scalarValue)
	const label = question.answerUnit === '' ? formattedValue : `${formattedValue} ${question.answerUnit}`
	return `${label}${formatScalarTickAnnotation(question, tickIndex)}`
}

export function getScalarOutcomeIndexDescriptor(question: ScalarQuestionDetails, outcomeIndex: bigint): ScalarOutcomeIndexDescriptor {
	if (question.numTicks < 0n || question.numTicks > MAX_TICKS || outcomeIndex < 0n || outcomeIndex >= 1n << SCALAR_TOTAL_BITS) return { kind: 'malformed' }
	if (outcomeIndex === 0n) return { kind: 'invalid' }
	if (question.numTicks === 0n || outcomeIndex > question.numTicks + 1n) return { kind: 'malformed' }
	return { kind: 'tick', tickIndex: outcomeIndex - 1n }
}

export function isValidScalarOutcomeIndex(question: ScalarQuestionDetails, outcomeIndex: bigint) {
	return getScalarOutcomeIndexDescriptor(question, outcomeIndex).kind !== 'malformed'
}

export function formatScalarOutcomeIndexLabel(question: ScalarQuestionDetails, outcomeIndex: bigint) {
	const descriptor = getScalarOutcomeIndexDescriptor(question, outcomeIndex)
	if (descriptor.kind === 'invalid') return 'Invalid'
	if (descriptor.kind === 'malformed') throw new Error('Scalar outcome index is malformed')
	return formatScalarOutcomeLabel(question, descriptor.tickIndex)
}
