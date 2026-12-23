import { decodeEventLog, getAddress, toEventSelector, type Address, type TransactionReceipt } from '@zoltar/core-shared/evm/ethereum'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { readRequiredMulticall } from '@zoltar/ui-zoltar-shared/protocol/core.js'
import { minimumSecurityPoolHealthFactorBps, securityPoolReportCanSettleFirst, securityPoolReportedPosition, securityPoolReportedPrices, securityPoolReporterBudgetAttoRep, type SecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
} from '../contractArtifact.js'
import { loadOpenOracleStoredState } from './openOracleState.js'
import { priceErrors } from '../copy/protocolErrors.js'

/**
 * Read one position and the report funder's own capital, then project both to the moment a report with this funding is
 * accepted. Demand is read as if checkpointed now, so fees and claims that become final before settlement are not included.
 */
export async function loadSecurityPoolReportTakeover(client: Pick<ReadClient, 'readContract' | 'multicall' | 'getBlock'>, snapshot: SecurityPoolPriceSnapshot, underwriterLedger: Address, positionId: bigint, funding: { amountRawCollateral: bigint; rep: bigint }) {
	const { blockNumber, owner, observation } = snapshot
	if (observation?.minimumRawCollateral === undefined) throw new Error(priceErrors.branchPriceUnavailable)
	const ledger = { abi: ledgerArtifact.abi, address: underwriterLedger }
	const pinned: Pick<ReadClient, 'readContract'> = { readContract: parameters => client.readContract({ ...parameters, blockNumber }) }
	const [pendingReport, commitmentIndex, uncertainty] = await Promise.all([
		observation.pendingReportId === 0n ? undefined : loadOpenOracleStoredState(pinned, observation.openOracle, observation.pendingReportId),
		client.readContract({ ...ledger, functionName: 'commitmentIndex', blockNumber }),
		client.readContract({ abi: feedArtifact.abi, address: snapshot.feed, functionName: 'targetPriceErrorForDispute', blockNumber }),
	])
	const index = { abi: indexArtifact.abi, address: commitmentIndex }
	const prices = securityPoolReportedPrices(funding, uncertainty)
	const [, demandRawCollateral, [, totalCommitmentRawCollateral], account, [, auctionPositionId], started, position, securityMultiplierBps, minimumCommitmentRawCollateral, healthyCommitmentRawCollateral, currentConservativePrice] = await readRequiredMulticall(
		client,
		[
			// Position 0 does not exist. The call only runs the checkpoint that accepting a price runs, which releases final claims.
			{ ...ledger, functionName: 'tryExecuteReduction', args: [0n] },
			{ ...ledger, functionName: 'demandRawCollateral' },
			{ ...ledger, functionName: 'totals' },
			{ ...ledger, functionName: 'ownerAccount', args: [owner] },
			{ ...ledger, functionName: 'unclaimedAuctionPosition' },
			{ ...ledger, functionName: 'liquidationStarted', args: [positionId] },
			{ ...index, functionName: 'accountOf', args: [positionId] },
			{ ...ledger, functionName: 'securityMultiplierBps' },
			{ ...ledger, functionName: 'minimumCommitmentRawCollateral' },
			{ ...index, functionName: 'healthyCommitment', args: [prices.conservativePrice] },
			{ ...ledger, functionName: 'conservativePrice' },
		] as const,
		blockNumber,
	)
	const liquidationStarted = BigInt(started)
	const [receiverAccount, receiverStarted, currentHealthy] = await Promise.all([
		account.positionId === 0n ? undefined : client.readContract({ ...index, functionName: 'accountOf', args: [account.positionId], blockNumber }),
		account.positionId === 0n ? 0 : client.readContract({ ...ledger, functionName: 'liquidationStarted', args: [account.positionId], blockNumber }),
		liquidationStarted === 0n ? undefined : client.readContract({ ...index, functionName: 'healthyCommitment', args: [currentConservativePrice], blockNumber }),
	])
	// A finished exit leaves its released REP in the index until the next action credits it back as free REP. A takeover does that first.
	const receiver = receiverAccount?.commitment === 0n ? undefined : receiverAccount
	const block = await client.getBlock({ blockNumber })
	if (block.hash !== snapshot.blockHash) throw new Error(priceErrors.reportStateChanged)
	const pool = { securityMultiplierBps, totalCommitmentRawCollateral }
	const reported = { ...prices, demandRawCollateral, healthyCommitmentRawCollateral, settlementTimestamp: snapshot.timestamp + observation.settlementSeconds, reporterBudget: { reporter: owner, attoRep: securityPoolReporterBudgetAttoRep(observation.minimumRawCollateral, prices.price) } }
	return {
		positionId,
		uncertainty,
		/** Another report could settle first and change the shortage or the funder's own position. */
		reportPending: pendingReport !== undefined && securityPoolReportCanSettleFirst(observation, pendingReport.latest.game.reportTimestamp, snapshot.timestamp),
		/** Without a report, the position is open to an ordinary takeover at the last accepted price. */
		alreadyOpen: currentHealthy !== undefined && currentHealthy < demandRawCollateral,
		aggregateAuction: positionId === auctionPositionId,
		sourceOwner: position.owner,
		position: securityPoolReportedPosition(pool, { ...position, liquidationStarted }, reported),
		pool: { ...pool, conservativePrice: prices.conservativePrice, demandRawCollateral, economics: { minimumCommitmentRawCollateral } },
		funder: {
			address: owner,
			freeAttoRep: account.freeAttoRep + (receiverAccount?.releasedRep ?? 0n),
			targetHealthFactorBps: account.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps,
			rep: receiver?.rep ?? 0n,
			commitment: receiver?.commitment ?? 0n,
			batch: receiver?.batch ?? 0n,
			// The report updates the funder's own position too, before the takeover runs.
			liquidating: receiver !== undefined && securityPoolReportedPosition(pool, { ...receiver, liquidationStarted: BigInt(receiverStarted) }, reported).liquidationStarted !== 0n,
		},
	}
}
export type SecurityPoolReportTakeover = Awaited<ReturnType<typeof loadSecurityPoolReportTakeover>>

const operationAttemptedEvent = {
	type: 'event',
	name: 'ReportOperationAttempted',
	inputs: [
		{ type: 'uint256', name: 'reportId', indexed: true },
		{ type: 'address', name: 'sponsor', indexed: true },
		{ type: 'uint256', name: 'operationIndex', indexed: true },
		{ type: 'bool', name: 'success' },
	],
} as const
const operationAttemptedTopic = toEventSelector(operationAttemptedEvent)

/** Whether every operation attached to this report ran, or `undefined` when this receipt attempted none. */
export function reportOperationsSucceeded(receipt: Pick<TransactionReceipt, 'logs'>, feed: Address, reportId: bigint) {
	let succeeded: boolean | undefined
	for (const log of receipt.logs) {
		if (log.removed || getAddress(log.address) !== getAddress(feed) || log.topics[0] !== operationAttemptedTopic) continue
		const { args } = decodeEventLog({ abi: [operationAttemptedEvent] as const, data: log.data, topics: log.topics })
		if (args.reportId === reportId) succeeded = succeeded !== false && args.success
	}
	return succeeded
}
