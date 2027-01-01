import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../types/contractArtifact'
import type { ReadClient } from './simulator/utils/clients'

/** The payout and burned whole units of a redemption at the collateral state's last checkpoint. Active claims of a sealed source are not payable and return zero. */
export async function quoteAtCheckpoint(client: ReadClient, address: Address, collateralStateId: bigint, questionId: bigint, shares: bigint) {
	const target = { abi: artifact.abi, address }
	const { securityPoolTimestamp } = await client.readContract({ ...target, functionName: 'totals', args: [collateralStateId] })
	return await client.readContract({ ...target, functionName: 'previewRedemption', args: [collateralStateId, questionId, shares, securityPoolTimestamp] })
}
