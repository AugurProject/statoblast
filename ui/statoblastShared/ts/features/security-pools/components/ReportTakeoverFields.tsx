import { useId } from 'preact/hooks'
import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { InlineHint } from '@zoltar/ui-core-shared/components/InlineHint.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import * as common from '@zoltar/ui-core-shared/copy/common.js'
import type { useSecurityPoolPrice } from '../hooks/useSecurityPoolPrice.js'
import * as copy from '../../../copy/securityPoolReportTakeover.js'
import { minimumHealth, minimumHealthHint } from '../../../copy/securityPoolTakeover.js'
import { SecurityPoolInput } from './SecurityPoolControls.js'

/** Optional takeover that runs when the drafted price report settles, with its estimated result. */
export function ReportTakeoverFields({ takeover, collateral, disabled }: { takeover: ReturnType<typeof useSecurityPoolPrice>['takeover']; collateral: { symbol: string; decimals: number }; disabled: boolean }) {
	const hintId = useId()
	const { attached, estimate, fieldErrors, loading, reason } = takeover
	const hasFieldError = Object.values(fieldErrors).some(error => error !== undefined)
	const preview = estimate?.preview
	return (
		<fieldset className='statoblast-report-takeover'>
			<div>
				<label className='statoblast-choice-confirmation'>
					<input type='checkbox' checked={attached} disabled={disabled || !takeover.ready} aria-describedby={hintId} onChange={event => takeover.setAttached(event.currentTarget.checked)} />
					{copy.attach}
				</label>
				<p id={hintId} className='detail'>
					{copy.attachHint}
				</p>
			</div>
			{attached && (
				<>
					<div className='form-grid'>
						<SecurityPoolInput label={copy.position} error={fieldErrors.position} value={takeover.positionInput} onChange={takeover.setPosition} disabled={disabled} numeric />
						<SecurityPoolInput label={copy.commitment(collateral.symbol)} error={fieldErrors.commitment} hint={copy.commitmentHint} value={takeover.commitmentInput} onChange={takeover.setCommitment} disabled={disabled} numeric />
						<SecurityPoolInput label={copy.minimumReward} error={fieldErrors.reward} hint={copy.minimumRewardHint(formatUnits(SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS, 2))} value={takeover.rewardInput} onChange={takeover.setReward} disabled={disabled} numeric />
						<SecurityPoolInput label={minimumHealth} error={fieldErrors.health} hint={fieldErrors.health === undefined ? minimumHealthHint : undefined} value={takeover.healthInput} onChange={takeover.setHealth} disabled={disabled} numeric />
					</div>
					{preview !== undefined && (
						<div className='statoblast-liquidation-comparison' aria-busy={loading}>
							<div className='statoblast-report-takeover-heading' aria-live='polite'>
								<strong>{copy.preview}</strong>
								{loading && <span className='detail'>{copy.updating}</span>}
							</div>
							<dl>
								{[
									{ label: copy.takenOver, value: preview.commitment, suffix: collateral.symbol, units: collateral.decimals },
									{ label: copy.reporterFee, value: preview.reward, suffix: common.rep, units: 18 },
									{ label: copy.resultingCommitment, value: preview.resultingCommitment, suffix: collateral.symbol, units: collateral.decimals },
									{ label: copy.resultingPledge, value: preview.resultingPledge, suffix: common.rep, units: 18 },
									{ label: copy.requiredPledge, value: preview.requiredPledge, suffix: common.rep, units: 18 },
								].map(row => (
									<div key={row.label}>
										<dt>{row.label}</dt>
										<dd>
											<CurrencyValue value={row.value} suffix={row.suffix} units={row.units} />
										</dd>
									</div>
								))}
							</dl>
							<p className='detail'>{copy.estimateHint}</p>
						</div>
					)}
					{reason !== undefined && !hasFieldError && !(loading && preview !== undefined) && <InlineHint message={reason} loading={loading} />}
					{estimate?.rewardBelowBounty && <UserMessage tone='warning' detail={copy.rewardBelowBounty} />}
					<UserMessage tone='warning' detail={copy.failureHint} />
					<details>
						<summary>{copy.changesHeading}</summary>
						<p className='detail'>{copy.changesHint}</p>
					</details>
				</>
			)}
		</fieldset>
	)
}
