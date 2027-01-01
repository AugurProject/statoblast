import { errorChain } from '@zoltar/core-shared/errors/errorChain'
import { multicall3Abi, securityPoolUnderwriterLedgerAbi, securityPoolCollateralCustodyAbi } from '@zoltar/bot-shared/contracts/abi'
import { type Address, RpcError } from '@zoltar/bot-shared/ethereum'
import { loadSecurityPoolClaimableEarnings, type SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from './read-client.ts'

/** Holding fees that the next ledger call deducts from stored demand, and the time they accrued over. */
export type SecurityPoolHoldingFees = { accruedRawCollateral: bigint; elapsedSeconds: bigint; projection?: { horizonSeconds: number; scheduledRawCollateral: bigint } }

function uint(value: unknown, label: string): bigint {
	if (typeof value === 'bigint' && value >= 0n) return value
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
	throw new Error(`Invalid security pool ${label} response`)
}

/** Reserves every final claim, as a takeover does before it compares backing with demand. Position 0 does not exist, so nothing else changes. */
export const reserveFinalClaimsCall = (address: Address) => ({ address, abi: securityPoolUnderwriterLedgerAbi, functionName: 'tryExecuteReduction', args: [0n] }) as const

/**
 * Simulate one ledger checkpoint at the snapshot block and read the owner's claimable earnings, the demand it leaves,
 * and the demand of final questions that the next takeover releases on top of the fees.
 */
export async function loadSecurityPoolCheckpoint(client: ReadClient, snapshot: SecurityPoolCapitalSnapshot, multicallAddress: Address) {
	let holdingFees: SecurityPoolHoldingFees = { accruedRawCollateral: 0n, elapsedSeconds: 0n }
	let finalDemandRawCollateral = 0n
	// An importing child has no fee clock, and its checkpoint does nothing.
	const settlement = snapshot.importing ? undefined : await client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'collateralCustody', blockNumber: snapshot.blockNumber })
	const earnings = await loadSecurityPoolClaimableEarnings(snapshot, async (contracts, blockNumber) => {
		if (settlement === undefined) return await client.multicall({ contracts, allowFailure: false, blockNumber, multicallAddress })
		const clock = { address: settlement, abi: securityPoolCollateralCustodyAbi, functionName: 'feeTimestamp', args: [snapshot.universeId] } as const
		// The earnings reads start with the checkpoint. Read the clock on both sides of it so the interval matches the simulation.
		const demand = { address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'demandRawCollateral' } as const
		// A forked universe accepts no takeover, and the reserving call reverts there.
		const reserve = snapshot.forkTime === 0n ? [reserveFinalClaimsCall(snapshot.underwriterLedger), demand] : []
		const values = await client.multicall({ contracts: [clock, ...contracts, clock, demand, ...reserve], allowFailure: false, blockNumber, multicallAddress })
		const after = 1 + contracts.length
		const elapsedSeconds = uint(values[after], 'fee clock') - uint(values[0], 'fee clock')
		const checkpointed = uint(values[after + 1], 'checkpointed demand')
		const accruedRawCollateral = snapshot.demandRawCollateral - checkpointed
		if (elapsedSeconds < 0n) throw new Error('Holding-fee checkpoint moved the fee clock backwards')
		if (accruedRawCollateral < 0n) throw new Error('Holding-fee checkpoint increased security pool demand')
		holdingFees = { accruedRawCollateral, elapsedSeconds }
		if (reserve.length > 0) finalDemandRawCollateral = checkpointed - uint(values.at(-1), 'reserved demand')
		if (finalDemandRawCollateral < 0n) throw new Error('Reserving final claims increased security pool demand')
		return values.slice(1, after)
	})
	return { claimableFeesRawCollateral: earnings.feesRawCollateral, holdingFees, finalDemandRawCollateral }
}

// Simulate the existing streams, including their scheduled stops, at the same
// snapshot block. Ignore fees before the keeper can reasonably be included.
// A node may reject or silently ignore the fourth eth_call parameter.
export async function projectHoldingFees(client: ReadClient, snapshot: SecurityPoolCapitalSnapshot, multicallAddress: Address, horizonSeconds: number, delaySeconds: bigint) {
	const { blockNumber, timestamp, underwriterLedger: address } = snapshot
	const at = async (time: bigint) => {
		const [observed, , demand] = await client.multicall({
			allowFailure: false,
			blockNumber,
			multicallAddress,
			timestampOverride: time,
			contracts: [
				{ address: multicallAddress, abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp' },
				{ address, abi: securityPoolUnderwriterLedgerAbi, functionName: 'checkpoint' },
				{ address, abi: securityPoolUnderwriterLedgerAbi, functionName: 'demandRawCollateral' },
			] as const,
		})
		if (observed !== time) return undefined
		return uint(demand, 'projected demand')
	}
	try {
		const start = timestamp + delaySeconds
		const before = await at(start)
		if (before === undefined || before > snapshot.demandRawCollateral) return undefined
		const after = await at(start + BigInt(horizonSeconds))
		if (after === undefined || after > before) return undefined
		return { horizonSeconds, scheduledRawCollateral: before - after }
	} catch (error) {
		if (![...errorChain(error)].some(cause => cause instanceof RpcError)) throw error
		// Projections are optional. A failed read cannot justify spending.
		return undefined
	}
}
