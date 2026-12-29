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
