import { multicall3Abi, securityPoolCommitmentIndexAbi, securityPoolUnderwriterLedgerAbi, sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { RpcError, type Address } from '@zoltar/bot-shared/ethereum'
import { MAX_PRIORITY_FEE_PER_GAS, paddedTransactionGas } from '@zoltar/bot-shared/execution/transaction-submission'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { loadSecurityPoolPriceSnapshot, quoteSecurityPoolPriceFunding, securityPoolReportedPrices, SECURITY_POOL_REPORT_INCLUSION_SECONDS, SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS, SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { REPORT_INTERVAL_SECONDS, reportSettlementGas, type ReportedPoolState } from '#core/security-pool-report-strategy'
import type { SecurityPoolObservation } from './security-pool-monitor.ts'
import type { ReadClient } from './read-client.ts'

// The report's bounty must cover the base fee at inclusion. The signed fee cap uses the same limit,
// so a higher base fee delays the transaction instead of reverting it.
const BASE_FEE_HEADROOM = 2n

/** Read everything needed to open a report at `price` and simulate the pool at its settlement, all at the observation's block. */
export async function loadReportConditions(client: ReadClient, { snapshot, reportAccount }: SecurityPoolObservation, multicallAddress: Address, price: bigint) {
	const { blockNumber } = snapshot
	if (snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported) return { status: 'closed' as const }
	const block = await client.getBlock({ blockNumber })
	if (block.baseFeePerGas === undefined) throw new Error('Price report block has no base fee')
	const maximumBaseFeePerGas = (block.baseFeePerGas > 0n ? block.baseFeePerGas : 1n) * BASE_FEE_HEADROOM
	const priceSnapshot = await loadSecurityPoolPriceSnapshot({ client, securityPool: snapshot.securityPool, owner: snapshot.owner, universeId: snapshot.universeId, blockNumber, bountyBaseFeePerGas: maximumBaseFeePerGas })
	const oracle = priceSnapshot.observation
	if (!priceSnapshot.reportingOpen || oracle === undefined) return { status: 'closed' as const }
	if (priceSnapshot.feed !== snapshot.priceFeed || priceSnapshot.repToken !== snapshot.repToken) throw new Error('Price report feed does not match the security pool')
	if (oracle.pendingReportId !== 0n) return { status: 'pending' as const }
	if (reportAccount !== undefined && snapshot.timestamp < reportAccount.lastReportedAt + REPORT_INTERVAL_SECONDS) return { status: 'recent' as const }
	// The takeover first collects this wallet's own share of the branch's leftover REP, if any is left.
	const ownShare = await client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'leftoverRepOf', args: [snapshot.owner], blockNumber })
	const takeoverBatchGas = ownShare === 0n ? SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS : SECURITY_POOL_REPORT_TAKEOVER_WITH_SHARE_BATCH_GAS
	const funding = quoteSecurityPoolPriceFunding(priceSnapshot, price, 0n, takeoverBatchGas)
	if (oracle.minimumRawCollateral === undefined) return { status: 'closed' as const }
	const [uncertainty, callbackGas] = await Promise.all([
		client.readContract({ abi: sharedPoolPriceFeedAbi, address: snapshot.priceFeed, functionName: 'targetPriceErrorForDispute', blockNumber }),
		client.readContract({ abi: sharedPoolPriceFeedAbi, address: snapshot.priceFeed, functionName: 'getSettlementCallbackGasLimit', blockNumber }),
	])
	const settlementGas = reportSettlementGas(BigInt(callbackGas) + takeoverBatchGas)
	const settlementFeePerGas = maximumBaseFeePerGas + MAX_PRIORITY_FEE_PER_GAS
	const settlementCost = settlementGas * settlementFeePerGas
	// The operator's gas budget covers the padded gas limit that a settlement signs for.
	const settlementBudgetAttoEth = paddedTransactionGas(settlementGas) * settlementFeePerGas
	const settlementCostAttoEth = settlementCost < funding.bounty ? settlementCost : funding.bounty
	const prices = securityPoolReportedPrices(funding, uncertainty)
	const settlementTimestamp = snapshot.timestamp + SECURITY_POOL_REPORT_INCLUSION_SECONDS + oracle.settlementSeconds
	const [observedTimestamp, , demandRawCollateral, healthyCommitmentRawCollateral] = await client
		.multicall({
			allowFailure: false,
			blockNumber,
			multicallAddress,
			timestampOverride: settlementTimestamp,
			contracts: [
				{ address: multicallAddress, abi: multicall3Abi, functionName: 'getCurrentBlockTimestamp' },
				// Position 0 does not exist. The call only runs the checkpoint that accepting a price runs, which releases final claims.
				{ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'tryExecuteReduction', args: [0n] },
				{ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'demandRawCollateral' },
				{ address: snapshot.commitmentIndex, abi: securityPoolCommitmentIndexAbi, functionName: 'healthyCommitment', args: [prices.conservativePrice] },
			] as const,
		})
		.catch((error: unknown) => {
			// A node may reject the time override instead of ignoring it.
			if (error instanceof RpcError) throw new ConnectivityDegradedError(`RPC endpoint cannot simulate a price report: ${error.message}`)
			throw error
		})
	if (observedTimestamp !== settlementTimestamp) throw new ConnectivityDegradedError('RPC endpoint ignores the eth_call time override needed to price a report')
	if (typeof demandRawCollateral !== 'bigint' || typeof healthyCommitmentRawCollateral !== 'bigint') throw new Error('Invalid price report projection response')
	const reported: ReportedPoolState = { ...prices, demandRawCollateral, healthyCommitmentRawCollateral, minimumReportRawCollateral: oracle.minimumRawCollateral, settlementTimestamp, validUntil: settlementTimestamp + oracle.validitySeconds }
	return { status: 'open' as const, priceSnapshot, oracle, takeoverBatchGas, funding, settlementCostAttoEth, settlementBudgetAttoEth, uncertainty, maximumBaseFeePerGas, reported }
}
