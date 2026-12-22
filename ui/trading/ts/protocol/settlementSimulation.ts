import { getShareId } from '@zoltar/statoblast-shared/statoblast/shareToken'
import type { Address, WalletClient } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_questions_QuestionLedger_QuestionLedger } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import type { DeploymentConfiguration } from './config.js'
import type { LiveMarket } from './liveMarket.js'
import type { SettlementOperation, ShareOutcome } from './settlement.js'
import { minimumAfterSlippage, requireTransactionSlippageBps, simulateWithDeadline, stableSimulation, UI_SLIPPAGE_BPS, type TransactionExpiry } from './tradeQuote.js'
import { encodeReceiveBasedRedeemRequest, shareOperationRouter, shareTokenAbi } from './authorization.js'
import { loadTransactionFeeMarket, loadRedemptionPayout, sellHoldingFeeBlocker } from './holdingFees.js'
const questionLedgerAbi = statoblast_questions_QuestionLedger_QuestionLedger.abi

export function outcomeValue(outcome: ShareOutcome) {
	if (outcome === 'INVALID') return 0
	return outcome === 'YES' ? 1 : 2
}

function normalizeForkOutcomeIndexes(targetOutcomeIndexes: readonly bigint[]) {
	if (targetOutcomeIndexes.length === 0) throw new Error('Select at least one child universe')
	const normalized = [...targetOutcomeIndexes].sort((left, right) => {
		if (left < right) return -1
		if (left > right) return 1
		return 0
	})
	for (let index = 0; index < normalized.length; index++) {
		const outcomeIndex = normalized[index]
		if (outcomeIndex === undefined || outcomeIndex < 0n || outcomeIndex >= 1n << 256n) throw new Error('Child universe outcome is outside uint256')
		if (index > 0 && outcomeIndex === normalized[index - 1]) throw new Error('Select each child universe only once')
	}
	return normalized
}

export async function simulateSettlement(
	client: WalletClient,
	configuration: DeploymentConfiguration,
	market: LiveMarket,
	account: Address,
	operation: SettlementOperation,
	parameters: Readonly<{ amount?: bigint; deadline?: bigint; validityMinutes?: bigint; slippageBps?: bigint; sourceOutcome?: ShareOutcome; targetOutcomeIndexes?: readonly bigint[] }> = {},
) {
	if (operation === 'redeem-complete-set') {
		requireTransactionSlippageBps(parameters.slippageBps ?? UI_SLIPPAGE_BPS)
		const amount = parameters.amount
		if (amount === undefined || amount <= 0n) throw new Error('Enter a positive complete-set share amount')
		const expiry: TransactionExpiry = parameters.deadline ?? { validityMinutes: parameters.validityMinutes ?? 20n }
		const slippageBps = parameters.slippageBps ?? UI_SLIPPAGE_BPS
		const {
			blockNumber,
			blockHash,
			deadline,
			result: simulation,
		} = await simulateWithDeadline(client, expiry, async (block, deadline) => {
			const feeMarket = await loadTransactionFeeMarket(client, market, block.blockNumber, block.blockTimestamp)
			const invalidTokenId = getShareId(market.universeId, 0)
			const estimatedRawCollateralOut = await loadRedemptionPayout(client, market, amount, block.blockNumber)
			const minimumRawCollateral = minimumAfterSlippage(estimatedRawCollateralOut, slippageBps)
			const feeBlocker = sellHoldingFeeBlocker(feeMarket, amount, minimumRawCollateral, deadline, estimatedRawCollateralOut)
			if (feeBlocker !== undefined) throw new Error(feeBlocker)
			const data = encodeReceiveBasedRedeemRequest(market, amount, minimumRawCollateral, account, deadline)
			const simulation = await client.simulateContract({
				abi: shareTokenAbi,
				address: market.shareToken,
				functionName: 'safeBatchTransferFrom',
				account,
				args: [account, shareOperationRouter(configuration), [invalidTokenId, getShareId(market.universeId, 1), getShareId(market.universeId, 2)], [amount, amount, amount], data],
				blockNumber: block.blockNumber,
			})
			void simulation
			return { result: estimatedRawCollateralOut, feeMarket }
		})
		if (simulation.result <= 0n) throw new Error('Complete-set redemption would return no collateral')
		return { blockNumber, blockHash, operation, market: simulation.feeMarket, amount, deadline, slippageBps, expectedRawCollateral: simulation.result, minimumRawCollateral: minimumAfterSlippage(simulation.result, slippageBps) }
	}
	if (operation === 'redeem-winning-shares') {
		const expiry = parameters.deadline ?? { validityMinutes: parameters.validityMinutes ?? 20n }
		const { blockNumber, blockHash, deadline, result } = await simulateWithDeadline(client, expiry, async (block, until) => {
			const simulation = await client.simulateContract({ abi: questionLedgerAbi, address: market.pool, functionName: 'redeemShares', account, args: [0n, until], blockNumber: block.blockNumber })
			return simulation.result
		})
		return { blockNumber, blockHash, operation, market, deadline, minimumRawCollateral: result }
	}
	if (parameters.sourceOutcome === undefined || parameters.targetOutcomeIndexes === undefined) throw new Error('Select a share and at least one child universe')
	const sourceOutcome = parameters.sourceOutcome
	const targetOutcomeIndexes = normalizeForkOutcomeIndexes(parameters.targetOutcomeIndexes)
	const { blockNumber, blockHash } = await stableSimulation(client, async block => await client.simulateContract({ abi: shareTokenAbi, address: market.shareToken, functionName: 'migrate', account, args: [market.universeId, outcomeValue(sourceOutcome), targetOutcomeIndexes], blockNumber: block.blockNumber }))
	return { blockNumber, blockHash, operation, market, sourceOutcome, targetOutcomeIndexes }
}
