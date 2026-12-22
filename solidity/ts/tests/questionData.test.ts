import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { AnvilWindowEthereum } from '../testSupport/simulator/AnvilWindowEthereum'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES, MAX_UINT256 } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts, sortStringArrayByKeccak } from '../testSupport/simulator/utils/utilities'
import { ensureZoltarDeployed } from '../testSupport/simulator/utils/contracts/zoltar'
import { ensureInfraDeployed } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import assert from '../testSupport/simulator/utils/assert'
import { createQuestion, readAnswerLabel, readOrdinaryLabels, getQuestionData, getScalarValue, isMalformedAnswerOption } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { encodeAnswer, decodeAnswer, formatDistribution, maxAnswer } from '@zoltar/zoltar-shared/questions/constantSum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { areEqualArrays } from '../testSupport/simulator/utils/array-utils'
import { deployContract } from '../testSupport/deployContract'
import { test_statoblast_CoverageHelpersHarness_CoverageHelpersHarness as formatter, ZoltarQuestionData_ZoltarQuestionData } from '../types/contractArtifact'
import { decodeEventLog, encodeDeployData } from '@zoltar/core-shared/evm/ethereum'
import {
	SCALAR_PARITY_ENCODING_FIXTURES,
	SCALAR_PARITY_LABEL_FIXTURES,
	SCALAR_PARITY_QUESTIONS,
	describeScalarParityOutcomeIndex,
	formatScalarParityLabel,
	formatScalarParityOutcomeName,
	getScalarParityOutcomeIndex,
	getScalarParityQuestion,
	isScalarParityMalformedOutcomeIndex,
} from '@zoltar/zoltar-shared/testing/scalarOutcomeParityFixtures'
import type { ScalarParityQuestion } from '@zoltar/zoltar-shared/testing/scalarOutcomeParityFixtures'
function readWeights(client: WriteClient, id: bigint, answer: bigint, count: number) {
	const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
	return Promise.all(Array.from({ length: count + 1 }, (_, index) => client.readContract({ ...contract, functionName: 'getOutcomeWeight', args: [id, answer, BigInt(index)] })))
}

const SCALAR_ENCODING_FUZZ_SAMPLE_COUNT = 12
const SCALAR_ENCODING_FUZZ_STATE_MASK = (1n << 128n) - 1n
const SCALAR_HIGH_BITS_MASK = ((1n << 15n) - 1n) << 240n

function getScalarEncodingFuzzSamples(question: ScalarParityQuestion, seed: bigint) {
	const samples = [0n, 1n, question.numTicks + 1n, question.numTicks + 2n].filter(answer => answer <= MAX_UINT256)
	let state = seed
	for (let index = 0; index < SCALAR_ENCODING_FUZZ_SAMPLE_COUNT; index++) {
		state = advanceScalarEncodingFuzzState(state)
		samples.push(state, state % (question.numTicks + 2n))
	}
	return samples
}

function advanceScalarEncodingFuzzState(state: bigint) {
	return (state * 6364136223846793005n + 1442695040888963407n) & SCALAR_ENCODING_FUZZ_STATE_MASK
}

function withScalarHighBits(answer: bigint, highBits = 1n) {
	return answer | ((highBits << 240n) & SCALAR_HIGH_BITS_MASK)
}

describe('Question Data', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let mockWindow: AnvilWindowEthereum
	let client: WriteClient

	beforeAll(async () => {
		mockWindow = getAnvilWindowEthereum()
		client = createWriteClient(mockWindow, TEST_ADDRESSES[0])
		await setupTestAccounts(mockWindow)
		await ensureZoltarDeployed(client)
		await ensureInfraDeployed(client)
		await setBaselineSnapshot()
	})

	beforeEach(() => {
		mockWindow = getAnvilWindowEthereum()
		client = createWriteClient(mockWindow, TEST_ADDRESSES[0])
	})

	const futureQuestion = async <Fields extends { title: string }>(fields: Fields) => {
		const now = await mockWindow.getTime()
		return { description: '', startTime: now + 100000n, endTime: now + 200000n, numTicks: 1n, displayValueMin: 0n, displayValueMax: 0n, answerUnit: '', ...fields }
	}

	for (const fields of [{ displayValueMin: -1n }, { displayValueMax: 1n }, { answerUnit: 'USD' }]) {
		for (const labels of [
			['Yes', 'No'],
			['Red', 'Green', 'Blue'],
		]) {
			test(`#1727 categorical questions reject reserved scalar fields ${JSON.stringify(fields, (_, value) => (typeof value === 'bigint' ? value.toString() : value))} with ${labels.length} outcomes`, async () => {
				const question = await futureQuestion({ title: 'Canonical categorical identity', ...fields })
				await expect(createQuestion(client, question, sortStringArrayByKeccak(labels))).rejects.toThrow('Range metadata requires Lower and Upper')
			})
		}
	}

	const createScalarParityQuestion = async (question: ScalarParityQuestion) => {
		const questionData = await futureQuestion({ title: `scalar parity ${question.name}`, description: 'scalar parity fixture', numTicks: question.numTicks, displayValueMin: question.displayValueMin, displayValueMax: question.displayValueMax, answerUnit: question.answerUnit })
		await createQuestion(client, questionData, ['Lower', 'Upper'])
		return getQuestionId(questionData, ['Lower', 'Upper'])
	}

	const createScalarParityQuestionIds = async () => {
		const questionIdsByName = new Map<string, bigint>()
		for (const question of SCALAR_PARITY_QUESTIONS) {
			questionIdsByName.set(question.name, await createScalarParityQuestion(question))
		}
		return questionIdsByName
	}

	const getScalarParityQuestionId = (questionIdsByName: Map<string, bigint>, questionName: string) => {
		const questionId = questionIdsByName.get(questionName)
		if (questionId === undefined) throw new Error(`Missing scalar parity question id: ${questionName}`)
		return questionId
	}

	const assertScalarContractMatchesParityModel = async (questionId: bigint, question: ScalarParityQuestion, answer: bigint, context: string) => {
		const expectedMalformed = isScalarParityMalformedOutcomeIndex(question, answer)
		const expectedName = formatScalarParityOutcomeName(question, answer)
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, answer), expectedMalformed, `${context} malformed flag mismatch`)
		assert.strictEqual(await readAnswerLabel(client, questionId, answer), expectedName, `${context} outcome name mismatch`)
	}

	test('full signed-range interpolation matches the parity model at the uint256 tick limit', async () => {
		const parity: ScalarParityQuestion = {
			name: 'full signed range at maximum ticks',
			answerUnit: '',
			displayValueMin: -(1n << 255n),
			displayValueMax: (1n << 255n) - 1n,
			numTicks: MAX_UINT256 - 1n,
		}
		const id = await createScalarParityQuestion(parity)
		for (const tick of [0n, 1n, parity.numTicks / 2n, parity.numTicks - 1n, parity.numTicks]) {
			const answer = tick + 1n
			await assertScalarContractMatchesParityModel(id, parity, answer, `maximum-width tick ${tick}`)
		}
	})

	test.each(['Invalid', 'invalid', 'In valid', 'Malformed', 'malformed', 'M a l f o r m e d'])('reserves protocol outcome name %s at the contract boundary', async label => {
		const question = await futureQuestion({ title: `Reserved label ${label}` })
		await assert.rejects(createQuestion(client, question, sortStringArrayByKeccak(['Yes', label])), /Reserved protocol outcome label/)
	})

	test.each(['Yes ', ' INVALID ', '\u00a0Invalid\u00a0', 'In\u200bvalid', '\ufeffMalformed', 'Invalid\u2060', 'Invalid\u2061', 'Іnvalid', 'Yes\u034f', ' ', '\u200b', 'A  B', 'A'.repeat(65)])('#1352 rejects ambiguous categorical label %s', async label => {
		const question = await futureQuestion({ title: `Ambiguous label ${label}` })
		await assert.rejects(createQuestion(client, question, sortStringArrayByKeccak(['No', label])), /Outcome label must use 1-64 printable ASCII characters with single interior spaces/)
	})

	test('#1352 accepts exactly 64 printable characters', async () => {
		const question = await futureQuestion({ title: 'Maximum categorical label' })
		const labels = sortStringArrayByKeccak(['No', 'a'.repeat(64)])
		await createQuestion(client, question, labels)
		assert.deepStrictEqual(await readOrdinaryLabels(client, getQuestionId(question, labels)), labels)
	})

	test.each(['Yes', 'A', 'Z'])('#1352 rejects case-folded duplicates of %s even when their raw hashes differ', async label => {
		const question = await futureQuestion({ title: 'Duplicate categorical labels' })
		await assert.rejects(createQuestion(client, question, sortStringArrayByKeccak([label.toLowerCase(), label.toUpperCase(), 'No'])), /Outcome labels must be unique ignoring case/)
	})

	test.each([
		{ name: 'negative fractional scalar labels retain their sign', min: -10n, max: 0n, ticks: 3n, tick: 1n, label: '-0.000000000000000007' },
		{ name: 'sub-unit scalar labels retain leading fractional zeroes', min: 0n, max: 10n, ticks: 10n, tick: 1n, label: '0.000000000000000001' },
		{ name: 'scalar upper endpoints do not round below the display maximum', min: -10n, max: 11n, ticks: 7n, tick: 7n, label: '0.000000000000000011' },
		{ name: 'scalar zero crossings do not produce negative zero', min: -10n, max: 10n, ticks: 2n, tick: 1n, label: '0' },
	])('closed candidate: $name', async ({ name, min, max, ticks, tick, label }) => {
		const question = await futureQuestion({ title: name, displayValueMin: min, displayValueMax: max, numTicks: ticks })
		await createQuestion(client, question, ['Lower', 'Upper'])
		const id = getQuestionId(question, ['Lower', 'Upper'])
		const answer = tick + 1n
		assert.strictEqual(await readAnswerLabel(client, id, answer), label)
		assert.strictEqual(await isMalformedAnswerOption(client, id, answer), false)
	})

	test.each([
		{ name: 'zero page size returns no entries', start: 0n, count: 0n, expected: [] },
		{ name: 'start at the end returns no entries', start: 2n, count: 1n, expected: [] },
		{ name: 'maximum start does not overflow', start: MAX_UINT256, count: MAX_UINT256, expected: [] },
		{ name: 'maximum count clamps to the remaining entries', start: 1n, count: MAX_UINT256, expected: [1] },
		{ name: 'partial final pages contain no padding', start: 1n, count: 5n, expected: [1] },
	])('closed candidate: $name', async ({ name, start, count, expected }) => {
		const question = await futureQuestion({ title: name })
		const labels = ['Yes', 'No']
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		const address = getInfraContractAddresses().zoltarQuestionData
		const secondQuestion = { ...question, title: `${name} second` }
		await createQuestion(client, secondQuestion, labels)
		const questionIds = [id, getQuestionId(secondQuestion, labels)]
		const ids = await client.readContract({ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address, functionName: 'getQuestions', args: [start, count] })
		assert.deepStrictEqual(
			ids,
			expected.map(index => questionIds[index]),
		)
	})

	test('unknown question metadata rejects missing IDs while registered zero dates and explicit labels remain valid', async () => {
		const question = await futureQuestion({ title: 'Zero date', startTime: 0n, endTime: 0n, numTicks: 2n, displayValueMax: 10n })
		const id = getQuestionId(question, ['Lower', 'Upper'])
		const end = () => client.readContract({ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: getInfraContractAddresses().zoltarQuestionData, functionName: 'getQuestionEndDate', args: [id] })
		await assert.rejects(end(), /Question does not exist/)
		await assert.rejects(readOrdinaryLabels(client, id), /Question does not exist/)
		await createQuestion(client, question, ['Lower', 'Upper'])
		expect(await end()).toBe(0n)
		expect(await readOrdinaryLabels(client, id)).toEqual(['Lower', 'Upper'])
	})

	test('#1390 scalar ticks remain identifiable when display values collide', async () => {
		const question = await futureQuestion({ title: 'Sub-unit tick spacing', displayValueMax: 1n, numTicks: 2n })
		await createQuestion(client, question, ['Lower', 'Upper'])
		const id = getQuestionId(question, ['Lower', 'Upper'])
		const labels = await Promise.all([0n, 1n, 2n].map(tick => readAnswerLabel(client, id, tick + 1n)))
		assert.strictEqual(new Set(labels).size, 3)
	})

	test('can make categorical question', async () => {
		const outcomeLabels = ['Yes', 'No']
		const testCategoricalQuestion = await futureQuestion({ title: 'test categorical question', description: 'test categorical description' })

		const createHash = await createQuestion(client, testCategoricalQuestion, outcomeLabels)
		const questionId = getQuestionId(testCategoricalQuestion, outcomeLabels)
		const fetchedOutcomeLabels = await readOrdinaryLabels(client, questionId)
		const data = await getQuestionData(client, questionId)
		const createReceipt = await client.waitForTransactionReceipt({ hash: createHash })
		const questionDataAddress = getInfraContractAddresses().zoltarQuestionData
		const createdLog = createReceipt.logs
			.filter(log => log.address.toLowerCase() === questionDataAddress.toLowerCase())
			.map(log =>
				decodeEventLog({
					abi: ZoltarQuestionData_ZoltarQuestionData.abi,
					data: log.data,
					topics: log.topics,
				}),
			)
			.find(log => log.eventName === 'QuestionCreated')
		if (createdLog === undefined) throw new Error('missing QuestionCreated log')
		const createdTimestamp = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'questionCreatedTimestamp',
			address: questionDataAddress,
			args: [questionId],
		})
		assert.strictEqual(data.title, testCategoricalQuestion.title, 'title mismatch')
		assert.strictEqual(data.description, testCategoricalQuestion.description, 'description mismatch')
		assert.strictEqual(data.startTime, testCategoricalQuestion.startTime, 'startTime mismatch')
		assert.strictEqual(data.endTime, testCategoricalQuestion.endTime, 'endTime mismatch')
		assert.strictEqual(data.numTicks, testCategoricalQuestion.numTicks, 'numTicks mismatch')
		assert.ok(areEqualArrays(fetchedOutcomeLabels, outcomeLabels), 'outcomeLabels mismatch')
		assert.strictEqual(data.displayValueMin, testCategoricalQuestion.displayValueMin, 'displayValueMin mismatch')
		assert.strictEqual(data.displayValueMax, testCategoricalQuestion.displayValueMax, 'displayValueMax mismatch')
		assert.strictEqual(data.answerUnit, testCategoricalQuestion.answerUnit, 'answerUnit mismatch')
		assert.strictEqual(createdLog.args.questionId, questionId, 'QuestionCreated should identify the question')
		assert.strictEqual(createdLog.args.createdTimestamp, createdTimestamp, 'QuestionCreated should expose the stored creation timestamp')
		assert.strictEqual(createdLog.args.questionData.title, data.title, 'QuestionCreated should expose the stored title')
		assert.strictEqual(createdLog.args.questionData.description, data.description, 'QuestionCreated should expose the stored description')
		assert.strictEqual(createdLog.args.questionData.startTime, data.startTime, 'QuestionCreated should expose the stored start time')
		assert.strictEqual(createdLog.args.questionData.endTime, data.endTime, 'QuestionCreated should expose the stored end time')
		assert.strictEqual(createdLog.args.questionData.numTicks, data.numTicks, 'QuestionCreated should expose the stored tick count')
		assert.strictEqual(createdLog.args.questionData.displayValueMin, data.displayValueMin, 'QuestionCreated should expose the stored display minimum')
		assert.strictEqual(createdLog.args.questionData.displayValueMax, data.displayValueMax, 'QuestionCreated should expose the stored display maximum')
		assert.strictEqual(createdLog.args.questionData.answerUnit, data.answerUnit, 'QuestionCreated should expose the stored answer unit')
		assert.deepStrictEqual(Array.from(createdLog.args.outcomeOptions), fetchedOutcomeLabels, 'QuestionCreated should expose the stored outcome labels')

		assert.ok(!(await isMalformedAnswerOption(client, questionId, 0n)), 'invalid is valid')
		assert.ok(!(await isMalformedAnswerOption(client, questionId, 1n)), 'Yes is valid')
		assert.ok(!(await isMalformedAnswerOption(client, questionId, 2n)), 'No is valid')
		assert.ok(await isMalformedAnswerOption(client, questionId, 3n), 'does not exist')

		assert.strictEqual(await readAnswerLabel(client, questionId, 0n), 'Invalid', 'invalid is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, 1n), 'Yes', 'Yes is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, 2n), 'No', 'No is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, 3n), 'Malformed', 'does not exist')
	})

	test('combinatorial answers cover every three-way split once, with exclusive Invalid', async () => {
		const labels = sortStringArrayByKeccak(['Alpha', 'Beta', 'Gamma'])
		const question = await futureQuestion({ title: 'Three-way split', numTicks: 4n })
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		const encode = (weights: bigint[]) => client.readContract({ ...contract, functionName: 'encodeAnswer', args: [id, weights] })
		const decode = (answer: bigint) => readWeights(client, id, answer, 3)
		expect(await encode([4n, 0n, 0n, 0n])).toBe(0n)
		expect(await decode(0n)).toEqual([4n, 0n, 0n, 0n])
		let answer = 0n
		for (let first = 4n; first >= 0n; first--) {
			for (let second = 4n - first; second >= 0n; second--) {
				const weights = [0n, first, second, 4n - first - second]
				answer++
				expect(await encode(weights)).toBe(answer)
				expect(await decode(answer)).toEqual(weights)
				expect(encodeAnswer(4n, weights)).toBe(answer)
				expect(decodeAnswer(4n, 3, answer)).toEqual(weights)
				expect(await readAnswerLabel(client, id, answer)).toBe(formatDistribution(labels, 4n, answer))
				expect(await client.readContract({ ...contract, functionName: 'getOutcomeWeight', args: [id, answer, 2n] })).toBe(second)
			}
		}
		expect(answer).toBe(15n)
		expect(await isMalformedAnswerOption(client, id, 16n)).toBe(true)
		await expect(decode(16n)).rejects.toThrow('Malformed answer')
		for (const bad of [
			[1n, 1n, 1n, 1n],
			[0n, 1n, 0n, 0n],
			[0n, 0n, 4n, 1n],
			[0n, 4n],
		])
			await expect(encode(bad)).rejects.toThrow()
		await expect(createQuestion(client, { ...question, numTicks: 0n }, labels)).rejects.toThrow('numTicks must be positive')
		await expect(createQuestion(client, question, ['Only'])).rejects.toThrow('at least two outcomes')
	})

	test('question shape and individual outcome weights match the full vector, including early exits and full-width answers', async () => {
		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		const shape = (id: bigint) => client.readContract({ ...contract, functionName: 'getQuestionShape', args: [id] })
		await expect(shape(0n)).rejects.toThrow('Question does not exist')
		let seed = 120937n
		for (const [count, numTicks] of [
			[2, 1n],
			[5, 1n],
			[2, 30n],
			[2, MAX_UINT256 - 1n],
			[3, 5n],
			[3, 1n << 128n],
			[8, 2n],
			[15, 3n],
			[25, 6n],
			[6, 1024n],
			[7, 100000n],
		] as const) {
			const hasDisplayRange = numTicks === MAX_UINT256 - 1n
			const labels = hasDisplayRange ? ['Lower', 'Upper'] : sortStringArrayByKeccak(Array.from({ length: count }, (_, i) => 'Choice ' + i))
			const question = await futureQuestion({ title: 'Outcome weight lookup ' + count + '/' + numTicks, numTicks, displayValueMax: hasDisplayRange ? 100n : 0n })
			const id = getQuestionId(question, labels)
			await createQuestion(client, question, labels)
			const maximum = maxAnswer(numTicks, count)
			expect(await shape(id)).toEqual({ outcomeCount: BigInt(count), numTicks, maxAnswer: maximum, hasDisplayRange })
			const weight = (answer: bigint, index: number) => client.readContract({ ...contract, functionName: 'getOutcomeWeight', args: [id, answer, BigInt(index)] })
			await expect(weight(0n, count + 1)).rejects.toThrow('Unknown outcome')
			if (maximum < MAX_UINT256) await expect(weight(maximum + 1n, 0)).rejects.toThrow('Malformed answer')
			const ranks = new Set([0n, 1n, 2n, maximum / 2n, maximum - 1n, maximum])
			if (numTicks === 2n) for (let rank = 1n; rank <= maximum; rank++) ranks.add(rank)
			if (count === 3 && numTicks > 5n) {
				for (const suffix of [numTicks - 1n, numTicks]) {
					const triangle = (suffix * (suffix + 1n)) / 2n
					for (const answer of [triangle, triangle + 1n, triangle + 2n]) ranks.add(answer)
				}
			}
			for (let i = 0; i < 10; i++) {
				seed = (1664525n * seed + 1013904223n) % (1n << 32n)
				ranks.add((seed * maximum) >> 32n)
			}
			for (const answer of ranks) {
				const vector = decodeAnswer(numTicks, count, answer)
				expect(vector.reduce((sum, value) => sum + value, 0n)).toBe(numTicks)
				expect(vector[0]).toBe(answer === 0n ? numTicks : 0n)
				expect(await client.readContract({ ...contract, functionName: 'encodeAnswer', args: [id, vector] })).toBe(answer)
				expect(await Promise.all(vector.map((_, i) => weight(answer, i)))).toEqual([...vector])
			}
		}
	})

	test('accepts the last four-outcome denominator fitting uint256 and rejects the next', async () => {
		const labels = sortStringArrayByKeccak(['A', 'B', 'C', 'D'])
		const ticks = 88567974649812873577190200n
		const question = await futureQuestion({ title: 'Capacity boundary', numTicks: ticks })
		const id = getQuestionId(question, labels)
		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		await createQuestion(client, question, labels)
		const maximum = ((ticks + 1n) * (ticks + 2n) * (ticks + 3n)) / 6n
		expect(await client.readContract({ ...contract, functionName: 'maxAnswer', args: [id] })).toBe(maximum)
		for (const answer of [1n, 2n, 1n << 255n, maximum - 1n, maximum]) {
			const weights = await readWeights(client, id, answer, 4)
			expect(weights).toEqual(decodeAnswer(ticks, 4, answer))
			expect(await client.readContract({ ...contract, functionName: 'encodeAnswer', args: [id, weights] })).toBe(answer)
		}
		expect(await isMalformedAnswerOption(client, id, maximum + 1n)).toBe(true)
		await expect(createQuestion(client, { ...question, numTicks: ticks + 1n }, labels)).rejects.toThrow('Answer count exceeds uint256')
	})

	test('decodes across the binary search and adjacent coefficient boundary', async () => {
		const labels = sortStringArrayByKeccak(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'])
		const ticks = 2048n
		const question = await futureQuestion({ title: 'Mixed suffix searches', numTicks: ticks })
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		for (const suffix of [1n, 1023n, 1024n, 1025n, 2048n]) {
			const vector = [0n, ticks - suffix, 0n, suffix / 2n, 0n, suffix - suffix / 2n]
			const answer = encodeAnswer(ticks, vector)
			expect(await readWeights(client, id, answer, 5)).toEqual(vector)
			expect(await client.readContract({ ...contract, functionName: 'encodeAnswer', args: [id, vector] })).toBe(answer)
		}
	})

	test('individual labels, scalar values and repeated sparse ticks use the registered indices', async () => {
		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		const label = (id: bigint, index: bigint) => client.readContract({ ...contract, functionName: 'getOutcomeLabel', args: [id, index] })
		const value = (id: bigint, answer: bigint) => client.readContract({ ...contract, functionName: 'getScalarValue', args: [id, answer] })
		await expect(label(0n, 0n)).rejects.toThrow('Question does not exist')
		await expect(label(0n, 1n)).rejects.toThrow('Question does not exist')
		await expect(client.readContract({ ...contract, functionName: 'encodeAnswer', args: [0n, []] })).rejects.toThrow('Question does not exist')
		await expect(value(0n, 1n)).rejects.toThrow('Question does not exist')
		const labels = sortStringArrayByKeccak(Array.from({ length: 260 }, (_, i) => 'Team ' + i))
		const question = await futureQuestion({ title: 'Wide distribution', numTicks: 9n })
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		expect(await label(id, 0n)).toBe('Invalid')
		expect(labels[0]).toBe(await label(id, 1n))
		expect(labels[259]).toBe(await label(id, 260n))
		await expect(label(id, 261n)).rejects.toThrow('Unknown outcome')
		await expect(value(id, 1n)).rejects.toThrow('Not a scalar question')
		const weights = Array<bigint>(261).fill(0n)
		weights[2] = 2n
		weights[155] = 4n
		weights[260] = 3n
		const answer = encodeAnswer(9n, weights)
		for (const index of [0, 1, 2, 3, 154, 155, 156, 259, 260]) {
			expect(weights[index]).toBe(await client.readContract({ ...contract, functionName: 'getOutcomeWeight', args: [id, answer, BigInt(index)] }))
		}
		const range = await futureQuestion({ title: 'Signed floor', numTicks: 3n, displayValueMin: -2n, displayValueMax: 2n })
		const endpoints = ['Lower', 'Upper']
		await createQuestion(client, range, endpoints)
		const scalarId = getQuestionId(range, endpoints)
		await expect(value(scalarId, 0n)).rejects.toThrow('Invalid has no scalar value')
		await expect(value(scalarId, 5n)).rejects.toThrow('Malformed answer')
		expect(await value(scalarId, 2n)).toBe(-1n)
	})

	test('requires explicit ordered endpoints for range metadata', async () => {
		const question = await futureQuestion({ title: 'Explicit endpoints', numTicks: 10n, displayValueMax: 10n })
		await expect(createQuestion(client, question, [])).rejects.toThrow('at least two outcomes')
		await expect(createQuestion(client, question, ['Upper', 'Lower'])).rejects.toThrow('Range metadata requires Lower and Upper')
		await expect(createQuestion(client, question, ['Lower', 'Other'])).rejects.toThrow('Range metadata requires Lower and Upper')
		const labels = ['Lower', 'Upper']
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		expect(await readOrdinaryLabels(client, id)).toEqual(labels)
		expect(await readWeights(client, id, 8n, 2)).toEqual([0n, 3n, 7n])
	})

	test('can make scalar question', async () => {
		const testScalarQuestion = await futureQuestion({ title: 'test scalar question', description: 'test scalar description', numTicks: 1000n, outcomeLabels: ['Lower', 'Upper'], displayValueMin: -500n * 10n ** 18n, displayValueMax: 500n * 10n ** 18n, answerUnit: 'km' })

		await createQuestion(client, testScalarQuestion, ['Lower', 'Upper'])
		const questionId = getQuestionId(testScalarQuestion, ['Lower', 'Upper'])
		const canonical = 1n
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, canonical), false)
		for (let bit = 240n; bit < 255n; bit++) {
			const reserved = canonical | (1n << bit)
			assert.strictEqual(await isMalformedAnswerOption(client, questionId, reserved), true)
			assert.strictEqual(await readAnswerLabel(client, questionId, reserved), 'Malformed')
		}
		const data = await getQuestionData(client, questionId)
		const fetchedOutcomeLabels = await readOrdinaryLabels(client, questionId)
		assert.strictEqual(data.title, testScalarQuestion.title, 'title mismatch')
		assert.strictEqual(data.description, testScalarQuestion.description, 'description mismatch')
		assert.strictEqual(data.startTime, testScalarQuestion.startTime, 'startTime mismatch')
		assert.strictEqual(data.endTime, testScalarQuestion.endTime, 'endTime mismatch')
		assert.strictEqual(data.numTicks, testScalarQuestion.numTicks, 'numTicks mismatch')
		assert.ok(areEqualArrays(fetchedOutcomeLabels, testScalarQuestion.outcomeLabels), 'outcomeLabels mismatch')
		assert.strictEqual(data.displayValueMin, testScalarQuestion.displayValueMin, 'displayValueMin mismatch')
		assert.strictEqual(data.displayValueMax, testScalarQuestion.displayValueMax, 'displayValueMax mismatch')
		assert.strictEqual(data.answerUnit, testScalarQuestion.answerUnit, 'answerUnit mismatch')

		assert.strictEqual(await readAnswerLabel(client, questionId, 0n), 'Invalid', 'should be invalid')
		assert.strictEqual(await readAnswerLabel(client, questionId, 1n << 255n), 'Malformed', 'should be Malformed')
		assert.strictEqual(await readAnswerLabel(client, questionId, 1n), '-500 km', 'bottom is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, testScalarQuestion.numTicks + 1n), '500 km', 'top is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, testScalarQuestion.numTicks / 2n + 1n), '0 km', 'Middle is valid')
		assert.strictEqual(await readAnswerLabel(client, questionId, testScalarQuestion.numTicks + 2n), 'Malformed', 'Overflow')
	})

	test('scalar outcome labels match shared TypeScript renderer fixtures', async () => {
		const questionIdsByName = await createScalarParityQuestionIds()
		for (const fixture of SCALAR_PARITY_LABEL_FIXTURES) {
			const question = getScalarParityQuestion(fixture.questionName)
			const questionId = getScalarParityQuestionId(questionIdsByName, fixture.questionName)
			const answer = getScalarParityOutcomeIndex(question, fixture.tickIndex)
			assert.strictEqual(formatScalarParityLabel(question, fixture.tickIndex), fixture.expectedLabel, `${fixture.name} fixture label should be internally consistent`)
			assert.strictEqual(await readAnswerLabel(client, questionId, answer), fixture.expectedLabel, `${fixture.name} contract label mismatch`)
		}
	})

	test('scalar answer encoding fixtures match shared TypeScript renderer model', async () => {
		const questionIdsByName = await createScalarParityQuestionIds()
		for (const fixture of SCALAR_PARITY_ENCODING_FIXTURES) {
			const question = getScalarParityQuestion(fixture.questionName)
			const questionId = getScalarParityQuestionId(questionIdsByName, fixture.questionName)
			const answer = fixture.answer
			assert.deepStrictEqual(describeScalarParityOutcomeIndex(question, answer), fixture.expectedDescriptor, `${fixture.name} descriptor fixture mismatch`)
			assert.strictEqual(formatScalarParityOutcomeName(question, answer), fixture.expectedLabel, `${fixture.name} expected name fixture mismatch`)
			await assertScalarContractMatchesParityModel(questionId, question, answer, fixture.name)
		}
	})

	test('fuzzes scalar answer encoding against the shared TypeScript renderer model', async () => {
		const questionIdsByName = await createScalarParityQuestionIds()
		let seed = 0x5ca1ab1ef00dn
		for (const question of SCALAR_PARITY_QUESTIONS) {
			const questionId = getScalarParityQuestionId(questionIdsByName, question.name)
			for (const answer of getScalarEncodingFuzzSamples(question, seed)) {
				await assertScalarContractMatchesParityModel(questionId, question, answer, `${question.name} fuzz sample ${seed.toString(16)}`)
				seed = advanceScalarEncodingFuzzState(seed)
			}
		}
	})

	test('scalar answers with high bits beyond the valid range are malformed', async () => {
		const testScalarQuestion = await futureQuestion({ title: 'scalar high bits', description: 'scalar high bits', numTicks: 1000n, displayValueMax: 1000n, answerUnit: 'unit' })
		await createQuestion(client, testScalarQuestion, ['Lower', 'Upper'])
		const questionId = getQuestionId(testScalarQuestion, ['Lower', 'Upper'])

		const canonicalScalarAnswer = 400n + 1n
		const aliasedScalarAnswer = withScalarHighBits(canonicalScalarAnswer, 0x1234n)
		const canonicalInvalidAnswer = 0n
		const aliasedInvalidAnswer = withScalarHighBits(canonicalInvalidAnswer, 0x7fffn)
		const canonicalScalarLabel = await readAnswerLabel(client, questionId, canonicalScalarAnswer)

		assert.strictEqual(await isMalformedAnswerOption(client, questionId, canonicalScalarAnswer), false, 'canonical scalar answer should remain valid')
		assert.notStrictEqual(canonicalScalarLabel, 'Malformed', 'canonical scalar answer should keep a non-malformed label')
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, aliasedScalarAnswer), true, 'scalar alias with high bits should be malformed')
		assert.strictEqual(await readAnswerLabel(client, questionId, aliasedScalarAnswer), 'Malformed', 'scalar alias with high bits should render as malformed')
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, aliasedInvalidAnswer), true, 'invalid alias with high bits should be malformed')
		assert.strictEqual(await readAnswerLabel(client, questionId, aliasedInvalidAnswer), 'Malformed', 'invalid alias with high bits should render as malformed')
		assert.strictEqual(await readAnswerLabel(client, questionId, canonicalInvalidAnswer), 'Invalid', 'canonical invalid answer should remain available')
	})

	test('accepts scalar questions at the uint256 encoding boundary', async () => {
		const maxScalarNumTicks = MAX_UINT256 - 1n
		const testScalarQuestion = await futureQuestion({ title: 'Boundary Scalar', description: 'boundary scalar encoding', numTicks: maxScalarNumTicks, outcomeLabels: ['Lower', 'Upper'], displayValueMax: 1n })
		await createQuestion(client, testScalarQuestion, ['Lower', 'Upper'])
		const questionId = getQuestionId(testScalarQuestion, ['Lower', 'Upper'])

		const contract = { address: getInfraContractAddresses().zoltarQuestionData, abi: ZoltarQuestionData_ZoltarQuestionData.abi }
		expect(await client.readContract({ ...contract, functionName: 'maxAnswer', args: [questionId] })).toBe(MAX_UINT256)
		for (const answer of [0n, 1n, 1n << 255n, MAX_UINT256]) {
			const vector = decodeAnswer(maxScalarNumTicks, 2, answer)
			expect(await readWeights(client, questionId, answer, 2)).toEqual(vector)
			expect(await client.readContract({ ...contract, functionName: 'encodeAnswer', args: [questionId, vector] })).toBe(answer)
		}
		await expect(client.readContract({ ...contract, functionName: 'encodeAnswer', args: [questionId, [0n, MAX_UINT256, MAX_UINT256]] })).rejects.toThrow('Weights exceed numTicks')
		assert.strictEqual(await readAnswerLabel(client, questionId, 1n), '0', 'bottom endpoint should remain encodable at the boundary')
		assert.strictEqual(await readAnswerLabel(client, questionId, maxScalarNumTicks + 1n), '0.000000000000000001', 'top endpoint should remain encodable at the boundary')
	})

	test('distinct scalar ticks closer than one display unit receive distinct names (#1390)', async () => {
		const question = await futureQuestion({ title: 'Sub-unit tick spacing', displayValueMin: 0n, displayValueMax: 1n, numTicks: 2n, answerUnit: '' })
		await createQuestion(client, question, ['Lower', 'Upper'])
		const questionId = getQuestionId(question, ['Lower', 'Upper'])
		const labels = await Promise.all([0n, 1n, 2n].map(tick => readAnswerLabel(client, questionId, tick + 1n)))
		assert.deepStrictEqual(labels, ['0', '0 (tick 1 of 2)', '0.000000000000000001'], 'only the inexact interior tick carries its index')
		assert.strictEqual(new Set(labels).size, 3)
		const parityQuestion = { name: 'sub-unit', answerUnit: '', displayValueMin: 0n, displayValueMax: 1n, numTicks: 2n }
		assert.deepStrictEqual(
			[0n, 1n, 2n].map(tick => formatScalarParityLabel(parityQuestion, tick)),
			labels,
			'the shared renderer names the same ticks identically',
		)

		const withUnit = await futureQuestion({ title: 'Sub-unit tick spacing with unit', displayValueMin: 0n, displayValueMax: 2n, numTicks: 3n, answerUnit: 'km' })
		await createQuestion(client, withUnit, ['Lower', 'Upper'])
		const unitLabels = await Promise.all([0n, 1n, 2n, 3n].map(tick => readAnswerLabel(client, getQuestionId(withUnit, ['Lower', 'Upper']), tick + 1n)))
		assert.deepStrictEqual(unitLabels, ['0 km', '0 km (tick 1 of 3)', '0.000000000000000001 km (tick 2 of 3)', '0.000000000000000002 km'])
	})

	test('unknown question answers revert until registration (#1391, #1755)', async () => {
		const question = await futureQuestion({ title: 'Unregistered scalar getter fixture', numTicks: 2n, displayValueMax: 10n })
		const questionId = getQuestionId(question, ['Lower', 'Upper'])
		const highBitOnly = 1n << 255n
		for (const answer of [0n, highBitOnly, 1n, 1n << 240n, 2n]) {
			await assert.rejects(isMalformedAnswerOption(client, questionId, answer), /Question does not exist/)
			await assert.rejects(readAnswerLabel(client, questionId, answer), /Question does not exist/)
		}
		await createQuestion(client, question, ['Lower', 'Upper'])
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, 0n), false, 'the canonical Invalid answer stays well formed')
		assert.strictEqual(await readAnswerLabel(client, questionId, 0n), 'Invalid')
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, 2n), false, 'once registered, the midpoint is valid')
		assert.strictEqual(await isMalformedAnswerOption(client, questionId, highBitOnly), true, 'an out-of-range answer is malformed for the registered question')
	})

	test('rejects scalar questions whose numTicks exceeds the uint256 answer encoding range', async () => {
		const tooLargeNumTicks = MAX_UINT256
		const testScalarQuestion = await futureQuestion({ title: 'Too Large Scalar', description: 'too many ticks for uint256 encoding', numTicks: tooLargeNumTicks, outcomeLabels: ['Lower', 'Upper'], displayValueMax: 1n })

		await assert.rejects(createQuestion(client, testScalarQuestion, ['Lower', 'Upper']), /Answer count exceeds uint256/)
	})

	test('getScalarValue interpolates across the full int256 range without overflow', async () => {
		const int256Max = (1n << 255n) - 1n
		const int256Min = -(1n << 255n)
		const question = await futureQuestion({ title: 'extreme range overflow', numTicks: 1000n, displayValueMin: int256Min, displayValueMax: int256Max })
		await createQuestion(client, question, ['Lower', 'Upper'])
		const questionId = getQuestionId(question, ['Lower', 'Upper'])
		for (const tick of [0n, 1n, 500n, 999n, 1000n]) {
			const expected = int256Min + (tick * (int256Max - int256Min)) / question.numTicks
			expect(await getScalarValue(client, questionId, tick + 1n)).toBe(expected)
		}
		const name = await readAnswerLabel(client, questionId, 2n)
		assert.ok(name !== 'Malformed' && name !== 'Invalid', 'should return valid outcome name')
	})

	test('negative scalar values retain their sign and precision through Solidity formatting', async () => {
		const unit = 10n ** 18n
		const question = await futureQuestion({ title: 'Temperature', numTicks: 8n, displayValueMin: -3n * unit, displayValueMax: unit, answerUnit: '°C' })
		const labels = ['Lower', 'Upper']
		await createQuestion(client, question, labels)
		const id = getQuestionId(question, labels)
		const address = await deployContract(client, encodeDeployData({ abi: formatter.abi, bytecode: `0x${formatter.evm.bytecode.object}` }))
		for (const [answer, expected, text] of [
			[1n, -3n * unit, '-3'],
			[2n, (-5n * unit) / 2n, '-2.5'],
			[6n, -unit / 2n, '-0.5'],
			[7n, 0n, '0'],
			[8n, unit / 2n, '0.5'],
		] as const) {
			const value = await getScalarValue(client, id, answer)
			expect(value).toBe(expected)
			expect(await client.readContract({ address, abi: formatter.abi, functionName: 'intToDecimalString', args: [value, 18n] })).toBe(text)
		}
	})

	test('getScalarValue handles int256 min without reverting', async () => {
		const int256Min = -(1n << 255n)
		const question = await futureQuestion({ title: 'int256 min', numTicks: 1000n, displayValueMin: int256Min, displayValueMax: int256Min + 1000n })
		await createQuestion(client, question, ['Lower', 'Upper'])
		const questionId = getQuestionId(question, ['Lower', 'Upper'])
		const answer = 1n
		expect(await getScalarValue(client, questionId, answer)).toBe(int256Min)
		const name = await readAnswerLabel(client, questionId, answer)
		assert.ok(name.length > 0, 'should return a formatted scalar outcome')
	})

	test('createQuestion rejects duplicate outcome options', async () => {
		const question = await futureQuestion({ title: 'Test Duplicates', description: 'Testing uniqueness' })
		// Duplicate entries: ['Yes', 'Yes']
		await assert.rejects(createQuestion(client, question, ['Yes', 'Yes']), { message: /Outcome labels must be unique ignoring case/i })
		// Duplicate entries with more options
		await assert.rejects(createQuestion(client, question, ['Yes', 'No', 'Yes']), { message: /descending sorted order/i })
	})

	test('createQuestion rejects questions whose end time is before the start time', async () => {
		const currentTime = await mockWindow.getTime()
		const question = {
			title: 'Impossible timeline',
			description: '',
			startTime: currentTime + 200000n,
			endTime: currentTime + 100000n,
			numTicks: 1n,
			displayValueMin: 0n,
			displayValueMax: 0n,
			answerUnit: '',
		}

		await assert.rejects(createQuestion(client, question, ['Yes', 'No']), { message: /question end time must be on or after the start time/i })
	})

	test('createQuestion reports duplicate, malformed scalar, and empty-label guards precisely', async () => {
		const currentTime = await mockWindow.getTime()
		const categoricalQuestion = {
			title: 'explicit question guard coverage',
			description: '',
			startTime: currentTime + 100000n,
			endTime: currentTime + 200000n,
			numTicks: 1n,
			displayValueMin: 0n,
			displayValueMax: 0n,
			answerUnit: '',
		}
		const outcomes = sortStringArrayByKeccak(['Yes', 'No'])
		await createQuestion(client, categoricalQuestion, outcomes)
		await assert.rejects(createQuestion(client, categoricalQuestion, outcomes), {
			message: /Question already exists and cannot be created twice/,
		})
		await assert.rejects(createQuestion(client, { ...categoricalQuestion, title: 'empty label guard' }, ['', 'Yes']), {
			message: /Outcome label must use 1-64 printable ASCII characters with single interior spaces/,
		})

		const scalarQuestion = {
			...categoricalQuestion,
			title: 'scalar guard coverage',
			numTicks: 0n,
			displayValueMax: 1n,
		}
		await assert.rejects(createQuestion(client, { ...scalarQuestion, numTicks: 1n, displayValueMax: -1n }, ['Lower', 'Upper']), {
			message: /Scalar question display max must be greater than display min/,
		})
		await assert.rejects(createQuestion(client, scalarQuestion, ['Lower', 'Upper']), {
			message: /Question numTicks must be positive/,
		})
	})

	test('canonical ordering hashes lowercase label bytes while preserving spelling', async () => {
		const question = await futureQuestion({ title: 'Case-independent ordering' })
		const labels = ['Beta', 'Alpha', 'ZETA', '10']
		await createQuestion(client, question, labels)
		assert.deepStrictEqual(await readOrdinaryLabels(client, getQuestionId(question, labels)), labels)
		assert.deepStrictEqual(sortStringArrayByKeccak(['Alpha', '10', 'Beta', 'ZETA']), labels)
	})

	test('createQuestion enforces binary outcome order', async () => {
		const question = await futureQuestion({ title: 'Test Binary Order', description: 'Testing binary order requirement' })
		// Correct order ['Yes','No'] is accepted
		assert.ok(areEqualArrays(sortStringArrayByKeccak(['Yes', 'No']), ['Yes', 'No']), 'sorting mismatch')
		await createQuestion(client, question, ['Yes', 'No'])
		const questionId1 = getQuestionId(question, ['Yes', 'No'])
		const labels1 = await readOrdinaryLabels(client, questionId1)
		assert.deepStrictEqual(labels1, ['Yes', 'No'], 'binary outcome labels should match')

		// Reversed order ['No','Yes'] should be rejected
		await assert.rejects(createQuestion(client, question, ['No', 'Yes']), { message: /outcome option hashes must be provided in descending sorted order/i })
	})

	test('createQuestion rejects unsorted non-binary outcome options', async () => {
		const question = await futureQuestion({ title: 'Test Invalid Order', description: 'Testing unsorted options' })

		const unsortedOutcomes = ['Apple', 'Banana', 'Cherry']
		assert.ok(!areEqualArrays(sortStringArrayByKeccak(unsortedOutcomes), unsortedOutcomes), 'test inputs must be intentionally unsorted')
		await assert.rejects(createQuestion(client, question, unsortedOutcomes), { message: /outcome option hashes must be provided in descending sorted order/i })
	})

	test('createQuestion accepts unique outcome options once sorted into the contract order', async () => {
		const question = await futureQuestion({ title: 'Test Valid', description: 'Testing valid options' })
		// Sort arbitrary input before submission.
		await createQuestion(client, question, sortStringArrayByKeccak(['Apple', 'Banana', 'Cherry']))
		const questionId = getQuestionId(question, sortStringArrayByKeccak(['Apple', 'Banana', 'Cherry']))
		const labels = await readOrdinaryLabels(client, questionId)
		assert.deepStrictEqual(labels, sortStringArrayByKeccak(['Apple', 'Banana', 'Cherry']), 'outcome labels should match')

		// Binary outcome ['Yes','No'] is also accepted
		await createQuestion(client, question, ['Yes', 'No'])
		const questionId2 = getQuestionId(question, ['Yes', 'No'])
		const labels2 = await readOrdinaryLabels(client, questionId2)
		assert.deepStrictEqual(labels2, ['Yes', 'No'], 'binary outcome labels should match')
	})

	test('getQuestionsByIds preserves order, duplicates and signed fields and flags missing IDs individually', async () => {
		const registry = { abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: getInfraContractAddresses().zoltarQuestionData }
		const batch = (ids: bigint[]) => client.readContract({ ...registry, functionName: 'getQuestionsByIds', args: [ids] })
		const binary = await futureQuestion({ title: 'Binary', startTime: 0n, endTime: 0n })
		const scalar = await futureQuestion({ title: 'Temperature', description: 'Daily low in degrees Celsius at the weather station', numTicks: 10n, displayValueMin: -5n * 10n ** 18n, displayValueMax: 5n * 10n ** 18n, answerUnit: '°C' })
		const binaryId = getQuestionId(binary, ['Yes', 'No'])
		const scalarId = getQuestionId(scalar, ['Lower', 'Upper'])
		expect(await batch([])).toEqual([])
		await createQuestion(client, binary, ['Yes', 'No'])
		const createdAt = (id: bigint) => client.readContract({ ...registry, functionName: 'questionCreatedTimestamp', args: [id] })
		const binaryResult = { exists: true, createdAt: await createdAt(binaryId), outcomeCount: 2n, question: binary }
		const missing = { exists: false, createdAt: 0n, outcomeCount: 0n, question: { title: '', description: '', startTime: 0n, endTime: 0n, numTicks: 0n, displayValueMin: 0n, displayValueMax: 0n, answerUnit: '' } }
		expect(await batch([binaryId, scalarId, binaryId])).toEqual([binaryResult, missing, binaryResult])
		expect(await batch([scalarId, scalarId])).toEqual([missing, missing])
		await createQuestion(client, scalar, ['Lower', 'Upper'])
		const scalarResult = { exists: true, createdAt: await createdAt(scalarId), outcomeCount: 2n, question: scalar }
		const labels = sortStringArrayByKeccak(['Alpha', 'Beta', 'Gamma'])
		const distribution = await futureQuestion({ title: 'Three teams', numTicks: 10n })
		await createQuestion(client, distribution, labels)
		const distributionId = getQuestionId(distribution, labels)
		const distributionResult = { exists: true, createdAt: await createdAt(distributionId), outcomeCount: 3n, question: distribution }
		expect(await batch([scalarId, binaryId, distributionId, scalarId])).toEqual([scalarResult, binaryResult, distributionResult, scalarResult])
	})

	test('question pagination returns exact-length pages without zero padding', async () => {
		const question = await futureQuestion({ title: 'Paged Question' })
		const firstOutcomes = sortStringArrayByKeccak(['Alpha', 'Beta', 'Gamma'])
		const secondOutcomes = ['Yes', 'No']
		const secondQuestion = { ...question, title: 'Paged Question 2' }
		await createQuestion(client, question, firstOutcomes)
		await createQuestion(client, secondQuestion, secondOutcomes)
		const firstQuestionId = getQuestionId(question, firstOutcomes)
		const secondQuestionId = getQuestionId(secondQuestion, secondOutcomes)

		const rawQuestionPage = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestions',
			address: getInfraContractAddresses().zoltarQuestionData,
			args: [1n, 5n],
		})
		const maxCountQuestionPage = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestions',
			address: getInfraContractAddresses().zoltarQuestionData,
			args: [0n, MAX_UINT256],
		})

		assert.deepStrictEqual(await readOrdinaryLabels(client, firstQuestionId), firstOutcomes)
		assert.deepStrictEqual(await readOrdinaryLabels(client, secondQuestionId), secondOutcomes)
		const firstPage = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestions',
			address: getInfraContractAddresses().zoltarQuestionData,
			args: [0n, 1n],
		})
		assert.deepStrictEqual([...firstPage, ...rawQuestionPage], maxCountQuestionPage, 'adjacent pages must reconstruct the registry')

		assert.deepStrictEqual(rawQuestionPage, [secondQuestionId], 'question paging should return only the remaining ids')
		assert.deepStrictEqual(maxCountQuestionPage, [firstQuestionId, secondQuestionId], 'question paging should clamp max count to available ids')
	})

	test('question registry, stored data, and malformed classifiers stay coherent across appends', async () => {
		const questionDataAddress = getInfraContractAddresses().zoltarQuestionData
		const initialCount = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestionCount',
			address: questionDataAddress,
			args: [],
		})
		const baseQuestion = await futureQuestion({ title: 'Question registry coherence 1', description: 'persistent registry fixture' })
		const categoricalOutcomes = ['Yes', 'No']
		const secondQuestion = { ...baseQuestion, title: 'Question registry coherence 2' }
		const scalarQuestion = {
			...baseQuestion,
			title: 'Question registry coherence scalar',
			numTicks: 10n,
			displayValueMin: -5n,
			displayValueMax: 5n,
			answerUnit: 'points',
		}
		const firstQuestionId = getQuestionId(baseQuestion, categoricalOutcomes)
		const secondQuestionId = getQuestionId(secondQuestion, categoricalOutcomes)
		const scalarQuestionId = getQuestionId(scalarQuestion, ['Lower', 'Upper'])
		const expectedQuestionIds = [firstQuestionId, secondQuestionId, scalarQuestionId]

		await createQuestion(client, baseQuestion, categoricalOutcomes)
		const firstStoredData = await getQuestionData(client, firstQuestionId)
		const firstStoredOutcomes = await readOrdinaryLabels(client, firstQuestionId)
		await createQuestion(client, secondQuestion, categoricalOutcomes)
		await createQuestion(client, scalarQuestion, ['Lower', 'Upper'])

		const finalCount = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestionCount',
			address: questionDataAddress,
			args: [],
		})
		const appendedQuestionIds = await client.readContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'getQuestions',
			address: questionDataAddress,
			args: [initialCount, finalCount - initialCount],
		})

		assert.strictEqual(finalCount, initialCount + 3n, 'each successful create should append exactly one question id')
		assert.deepStrictEqual(appendedQuestionIds, expectedQuestionIds, 'question ids should be unique and preserve creation order')
		assert.strictEqual(new Set(appendedQuestionIds).size, appendedQuestionIds.length, 'the question registry must not contain duplicate ids')
		assert.deepStrictEqual(await getQuestionData(client, firstQuestionId), firstStoredData, 'later appends must not mutate stored question data')
		assert.deepStrictEqual(await readOrdinaryLabels(client, firstQuestionId), firstStoredOutcomes, 'later appends must not mutate stored outcome labels')

		await assert.rejects(createQuestion(client, baseQuestion, categoricalOutcomes), /Question already exists and cannot be created twice/)
		assert.strictEqual(
			await client.readContract({
				abi: ZoltarQuestionData_ZoltarQuestionData.abi,
				functionName: 'getQuestionCount',
				address: questionDataAddress,
				args: [],
			}),
			finalCount,
			'a rejected duplicate must not change the registry count',
		)

		const classifierSamples = [
			{ questionId: firstQuestionId, answers: [0n, 1n, 2n, 3n] },
			{
				questionId: scalarQuestionId,
				answers: [0n, 5n + 1n, 12n, withScalarHighBits(5n + 1n)],
			},
		]
		for (const sample of classifierSamples) {
			for (const answer of sample.answers) {
				const malformed = await isMalformedAnswerOption(client, sample.questionId, answer)
				const name = await readAnswerLabel(client, sample.questionId, answer)
				assert.strictEqual(name === 'Malformed', malformed, 'the malformed classifier and public answer name must agree')
			}
		}
	})
})
