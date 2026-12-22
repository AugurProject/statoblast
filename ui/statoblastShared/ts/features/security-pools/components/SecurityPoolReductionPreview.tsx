import type { SecurityPoolAccountSnapshot } from '../../../protocol/securityPool.js'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { Badge } from '@zoltar/ui-core-shared/components/Badge.js'
import { formatRoundedCurrencyBalance, formatValueWithUnit } from '@zoltar/ui-core-shared/lib/formatters.js'
import * as copy from '../../../copy/securityPoolCapital.js'

export function SecurityPoolReductionPreview({ snapshot, position }: { snapshot: SecurityPoolAccountSnapshot; position: SecurityPoolAccountSnapshot['positions'][number] }) {
	const preview = position.reductionPreview
	const closed = snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported
	const current = !closed && snapshot.priceValid
	const reduction = position.commitment - position.targetCommitment
	// Only the covered part of a reduction needs free capacity; uncovered commitment supports no shares.
	const needed = preview?.coverageReduction ?? 0n
	const total = (preview?.queuedAheadCommitment ?? 0n) + needed
	const percentage = (amount: bigint) => (total <= 0n ? 0 : Number(((amount >= total ? total : amount) * 10_000n) / total) / 100)
	const value = (amount: bigint) => <CurrencyValue value={amount} suffix={snapshot.collateral.symbol} units={snapshot.collateral.decimals} />
	let reason = copy.reductionPreviewUnavailable
	if (closed) reason = copy.reductionPreviewClosed
	else if (!snapshot.priceValid) reason = copy.reductionPreviewStale
	else if (preview !== undefined) reason = copy.reductionPreviewStatus[preview.status]
	const { decimals, symbol } = snapshot.collateral
	const free = preview?.spareCommitment ?? 0n
	return (
		<>
			<div className='statoblast-queue-totals'>
				<span>{copy.queueCommitment}</span>
				<strong>
					{value(position.commitment)} <span>→</span> {value(position.targetCommitment)}
				</strong>
			</div>
			{current && preview !== undefined && needed > 0n && (
				<>
					<div className='statoblast-reduction-queue' aria-hidden='true'>
						<div style={{ inlineSize: `${percentage(preview.queuedAheadCommitment)}%` }} />
						<span style={{ insetInlineStart: `min(calc(100% - 2px), ${percentage(preview.spareCommitment)}%)` }} />
					</div>
					<p className='detail statoblast-queue-marker-label'>{copy.queueFreeNow(formatValueWithUnit(formatRoundedCurrencyBalance(free, decimals), symbol), free >= total ? formatRoundedCurrencyBalance(total, decimals) : undefined)}</p>
					<div className='statoblast-queue-totals'>
						<span>
							{copy.queueAhead} <strong>{value(preview.queuedAheadCommitment)}</strong>
						</span>
						<span>
							{copy.queueYourReduction} <strong>{value(needed)}</strong>
						</span>
					</div>
				</>
			)}
			{current && preview !== undefined && needed < reduction && <p className='detail'>{copy.uncoveredReduction(formatValueWithUnit(formatRoundedCurrencyBalance(reduction - needed, decimals), symbol))}</p>}
			{current && preview?.status === 'ready' && <Badge tone='ok'>{copy.readyToRelease}</Badge>}
			{(!current || preview?.status !== 'ready') && reason !== copy.waitingForFreeCapacity && <UserMessage tone='warning' detail={reason} />}
		</>
	)
}
