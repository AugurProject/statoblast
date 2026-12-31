import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as coordinatorArtifact } from '../types/contractArtifact'
import type { ReadClient } from './simulator/utils/clients'

/** Source collateral that none of these branches carries, by the choices so far. Final once the choice window closes. */
export async function lockedForkCash(client: ReadClient, address: Address, source: bigint, branches: readonly bigint[]) {
	const coordinator = { abi: coordinatorArtifact.abi, address }
	let { collateral } = await client.readContract({ ...coordinator, functionName: 'forks', args: [source] })
	for (const branch of branches) collateral -= (await client.readContract({ ...coordinator, functionName: 'getBranchStatus', args: [branch] })).collateralFromParent
	return collateral
}
