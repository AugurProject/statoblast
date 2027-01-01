/// <reference types="bun-types" />

import { describe, expect, test } from 'bun:test'
import { getScalarOutcomeIndex } from '@zoltar/ui-core-shared/lib/scalarOutcome.js'
import { getAddress, RpcError, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { isReadableQuestion } from '@zoltar/ui-zoltar-shared/features/universes/lib/questionRegistry.js'
import { loadAllZoltarQuestions, loadMarketDetails, loadZoltarQuestionPage, loadZoltarUniverseSummary } from '@zoltar/ui-zoltar-shared/protocol/zoltar.js'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'

const QUESTION_TUPLE_SCALAR = ['Scalar question', 'desc', 1n, 2n, 100n, -10n, 10n, 'units']
const REP_TOKEN = getAddress('0x00000000000000000000000000000000000000f1')

type MockReadClient = Parameters<typeof loadMarketDetails>[0]

// Ancestor records the lineage walk reads: universe 123 is the "2" outcome of genesis, 77 its "1" outcome; genesis forked on question 41, 123 and 77 on question 42.
const LINEAGE_UNIVERSES: Record<string, readonly unknown[]> = {
	'0': [1n, 41n, 0n, REP_TOKEN, 0n],
	'77': [1n, 42n, 1n, REP_TOKEN, 0n],
	'123': [1n, 42n, 2n, REP_TOKEN, 0n],
}
const lineageHandlers = {
	questions: async () => ['Question', '', 1n, 2n, 1n, 0n, 0n, ''],
	getOutcomeLabel: async (request: { args?: readonly unknown[] | undefined }) => `answer ${String(request.args?.[0])}:${String(request.args?.[1])}`,
	universes: async (request: { args?: readonly unknown[] | undefined }) => {
		const universe = LINEAGE_UNIVERSES[String(request.args?.[0])]
		if (universe === undefined) throw new Error('Child universe tuples should be resolved via multicall in this test')
		return universe
	},
}
type MockReadContractRequest = Parameters<MockReadClient['readContract']>[0]

function createReadClient({ multicallResponses, readContractHandlers }: { multicallResponses: unknown[]; readContractHandlers: Record<string, (request: MockReadContractRequest) => Promise<unknown>> }): MockReadClient {
	let callIndex = 0

	return testDouble<MockReadClient>({
		multicall: async (request: Parameters<MockReadClient['multicall']>[0]) => {
			if (request.contracts[0]?.functionName === 'getOutcomeLabel') {
				const labels = readContractHandlers['labels']
				if (labels === undefined) throw new Error('Unexpected label batch')
				return await labels(request.contracts[0])
			}
			const response = multicallResponses[callIndex]
			if (response === undefined) throw new Error('No queued multicall response')
			callIndex += 1
			return response
		},
		readContract: async (request: Parameters<MockReadClient['readContract']>[0]) => {
			if (typeof request.functionName !== 'string') throw new Error('Expected function name')
			const handler = readContractHandlers[request.functionName]
			if (handler === undefined) throw new Error(`Unexpected readContract function: ${request.functionName}`)
			return await handler(request)
		},
	})
}

describe('zoltar contract helpers', () => {
	test('overview reads stay constant for a forked universe without walking ancestry or enumerating outcomes or children', async () => {
		const reads: string[] = []
		const client = createReadClient({
			multicallResponses: [
				[[1n, 42n, 2n, REP_TOKEN, 123n], 10n],
				['REP', 'REP', 8n],
				[[1n, 41n, 0n, REP_TOKEN, 77n], REP_TOKEN],
			],
			readContractHandlers: {
				questions: lineageHandlers.questions,
				getQuestionShape: async request => {
					reads.push('shape')
					expect(request.args).toEqual([41n])
					return { outcomeCount: 3n }
				},
				getOutcomeLabel: async request => {
					reads.push('outcome name')
					expect(request.args).toEqual([41n, 2n])
					return 'Alpha'
				},
				getForkThresholdAttoRep: async () => 100n,
				getUniverseTheoreticalSupplyAttoRep: async () => {
					reads.push('supply')
					return 1000n
				},
			},
		})
		const summary = await loadZoltarUniverseSummary(client, 8n, undefined, { includeRelatedUniverses: false })
		expect(summary?.hasForked).toBe(true)
		expect(summary?.parentUniverseId).toBe(123n)
		expect(summary?.childUniverses).toEqual([])
		expect(summary?.relatedUniversesLoaded).toBe(false)
		expect(summary?.forkQuestionDetails).toBeUndefined()
		expect(summary?.lineage).toBeUndefined()
		expect(summary?.outcomeLabel).toBe('Outcome 2: Alpha')
		expect(reads).toEqual(['supply', 'shape', 'outcome name'])
	})

	const binaryResult = {
		exists: true,
		createdAt: 9n,
		outcomeCount: 2n,
		question: { title: 'Binary', description: '', startTime: 0n, endTime: 0n, numTicks: 1n, displayValueMin: 0n, displayValueMax: 0n, answerUnit: '' },
	}

	const missingResult = { exists: false, createdAt: 0n, outcomeCount: 0n, question: { ...binaryResult.question, title: '', numTicks: 0n } }
	const scalarResult = { ...binaryResult, question: { ...binaryResult.question, title: 'Scalar question', numTicks: 100n, displayValueMin: -10n, displayValueMax: 10n, answerUnit: 'units' } }

	test('loadMarketDetails marks missing question data as non-existent without loading labels', async () => {
		const readContractCalls: string[] = []
		const client = createReadClient({
			multicallResponses: [],
			readContractHandlers: {
				getQuestionsByIds: async () => [missingResult],
				labels: async () => {
					readContractCalls.push('labels')
					return ['Yes']
				},
			},
		})

		const market = await loadMarketDetails(client, 123n)

		expect(market.exists).toBe(false)
		expect(market.outcomeLabels).toEqual([])
		expect(readContractCalls).toEqual([])
		expect(market.marketType).toBe('categorical')
		expect(market.questionId).toBe('0x7b')
	})

	test('loadMarketDetails loads binary outcome labels for an existing question', async () => {
		const outcomeLabels = ['Yes', 'No']
		const readContractCalls: string[] = []
		const client = createReadClient({
			multicallResponses: [],
			readContractHandlers: {
				getQuestionsByIds: async request => {
					expect(request.args).toEqual([[456n]])
					expect(request.blockNumber).toBe(77n)
					return [binaryResult]
				},
				labels: async () => {
					readContractCalls.push('labels')
					return outcomeLabels
				},
			},
		})

		const market = await loadMarketDetails(client, 456n, 77n)

		expect(market.exists).toBe(true)
		expect(market.createdAt).toBe(9n)
		expect(market.marketType).toBe('binary')
		expect(market.outcomeLabels).toEqual(outcomeLabels)
		expect(readContractCalls).toEqual(['labels'])
	})

	test('loadZoltarQuestionPage batches the requested IDs and skips missing entries without shifting later labels', async () => {
		const labelIds: unknown[] = []
		const client = createReadClient({
			multicallResponses: [],
			readContractHandlers: {
				getQuestionCount: async () => 6n,
				getQuestions: async request => {
					expect(request.args).toEqual([3n, 3n])
					return [101n, 102n, 103n]
				},
				getQuestionsByIds: async request => {
					expect(request.args).toEqual([[101n, 102n, 103n]])
					return [binaryResult, missingResult, { ...binaryResult, createdAt: 12n, question: { ...binaryResult.question, title: 'Scalar', numTicks: 10n, displayValueMin: -5n, displayValueMax: 5n } }]
				},
				labels: async request => {
					const id = request.args?.[0]
					labelIds.push(id)
					return id === 101n ? ['Yes', 'No'] : ['Lower', 'Upper']
				},
			},
		})

		const page = await loadZoltarQuestionPage(client, 1, 3)
		expect(page.questionCount).toBe(6n)
		expect(page.pageIndex).toBe(1)
		expect(page.pageSize).toBe(3)
		expect(labelIds).toEqual([101n, 103n])
		expect(page.questions.filter(isReadableQuestion).map(q => [q.questionId, q.title, q.marketType, q.createdAt])).toEqual([
			['0x65', 'Binary', 'binary', 9n],
			['0x67', 'Scalar', 'scalar', 12n],
		])
	})

	test('loadAllZoltarQuestions bounds each record batch and preserves order across pages', async () => {
		const ids = Array.from({ length: 31 }, (_, i) => BigInt(i + 1))
		const batches: unknown[] = []
		const client = createReadClient({
			multicallResponses: [],
			readContractHandlers: {
				getQuestionCount: async () => 31n,
				getQuestions: async request => (request.args?.[0] === 0n ? ids.slice(0, 30) : ids.slice(30)),
				getQuestionsByIds: async request => {
					const page = request.args?.[0]
					if (!Array.isArray(page)) throw new Error('Expected question IDs')
					batches.push(page)
					return page.map(() => binaryResult)
				},
				labels: async () => ['Yes', 'No'],
			},
		})
		const questions = await loadAllZoltarQuestions(client)
		expect(batches).toEqual([ids.slice(0, 30), ids.slice(30)])
		expect(questions.map(q => q.questionId)).toEqual(ids.map(id => '0x' + id.toString(16)))
	})

	describe('question reads a node refuses', () => {
		const labels = async () => ['Yes', 'No']
		const outOfGas = () => new RpcError('out of gas', { code: -32_000 })

		/** A registry of questions 1..count. `readFailure` decides whether one batch read fails; every count and batch read is recorded. */
		function createRegistryClient(count: number, readFailure: (ids: readonly bigint[]) => Error | undefined, countFailure: (countRead: number) => Error | undefined = () => undefined) {
			const registeredIds = Array.from({ length: count }, (_, index) => BigInt(index + 1))
			const batches: bigint[][] = []
			let countReads = 0
			const client = createReadClient({
				multicallResponses: [],
				readContractHandlers: {
					getQuestionCount: async () => {
						countReads += 1
						const failure = countFailure(countReads)
						if (failure !== undefined) throw failure
						return BigInt(count)
					},
					getQuestions: async request => {
						const [start, size] = request.args ?? []
						if (typeof start !== 'bigint' || typeof size !== 'bigint') throw new Error('Expected a registry range')
						return registeredIds.slice(Number(start), Number(start + size))
					},
					getQuestionsByIds: async request => {
						const requested = request.args?.[0]
						const ids = registeredIds.filter(id => Array.isArray(requested) && requested.includes(id))
						batches.push(ids)
						const failure = readFailure(ids)
						if (failure !== undefined) throw failure
						return ids.map(() => binaryResult)
					},
					labels,
				},
			})
			return { batches, client, getCountReads: () => countReads }
		}

		const describeEntries = (questions: Awaited<ReturnType<typeof loadAllZoltarQuestions>>) => questions.map(question => ('unreadable' in question ? `unreadable ${question.questionId}` : question.questionId))

		test('halves a page that is too expensive as a whole until every question loads', async () => {
			// At most five of the first six questions fit in one call, as in the reported spam page.
			const { batches, client } = createRegistryClient(10, ids => (ids.filter(id => id <= 6n).length > 5 ? outOfGas() : undefined))
			const page = await loadZoltarQuestionPage(client, 0, 10)
			expect(describeEntries(page.questions)).toEqual(['0x1', '0x2', '0x3', '0x4', '0x5', '0x6', '0x7', '0x8', '0x9', '0xa'])
			expect(batches.map(ids => ids.length)).toEqual([10, 5, 5])
		})

		test('lists a question that fails by itself as unreadable, in place, on a page and in the full list', async () => {
			const { client } = createRegistryClient(33, ids => (ids.includes(4n) ? outOfGas() : undefined))
			const page = await loadZoltarQuestionPage(client, 0, 10)
			expect(describeEntries(page.questions)).toEqual(['0x1', '0x2', '0x3', 'unreadable 0x4', '0x5', '0x6', '0x7', '0x8', '0x9', '0xa'])
			const all = await loadAllZoltarQuestions(client)
			expect(all).toHaveLength(33)
			expect(all.filter(question => 'unreadable' in question)).toEqual([{ questionId: '0x4', unreadable: true }])
		})

		test.each([
			['a fetch failure', new TypeError('Failed to fetch')],
			['an HTTP error', new RpcError('HTTP 503 while calling eth_call', { code: 503 })],
			['a response that is not JSON-RPC', new RpcError('Malformed JSON-RPC response while calling eth_call')],
			['a rate limit', new RpcError('rate limit exceeded', { code: -32_005 })],
		])('does not split a page or blame its questions after %s', async (_name, failure) => {
			const { batches, client, getCountReads } = createRegistryClient(10, () => failure)
			await expect(loadZoltarQuestionPage(client, 0, 10)).rejects.toBe(failure)
			expect(batches).toHaveLength(1)
			expect(getCountReads()).toBe(1)
		})

		test('spends one small read, not a split, on an endpoint that a wallet reports as an ordinary error', async () => {
			const failure = new RpcError('Internal JSON-RPC error.', { code: -32_603 })
			const { batches, client, getCountReads } = createRegistryClient(
				10,
				() => failure,
				countRead => (countRead > 1 ? failure : undefined),
			)
			await expect(loadZoltarQuestionPage(client, 0, 10)).rejects.toBe(failure)
			expect(batches).toHaveLength(1)
			expect(getCountReads()).toBe(2)
		})

		test('fails the page when the endpoint goes down while the page is being split', async () => {
			const failure = new RpcError('Internal JSON-RPC error.', { code: -32_603 })
			const { batches, client } = createRegistryClient(
				10,
				ids => (ids.length === 10 ? outOfGas() : failure),
				countRead => (countRead > 2 ? failure : undefined),
			)
			await expect(loadZoltarQuestionPage(client, 0, 10)).rejects.toBe(failure)
			expect(batches.map(ids => ids.length)).toEqual([10, 5])
		})

		test('still fails a lookup of one question by its ID', async () => {
			const { client } = createRegistryClient(1, outOfGas)
			await expect(loadMarketDetails(client, 1n)).rejects.toThrow('out of gas')
		})
	})

	test('a truncated question batch cannot silently drop records', async () => {
		const client = createReadClient({ multicallResponses: [], readContractHandlers: { getQuestionCount: async () => 1n, getQuestions: async () => [1n], getQuestionsByIds: async () => [] } })
		await expect(loadZoltarQuestionPage(client, 0, 1)).rejects.toThrow('Unexpected question batch length')
	})

	test('loadZoltarQuestionPage preserves exact offsets above the safe multiplication range', async () => {
		const pageIndex = Number.MAX_SAFE_INTEGER
		const pageSize = 3
		const expectedStartIndex = BigInt(pageIndex) * BigInt(pageSize)
		const questionPageCalls: unknown[][] = []
		const client = createReadClient({
			multicallResponses: [],
			readContractHandlers: {
				getQuestionCount: async () => expectedStartIndex + 1n,
				getQuestions: async request => {
					questionPageCalls.push(Array.isArray(request.args) ? [...request.args] : [])
					return []
				},
			},
		})

		await loadZoltarQuestionPage(client, pageIndex, pageSize)

		expect(questionPageCalls).toEqual([[expectedStartIndex, 1n]])
	})

	test('loadZoltarUniverseSummary returns undefined for an unknown universe after its first batch', async () => {
		const client = testDouble<MockReadClient>({
			multicall: async ({ contracts }: { contracts: readonly { functionName: string }[] }) => {
				expect(contracts.map(contract => contract.functionName)).toEqual(['universes', 'forkBurnDivisor'])
				return [[0n, 0n, 0n, zeroAddress, 0n], 5n]
			},
		})
		expect(await loadZoltarUniverseSummary(client, 999n)).toBeUndefined()
	})

	test('loadZoltarUniverseSummary returns a non-forked universe summary for an active universe', async () => {
		const client = createReadClient({
			multicallResponses: [
				[[0n, 9n, 0n, REP_TOKEN, 123n], 5n],
				['Augur Reputation 5', 'REP5', 5n],
			],
			readContractHandlers: {
				getForkThresholdAttoRep: async () => 999n,
				getUniverseTheoreticalSupplyAttoRep: async () => 111n,
				getQuestionShape: async () => ({ outcomeCount: 2n }),
				labels: async () => ['Yes', 'No'],
				...lineageHandlers,
			},
		})

		const summary = await loadZoltarUniverseSummary(client, 5n)

		expect(summary).toBeDefined()
		expect(summary?.hasForked).toBe(false)
		expect(summary?.forkQuestionDetails).toBeUndefined()
		expect(summary?.childUniverses).toEqual([])
		expect(summary?.totalTheoreticalSupplyAttoRep).toBe(111n)
		expect(summary?.forkBurnDivisor).toBe(5n)
		expect(summary?.zoltarAddress).toBeDefined()
		// Each generation is named by its outcome of the parent's fork question: 123 is outcome 2 of genesis question 41, 5 is outcome 0 of question 42.
		expect(summary?.lineage).toEqual([
			{ outcomeLabel: undefined, universeId: 0n },
			{ outcomeLabel: 'No', universeId: 123n },
			{ outcomeLabel: 'Invalid', universeId: 5n },
		])
	})

	test('loadZoltarUniverseSummary loads scalar fork metadata without enumerating deployed children', async () => {
		const client = createReadClient({
			multicallResponses: [
				[[15n, 55n, 2n, REP_TOKEN, 77n], 5n],
				['Augur Reputation 8', 'REP8', 8n],
			],
			readContractHandlers: {
				getForkThresholdAttoRep: async () => 5n,
				getUniverseTheoreticalSupplyAttoRep: async () => 222n,
				getQuestionsByIds: async () => [scalarResult],
				getQuestionShape: async () => ({ outcomeCount: 2n }),
				labels: async () => ['Lower', 'Upper'],
				getDeployedChildUniverses: async () => {
					throw new Error('Scalar children must be selected through the picker')
				},
				...lineageHandlers,
				questions: async () => QUESTION_TUPLE_SCALAR,
			},
		})

		const summary = await loadZoltarUniverseSummary(client, 8n)

		expect(summary).toBeDefined()
		expect(summary?.forkQuestionDetails?.marketType).toBe('scalar')
		expect(summary?.hasForked).toBe(true)
		expect(summary?.childUniverses).toEqual([])
		expect(summary?.lineage).toEqual([
			{ outcomeLabel: undefined, universeId: 0n },
			{ outcomeLabel: '-0.00000000000000001\u00a0units', universeId: 77n },
			{ outcomeLabel: '-0.00000000000000001\u00a0units (tick 1 of 100)', universeId: 8n },
		])
	})

	test('reads only explicitly selected scalar children, including Invalid and the maximum tick', async () => {
		const numTicks = 10n ** 25n
		const lastIndex = getScalarOutcomeIndex({ numTicks, answerUnit: '', displayValueMin: 0n, displayValueMax: numTicks }, numTicks)
		const client = createReadClient({
			multicallResponses: [
				[[15n, 55n, 2n, REP_TOKEN, 77n], 5n],
				['Augur Reputation 8', 'REP8', 8n],

				[99n, 100n],
				[
					[0n, 55n, 0n, getAddress('0x0000000000000000000000000000000000000000'), 8n],
					[0n, 55n, lastIndex, getAddress('0x0000000000000000000000000000000000000000'), 8n],
				],
			],
			readContractHandlers: {
				getForkThresholdAttoRep: async () => 5n,
				getUniverseTheoreticalSupplyAttoRep: async () => 222n,
				getQuestionsByIds: async () => [{ ...scalarResult, question: { ...scalarResult.question, numTicks, displayValueMin: 0n, displayValueMax: 100n } }],
				getQuestionShape: async () => ({ outcomeCount: 2n }),
				labels: async () => ['Lower', 'Upper'],
				getDeployedChildUniverses: async () => {
					throw new Error('Do not enumerate scalar children')
				},
				...lineageHandlers,
			},
		})
		const summary = await loadZoltarUniverseSummary(client, 8n, undefined, { scalarOutcomeIndexes: [0n, lastIndex, lastIndex] })
		expect(summary?.childUniverses.map(child => child.outcomeIndex)).toEqual([0n, lastIndex])
		expect(summary?.childUniverses.map(child => child.universeId)).toEqual([99n, 100n])
		expect(summary?.childUniverses.map(child => child.exists)).toEqual([false, false])
	})

	test('loadZoltarUniverseSummary builds categorical child universes from fork question outcome ids', async () => {
		const childUniverseTuple1 = [1n, 2n, 3n, getAddress('0x0000000000000000000000000000000000000010'), 99n]
		const childUniverseTuple2 = [4n, 5n, 6n, getAddress('0x0000000000000000000000000000000000000020'), 98n]
		const childUniverseTuple3 = [7n, 8n, 9n, getAddress('0x0000000000000000000000000000000000000030'), 97n]
		const childUniverseIds = [10n, 20n, 30n]
		const client = createReadClient({
			multicallResponses: [
				[[12n, 44n, 1n, REP_TOKEN, 123n], 5n],
				['Augur Reputation 8', 'REP8', 8n],

				childUniverseIds,
				[childUniverseTuple1, childUniverseTuple2, childUniverseTuple3],
				['Augur Reputation 1', 'REP1', 1n],
				['Augur Reputation 2', 'REP2', 2n],
				['Augur Reputation 3', 'REP3', 3n],
			],
			readContractHandlers: {
				getForkThresholdAttoRep: async () => 9n,
				getUniverseTheoreticalSupplyAttoRep: async () => 999n,
				getQuestionsByIds: async () => [binaryResult],
				getQuestionShape: async () => ({ outcomeCount: 2n }),
				labels: async () => ['Yes', 'No'],
				getChildUniverseId: async () => {
					throw new Error('getChildUniverseId should be resolved via multicall in this test')
				},
				...lineageHandlers,
			},
		})

		const summary = await loadZoltarUniverseSummary(client, 8n)

		expect(summary).toBeDefined()
		expect(summary?.childUniverses.map(universe => universe.outcomeIndex)).toEqual([0n, 1n, 2n])
		expect(summary?.childUniverses.map(universe => universe.exists)).toEqual([true, true, true])
		expect(summary?.childUniverses.map(universe => universe.parentUniverseId)).toEqual([99n, 98n, 97n])
		expect(summary?.forkQuestionDetails?.marketType).toBe('binary')
		expect(summary?.totalTheoreticalSupplyAttoRep).toBe(999n)
	})
})

test('depth-65 ancestry does not prevent loading migration data (#1750)', async () => {
	const client = createReadClient({
		multicallResponses: [
			[[0n, 0n, 1n, REP_TOKEN, 64n], 10n],
			['REP', 'REP', 18n],
		],
		readContractHandlers: {
			getForkThresholdAttoRep: async () => 100n,
			getUniverseTheoreticalSupplyAttoRep: async () => 1000n,
			universes: async request => {
				const id = request.args?.[0]
				if (typeof id !== 'bigint') throw new Error('Expected universe ID')
				return [0n, 0n, 1n, REP_TOKEN, id > 0n ? id - 1n : 0n]
			},
		},
	})
	const summary = await loadZoltarUniverseSummary(client, 65n)
	expect(summary?.universeId).toBe(65n)
	expect(summary?.lineage?.at(-1)?.universeId).toBe(65n)
	expect(summary?.lineage?.length).toBeLessThanOrEqual(64)
	expect(summary?.lineage?.[0]?.universeId).not.toBe(0n)
})
