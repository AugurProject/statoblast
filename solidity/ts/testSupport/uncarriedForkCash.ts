import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { getChildUniverseId } from './simulator/utils/utilities'
import type { ReadClient } from './simulator/utils/clients'
import { statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact } from '../types/contractArtifact'

/** Parent collateral that none of the native Invalid, Yes and No branches carries, including up to one raw unit of rounding per branch. */
export async function uncarriedForkCash(client: ReadClient, coordinator: Address, source: bigint) {
	const target = { abi: coordinatorArtifact.abi, address: coordinator }
	const { cash } = await client.readContract({ ...target, functionName: 'forks', args: [source] })
	const carried = await Promise.all([0n, 1n, 2n].map(async outcome => (await client.readContract({ ...target, functionName: 'branches', args: [getChildUniverseId(source, outcome)] })).parentCash))
	return cash - carried.reduce((total, amount) => total + amount, 0n)
}
