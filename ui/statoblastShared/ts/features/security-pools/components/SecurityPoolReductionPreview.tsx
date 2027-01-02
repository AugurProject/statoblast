import type { SecurityPoolAccountSnapshot } from '../../../protocol/securityPool.js'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { Badge } from '@zoltar/ui-core-shared/components/Badge.js'
import { formatRoundedCurrencyBalance, formatValueWithUnit } from '@zoltar/ui-core-shared/lib/formatters.js'
import * as copy from '../../../copy/securityPoolCapital.js'

export function SecurityPoolReductionPreview({ snapshot, position, reasonId }: { snapshot: SecurityPoolAccountSnapshot; position: SecurityPoolAccountSnapshot['positions'][number]; reasonId?: string | undefined }) {
	const preview = position.reductionPreview
	const closed = snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing || snapshot.forkChoiceExported
	const current = !closed && snapshot.priceValid
	const reduction = position.commitment - position.targetCommitment
	const value = (amount: bigint) => <CurrencyValue value={amount} suffix={snapshot.collateral.symbol} units={snapshot.collateral.decimals} />
	let reason = copy.reductionPreviewUnavailable
	if (closed) reason = copy.reductionPreviewClosed
	else if (!snapshot.priceValid) reason = copy.reductionPreviewStale
	else if (preview !== undefined) reason = copy.reductionPreviewStatus[preview.status]
	const { decimals, symbol } = snapshot.collateral
	const free = preview?.spareCommitment ?? 0n
	const coversAll = free >= reduction
	const freeShare = coversAll || reduction <= 0n ? 100 : Number((free * 10_000n) / reduction) / 100
	return (
		<>
			<div className='statoblast-reduction-totals'>
				<span>{copy.waitingCommitment}</span>
				<strong>
					{value(position.commitment)} <span>→</span> {value(position.targetCommitment)}
				</strong>
			</div>
			{current && preview !== undefined && reduction > 0n && (
				<>
					<div className='statoblast-reduction-meter' aria-hidden='true'>
						<div style={{ inlineSize: `${freeShare}%` }} />
					</div>
					<div className='statoblast-reduction-totals'>
						<span>
							{copy.waitingReduction} <strong>{value(reduction)}</strong>
						</span>
						<span className='detail'>{copy.freeForReduction(formatValueWithUnit(formatRoundedCurrencyBalance(free, decimals), symbol), coversAll)}</span>
					</div>
				</>
			)}
			{current && preview?.status === 'ready' && <Badge tone='ok'>{copy.readyToRelease}</Badge>}
			{(!current || preview?.status !== 'ready') && <UserMessage id={reasonId} tone='warning' detail={reason} />}
		</>
	)
}
