export type ScalarParityQuestion = {
	name: string
	answerUnit: string
	displayValueMax: bigint
	displayValueMin: bigint
	numTicks: bigint
}

type ScalarParityLabelFixture = {
	name: string
	expectedLabel: string
	questionName: string
	tickIndex: bigint
}

type ScalarParityOutcomeIndexDescriptor =
	| {
			kind: 'invalid'
	  }
	| {
			kind: 'malformed'
	  }
	| {
			kind: 'tick'
			tickIndex: bigint
	  }

type ScalarParityEncodingFixture = {
	name: string
	expectedDescriptor: ScalarParityOutcomeIndexDescriptor
	expectedLabel: string
	answer: bigint
	questionName: string
}

const SCALAR_PARITY_DECIMAL_PLACES = 18
const SCALAR_PARITY_DECIMALS = BigInt(SCALAR_PARITY_DECIMAL_PLACES)
const SCALAR_PARITY_DECIMAL_BASE = 10n ** SCALAR_PARITY_DECIMALS
const MAX_SCALAR_TICKS = (1n << 256n) - 2n
const SCALAR_PARITY_INT256_MIN = -(1n << 255n)
const SCALAR_PARITY_INT256_MAX = (1n << 255n) - 1n

const ONE = SCALAR_PARITY_DECIMAL_BASE

export const SCALAR_PARITY_QUESTIONS: ScalarParityQuestion[] = [
	{
		name: 'tenths-positive',
		answerUnit: 'km',
		displayValueMax: 10n * ONE,
		displayValueMin: ONE,
		numTicks: 90n,
	},
	{
		name: 'signed-eighths',
		answerUnit: 'units',
		displayValueMax: 5n * ONE,
		displayValueMin: -5n * ONE,
		numTicks: 8n,
	},
	{
		name: 'repeating-sevenths',
		answerUnit: '',
		displayValueMax: 2n * ONE,
		displayValueMin: -ONE,
		numTicks: 7n,
	},
	{
		name: 'uint256-boundary',
		answerUnit: '',
		displayValueMax: 1n,
		displayValueMin: 0n,
		numTicks: MAX_SCALAR_TICKS,
	},
	{
		name: 'sub-unit-thirds',
		answerUnit: 'km',
		displayValueMax: 2n,
		displayValueMin: 0n,
		numTicks: 3n,
	},
	{
		name: 'int256-extreme',
		answerUnit: '',
		displayValueMax: SCALAR_PARITY_INT256_MAX,
		displayValueMin: SCALAR_PARITY_INT256_MIN,
		numTicks: 17n,
	},
]

export const SCALAR_PARITY_LABEL_FIXTURES: ScalarParityLabelFixture[] = [
	{ name: 'positive lower endpoint', questionName: 'tenths-positive', tickIndex: 0n, expectedLabel: '1 km' },
	{ name: 'positive first tenth', questionName: 'tenths-positive', tickIndex: 1n, expectedLabel: '1.1 km' },
	{ name: 'positive middle tenth', questionName: 'tenths-positive', tickIndex: 44n, expectedLabel: '5.4 km' },
	{ name: 'positive penultimate tenth', questionName: 'tenths-positive', tickIndex: 89n, expectedLabel: '9.9 km' },
	{ name: 'positive upper endpoint', questionName: 'tenths-positive', tickIndex: 90n, expectedLabel: '10 km' },
	{ name: 'signed lower endpoint', questionName: 'signed-eighths', tickIndex: 0n, expectedLabel: '-5 units' },
	{ name: 'signed fractional tick', questionName: 'signed-eighths', tickIndex: 1n, expectedLabel: '-3.75 units' },
	{ name: 'signed zero crossing', questionName: 'signed-eighths', tickIndex: 4n, expectedLabel: '0 units' },
	{ name: 'signed upper endpoint', questionName: 'signed-eighths', tickIndex: 8n, expectedLabel: '5 units' },
	{ name: 'repeating lower endpoint', questionName: 'repeating-sevenths', tickIndex: 0n, expectedLabel: '-1' },
	{ name: 'repeating negative truncation', questionName: 'repeating-sevenths', tickIndex: 1n, expectedLabel: '-0.571428571428571429' },
	{ name: 'repeating positive truncation', questionName: 'repeating-sevenths', tickIndex: 6n, expectedLabel: '1.571428571428571428' },
	{ name: 'repeating upper endpoint', questionName: 'repeating-sevenths', tickIndex: 7n, expectedLabel: '2' },
	{ name: 'uint256 lower endpoint', questionName: 'uint256-boundary', tickIndex: 0n, expectedLabel: '0' },
	{ name: 'uint256 upper endpoint', questionName: 'uint256-boundary', tickIndex: MAX_SCALAR_TICKS, expectedLabel: '0.000000000000000001' },
	{ name: 'uint256 interior tick', questionName: 'uint256-boundary', tickIndex: 1n, expectedLabel: `0 (tick 1 of ${MAX_SCALAR_TICKS.toString()})` },
	{ name: 'sub-unit lower endpoint', questionName: 'sub-unit-thirds', tickIndex: 0n, expectedLabel: '0 km' },
	{ name: 'sub-unit tick flooring onto the lower endpoint', questionName: 'sub-unit-thirds', tickIndex: 1n, expectedLabel: '0 km (tick 1 of 3)' },
	{ name: 'sub-unit tick flooring onto a lower value', questionName: 'sub-unit-thirds', tickIndex: 2n, expectedLabel: '0.000000000000000001 km (tick 2 of 3)' },
	{ name: 'sub-unit upper endpoint', questionName: 'sub-unit-thirds', tickIndex: 3n, expectedLabel: '0.000000000000000002 km' },
	{
		name: 'int256 lower endpoint',
		questionName: 'int256-extreme',
		tickIndex: 0n,
		expectedLabel: '-57896044618658097711785492504343953926634992332820282019728.792003956564819968',
	},
	{
		name: 'int256 interior tick',
		questionName: 'int256-extreme',
		tickIndex: 8n,
		expectedLabel: '-3405649683450476335987381912020232583919705431342369530572.281882585680283528',
	},
	{
		name: 'int256 upper endpoint',
		questionName: 'int256-extreme',
		tickIndex: 17n,
		expectedLabel: '57896044618658097711785492504343953926634992332820282019728.792003956564819967',
	},
]

export const SCALAR_PARITY_ENCODING_FIXTURES: ScalarParityEncodingFixture[] = [
	{
		name: 'canonical invalid answer',
		questionName: 'tenths-positive',
		answer: 0n,
		expectedDescriptor: { kind: 'invalid' },
		expectedLabel: 'Invalid',
	},
	{
		name: 'rank above maximum is malformed',
		questionName: 'tenths-positive',
		answer: 92n,
		expectedDescriptor: { kind: 'malformed' },
		expectedLabel: 'Malformed',
	},
	{
		name: 'rank is malformed',
		questionName: 'tenths-positive',
		answer: 1n << 255n,
		expectedDescriptor: { kind: 'malformed' },
		expectedLabel: 'Malformed',
	},
	{
		name: 'lower endpoint',
		questionName: 'signed-eighths',
		answer: 1n,
		expectedDescriptor: { kind: 'tick', tickIndex: 0n },
		expectedLabel: '-5 units',
	},
	{
		name: 'fractional tick',
		questionName: 'signed-eighths',
		answer: 2n,
		expectedDescriptor: { kind: 'tick', tickIndex: 1n },
		expectedLabel: '-3.75 units',
	},
	{
		name: 'uint256 upper endpoint',
		questionName: 'uint256-boundary',
		answer: MAX_SCALAR_TICKS + 1n,
		expectedDescriptor: { kind: 'tick', tickIndex: MAX_SCALAR_TICKS },
		expectedLabel: '0.000000000000000001',
	},
	{
		name: 'oversized rank remains malformed',
		questionName: 'tenths-positive',
		answer: 1n << 240n,
		expectedDescriptor: { kind: 'malformed' },
		expectedLabel: 'Malformed',
	},
]

export function getScalarParityQuestion(questionName: string) {
	const question = SCALAR_PARITY_QUESTIONS.find(candidate => candidate.name === questionName)
	if (question === undefined) throw new Error(`Unknown scalar parity question: ${questionName}`)
	return question
}

export function getScalarParityOutcomeIndex(question: ScalarParityQuestion, tickIndex: bigint) {
	validateScalarParityTickIndex(question, tickIndex)
	return tickIndex + 1n
}

export function formatScalarParityLabel(question: ScalarParityQuestion, tickIndex: bigint) {
	validateScalarParityTickIndex(question, tickIndex)
	const scalarRange = question.displayValueMax - question.displayValueMin
	const scalarValue = question.displayValueMin + (tickIndex * scalarRange) / question.numTicks
	const formattedValue = formatSignedDecimal(scalarValue)
	const label = question.answerUnit === '' ? formattedValue : `${formattedValue} ${question.answerUnit}`
	const inexactSubUnitTick = scalarRange < question.numTicks && (tickIndex * scalarRange) % question.numTicks !== 0n
	return inexactSubUnitTick ? `${label} (tick ${tickIndex.toString()} of ${question.numTicks.toString()})` : label
}

export function describeScalarParityOutcomeIndex(question: ScalarParityQuestion, outcomeIndex: bigint): ScalarParityOutcomeIndexDescriptor {
	if (outcomeIndex === 0n) return { kind: 'invalid' }
	const tickIndex = outcomeIndex - 1n
	if (tickIndex < 0n || tickIndex > question.numTicks) return { kind: 'malformed' }
	return { kind: 'tick', tickIndex }
}

export function isScalarParityMalformedOutcomeIndex(question: ScalarParityQuestion, outcomeIndex: bigint) {
	return describeScalarParityOutcomeIndex(question, outcomeIndex).kind === 'malformed'
}

export function formatScalarParityOutcomeName(question: ScalarParityQuestion, outcomeIndex: bigint) {
	const descriptor = describeScalarParityOutcomeIndex(question, outcomeIndex)
	if (descriptor.kind === 'invalid') return 'Invalid'
	if (descriptor.kind === 'malformed') return 'Malformed'
	return formatScalarParityLabel(question, descriptor.tickIndex)
}

function validateScalarParityTickIndex(question: ScalarParityQuestion, tickIndex: bigint) {
	if (question.numTicks <= 0n) throw new Error('Scalar question numTicks must be positive')
	if (tickIndex < 0n || tickIndex > question.numTicks) throw new Error('Tick index is out of range')
}

function formatSignedDecimal(value: bigint) {
	const isNegative = value < 0n
	const absoluteValue = isNegative ? -value : value
	const integerPart = absoluteValue / SCALAR_PARITY_DECIMAL_BASE
	const fractionalPart = absoluteValue % SCALAR_PARITY_DECIMAL_BASE
	if (fractionalPart === 0n) return `${isNegative ? '-' : ''}${integerPart.toString()}`
	const fractionalString = fractionalPart.toString().padStart(SCALAR_PARITY_DECIMAL_PLACES, '0').replace(/0+$/, '')
	return `${isNegative ? '-' : ''}${integerPart.toString()}.${fractionalString}`
}
