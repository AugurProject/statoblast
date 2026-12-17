import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator as forkArtifact, statoblast_securityPool_SecurityPool_SecurityPool as poolArtifact } from '../types/contractArtifact'
import {
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalLedger_SecurityPoolCapitalLedger as ledgerArtifact,
	statoblast_securityPool_capital_SecurityPoolCapitalLens_SecurityPoolCapitalLens as lensArtifact,
} from '../types/contractArtifact'
import type { ReadClient, WriteClient } from './simulator/utils/clients'

export async function readCapitalPoolState(client: Pick<ReadClient, 'readContract'>, ledger: Address) {
	const lens = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'lens' })
	return client.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'poolState', args: [ledger] })
}

export async function readOwnerCollateral(client: Pick<ReadClient, 'readContract'>, ledger: Address, owner: Address) {
	const lens = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'lens' })
	const state = await client.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'ownerState', args: [ledger, owner] })
	const collateral: [bigint, bigint, bigint] = [state.principal, state.commitment, state.withdrawable]
	return Object.assign(collateral, { principal: state.principal, commitment: state.commitment, withdrawable: state.withdrawable })
}

export async function readRepairAuctionPositions(client: Pick<ReadClient, 'readContract'>, ledger: Address, bidIds: readonly bigint[]) {
	const lens = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'lens' })
	return client.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'repairAuctionPositions', args: [ledger, bidIds] })
}

/** Only pledged REP moves to the child. Exclude free and released principal. */
export async function writeForkChoice(client: WriteClient, address: Address, source: bigint, outcome: bigint, gas?: bigint) {
	const block = await client.getBlock()
	const securityPool = await client.readContract({ abi: forkArtifact.abi, address, functionName: 'securityPool' })
	const ledger = await client.readContract({ abi: poolArtifact.abi, address: securityPool, functionName: 'capitalLedger', args: [source] })
	const lens = await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'lens' })
	const { position } = await client.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'ownerState', args: [ledger, client.account.address] })
	return client.writeContract({ abi: forkArtifact.abi, address, functionName: 'choose', args: [source, outcome, position.rep, position.commitment, block.timestamp + 600n], ...(gas === undefined ? {} : { gas }) })
}

export async function currentCommitment(client: WriteClient, ledger: Address, owner = client.account.address) {
	const target = { abi: ledgerArtifact.abi, address: ledger }
	const { positionId } = await client.readContract({ ...target, functionName: 'ownerAccount', args: [owner] })
	if (positionId === 0n) return 0n
	const address = await client.readContract({ ...target, functionName: 'commitmentIndex' })
	return (await client.readContract({ abi: indexArtifact.abi, address, functionName: 'accountOf', args: [positionId] })).commitment
}
