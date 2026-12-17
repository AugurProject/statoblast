import { securityPoolUnderwriterLedgerAbi, securityPoolCollateralCustodyAbi } from '@zoltar/bot-shared/contracts/abi'
import type { Address } from '@zoltar/bot-shared/ethereum'
import { loadSecurityPoolClaimableEarnings, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from './read-client.ts'

/** Holding fees that the next ledger call deducts from stored demand, and the time they accrued over. */
export type SecurityPoolHoldingFees = { accruedRawCollateral: bigint; elapsedSeconds: bigint }

function uint(value: unknown, label: string): bigint {
	if (typeof value === 'bigint' && value >= 0n) return value
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
	throw new Error(`Invalid security pool ${label} response`)
}

/** Simulate one ledger checkpoint at the snapshot block and read the owner's claimable earnings and the demand it leaves. */
export async function loadSecurityPoolCheckpoint(client: ReadClient, snapshot: SecurityPoolCapitalSnapshot, multicallAddress: Address) {
	let holdingFees: SecurityPoolHoldingFees = { accruedRawCollateral: 0n, elapsedSeconds: 0n }
	// An importing child has no fee clock, and its checkpoint does nothing.
	const settlement = snapshot.importing ? undefined : await client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'collateralCustody', blockNumber: snapshot.blockNumber })
	const earnings = await loadSecurityPoolClaimableEarnings(snapshot, async (contracts, blockNumber) => {
		if (settlement === undefined) return await client.multicall({ contracts, allowFailure: false, blockNumber, multicallAddress })
		const clock = { address: settlement, abi: securityPoolCollateralCustodyAbi, functionName: 'feeTimestamp', args: [snapshot.universeId] } as const
		// The earnings reads start with the checkpoint. Read the clock on both sides of it so the interval matches the simulation.
		const values = await client.multicall({ contracts: [clock, ...contracts, clock, { address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'demandRawCollateral' }], allowFailure: false, blockNumber, multicallAddress })
		const elapsedSeconds = uint(values.at(-2), 'fee clock') - uint(values[0], 'fee clock')
		const accruedRawCollateral = snapshot.demandRawCollateral - uint(values.at(-1), 'checkpointed demand')
		if (elapsedSeconds < 0n) throw new Error('Holding-fee checkpoint moved the fee clock backwards')
		if (accruedRawCollateral < 0n) throw new Error('Holding-fee checkpoint increased security pool demand')
		holdingFees = { accruedRawCollateral, elapsedSeconds }
		return values.slice(1, -2)
	})
	return { claimableFeesRawCollateral: earnings.feesRawCollateral, holdingFees }
}
