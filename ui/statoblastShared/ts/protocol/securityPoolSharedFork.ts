import { forkErrors } from '../copy/protocolErrors.js'
import { encodeFunctionData, parseAbi, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolForkSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { requireAddressValue, requireBigintValue, requireObjectValue, requireTupleValue } from './decoders.js'
import { loadSecurityPoolForkOutcome } from './securityPoolFork.js'
import { getInfraContractAddresses } from './deploymentHelpers.js'

const abi = parseAbi([
	'function factory() view returns (address)',
	'function getQuestionLedger(address securityPool,uint256 questionId,uint256 universeId) view returns (address)',
	'function originUniverseId() view returns (uint256)',
	'function reporters() view returns (address)',
	'function question(uint256 universeId,uint256 questionId) view returns ((uint256 balanceAttoRep,address sourceGame,uint48 finalAfter,bool winnerHaircutPaidByFork) state,bool finalClaim)',
	'function questionLedger() view returns (address)',
	'function materialize(address questionLedger,uint256 targetUniverse,bool requireActivation) returns (address)',
])
export async function loadSharedForkOutcome(client: ReadClient, snapshot: SecurityPoolForkSnapshot, outcomeIndex: bigint) {
	const result = await loadSecurityPoolForkOutcome(client, { zoltar: snapshot.zoltar, universeId: snapshot.universeId, outcomeIndex, blockNumber: snapshot.blockNumber })
	if ((await client.getBlock({ blockNumber: snapshot.blockNumber })).hash !== snapshot.blockHash) throw new Error(forkErrors.forkChanged)
	return result
}
/** Finds the question's ledger in this universe, zero when missing, and the ledger its shares come from. */
export async function loadForkQuestionSource(client: ReadClient, snapshot: Pick<SecurityPoolForkSnapshot, 'securityPool' | 'owner' | 'universeId' | 'blockNumber' | 'blockHash'>, questionId: bigint) {
	const blockNumber = snapshot.blockNumber
	const [factoryValue, originValue, reportersValue] = await Promise.all([
		client.readContract({ address: snapshot.securityPool, abi, functionName: 'factory', blockNumber }),
		client.readContract({ address: snapshot.securityPool, abi, functionName: 'originUniverseId', blockNumber }),
		client.readContract({ address: snapshot.securityPool, abi, functionName: 'reporters', blockNumber }),
	])
	const factory = requireAddressValue(factoryValue, 'security pool deployment contract')
	const origin = requireBigintValue(originValue, 'origin universe')
	// The factory's registry holds the question's ledger in every universe it reached, starting with the origin.
	const registeredLedger = async (universeId: bigint) => client.readContract({ address: factory, abi, functionName: 'getQuestionLedger', args: [snapshot.securityPool, questionId, universeId], blockNumber })
	const [originLedgerValue, poolValue] = await Promise.all([registeredLedger(origin), registeredLedger(snapshot.universeId)])
	const originLedger = requireAddressValue(originLedgerValue, 'origin question contract')
	if (originLedger === zeroAddress) throw new Error(forkErrors.questionUnregistered)
	const pool = requireAddressValue(poolValue, 'parent question contract')
	const [reporterQuestion] = requireTupleValue(await client.readContract({ address: requireAddressValue(reportersValue, 'reporting deposits contract'), abi, functionName: 'question', args: [snapshot.universeId, questionId], blockNumber }), 2, 'parent question reporting deposits')
	const game = requireAddressValue(Reflect.get(requireObjectValue(reporterQuestion, 'parent question reporting deposits'), 'sourceGame'), 'parent question reporting address')
	const sourceValue = game === zeroAddress ? originLedger : await client.readContract({ address: game, abi, functionName: 'questionLedger', blockNumber })
	const source = requireAddressValue(sourceValue, 'parent question contract used for reporting')
	if (source === zeroAddress) throw new Error(forkErrors.questionUnregistered)
	if ((await client.getBlock({ blockNumber })).hash !== snapshot.blockHash) throw new Error(forkErrors.forkChanged)
	return { pool, source }
}
/** Share migration needs only the question's ledger there. A live question cannot activate in a forked universe, so activation is not required. */
export function buildForkQuestionPreparationRequest(snapshot: Pick<SecurityPoolForkSnapshot, 'owner' | 'universeId'>, source: Pick<Awaited<ReturnType<typeof loadForkQuestionSource>>, 'source'>) {
	return { account: snapshot.owner, to: getInfraContractAddresses().questionForker, value: 0n, data: encodeFunctionData({ abi, functionName: 'materialize', args: [source.source, snapshot.universeId, false] }) }
}
