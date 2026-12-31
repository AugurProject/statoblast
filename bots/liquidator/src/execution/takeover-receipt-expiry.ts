import { openOracleAbi, securityPoolCapitalLensAbi, securityPoolUnderwriterLedgerAbi, securityPoolCommitmentIndexAbi, sharedPoolPriceFeedAbi, zoltarAbi } from '@zoltar/bot-shared/contracts/abi'
import { toFunctionSelector } from '@zoltar/core-shared/evm/ethereum'
import { decodeFunctionData, getAddress, parseAbiItem, parseTransaction, type Address, type Hex, type TransactionReceipt } from '@zoltar/bot-shared/ethereum'
import { settledQuorumValue } from '@zoltar/bot-shared/monitoring/read-quorum'
import type { RpcQuorumRequirement } from '@zoltar/bot-shared/monitoring/rpc-quorum-policy'
import type { ReadClient } from '#monitoring/read-client'
import type { PendingTransactionIntent } from '#state/operator-state'

const REPORT_SELECTOR = toFunctionSelector(
	parseAbiItem('function requestSecurityPoolPriceWithOperations(uint256 price,uint256 amountRawCollateral,uint256 bounty,uint256 inclusionDeadline,(uint32 gasLimit,uint256 minimumPrice,uint256 maximumPrice,uint48 deadline,(uint32 gasLimit,bytes data)[] operations) batch) payable returns (uint256)'),
)
const reportingAbi = [parseAbiItem('function forkController() view returns (address)'), parseAbiItem('function isPriceReportingOpen(uint256 universeId) view returns (bool)')] as const

/** Anyone can settle or dispute a report first. The signed settlement then names an outdated game and reverts. */
async function explainSettlement({ feed, reportId }: { feed: Address; reportId: bigint }, submissionBlock: bigint, receipt: TransactionReceipt, readers: readonly { client: ReadClient; endpoint: string }[], quorum: RpcQuorumRequirement) {
	return settledQuorumValue(
		'finalized report settlement evidence',
		readers.map(async ({ client, endpoint }) => {
			const { blockNumber } = receipt
			if ((await client.getBlock({ blockNumber })).hash !== receipt.blockHash) throw new Error('Report settlement receipt block changed during reconciliation')
			const atReceipt = { address: feed, abi: sharedPoolPriceFeedAbi, blockNumber } as const
			const [outcome, oracle] = await Promise.all([client.readContract({ ...atReceipt, functionName: 'reportOutcome', args: [reportId] }), client.readContract({ ...atReceipt, functionName: 'openOracle' })])
			const gameAt = (block: bigint) => client.readContract({ address: oracle, abi: openOracleAbi, functionName: 'storedGame', args: [reportId], blockNumber: block })
			const [signed, current] = await Promise.all([gameAt(submissionBlock), gameAt(blockNumber)])
			return { endpoint, value: outcome !== 0n || signed.some((value, index) => value !== current[index]) ? 'Another account settled or disputed the report first' : undefined }
		}),
		quorum,
	)
}

/** A reverted report spends only gas. Its funding and bounty stay in the wallet. */
async function explainReport(feed: Address, data: Hex, receipt: TransactionReceipt, readers: readonly { client: ReadClient; endpoint: string }[], quorum: RpcQuorumRequirement) {
	const call = decodeFunctionData({ abi: sharedPoolPriceFeedAbi, data })
	if (call.functionName !== 'requestSecurityPoolPriceWithOperations') return undefined
	const [price, amountRawCollateral, , inclusionDeadline] = call.args
	return settledQuorumValue(
		'finalized price report evidence',
		readers.map(async ({ client, endpoint }) => {
			const { blockNumber } = receipt
			const block = await client.getBlock({ blockNumber })
			if (block.hash !== receipt.blockHash) throw new Error('Price report receipt block changed during reconciliation')
			if (block.timestamp > inclusionDeadline) return { endpoint, value: 'Price report was included after its deadline' }
			const atReceipt = { address: feed, abi: sharedPoolPriceFeedAbi, blockNumber } as const
			const [securityPool, universeId] = await Promise.all([client.readContract({ ...atReceipt, functionName: 'securityPool' }), client.readContract({ ...atReceipt, functionName: 'universeId' })])
			const controller = await client.readContract({ address: securityPool, abi: reportingAbi, functionName: 'forkController', blockNumber })
			if (typeof controller !== 'string') throw new Error('Price report fork controller is unavailable')
			if (!(await client.readContract({ address: getAddress(controller), abi: reportingAbi, functionName: 'isPriceReportingOpen', args: [universeId], blockNumber }))) return { endpoint, value: 'Price reporting closed' }
			const minimum = await client.readContract({ ...atReceipt, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [price] })
			return { endpoint, value: minimum > amountRawCollateral ? 'Minimum price report size rose' : undefined }
		}),
		quorum,
	)
}

/**
 * Explains a reverted takeover, price report or report settlement by a change after signing that the ledger rejects, so the revert is an
 * expected expiry rather than a safety failure. `undefined` means no such change is evident.
 */
export async function explainTakeoverReceiptExpiry(intent: PendingTransactionIntent, receipt: TransactionReceipt, readers: readonly { client: ReadClient; endpoint: string }[], quorum: RpcQuorumRequirement, multicall3: Address) {
	if (!intent.requiresMarketEvidence || intent.submissionBlock >= receipt.blockNumber) return undefined
	const signed = parseTransaction(intent.serializedTransaction)
	if (signed.to === undefined || signed.data === undefined || signed.gas === undefined || receipt.gasUsed >= signed.gas) return undefined
	if (intent.reportOperations !== undefined) return explainSettlement(intent.reportOperations, intent.submissionBlock, receipt, readers, quorum)
	if (signed.data.slice(0, 10).toLowerCase() === REPORT_SELECTOR) return explainReport(signed.to, signed.data, receipt, readers, quorum)
	const ledger = signed.to
	const call = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: signed.data })
	if (call.functionName === 'takeOverBatch') {
		for (const { positionId, request } of call.args[0]) {
			const reason = await explainLeg(positionId, request.bounds, false)
			if (reason !== undefined) return reason
		}
		return explainMaturedDemand()
	}
	if (call.functionName !== 'takeOverWithBounds' && call.functionName !== 'takeOverRepairAuctionBid') return undefined
	return (await explainLeg(call.args[0], call.args[4], call.functionName === 'takeOverRepairAuctionBid')) ?? explainMaturedDemand()

	/** A takeover first moves the claims of every final question out of demand. The revert restores that demand, so stored demand looks unchanged. */
	async function explainMaturedDemand() {
		return settledQuorumValue(
			'finalized question evidence',
			readers.map(async ({ client, endpoint }) => {
				const [signed, included] = await Promise.all([maturedDemand(client, ledger, multicall3, intent.submissionBlock), maturedDemand(client, ledger, multicall3, receipt.blockNumber)])
				if ((await client.getBlock({ blockNumber: receipt.blockNumber })).hash !== receipt.blockHash) throw new Error('Takeover receipt block changed during reconciliation')
				// Reserving the same claims can move one more raw unit of rounding dust out of demand, which is no new question.
				return { endpoint, value: included > signed + 1n ? 'A question became final after signing' : undefined }
			}),
			quorum,
		)
	}

	async function explainLeg(target: bigint, bounds: { expectedAcceptedPriceEpoch: bigint; liquidationEpoch: bigint }, auction: boolean) {
		const state = await settledQuorumValue(
			'finalized takeover evidence',
			readers.map(async ({ client, endpoint }) => {
				const blockNumber = receipt.blockNumber
				const [confirmed, submission] = await Promise.all([client.getBlock({ blockNumber }), client.getBlock({ blockNumber: intent.submissionBlock })])
				if (confirmed.hash !== receipt.blockHash) throw new Error('Takeover receipt block changed during reconciliation')
				if (submission.hash === undefined) throw new Error('Takeover submission block is missing')
				const atReceipt = { address: ledger, abi: securityPoolUnderwriterLedgerAbi, blockNumber } as const
				const index = await client.readContract({ ...atReceipt, functionName: 'commitmentIndex' })
				const [epoch, oldDemand, demand, oldTotals, totals, importing, frozen, zoltar, universeId] = await Promise.all([
					client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'latestObservationEpoch', blockNumber }),
					client.readContract({ ...atReceipt, functionName: 'demandRawCollateral', blockNumber: intent.submissionBlock }),
					client.readContract({ ...atReceipt, functionName: 'demandRawCollateral' }),
					client.readContract({ ...atReceipt, functionName: 'totals', blockNumber: intent.submissionBlock }),
					client.readContract({ ...atReceipt, functionName: 'totals' }),
					client.readContract({ ...atReceipt, functionName: 'importing' }),
					client.readContract({ ...atReceipt, functionName: 'frozen' }),
					client.readContract({ ...atReceipt, functionName: 'zoltar' }),
					client.readContract({ ...atReceipt, functionName: 'universeId' }),
				])
				const forkTime = await client.readContract({ address: zoltar, abi: zoltarAbi, functionName: 'getForkTime', args: [universeId], blockNumber })
				const positionId = !auction ? target : await claimedBidPositionId(client, atReceipt, target)
				const position = positionId === 0n ? undefined : await client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'accountOf', args: [positionId], blockNumber })
				// A competing free cut or funded takeover may have completed the auction.
				const [liquidationStarted, priorLiquidationStarted, quote] =
					positionId === 0n
						? [undefined, undefined, undefined]
						: await Promise.all([
								client.readContract({ address: ledger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'liquidationStarted', args: [positionId], blockNumber }),
								client.readContract({ address: ledger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'liquidationStarted', args: [positionId], blockNumber: intent.submissionBlock }),
								client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'repairSource', args: [positionId, bounds.liquidationEpoch], blockNumber }),
							])
				const priorPosition = !auction ? await client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'accountOf', args: [target], blockNumber: intent.submissionBlock }) : undefined
				const [receiptCheck, submissionCheck] = await Promise.all([client.getBlock({ blockNumber }), client.getBlock({ blockNumber: intent.submissionBlock })])
				if (receiptCheck.hash !== confirmed.hash || submissionCheck.hash !== submission.hash) throw new Error('Takeover evidence changed during reconciliation')
				// Another provider can restore pool backing without changing demand or the target.
				const covered = oldTotals[2] < oldDemand && totals[2] >= demand
				const inactive = importing || frozen || forkTime !== 0n
				return { endpoint, value: { epoch, oldDemand, demand, position, priorPosition, liquidationStarted, priorLiquidationStarted, startEpoch: quote?.epoch, inactive, covered, submissionHash: submission.hash } }
			}),
			quorum,
		)
		if (state.inactive) return 'Capital universe inactive'
		if (state.epoch !== bounds.expectedAcceptedPriceEpoch) return 'Accepted price epoch changed'
		if (state.oldDemand !== state.demand) return 'Security pool demand changed'
		if (state.covered) return 'Security pool backing covers demand'
		if (state.position !== undefined && state.position.commitment === 0n) return 'Target position is no longer live'
		// Only a liquidation that was running when the takeover was signed and ended before it landed is an expiry.
		if (state.position !== undefined && state.priorLiquidationStarted !== 0n && state.priorLiquidationStarted !== undefined && state.liquidationStarted === 0n) return 'Target position is no longer liquidating'
		// A deposit or cut can move the report from which the position was short.
		if (state.priorLiquidationStarted !== 0n && state.priorLiquidationStarted !== undefined && state.startEpoch === 0n) return 'Target liquidation start changed'
		if (state.position !== undefined && state.priorPosition !== undefined && (state.position.owner !== state.priorPosition.owner || state.position.commitment !== state.priorPosition.commitment)) return 'Target position changed'
		return undefined
	}
}

/** Demand of questions that are final at `blockNumber` but not reserved yet. A reduction attempt without a position only reserves them. */
async function maturedDemand(client: ReadClient, address: Address, multicallAddress: Address, blockNumber: bigint) {
	const ledger = { address, abi: securityPoolUnderwriterLedgerAbi } as const
	const demand = { ...ledger, functionName: 'demandRawCollateral' } as const
	const [, checkpointed, , reserved] = await client.multicall({
		allowFailure: false,
		blockNumber,
		multicallAddress,
		contracts: [{ ...ledger, functionName: 'checkpoint' }, demand, { ...ledger, functionName: 'tryExecuteReduction', args: [0n] }, demand] as const,
	})
	return checkpointed - reserved
}

/** Resolve isolated bids separately from a bidder's primary position. */
async function claimedBidPositionId(client: ReadClient, atReceipt: { address: `0x${string}`; abi: typeof securityPoolUnderwriterLedgerAbi; blockNumber: bigint }, bidId: bigint) {
	const lens = await client.readContract({ ...atReceipt, functionName: 'lens' })
	const [bid] = await client.readContract({ ...atReceipt, address: lens, abi: securityPoolCapitalLensAbi, functionName: 'repairAuctionPositions', args: [atReceipt.address, [bidId]] })
	if (bid === undefined) return 0n
	if (!bid.claimed) return client.readContract({ ...atReceipt, functionName: 'isolatedBidPosition', args: [bidId] })
	if (bid.principal === 0n) return 0n
	return (await client.readContract({ ...atReceipt, functionName: 'ownerAccount', args: [bid.bidder] })).positionId
}
