import type { PoolSnapshot } from './types.ts'

const value = (input: string) => BigInt(input)

export function sharesToProjectedRawCollateral(pool: PoolSnapshot, rawShares: bigint) {
	const supply = value(pool.shareTokenSupplyAttoShares)
	return rawShares === 0n || supply === 0n ? 0n : (rawShares * value(pool.projectedSettlementRawCollateral)) / supply
}

export function projectedRawCollateralToShares(pool: PoolSnapshot, rawCollateral: bigint) {
	const supply = value(pool.shareTokenSupplyAttoShares)
	const collateral = value(pool.projectedSettlementRawCollateral)
	if (rawCollateral === 0n) return 0n
	if (supply === 0n) return collateral === 0n ? rawCollateral : 0n
	return collateral === 0n ? 0n : (rawCollateral * supply) / collateral
}

/** One-percent fee headroom covers a later checkpoint; callers include it in their hard spend limit. */
export function purchaseFeeBudget(quotedFee: bigint) {
	if (quotedFee < 0n) throw new Error('Purchase fee cannot be negative')
	return (quotedFee * 101n + 99n) / 100n
}
