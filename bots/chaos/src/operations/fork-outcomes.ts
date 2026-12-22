import { maxAnswer } from '@zoltar/zoltar-shared/questions/constantSum'
import type { QuestionSnapshot } from './types.ts'

const SAMPLE_INTERVALS = 15n

/** Sample large answer domains without enumerating every distribution. */
function validForkOutcomeCandidates(question: QuestionSnapshot) {
	const maximum = questionMaximum(question)
	const samples = BigInt(question.numTicks) <= 1n || maximum < SAMPLE_INTERVALS ? maximum : SAMPLE_INTERVALS
	const outcomes = new Set<string>(['0'])
	for (let sample = 1n; sample <= samples; sample++) outcomes.add(((maximum * sample) / samples).toString())
	return outcomes
}

function questionMaximum(question: QuestionSnapshot) {
	const ticks = BigInt(question.numTicks)
	if (ticks <= 1n) return BigInt(question.outcomeLabels.length)
	return maxAnswer(ticks, question.outcomeLabels.length)
}

function isValidForkOutcome(question: QuestionSnapshot, rawOutcome: string) {
	const outcome = BigInt(rawOutcome)
	return outcome >= 0n && outcome <= questionMaximum(question)
}

/** Includes already-deployed canonical routes even when a scalar outcome was not sampled. */
export function validForkOutcomeRoutes(question: QuestionSnapshot | undefined, knownOutcomes: readonly string[] = []): string[] {
	if (question === undefined) return []
	const outcomes = validForkOutcomeCandidates(question)
	for (const outcome of knownOutcomes) if (isValidForkOutcome(question, outcome)) outcomes.add(BigInt(outcome).toString())
	return [...outcomes]
}
