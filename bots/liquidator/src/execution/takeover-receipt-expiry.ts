import { securityPoolCapitalLensAbi, securityPoolUnderwriterLedgerAbi, securityPoolCommitmentIndexAbi, zoltarAbi } from '@zoltar/bot-shared/contracts/abi'
import { RpcError, decodeFunctionData, encodeAbiParameters, parseTransaction, toHex, type TransactionReceipt } from '@zoltar/bot-shared/ethereum'
import { errorChain } from '@zoltar/core-shared/errors/errorChain'
import { requestTransport } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { settledQuorumValue } from '@zoltar/bot-shared/monitoring/read-quorum'
import type { RpcQuorumRequirement } from '@zoltar/bot-shared/monitoring/rpc-quorum-policy'
import type { ReadClient } from '#monitoring/read-client'
import type { PendingTransactionIntent } from '#state/operator-state'

const strandedReason = 'Takeover would strand source between prices'
const strandedData = `0x08c379a0${encodeAbiParameters([{ type: 'string' }], [strandedReason]).slice(2)}`

/** The endpoint pool wraps RPC failures with context, so the revert data can sit below the caught error. */
function revertedAsStranded(error: unknown) {
	return [...errorChain(error)].some(current => current instanceof RpcError && current.cause === strandedData)
}

/** Require a specific ledger rejection at inclusion and successful replay before vesting advanced. */
async function newlyStranded(client: ReadClient, request: { from: string; to: string; data: string; gas: string }, submissionBlock: bigint, receiptBlock: bigint) {
	const replay = (block: bigint) => requestTransport<unknown>(client.transport, { method: 'eth_call', params: [request, toHex(block)] })
	try {
		await replay(receiptBlock)
		return false
	} catch (error) {
		if (!revertedAsStranded(error)) return false
	}
	try {
		// Both ledger entry points return a single ABI-encoded uint96 receiver id.
		const result = await replay(submissionBlock)
		return typeof result === 'string' && /^0x0{40}[0-9a-fA-F]{24}$/.test(result)
	} catch (error) {
		if (!(error instanceof RpcError)) throw error
		return false
	}
}

/**
 * Explains a reverted takeover by a change after signing that the ledger rejects, so the revert is an
 * expected expiry rather than a safety failure. `undefined` means no such change is evident.
 */
export async function explainTakeoverReceiptExpiry(intent: PendingTransactionIntent, receipt: TransactionReceipt, readers: readonly { client: ReadClient; endpoint: string }[], quorum: RpcQuorumRequirement) {
	if (!intent.requiresMarketEvidence || intent.submissionBlock >= receipt.blockNumber) return undefined
	const signed = parseTransaction(intent.serializedTransaction)
	if (signed.to === undefined || signed.data === undefined || signed.gas === undefined || receipt.gasUsed >= signed.gas) return undefined
	const ledger = signed.to
	const request = { from: intent.sender, to: ledger, data: signed.data, gas: toHex(signed.gas) }
	const call = decodeFunctionData({ abi: securityPoolUnderwriterLedgerAbi, data: signed.data })
	if (call.functionName !== 'takeOverWithBounds' && call.functionName !== 'takeOverRepairAuctionBid') return undefined
	const [target, , , , bounds] = call.args
	const state = await settledQuorumValue(
		'finalized takeover evidence',
		readers.map(async ({ client, endpoint }) => {
			const blockNumber = receipt.blockNumber
			const [confirmed, submission] = await Promise.all([client.getBlock({ blockNumber }), client.getBlock({ blockNumber: intent.submissionBlock })])
			if (confirmed.hash !== receipt.blockHash) throw new Error('Takeover receipt block changed during reconciliation')
			if (submission.hash === undefined) throw new Error('Takeover submission block is missing')
			const atReceipt = { address: ledger, abi: securityPoolUnderwriterLedgerAbi, blockNumber } as const
			const [epoch, lens, index, importing, frozen, zoltar, universeId] = await Promise.all([
				client.readContract({ ...atReceipt, functionName: 'acceptedPriceEpoch' }),
				client.readContract({ ...atReceipt, functionName: 'lens' }),
				client.readContract({ ...atReceipt, functionName: 'commitmentIndex' }),
				client.readContract({ ...atReceipt, functionName: 'importing' }),
				client.readContract({ ...atReceipt, functionName: 'frozen' }),
				client.readContract({ ...atReceipt, functionName: 'zoltar' }),
				client.readContract({ ...atReceipt, functionName: 'universeId' }),
			])
			// A takeover releases matured demand itself, so a claim that matures before inclusion changes the fill while
			// stored demand stays the same: the revert also undoes the release.
			const demandAt = async (block: bigint) => {
				const { demandRawCollateral, maturedDemandRawCollateral } = await client.readContract({ address: lens, abi: securityPoolCapitalLensAbi, functionName: 'poolState', args: [ledger], blockNumber: block })
				return { demandRawCollateral, maturedDemandRawCollateral }
			}
			const [priorDemand, demand] = await Promise.all([demandAt(intent.submissionBlock), demandAt(blockNumber)])
			const forkTime = await client.readContract({ address: zoltar, abi: zoltarAbi, functionName: 'getForkTime', args: [universeId], blockNumber })
			const positionId = call.functionName === 'takeOverWithBounds' ? target : await claimedBidPositionId(client, atReceipt, lens, target)
			const position = positionId === 0n ? undefined : await client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'accountOf', args: [positionId], blockNumber })
			// An owner may rescue its position in place; the rescue ends the liquidation without changing its commitment.
			const [liquidationStarted, priorLiquidationStarted] =
				positionId === 0n
					? [undefined, undefined]
					: await Promise.all([
							client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'liquidationStarted', args: [positionId], blockNumber }),
							client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'liquidationStarted', args: [positionId], blockNumber: intent.submissionBlock }),
						])
			const priorPosition = call.functionName === 'takeOverWithBounds' ? await client.readContract({ address: index, abi: securityPoolCommitmentIndexAbi, functionName: 'accountOf', args: [target], blockNumber: intent.submissionBlock }) : undefined
			const stranded = await newlyStranded(client, request, intent.submissionBlock, blockNumber)
			const [receiptCheck, submissionCheck] = await Promise.all([client.getBlock({ blockNumber }), client.getBlock({ blockNumber: intent.submissionBlock })])
			if (receiptCheck.hash !== confirmed.hash || submissionCheck.hash !== submission.hash) throw new Error('Takeover evidence changed during reconciliation')
			const inactive = importing || frozen || forkTime !== 0n
			return { endpoint, value: { stranded, epoch, priorDemand, demand, position, priorPosition, liquidationStarted, priorLiquidationStarted, inactive, submissionHash: submission.hash } }
		}),
		quorum,
	)
	if (state.inactive) return 'Capital universe inactive'
	if (state.epoch !== bounds.expectedAcceptedPriceEpoch) return 'Accepted price epoch changed'
	if (state.priorDemand.demandRawCollateral !== state.demand.demandRawCollateral || state.priorDemand.maturedDemandRawCollateral !== state.demand.maturedDemandRawCollateral) return 'Security pool demand changed'
	if (state.position !== undefined && state.position.commitment === 0n) return 'Target position is no longer live'
	if (state.position !== undefined && state.position.batch !== bounds.expectedSourceBatch) return 'Target reduction batch changed'
	// Only a liquidation that was running when the takeover was signed and ended before it landed is an expiry.
	if (state.position !== undefined && state.priorLiquidationStarted !== 0n && state.priorLiquidationStarted !== undefined && state.liquidationStarted === 0n) return 'Target position is no longer liquidating'
	if (state.position !== undefined && state.priorPosition !== undefined && (state.position.owner !== state.priorPosition.owner || state.position.commitment !== state.priorPosition.commitment)) return 'Target position changed'
	if (state.stranded) return strandedReason
	return undefined
}

/** A claimed bid's lots joined its bidder's own position; an unclaimed bid's lots are still in the auction position. A bid that won no lots joined no position. */
async function claimedBidPositionId(client: ReadClient, atReceipt: { address: `0x${string}`; abi: typeof securityPoolUnderwriterLedgerAbi; blockNumber: bigint }, lens: `0x${string}`, bidId: bigint) {
	const [bid] = await client.readContract({ ...atReceipt, address: lens, abi: securityPoolCapitalLensAbi, functionName: 'repairAuctionPositions', args: [atReceipt.address, [bidId]] })
	if (bid === undefined || !bid.claimed || bid.principal === 0n) return 0n
	return (await client.readContract({ ...atReceipt, functionName: 'ownerAccount', args: [bid.bidder] })).positionId
}
