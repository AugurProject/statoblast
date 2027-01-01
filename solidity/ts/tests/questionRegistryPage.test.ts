import { expect, test } from 'bun:test'
import { createPublicClient, custom, encodeFunctionData, mainnet } from '@zoltar/core-shared/evm/ethereum'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { loadAllZoltarQuestions, loadZoltarQuestionPage } from '@zoltar/ui-zoltar-shared/protocol/zoltar.js'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts, sortStringArrayByKeccak } from '../testSupport/simulator/utils/utilities'
import { ensureZoltarDeployed } from '../testSupport/simulator/utils/contracts/zoltar'
import { ensureInfraDeployed, getInfraContractAddresses } from '../testSupport/simulator/utils/contracts/deployStatoblast'
import { createQuestion, makeQuestion } from '../testSupport/simulator/utils/contracts/zoltarQuestionData'
import { ZoltarQuestionData_ZoltarQuestionData } from '../types/contractArtifact'

const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
const TRANSACTION_GAS_LIMIT = 16_777_216n
// go-ethereum's default eth_call allowance.
const CALL_GAS_LIMIT = 50_000_000n

test('a page of questions with very long descriptions loads through a node that caps eth_call gas', async () => {
	const node = getAnvilWindowEthereum()
	await setupTestAccounts(node)
	const client = createWriteClient(node, TEST_ADDRESSES[0])
	await ensureZoltarDeployed(client)
	await ensureInfraDeployed(client)
	const labels = sortStringArrayByKeccak(['Yes', 'No'])

	const createCappedReader = (gasLimit: bigint) =>
		createPublicClient({
			chain: mainnet,
			transport: custom({
				request: async ({ method, params }) => {
					if (method !== 'eth_call' || !Array.isArray(params)) return await node.request({ method, params })
					const [call, ...rest] = params
					return await node.request({ method, params: [{ ...call, gas: `0x${gasLimit.toString(16)}` }, ...rest] })
				},
			}),
		})

	// Zero bytes are cheap to store but cost as much to read back as any other text.
	const expectedTitles: string[] = []
	for (let index = 0; index < 10; index++) {
		const isLong = index < 6
		const question = { ...makeQuestion(`Question ${index.toString()}`), description: isLong ? '\0'.repeat(129_500) : 'An ordinary description.' }
		expectedTitles.push(question.title)
		if (!isLong) {
			await createQuestion(client, question, labels)
			continue
		}
		const hash = await client.sendTransaction({ to: getInfraContractAddresses().zoltarQuestionData, gas: TRANSACTION_GAS_LIMIT, data: encodeFunctionData({ abi: ZoltarQuestionData_ZoltarQuestionData.abi, functionName: 'createQuestion', args: [question, labels] }) })
		expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success')
	}

	const reader = createCappedReader(CALL_GAS_LIMIT)
	const page = await loadZoltarQuestionPage(reader, 0, 10)
	expect(page.questions.map(question => ('unreadable' in question ? question.questionId : question.title))).toEqual(expectedTitles)
	expect(await loadAllZoltarQuestions(reader)).toHaveLength(10)

	// A node with a much lower cap cannot return even one long question, but the ordinary ones still load.
	const lowCapReader = createCappedReader(5_000_000n)
	const lowCapPage = await loadZoltarQuestionPage(lowCapReader, 0, 10)
	expect(lowCapPage.questions.filter(question => 'unreadable' in question)).toHaveLength(6)
	expect(lowCapPage.questions.flatMap(question => ('unreadable' in question ? [] : [question.title]))).toEqual(expectedTitles.slice(6))
	expect(BigInt(lowCapPage.questions[0]?.questionId ?? 0)).toBe(getQuestionId({ ...makeQuestion('Question 0'), description: '\0'.repeat(129_500) }, labels))
})
