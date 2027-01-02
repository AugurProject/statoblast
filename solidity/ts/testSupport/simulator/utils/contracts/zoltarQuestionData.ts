import { formatDistribution } from '@zoltar/zoltar-shared/questions/constantSum'
import { formatScalarOutcomeIndexLabel, getScalarDisplayValue } from '@zoltar/zoltar-shared/questions/scalarOutcome'
import type { ZoltarQuestionData } from '@zoltar/zoltar-shared/questions/questionId'
import { encodeDeployData, getCreate2Address, toHex } from '@zoltar/core-shared/evm/ethereum'
import { ZoltarAnswerReader_ZoltarAnswerReader, ZoltarQuestionData_ZoltarQuestionData } from '../../../../types/contractArtifact'
import { addressString } from '../bigint'
import { type ReadClient, type WriteClient, writeContractAndWait } from '../clients'
import { PROXY_DEPLOYER_ADDRESS } from '../constants'
import { once } from '../once'
import { contractExists, ensureProxyDeployerDeployed } from '../utilities'
import { getInfraContractAddresses } from './deployStatoblast'

const answerReaderInitCode = once(() => encodeDeployData({ abi: ZoltarAnswerReader_ZoltarAnswerReader.abi, bytecode: `0x${ZoltarAnswerReader_ZoltarAnswerReader.evm.bytecode.object}`, args: [getInfraContractAddresses().zoltarQuestionData] }))

/** The reader at the address that the shared proxy deployer gives it. No app or deployment plan deploys it. */
export const getAnswerReader = once(() => ({ abi: ZoltarAnswerReader_ZoltarAnswerReader.abi, address: getCreate2Address({ from: addressString(PROXY_DEPLOYER_ADDRESS), salt: toHex(0, { size: 32 }), bytecode: answerReaderInitCode() }) }))

export const ensureAnswerReaderDeployed = async (client: WriteClient) => {
	await ensureProxyDeployerDeployed(client)
	if (await contractExists(client, getAnswerReader().address)) return
	const hash = await client.sendTransaction({ to: addressString(PROXY_DEPLOYER_ADDRESS), data: answerReaderInitCode() })
	await client.waitForTransactionReceipt({ hash })
}

/** Categorical test question with empty metadata that opens immediately and ends at `endTime`. */
export const makeQuestion = (title: string, endTime = 0n): ZoltarQuestionData => ({
	title,
	description: '',
	startTime: 0n,
	endTime,
	numTicks: 1n,
	displayValueMin: 0n,
	displayValueMax: 0n,
	answerUnit: '',
})

export const readOrdinaryLabels = async (client: ReadClient, questionId: bigint) => {
	const registry = { abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: getInfraContractAddresses().zoltarQuestionData }
	const { outcomeCount } = await client.readContract({ ...registry, functionName: 'getQuestionShape', args: [questionId] })
	return Promise.all(Array.from({ length: Number(outcomeCount) }, (_, i) => client.readContract({ ...registry, functionName: 'getOutcomeLabel', args: [questionId, BigInt(i + 1)] })))
}

export const getQuestionData = async (client: ReadClient, questionId: bigint) => {
	const [title, description, startTime, endTime, numTicks, displayValueMin, displayValueMax, answerUnit] = await client.readContract({
		abi: ZoltarQuestionData_ZoltarQuestionData.abi,
		functionName: 'questions',
		address: getInfraContractAddresses().zoltarQuestionData,
		args: [questionId],
	})
	return { questionId, title, description, startTime, endTime, numTicks, displayValueMin, displayValueMax, answerUnit }
}

export const createQuestion = async (client: WriteClient, questionData: ZoltarQuestionData, outcomeLabels: string[]) =>
	await writeContractAndWait(client, () =>
		client.writeContract({
			abi: ZoltarQuestionData_ZoltarQuestionData.abi,
			functionName: 'createQuestion',
			address: getInfraContractAddresses().zoltarQuestionData,
			args: [questionData, outcomeLabels],
		}),
	)

export const isMalformedAnswerOption = async (client: ReadClient, questionId: bigint, answer: bigint) =>
	await client.readContract({
		abi: ZoltarQuestionData_ZoltarQuestionData.abi,
		functionName: 'isMalformedAnswerOption',
		address: getInfraContractAddresses().zoltarQuestionData,
		args: [questionId, answer],
	})

export const getScalarValue = async (client: ReadClient, questionId: bigint, answer: bigint) => await client.readContract({ ...getAnswerReader(), functionName: 'getScalarValue', args: [questionId, answer] })

export async function readAnswerLabel(client: ReadClient, questionId: bigint, answer: bigint) {
	if (await isMalformedAnswerOption(client, questionId, answer)) return 'Malformed'
	const contract = { abi: ZoltarQuestionData_ZoltarQuestionData.abi, address: getInfraContractAddresses().zoltarQuestionData }
	const question = await getQuestionData(client, questionId)
	if (answer === 0n) return await client.readContract({ ...contract, functionName: 'getOutcomeLabel', args: [questionId, 0n] })
	if (question.displayValueMax > question.displayValueMin) {
		const value = await getScalarValue(client, questionId, answer)
		if (value !== getScalarDisplayValue(question, answer - 1n)) throw new Error('Scalar value differs from client interpolation')
		return formatScalarOutcomeIndexLabel(question, answer)
	}
	if (question.numTicks === 1n) return await client.readContract({ ...contract, functionName: 'getOutcomeLabel', args: [questionId, answer] })
	return formatDistribution(await readOrdinaryLabels(client, questionId), question.numTicks, answer)
}
