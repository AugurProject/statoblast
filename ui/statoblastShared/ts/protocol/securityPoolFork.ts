import type { Address } from '@zoltar/core-shared/evm/ethereum'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { Zoltar_Zoltar, ZoltarQuestionData_ZoltarQuestionData } from '@zoltar/ui-core-shared/contractArtifact.js'
import { formatScalarOutcomeIndexLabel } from '@zoltar/zoltar-shared/questions/scalarOutcome'
import { formatDistribution } from '@zoltar/zoltar-shared/questions/constantSum'
import * as copy from '../copy/securityPoolFork.js'

/** Resolves the source universe's fork question without assuming a fixed number of branches. */
export async function loadSecurityPoolForkOutcome(client: Pick<ReadClient, 'readContract'>, parameters: { zoltar: Address; universeId: bigint; outcomeIndex: bigint; blockNumber: bigint }) {
	const { zoltar, universeId, outcomeIndex, blockNumber } = parameters
	const [universe, questionData] = await Promise.all([client.readContract({ address: zoltar, abi: Zoltar_Zoltar.abi, functionName: 'universes', args: [universeId], blockNumber }), client.readContract({ address: zoltar, abi: Zoltar_Zoltar.abi, functionName: 'zoltarQuestionData', blockNumber })])
	const forkQuestionId = universe[1]
	const question = await client.readContract({ address: questionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi, functionName: 'questions', args: [forkQuestionId], blockNumber })
	const contract = { address: questionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi, blockNumber }
	const outcomeLabel = await readForkLabel(
		question,
		outcomeIndex,
		async () => client.readContract({ ...contract, functionName: 'getOutcomeLabel', args: [forkQuestionId, outcomeIndex] }),
		async (start, size) => client.readContract({ ...contract, functionName: 'getOutcomeLabels', args: [forkQuestionId, start, size] }),
	)
	return { questionId: forkQuestionId, questionTitle: question[0], outcomeLabel }
}

export async function readForkLabel(question: readonly [string, string, bigint, bigint, bigint, bigint, bigint, string], answer: bigint, readLabel: () => Promise<string | undefined>, readPage: (start: bigint, size: bigint) => Promise<readonly string[] | undefined>) {
	if (answer === 0n) return copy.invalid
	const [, , , , numTicks, displayValueMin, displayValueMax, answerUnit] = question
	if (displayValueMax > displayValueMin) return formatScalarOutcomeIndexLabel({ numTicks, displayValueMin, displayValueMax, answerUnit }, answer)
	if (numTicks === 1n) return await readLabel()
	const labels: string[] = []
	const size = 30n
	for (let start = 0n; ; start += size) {
		const page = await readPage(start, size)
		if (page === undefined) return undefined
		labels.push(...page)
		if (BigInt(page.length) < size) return formatDistribution(labels, numTicks, answer)
	}
}
