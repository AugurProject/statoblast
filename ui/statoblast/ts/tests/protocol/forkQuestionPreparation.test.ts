import { expect, test } from 'bun:test'
import { decodeFunctionData, parseAbi, zeroAddress, zeroHash } from '@zoltar/core-shared/evm/ethereum'
import { buildForkQuestionPreparationRequest, loadForkQuestionSource } from '@zoltar/ui-statoblast-shared/protocol/securityPoolSharedFork.js'
import { getInfraContractAddresses } from '@zoltar/ui-statoblast-shared/protocol/deploymentHelpers.js'
import { createMockReadClient } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import { capitalClient } from '../features/security-pools/capitalClient.js'
import { owner, securityPool, token, capital } from '../features/security-pools/capitalFixture.js'

test('a question unprepared in the forked universe resolves the origin ledger its shares come from', async () => {
	const source = capitalClient()
	const reads: { name: string; block: bigint | undefined }[] = []
	const client = source.client.extend(() =>
		createMockReadClient(async request => {
			reads.push({ name: request.functionName, block: request.blockNumber })
			switch (request.functionName) {
				case 'factory':
					return capital
				case 'originUniverseId':
					return 0n
				case 'reporters':
					return capital
				case 'question':
					return [{ balanceAttoRep: 0n, sourceGame: zeroAddress, finalAfter: 0, winnerHaircutPaidByFork: false }, false]
				case 'getQuestionLedger':
					// The factory registry holds the origin ledger, but no ledger yet in the forked universe.
					expect(request.args?.slice(0, 2)).toEqual([securityPool, 7n])
					return request.args?.[2] === 0n ? token : zeroAddress
				default:
					throw new Error(`Unexpected read ${request.functionName}`)
			}
		}),
	)
	const snapshot = { securityPool, owner, universeId: 42n, blockNumber: 10n, blockHash: zeroHash }
	expect(await loadForkQuestionSource(client, snapshot, 7n)).toEqual({ pool: zeroAddress, source: token })
	expect(new Set(reads.map(read => read.block))).toEqual(new Set([10n]))
	expect(reads.length).toBeLessThan(12)
})

test('question preparation deploys the forked universe question ledger without requiring activation', () => {
	const request = buildForkQuestionPreparationRequest({ owner, universeId: 42n }, { source: token })
	expect(request.to).toBe(getInfraContractAddresses().questionForker)
	expect(request.account).toBe(owner)
	// Migration needs only the ledger, and a live question cannot activate in a forked universe.
	expect(decodeFunctionData({ abi: parseAbi(['function materialize(address questionLedger,uint256 targetUniverse,bool requireActivation) returns (address)']), data: request.data })).toEqual({ functionName: 'materialize', args: [token, 42n, false] })
})
