import { useEffect, useState } from 'preact/hooks'
import { loadSecurityPoolStress, securityPoolPreventiveOpportunity, type SecurityPoolStress } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { MetricField } from '@zoltar/ui-core-shared/components/MetricField.js'
import { MetricGrid } from '@zoltar/ui-core-shared/components/MetricGrid.js'
import { StateHint } from '@zoltar/ui-core-shared/components/StateHint.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { ViewTabs } from '@zoltar/ui-core-shared/components/ViewTabs.js'
import { createActiveEnvironmentGuard } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import * as common from '@zoltar/ui-core-shared/copy/common.js'
import * as copy from '../../../copy/securityPoolCapital.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { securityPoolReadClient, type SecurityPoolAccountSnapshot } from '../../../protocol/securityPool.js'

type StressProps = {
	snapshot: SecurityPoolAccountSnapshot
	own: boolean
}

async function readScenarios(snapshot: SecurityPoolAccountSnapshot, signal: AbortSignal) {
	const reader = withStatoblastRequestTimeout(createConnectedReadClient(), copy.stressUnavailable, signal)
	return loadSecurityPoolStress(securityPoolReadClient(reader), snapshot)
}

/** The optional scenario reads never block the live balances or the commitment form. */
function useStressScenarios(latest: SecurityPoolAccountSnapshot) {
	const [attempt, setAttempt] = useState(0)
	const [data, setData] = useState<{ snapshot: SecurityPoolAccountSnapshot; results: SecurityPoolStress[] }>()
	const [failedBlock, setFailedBlock] = useState<string>()
	const block = `${latest.blockNumber}:${latest.blockHash}`
	useEffect(() => {
		const guard = createActiveEnvironmentGuard()
		const abort = new AbortController()
		void readScenarios(latest, abort.signal).then(
			results => {
				if (!abort.signal.aborted && guard.isCurrent()) {
					setData({ snapshot: latest, results })
					setFailedBlock(undefined)
				}
			},
			() => {
				if (!abort.signal.aborted && guard.isCurrent()) setFailedBlock(block)
			},
		)
		return () => abort.abort()
	}, [attempt, block])
	return {
		data,
		failed: failedBlock === block,
		retry: () => {
			setFailedBlock(undefined)
			setAttempt(attempt + 1)
		},
	}
}

function StressResults({ snapshot: latest, own, drop, setDrop }: StressProps & { drop: string; setDrop: (value: string) => void }) {
	const { data, failed, retry } = useStressScenarios(latest)
	const failure = (
		<StateHint
			announcement='polite'
			presentation={{ key: 'load_failed', detail: copy.stressUnavailable }}
			actions={
				<button type='button' className='secondary' onClick={retry}>
					{common.retry}
				</button>
			}
		/>
	)
	if (data === undefined) return failed ? failure : <StateHint announcement='polite' presentation={{ key: 'loading', detail: copy.stressLoading, detailIsLoading: true }} />
	const { snapshot, results } = data
	const scenario = results.find(item => String(item.dropPercent) === drop)
	if (scenario === undefined) return failure
	const { symbol, decimals } = snapshot.collateral
	const demand = snapshot.demandRawCollateral
	const headroom = scenario.retainedRawCollateral > demand ? scenario.retainedRawCollateral - demand : 0n
	const outdated = snapshot.blockNumber !== latest.blockNumber || snapshot.blockHash !== latest.blockHash
	const opportunity = own && !outdated ? securityPoolPreventiveOpportunity(snapshot, scenario) : undefined
	const collateral = (amount: bigint) => <CurrencyValue value={amount} suffix={symbol} units={decimals} exactWhenRoundedToZero />
	return (
		<>
			<p className='detail'>{copy.stressAssumption(symbol, snapshot.blockNumber)}</p>
			{failed && failure}
			{outdated && !failed && <UserMessage announcement='polite' detail={copy.stressUpdating} />}
			<ViewTabs className='statoblast-stress-drops' ariaLabel={copy.stressDrop} variant='segmented' value={drop} onChange={setDrop} options={results.map(row => ({ value: String(row.dropPercent), label: copy.stressPercent(row.dropPercent) }))} />
			<MetricGrid>
				<MetricField label={copy.stressDemand}>{collateral(demand)}</MetricField>
				<MetricField label={copy.stressBacking}>{collateral(scenario.backingRawCollateral)}</MetricField>
				<MetricField label={copy.stressGap}>{collateral(scenario.shortageRawCollateral)}</MetricField>
				<MetricField label={copy.stressHeadroom}>{collateral(headroom)}</MetricField>
			</MetricGrid>
			<p className='detail'>{copy.stressLimits}</p>
			{!outdated && scenario.shortageRawCollateral === 0n && <UserMessage detail={copy.stressCovered} />}
			{opportunity !== undefined && (
				<>
					<UserMessage title={copy.stressPlan(scenario.dropPercent)} detail={<p>{opportunity.depositOnly ? copy.stressDeposit : copy.stressIncrease(opportunity.additionalAttoRep > 0n)}</p>} />
					<MetricGrid>
						<MetricField label={copy.stressExtraRep}>
							<CurrencyValue value={opportunity.additionalAttoRep} suffix={common.rep} precision='exact' />
						</MetricField>
						<MetricField label={copy.stressTotal}>
							<CurrencyValue value={opportunity.suggestedCommitmentRawCollateral} suffix={symbol} units={decimals} precision='exact' />
						</MetricField>
					</MetricGrid>
					{opportunity.requiresFundedReport && <UserMessage tone='warning' detail={copy.largerReportRequired} />}
					<UserMessage tone='warning' detail={copy.stressRisk} />
				</>
			)}
		</>
	)
}

export function SecurityPoolStressPanel({ snapshot, own, current }: StressProps & { current: boolean }) {
	const [open, setOpen] = useState(false)
	const [drop, setDrop] = useState('50')
	return (
		<>
			{current ? (
				<>
					<MetricGrid>
						<MetricField label={copy.reservePrice(snapshot.collateral.symbol)}>
							<CurrencyValue value={snapshot.reservePrice} units={36 - snapshot.collateral.decimals} exactWhenRoundedToZero />
						</MetricField>
						<MetricField label={copy.reserveBacking}>
							<CurrencyValue value={snapshot.reserveBackingRawCollateral} units={snapshot.collateral.decimals} suffix={snapshot.collateral.symbol} />
						</MetricField>
						<MetricField label={copy.reserveRetained}>
							<CurrencyValue value={snapshot.reserveActiveRawCollateral} units={snapshot.collateral.decimals} suffix={snapshot.collateral.symbol} />
						</MetricField>
						<MetricField label={copy.reserveCapacity}>
							<CurrencyValue value={snapshot.availableMintCapacityRawCollateral} units={snapshot.collateral.decimals} suffix={snapshot.collateral.symbol} />
						</MetricField>
					</MetricGrid>
					<p className='detail'>{copy.reserveRule}</p>
				</>
			) : (
				<p className='detail'>{copy.reserveStale}</p>
			)}
			<details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
				<summary>{copy.stressTitle}</summary>
				{!current && <UserMessage detail={copy.stressPriceRequired} />}
				{open && current && <StressResults snapshot={snapshot} own={own} drop={drop} setDrop={setDrop} />}
			</details>
		</>
	)
}
