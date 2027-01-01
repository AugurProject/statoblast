import { sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { decodeEventLog, keccak256, toHex, type TransactionReceipt } from '@zoltar/bot-shared/ethereum'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import { priceReportRejectionReason } from '@zoltar/statoblast-shared/statoblast/priceReportRejection'
import type { PendingTransactionIntent } from '#state/operator-state'

const attemptedTopic = keccak256(toHex('ReportOperationAttempted(uint256,address,bool)'))
const deferredTopic = keccak256(toHex('PriceReportDeferred(uint256,uint256,uint256)'))
const rejectedTopic = keccak256(toHex('PriceReportRejected(uint256,uint8,uint256,uint256)'))

/** Resolve from the receipt so live submission and restart recovery agree. */
export function reportOperationOutcomes(intent: Pick<PendingTransactionIntent, 'reportOperations' | 'sender' | 'label'>, receipt: TransactionReceipt) {
	const report = intent.reportOperations
	if (report === undefined) return undefined
	let takenOver: boolean | undefined
	let deferred = false
	let rejection: string | undefined
	for (const log of receipt.logs) {
		const topic = log.topics[0]
		if (!sameAddress(log.address, report.feed) || (topic !== attemptedTopic && topic !== deferredTopic && topic !== rejectedTopic)) continue
		const event = decodeEventLog({ abi: sharedPoolPriceFeedAbi, data: log.data, topics: log.topics })
		if (event.eventName === 'PriceReportDeferred' && event.args.reportId === report.reportId) deferred = true
		if (event.eventName === 'PriceReportRejected' && event.args.reportId === report.reportId) rejection = priceReportRejectionReason(event.args.reason)
		if (event.eventName === 'ReportOperationAttempted' && event.args.reportId === report.reportId && sameAddress(event.args.sponsor, intent.sender)) takenOver = event.args.success
	}
	if (takenOver !== undefined) return { message: `${intent.label}: takeover ${takenOver ? 'succeeded' : 'failed'}`, status: takenOver ? ('confirmed' as const) : ('failed' as const) }
	// A settlement above the report's base-fee ceiling keeps it pending; the
	// pending-report pass recovers it once the base fee is back under the ceiling.
	if (deferred) return { message: `${intent.label}: settled above the report base-fee ceiling; the report stays pending until recovery at or below the ceiling`, status: 'info' as const }
	if (rejection !== undefined) return { message: `${intent.label}: report rejected (${rejection})`, status: 'confirmed' as const }
	return { message: `${intent.label}: no takeover outcome reported; inspect report status before recovery`, status: 'failed' as const }
}
