import { loadOutcomeLabels, readLabelRange } from './outcomeLabels.js'
import { formatDistribution } from '@zoltar/zoltar-shared/questions/constantSum'
import { errorChain } from '@zoltar/core-shared/errors/errorChain'
import { isRateLimitError, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { ReputationToken_ReputationToken, Zoltar_Zoltar, ZoltarQuestionData_ZoltarQuestionData } from '@zoltar/ui-core-shared/contractArtifact.js'
import type { MarketCreationResult, MarketDetails, MarketDetailsPage, MarketType, QuestionData, ReadClient, RegistryQuestion, WriteClient, ZoltarUniverseSummary } from '@zoltar/ui-core-shared/types/contracts.js'
import { readRequiredMulticall, writeContractAndWait } from './core.js'
import { formatCategoricalOutcomeLabel, getMarketType, isDistribution, getProtocolPageOffset, requireUniverseTupleArray, type UniverseTuple } from './helpers.js'
import { formatQuestionIdHex } from '@zoltar/ui-core-shared/lib/questionId.js'
import { formatScalarOutcomeIndexLabel, isValidScalarOutcomeIndex } from '@zoltar/ui-core-shared/lib/scalarOutcome.js'
import { getQuestionId } from '@zoltar/zoltar-shared/questions/questionId'
import { getDeploymentSteps } from './deployment.js'
import type { UniverseLineageStep } from '@zoltar/ui-core-shared/lib/universeLineage.js'

const CONTRACT_PAGE_SIZE = 30n

async function loadReputationTokenMetadata(client: ReadClient, reputationToken: Address, isGenesis: boolean) {
	const calls = [
		{ abi: ReputationToken_ReputationToken.abi, functionName: 'name', address: reputationToken, args: [] },
		{ abi: ReputationToken_ReputationToken.abi, functionName: 'symbol', address: reputationToken, args: [] },
		...(isGenesis ? [] : [{ abi: ReputationToken_ReputationToken.abi, functionName: 'repNumber', address: reputationToken, args: [] }]),
	] as const
	const [name, symbol, repNumber] = await readRequiredMulticall(client, calls)
	if (typeof name !== 'string' || typeof symbol !== 'string') throw new Error('Unexpected REP token metadata response')
	if (isGenesis) return { reputationTokenKind: 'genesis' as const, reputationTokenName: name, reputationTokenSymbol: symbol }
	if (typeof repNumber !== 'bigint') throw new Error('Unexpected child REP number response')
	return {
		reputationTokenKind: 'child' as const,
		reputationTokenName: name,
		reputationTokenNumber: repNumber,
		reputationTokenSymbol: symbol,
	}
}

function requireBigintArray(value: unknown, context: string): bigint[] {
	if (!Array.isArray(value) || !value.every(item => typeof item === 'bigint')) throw new Error(`Unexpected ${context} response`)
	return [...value]
}

function getDeploymentStepAddress(id: 'zoltar' | 'zoltarQuestionData') {
	const step = getDeploymentSteps().find(candidate => candidate.id === id)
	if (step === undefined) throw new Error(`Unknown deployment step: ${id}`)
	return step.address
}

async function loadQuestionRange(client: ReadClient, start: bigint, count: bigint): Promise<RegistryQuestion[]> {
	const address = getDeploymentStepAddress('zoltarQuestionData')
	const registry = { abi: ZoltarQuestionData_ZoltarQuestionData.abi, address }
	const questions: RegistryQuestion[] = []
	for (let offset = 0n; offset < count; offset += CONTRACT_PAGE_SIZE) {
		const size = count - offset < CONTRACT_PAGE_SIZE ? count - offset : CONTRACT_PAGE_SIZE
		const ids = requireBigintArray(await client.readContract({ ...registry, functionName: 'getQuestions', args: [start + offset, size] }), 'question id page')
		if (ids.length === 0) break
		const page = await loadReadableMarketDetails(client, address, ids)
		for (const entry of page) if ('unreadable' in entry || entry.exists) questions.push(entry)
		if (BigInt(ids.length) < size) break
	}
	return questions
}

/** Failures where the node never processed the call: HTTP errors, bodies that are not JSON-RPC, and rate limits. Fetch failures and timeouts are not `RpcError`s at all. */
const TRANSPORT_FAILURE_PATTERN = /^(HTTP \d+|Malformed JSON-RPC (response|error)) while calling/

/**
 * Whether a failed question read is down to the questions it asked for. Nodes word an exceeded gas, time, or size limit in
 * different ways, so no message is matched: the node must have answered with an error of its own, and must still answer a
 * small read from the same contract. A wallet reports an unreachable endpoint as an ordinary error, which only the second check catches.
 */
async function isQuestionReadTooExpensive(client: ReadClient, error: unknown) {
	if (isRateLimitError(error)) return false
	const answeredByNode = [...errorChain(error)].some(cause => cause instanceof Error && cause.name === 'RpcError' && !TRANSPORT_FAILURE_PATTERN.test(cause.message))
	if (!answeredByNode) return false
	// The original failure is what gets reported, so why the small read failed as well does not matter.
	return await loadZoltarQuestionCount(client).then(
		() => true,
		() => false,
	)
}

/**
 * Reads questions in one call. Description length is unlimited on chain, so a few long questions can exceed what the node
 * allows for the call; the batch is then halved until the rest loads and only a question that fails by itself is unreadable.
 * The halves are read one after the other, and an unavailable endpoint fails the whole batch.
 */
async function loadReadableMarketDetails(client: ReadClient, address: Address, ids: readonly bigint[]): Promise<RegistryQuestion[]> {
	try {
		return await loadMarketDetailsByIds(client, address, ids)
	} catch (error) {
		if (!(await isQuestionReadTooExpensive(client, error))) throw error
		const [firstId] = ids
		if (firstId === undefined) throw error
		if (ids.length === 1) return [{ questionId: formatQuestionIdHex(firstId), unreadable: true }]
		const middle = Math.ceil(ids.length / 2)
		const firstHalf = await loadReadableMarketDetails(client, address, ids.slice(0, middle))
		return [...firstHalf, ...(await loadReadableMarketDetails(client, address, ids.slice(middle)))]
	}
}

async function loadMarketDetailsByIds(client: ReadClient, address: Address, ids: readonly bigint[], blockNumber?: bigint): Promise<MarketDetails[]> {
	const results = await client.readContract({ abi: ZoltarQuestionData_ZoltarQuestionData.abi, address, functionName: 'getQuestionsByIds', args: [ids], blockNumber })
	if (results.length !== ids.length) throw new Error('Unexpected question batch length')
	return await Promise.all(
		results.map(async ({ exists, question, createdAt, outcomeCount }, index) => {
			const id = ids[index]
			if (id === undefined) throw new Error('Missing question ID')
			const outcomeLabels = exists ? await readLabelRange(client, address, id, 1n, outcomeCount, blockNumber) : []
			return { ...question, createdAt, exists, marketType: getMarketType(question, outcomeLabels), outcomeLabels, questionId: formatQuestionIdHex(id) }
		}),
	)
}

export async function loadMarketDetails(client: ReadClient, questionId: bigint, blockNumber?: bigint): Promise<MarketDetails> {
	const [question] = await loadMarketDetailsByIds(client, getDeploymentStepAddress('zoltarQuestionData'), [questionId], blockNumber)
	if (question === undefined) throw new Error('Missing question result')
	return question
}

export async function loadAllZoltarQuestions(client: ReadClient): Promise<RegistryQuestion[]> {
	return await loadQuestionRange(client, 0n, await loadZoltarQuestionCount(client))
}

export async function loadZoltarQuestionCount(client: ReadClient) {
	return await client.readContract({
		abi: ZoltarQuestionData_ZoltarQuestionData.abi,
		functionName: 'getQuestionCount',
		address: getDeploymentStepAddress('zoltarQuestionData'),
		args: [],
	})
}

export async function loadZoltarQuestionPage(client: ReadClient, pageIndex: number, pageSize: number): Promise<MarketDetailsPage> {
	const startIndex = getProtocolPageOffset(pageIndex, pageSize)
	const questionCount = await loadZoltarQuestionCount(client)
	if (startIndex >= questionCount) {
		return {
			pageIndex,
			pageSize,
			questionCount,
			questions: [],
		}
	}
	const count = questionCount - startIndex < BigInt(pageSize) ? questionCount - startIndex : BigInt(pageSize)
	return {
		pageIndex,
		pageSize,
		questionCount,
		questions: await loadQuestionRange(client, startIndex, count),
	}
}

const MAX_LINEAGE_DEPTH = 64

async function loadOutcomeDisplayName(client: ReadClient, address: Address, questionId: bigint, answer: bigint) {
	const contract = { abi: ZoltarQuestionData_ZoltarQuestionData.abi, address }
	const [, , , , numTicks, displayValueMin, displayValueMax, answerUnit] = await client.readContract({ ...contract, functionName: 'questions', args: [questionId] })
	if (displayValueMax > displayValueMin) return formatScalarOutcomeIndexLabel({ numTicks, displayValueMin, displayValueMax, answerUnit }, answer)
	if (numTicks > 1n && answer !== 0n) {
		const labels = await loadOutcomeLabels(client, address, questionId)
		return formatCategoricalOutcomeLabel(formatDistribution(labels, numTicks, answer), answer)
	}
	const { outcomeCount } = await client.readContract({ ...contract, functionName: 'getQuestionShape', args: [questionId] })
	if (outcomeCount === 2n && numTicks === 1n) {
		const labels = await readLabelRange(client, address, questionId, 1n, 2n)
		const label = answer === 0n ? 'Invalid' : labels[Number(answer - 1n)]
		if (label === undefined) throw new Error('Unknown outcome')
		return labels[0] === 'Yes' && labels[1] === 'No' ? label : formatCategoricalOutcomeLabel(label, answer)
	}
	const label = await client.readContract({ ...contract, functionName: 'getOutcomeLabel', args: [questionId, answer] })
	return formatCategoricalOutcomeLabel(label, answer)
}

/**
 * Names up to 64 recent generations, reaching genesis when it is within that bound.
 * A child's `forkingOutcomeIndex` indexes its parent's fork question, which never changes once the parent has forked.
 */
async function loadUniverseLineage(client: ReadClient, universeId: bigint, universe: UniverseTuple, zoltarAddress: Address): Promise<UniverseLineageStep[]> {
	const ancestry: UniverseLineageStep[] = []
	let currentUniverseId = universeId
	let currentUniverse = universe
	while (currentUniverseId !== 0n) {
		if (ancestry.length >= MAX_LINEAGE_DEPTH) return ancestry.reverse()
		const [, , forkingOutcomeIndex, , parentUniverseId] = currentUniverse
		const parentUniverse: UniverseTuple = await client.readContract({ abi: Zoltar_Zoltar.abi, functionName: 'universes', address: zoltarAddress, args: [parentUniverseId] })
		const [, parentForkQuestionId] = parentUniverse
		const outcomeLabel = parentForkQuestionId === 0n ? undefined : await loadOutcomeDisplayName(client, getDeploymentStepAddress('zoltarQuestionData'), parentForkQuestionId, forkingOutcomeIndex)
		ancestry.push({ outcomeLabel, universeId: currentUniverseId })
		currentUniverseId = parentUniverseId
		currentUniverse = parentUniverse
	}
	return [{ outcomeLabel: undefined, universeId: 0n }, ...ancestry.reverse()]
}

/** Resolves just this generation's name, independently of the depth or size of the universe tree. */
async function loadUniverseOutcomeName(client: ReadClient, zoltarAddress: Address, parentUniverseId: bigint, outcomeIndex: bigint) {
	const [parent, questionDataAddress] = await readRequiredMulticall(client, [
		{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'universes', args: [parentUniverseId] },
		{ abi: Zoltar_Zoltar.abi, address: zoltarAddress, functionName: 'zoltarQuestionData', args: [] },
	])
	const [, questionId] = parent
	if (questionId === 0n) return undefined
	return await loadOutcomeDisplayName(client, questionDataAddress, questionId, outcomeIndex)
}

/**
 * Reads a universe from Zoltar. Callers with their own deployment configuration pass its Zoltar address so the universe reads
 * target that deployment; the fork question, outcome labels, and lineage outcome names still come from the active profile's question data, so the
 * address must belong to the same canonical deployment as the active network profile.
 */
export async function loadZoltarUniverseSummary(
	client: ReadClient,
	universeId: bigint,
	zoltarAddress: Address = getDeploymentStepAddress('zoltar'),
	{ includeRelatedUniverses = true, scalarOutcomeIndexes = [] }: { includeRelatedUniverses?: boolean; scalarOutcomeIndexes?: readonly bigint[] } = {},
): Promise<ZoltarUniverseSummary | undefined> {
	const [universe, forkBurnDivisor] = await readRequiredMulticall(client, [
		{ abi: Zoltar_Zoltar.abi, functionName: 'universes', address: zoltarAddress, args: [universeId] },
		{ abi: Zoltar_Zoltar.abi, functionName: 'forkBurnDivisor', address: zoltarAddress, args: [] },
	])
	const universeData: UniverseTuple = universe
	const [forkTime, forkQuestionId, forkingOutcomeIndex, repToken, parentUniverseId] = universeData
	if (repToken === zeroAddress) return undefined
	const hasForked = forkTime > 0n
	const [forkThresholdAttoRep, reputationTokenMetadata, totalTheoreticalSupplyAttoRep, lineage] = await Promise.all([
		client.readContract({ abi: Zoltar_Zoltar.abi, functionName: 'getForkThresholdAttoRep', address: zoltarAddress, args: [universeId] }),
		loadReputationTokenMetadata(client, repToken, universeId === 0n),
		client.readContract({ abi: Zoltar_Zoltar.abi, functionName: 'getUniverseTheoreticalSupplyAttoRep', address: zoltarAddress, args: [universeId] }),
		includeRelatedUniverses ? loadUniverseLineage(client, universeId, universeData, zoltarAddress) : undefined,
	])

	let outcomeLabel = lineage?.at(-1)?.outcomeLabel
	if (!includeRelatedUniverses && universeId !== 0n) outcomeLabel = await loadUniverseOutcomeName(client, zoltarAddress, parentUniverseId, forkingOutcomeIndex)

	let childUniverses: ZoltarUniverseSummary['childUniverses'] = []
	let forkQuestionDetails: MarketDetails | undefined
	if (includeRelatedUniverses && hasForked && forkQuestionId > 0n) {
		const marketDetails = await loadMarketDetails(client, forkQuestionId)
		forkQuestionDetails = marketDetails
		const childOutcomeEntries =
			marketDetails.marketType === 'scalar' || isDistribution(marketDetails)
				? [...new Set(scalarOutcomeIndexes)].map(outcomeIndex => {
						if (isDistribution(marketDetails)) return { outcomeIndex, outcomeLabel: formatDistribution(marketDetails.outcomeLabels, marketDetails.numTicks, outcomeIndex) }
						if (!isValidScalarOutcomeIndex(marketDetails, outcomeIndex)) throw new Error('Invalid scalar outcome selection')
						return { outcomeIndex, outcomeLabel: formatScalarOutcomeIndexLabel(marketDetails, outcomeIndex) }
					})
				: [{ outcomeIndex: 0n, outcomeLabel: 'Invalid' }, ...marketDetails.outcomeLabels.map((outcomeLabel, index) => ({ outcomeIndex: BigInt(index + 1), outcomeLabel }))]
		if (marketDetails.marketType === 'categorical') for (const entry of childOutcomeEntries) entry.outcomeLabel = formatCategoricalOutcomeLabel(entry.outcomeLabel, entry.outcomeIndex)
		if (childOutcomeEntries.length > 0) {
			const childUniverseIds = requireBigintArray(
				await readRequiredMulticall(
					client,
					childOutcomeEntries.map(({ outcomeIndex }) => ({
						abi: Zoltar_Zoltar.abi,
						functionName: 'getChildUniverseId',
						address: zoltarAddress,
						args: [universeId, outcomeIndex],
					})),
				),
				'child universe ids',
			)
			const childUniverseTuples = requireUniverseTupleArray(
				await readRequiredMulticall(
					client,
					childUniverseIds.map((childUniverseId: bigint) => ({
						abi: Zoltar_Zoltar.abi,
						functionName: 'universes',
						address: zoltarAddress,
						args: [childUniverseId],
					})),
				),
				'child universe tuple',
			)

			childUniverses = childOutcomeEntries.map(({ outcomeIndex, outcomeLabel }, index) => {
				const childUniverseId = childUniverseIds[index]
				if (childUniverseId === undefined) throw new Error('Unexpected child universe id response')
				const childUniverseData = childUniverseTuples[index]
				if (childUniverseData === undefined) throw new Error('Unexpected child universe response')
				const [childForkTime, , , childReputationToken, childParentUniverseId] = childUniverseData
				return {
					exists: childReputationToken !== zeroAddress,
					forkTime: childForkTime,
					outcomeIndex,
					outcomeLabel,
					parentUniverseId: childParentUniverseId,
					reputationToken: childReputationToken,
					universeId: childUniverseId,
				}
			})
		}
		childUniverses = await Promise.all(
			childUniverses.map(async childUniverse =>
				childUniverse.exists
					? {
							...childUniverse,
							...(await loadReputationTokenMetadata(client, childUniverse.reputationToken, false)),
						}
					: childUniverse,
			),
		)
	}

	return {
		childUniverses,
		outcomeLabel,
		relatedUniversesLoaded: includeRelatedUniverses,
		forkBurnDivisor,
		forkQuestionDetails,
		forkThresholdAttoRep,
		forkTime,
		forkingOutcomeIndex,
		hasForked,
		lineage,
		parentUniverseId,
		reputationToken: repToken,
		...reputationTokenMetadata,
		totalTheoreticalSupplyAttoRep,
		universeId,
		zoltarAddress,
	}
}

export async function createMarket(
	client: WriteClient,
	parameters: {
		marketType: MarketType
		outcomeLabels: string[]
		questionData: QuestionData
	},
) {
	const questionId = getQuestionId(parameters.questionData, parameters.outcomeLabels)
	const createQuestionHash = await writeContractAndWait(client, () => ({
		address: getDeploymentStepAddress('zoltarQuestionData'),
		abi: ZoltarQuestionData_ZoltarQuestionData.abi,
		functionName: 'createQuestion',
		args: [parameters.questionData, parameters.outcomeLabels],
	}))

	return {
		questionId: formatQuestionIdHex(questionId),
		createQuestionHash,
		marketType: parameters.marketType,
	} satisfies MarketCreationResult
}
