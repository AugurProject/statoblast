import { encodeEventTopics, type Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../types/contractArtifact'
import type { ReadClient } from './simulator/utils/clients'

/** REP that joined `holder`'s position when its branch shared the fork's leftover REP, from the position before and after that block. */
export async function leftoverRepOf(client: Pick<ReadClient, 'readContract' | 'getLogs'>, ledger: Address, holder: Address) {
	const [topic] = encodeEventTopics({ abi: ledgerArtifact.abi, eventName: 'LeftoverRepShared' })
	const shared = (await client.getLogs({ address: ledger, fromBlock: 0n })).filter(log => log.topics[0] === topic)
	const blockNumber = shared[0]?.blockNumber
	if (shared.length > 1) throw new Error('A branch shares leftover REP once')
	if (blockNumber === undefined || blockNumber === null) return 0n
	const { positionId } = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'ownerAccount', args: [holder], blockNumber })
	if (positionId === 0n) return 0n
	const index = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'commitmentIndex' })
	const repAt = async (at: bigint) => (await client.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [positionId], blockNumber: at })).rep
	return (await repAt(blockNumber)) - (await repAt(blockNumber - 1n))
}

/** The part of `amount` that a branch shares. Less than one REP grid step, the smallest amount that converts to backing without rounding, stays unowned. */
export function sharedLeftoverRep(amount: bigint, multiplierBps: bigint) {
	let [grid, remainder] = [multiplierBps, 10_000n]
	while (remainder !== 0n) [grid, remainder] = [remainder, grid % remainder]
	return amount - (amount % (multiplierBps / grid))
}
