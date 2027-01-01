import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact } from '../types/contractArtifact'
import type { ReadClient } from './simulator/utils/clients'

export type LedgerPrice = 'accepted' | 'conservative' | 'liquidation' | 'epoch'

/** An underwriter ledger's current price or report number, which its commitment index stores. */
export async function readLedgerPrice(client: Pick<ReadClient, 'readContract'>, ledger: Address, name: LedgerPrice): Promise<bigint> {
	const index = { abi: indexArtifact.abi, address: await client.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'commitmentIndex' }) }
	if (name === 'conservative') return await client.readContract({ ...index, functionName: 'repairPrice' })
	if (name === 'epoch') return await client.readContract({ ...index, functionName: 'latestObservationEpoch' })
	const [accepted, liquidation] = await client.readContract({ ...index, functionName: 'latestPrices' })
	return name === 'accepted' ? accepted : liquidation
}
