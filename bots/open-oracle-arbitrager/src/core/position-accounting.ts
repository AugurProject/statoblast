import { positionConsumesRisk } from '#core/safety-controls'
import type { Address } from '@zoltar/bot-shared/ethereum'
import type { OpenOracleGame } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import type { PositionRecord } from '#state/position-store'
import { calculateNextAmount1, type ArbitrageDirection } from '#core/strategy'
import { attoWethValue, type CollateralValuation } from '#core/collateral-valuation'

/** The hedged profit in report `token1` (collateral) base units. */
export function hedgedProfitBeforeGasToken1(direction: ArbitrageDirection, actualHedgeToken1: bigint, currentAmount1: bigint, feeToken1: bigint, protocolFeeToken1: bigint) {
	const openOracleToken1 = currentAmount1 + feeToken1 + protocolFeeToken1
	return direction === 'sell-rep' ? actualHedgeToken1 - openOracleToken1 : currentAmount1 - actualHedgeToken1
}

export function realizedNetProfitWeth(hedgedProfitBeforeGas: bigint, settlerRewardAttoEth: bigint, entryGasCost: bigint, lifecycleGasCost: bigint) {
	return hedgedProfitBeforeGas + settlerRewardAttoEth - entryGasCost - lifecycleGasCost
}

/** Adjusts the quoted atto-WETH profit by the hedge's actual collateral difference, valued at the entry valuation. */
export function recoveredHedgedProfitBeforeGasWeth(direction: ArbitrageDirection, quotedProfitBeforeGas: bigint, quotedHedgeToken1: bigint, actualHedgeToken1: bigint, valuation: CollateralValuation) {
	const improvementToken1 = direction === 'sell-rep' ? actualHedgeToken1 - quotedHedgeToken1 : quotedHedgeToken1 - actualHedgeToken1
	return quotedProfitBeforeGas + attoWethValue(valuation, improvementToken1, 'down')
}

export function expectedWithdrawalToken2(direction: ArbitrageDirection, currentAmount2: bigint, newAmount2: bigint) {
	return direction === 'sell-rep' && currentAmount2 > newAmount2 ? currentAmount2 : newAmount2
}

const OPEN_ORACLE_PERCENTAGE_PRECISION = 10_000_000n

export function replacementCredit(parameters: { feePercentage: bigint; newAmount1: bigint; newAmount2: bigint; oldAmount1: bigint; oldAmount2: bigint }) {
	const swapsToken2 = parameters.newAmount2 * parameters.oldAmount1 > parameters.oldAmount2 * parameters.newAmount1
	if (swapsToken2) {
		return {
			amount: 2n * parameters.oldAmount2 + (parameters.oldAmount2 * parameters.feePercentage) / OPEN_ORACLE_PERCENTAGE_PRECISION,
			token: 'token2' as const,
		}
	}
	return {
		amount: 2n * parameters.oldAmount1 + (parameters.oldAmount1 * parameters.feePercentage) / OPEN_ORACLE_PERCENTAGE_PRECISION,
		token: 'token1' as const,
	}
}

/**
 * Whether the stored report is still the one this position's dispute wrote. Each dispute of a report raises `amount1`: by
 * the multiplier before the escalation halt and by exactly one after it, so `amount1` identifies the round.
 */
export function classifyPositionReport(position: Pick<PositionRecord, 'account' | 'reportAmount1' | 'reportAmount2' | 'reportDisputeBlockNumber'>, game: Pick<OpenOracleGame, 'currentReporter' | 'currentAmount1' | 'currentAmount2' | 'escalationHalt' | 'multiplier'>) {
	if (position.reportAmount1 === undefined || position.reportAmount2 === undefined || position.reportDisputeBlockNumber === undefined) return 'unknown'
	const ownAmount1 = BigInt(position.reportAmount1)
	// OpenOracle never lowers amount1, so a larger one can only come from a later dispute.
	if (game.currentAmount1 > ownAmount1) return 'replaced'
	// A 1x multiplier, or an amount too small for it to round up, lets a replacement repeat amount1.
	if (calculateNextAmount1({ ...game, currentAmount1: ownAmount1 }) <= ownAmount1) return 'unknown'
	const sameReporter = position.account.toLowerCase() === game.currentReporter.toLowerCase()
	return sameReporter && game.currentAmount1 === ownAmount1 && game.currentAmount2 === BigInt(position.reportAmount2) ? 'current' : 'unknown'
}

/** Attribution alone is permissionless; only the journal establishes an existing funded position. */
export function hasTrackedReportPosition(positions: readonly Pick<PositionRecord, 'account' | 'reportId' | 'status'>[], account: Address | undefined, reportId: bigint) {
	return account !== undefined && positions.some(position => position.account.toLowerCase() === account.toLowerCase() && position.reportId === reportId.toString() && positionConsumesRisk(position.status))
}
