import { readLabelRange } from './outcomeLabels.js'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { Zoltar_Zoltar, ZoltarQuestionData_ZoltarQuestionData } from '@zoltar/ui-core-shared/contractArtifact.js'
import type { ForkQuestionDetails, ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { formatQuestionIdHex } from '@zoltar/ui-core-shared/lib/questionId.js'
import { readRequiredMulticall } from './core.js'
import { formatCategoricalOutcomeLabel, getMarketType } from './helpers.js'

export const UNIVERSE_OUTCOME_PAGE_SIZE = 10n

export type UniverseOutcomePage = {
	choices: { label: string; universeId: bigint; exists: boolean }[]
	hasNextPage: boolean
	question: ForkQuestionDetails | undefined
}

/** Reads only the selected fork and at most ten child deployment statuses, regardless of registry size. */
export async function loadUniverseOutcomePage(client: Pick<ReadClient, 'readContract' | 'multicall'>, zoltarAddress: Address, universeId: bigint, start: bigint): Promise<UniverseOutcomePage> {
	if (start < 0n) throw new Error('Outcome page start must be non-negative')
	const [universe, questionDataAddress] = await readRequiredMulticall(client, [
		{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'universes', args: [universeId] },
		{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'zoltarQuestionData', args: [] },
	])
	const [forkTime, questionId] = universe
	if (forkTime === 0n) return { choices: [], hasNextPage: false, question: undefined }
	const [storedQuestion, createdAt, shape] = await readRequiredMulticall(client, [
		{ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: questionDataAddress, functionName: 'questions', args: [questionId] },
		{ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: questionDataAddress, functionName: 'questionCreatedTimestamp', args: [questionId] },
		{ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: questionDataAddress, functionName: 'getQuestionShape', args: [questionId] },
	])
	const [title, description, startTime, endTime, numTicks, displayValueMin, displayValueMax, answerUnit] = storedQuestion
	const questionData = { title, description, startTime, endTime, numTicks, displayValueMin, displayValueMax, answerUnit }
	const { outcomeCount } = shape
	const fullQuestion = shape.hasDisplayRange || numTicks > 1n || outcomeCount === 2n
	const last = start + UNIVERSE_OUTCOME_PAGE_SIZE - 1n
	const labels = await readLabelRange(client, questionDataAddress, questionId, fullQuestion || start === 0n ? 1n : start, fullQuestion || last > outcomeCount ? outcomeCount : last)
	const question: ForkQuestionDetails = { ...questionData, createdAt, questionId: formatQuestionIdHex(questionId), marketType: fullQuestion ? getMarketType(questionData, labels) : 'categorical', outcomeLabels: labels, outcomesComplete: true }
	if (shape.hasDisplayRange || numTicks > 1n) return { choices: [], hasNextPage: false, question }
	const first = start === 0n ? 1n : start
	const visible = fullQuestion ? labels.slice(Number(first - 1n)) : labels
	const outcomes = visible.map((label, index) => ({ label, outcomeIndex: first + BigInt(index) }))
	if (start === 0n) outcomes.unshift({ label: 'Invalid', outcomeIndex: 0n })
	const hasNextPage = last < outcomeCount
	const pageQuestion: ForkQuestionDetails = { ...question, outcomeLabels: outcomes.map(outcome => outcome.label), outcomesComplete: start === 0n && !hasNextPage }
	if (outcomes.length === 0) return { choices: [], hasNextPage, question: pageQuestion }
	const childIds = await readRequiredMulticall(
		client,
		outcomes.map(outcome => ({ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'getChildUniverseId', args: [universeId, outcome.outcomeIndex] }) as const),
	)
	const tokens = await readRequiredMulticall(
		client,
		childIds.map(childId => ({ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'getRepToken', args: [childId] }) as const),
	)
	const choices = outcomes.map((outcome, index) => {
		const childId = childIds[index]
		const token = tokens[index]
		if (childId === undefined || token === undefined) throw new Error('Missing child universe response')
		return { label: question.marketType === 'categorical' ? formatCategoricalOutcomeLabel(outcome.label, outcome.outcomeIndex) : outcome.label, universeId: childId, exists: token !== zeroAddress }
	})
	return { choices, hasNextPage, question: pageQuestion }
}

export type UniverseOutcome = { universeId: bigint; exists: boolean }

/** Resolves only the selected scalar outcome, including Invalid, without enumerating any ticks. */
export async function loadScalarUniverseOutcome(client: Pick<ReadClient, 'readContract' | 'multicall'>, zoltarAddress: Address, universeId: bigint, outcomeIndex: bigint): Promise<UniverseOutcome> {
	const [childId] = await readRequiredMulticall(client, [{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'getChildUniverseId', args: [universeId, outcomeIndex] }])
	const [token] = await readRequiredMulticall(client, [{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'getRepToken', args: [childId] }])
	return { universeId: childId, exists: token !== zeroAddress }
}
