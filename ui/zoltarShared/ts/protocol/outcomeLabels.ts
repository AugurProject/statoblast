import { isStringArray } from './helpers.js'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { ZoltarQuestionData_ZoltarQuestionData } from '@zoltar/ui-core-shared/contractArtifact.js'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { readRequiredMulticall } from './core.js'

const abi = ZoltarQuestionData_ZoltarQuestionData.abi
const LABEL_BATCH_SIZE = 30n

/** Inclusive outcome indices. Zero is Invalid and ordinary labels start at one. */
export function* outcomeLabelBatches(address: Address, questionId: bigint, first: bigint, last: bigint) {
	for (let start = first; start <= last; start += LABEL_BATCH_SIZE) {
		const length = Number(last - start < LABEL_BATCH_SIZE ? last - start + 1n : LABEL_BATCH_SIZE)
		yield Array.from({ length }, (_, i) => ({ abi, address, functionName: 'getOutcomeLabel', args: [questionId, start + BigInt(i)] }) as const)
	}
}

export async function readLabelRange(client: Pick<ReadClient, 'multicall'>, address: Address, questionId: bigint, first: bigint, last: bigint, blockNumber?: bigint) {
	const labels: string[] = []
	for (const calls of outcomeLabelBatches(address, questionId, first, last)) {
		const batch = await readRequiredMulticall(client, calls, blockNumber)
		if (!isStringArray(batch) || batch.length !== calls.length) throw new Error('Unexpected outcome labels response')
		labels.push(...batch)
	}
	return labels
}

export async function loadOutcomeLabels(client: Pick<ReadClient, 'readContract' | 'multicall'>, address: Address, questionId: bigint, blockNumber?: bigint) {
	const { outcomeCount } = await client.readContract({ abi, address, functionName: 'getQuestionShape', args: [questionId], blockNumber })
	return await readLabelRange(client, address, questionId, 1n, outcomeCount, blockNumber)
}
