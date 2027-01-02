import { useOldActionDataNotice } from '../../useStatoblastPageRefresh.js'
import * as pageCopy from '../../../copy/securityPoolPage.js'
import { capital as transactionCopy } from '../../../copy/securityPoolTransactions.js'
import * as collateralCopy from '../../../copy/collateral.js'
import { useId } from 'preact/hooks'
import { formatCurrencyBalanceWithUnit, formatDuration, formatRoundedCurrencyBalance, formatValueWithUnit } from '@zoltar/ui-core-shared/lib/formatters.js'
import { minimumSecurityPoolHealthFactorBps, securityPoolReporterFeeBps } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import { MetricGrid } from '@zoltar/ui-core-shared/components/MetricGrid.js'
import { MetricField } from '@zoltar/ui-core-shared/components/MetricField.js'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { TokenApprovalControl } from '@zoltar/ui-core-shared/components/TokenApprovalControl.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { ActionLauncherButton } from '@zoltar/ui-core-shared/components/ActionLauncherButton.js'
import { SecurityPoolButton, SecurityPoolInput, type SecurityPoolActions } from './SecurityPoolControls.js'
import { SecurityPoolStressPanel } from './SecurityPoolStress.js'
import { SecurityPoolReductionPreview } from './SecurityPoolReductionPreview.js'
import type { useSecurityPoolAggregate } from '../hooks/useSecurityPoolAggregate.js'
import { capitalAuthorizationReason, requiredSecurityPoolCollateral, withdrawableAfterIncrease } from '../lib/capital.js'
import * as copy from '../../../copy/securityPoolCapital.js'
import * as common from '@zoltar/ui-core-shared/copy/common.js'

/** Health in percent at the end of the gauge. */
const gaugeMax = 200

const healthPercent = (rep: bigint, backing: bigint) => Number((rep * 10_000n) / backing) / 100
const formatHealthPercent = (health: number) => health.toLocaleString('en-US', { maximumFractionDigits: 1 })

type Model = ReturnType<typeof useSecurityPoolAggregate>
export function SecurityPoolAggregatePanel({ model, actions, priceDeadlineChecking = false, positionMode = 'own' }: { positionMode?: 'own' | 'other' | 'none'; priceDeadlineChecking?: boolean; model: Model; actions: Pick<SecurityPoolActions, 'scope' | 'busy'> & Partial<Pick<SecurityPoolActions, 'lastFailedAction'>> }) {
	const snapshot = model.snapshot
	const oldActionData = useOldActionDataNotice(positionMode === 'own' ? model.displayedAt : undefined)
	const actionDescription = (hint: string) =>
		oldActionData === undefined ? (
			hint
		) : (
			<>
				{oldActionData}
				<br />
				{hint}
			</>
		)
	const fieldsLoading = model.loading && snapshot === undefined
	const capitalId = useId()
	const stress = snapshot !== undefined && !snapshot.frozen && !snapshot.importing && snapshot.forkTime === 0n && (
		<SecurityPoolStressPanel
			key={`${snapshot.chainId}:${snapshot.securityPool}:${snapshot.universeId}:${snapshot.underwriterLedger}:${snapshot.owner}`}
			snapshot={snapshot}
			own={positionMode === 'own' && model.pendingReduction === undefined && snapshot.admission.mode !== 'custom'}
			current={snapshot.priceValid && !priceDeadlineChecking && !model.showingPreviousSnapshot}
		/>
	)
	if (positionMode === 'none') {
		return (
			<SectionBlock title={pageCopy.poolTabLabels.capital}>
				<UserMessage detail={pageCopy.connectToSeePosition} />
				{stress}
			</SectionBlock>
		)
	}
	const positionTitle = positionMode === 'other' ? pageCopy.position : pageCopy.yourPosition
	const currentPosition = model.activePosition
	const queuedReduction = model.pendingReduction
	const queued = queuedReduction !== undefined
	const collateral = (value: bigint | undefined) => <CurrencyValue value={value} suffix={snapshot?.collateral.symbol ?? collateralCopy.fallback} units={snapshot?.collateral.decimals ?? 0} />
	const rep = (value: bigint | undefined) => <CurrencyValue value={value} suffix={common.rep} />
	const backing = snapshot === undefined ? 0n : requiredSecurityPoolCollateral(snapshot, snapshot.ownerCommitmentRawCollateral)
	const fullBacking = Number(minimumSecurityPoolHealthFactorBps) / 100
	const health = priceDeadlineChecking || currentPosition === undefined || backing === 0n || snapshot?.priceValid !== true ? undefined : healthPercent(currentPosition.rep, backing)
	const liquidation = snapshot === undefined || snapshot.conservativePrice === 0n ? undefined : Number((snapshot.liquidationPrice * 10_000n) / snapshot.conservativePrice) / 100
	const liquidationDuration = snapshot?.liquidationDuration === undefined ? undefined : formatDuration(snapshot.liquidationDuration)
	const accruedOnly = snapshot?.owner !== undefined && snapshot.claimableEarnings === undefined
	const reporterShare = String(Number(securityPoolReporterFeeBps) / 100)
	const liquidationNotice = liquidation === undefined || liquidationDuration === undefined ? copy.liquidationHint(reporterShare, liquidationDuration) : copy.takeoverThresholdNotice(liquidation.toLocaleString('en-US', { maximumFractionDigits: 2 }), reporterShare, liquidationDuration)
	const priceCurrent = snapshot?.priceValid === true && !priceDeadlineChecking
	const disabled = priceDeadlineChecking || actions.busy !== undefined || fieldsLoading || model.showingPreviousSnapshot
	const disabledReason = actions.busy !== undefined ? copy.actionPending : copy.readUnavailable
	let maximumCommitmentReason: string | undefined
	if (disabled) maximumCommitmentReason = disabledReason
	else if (model.maximumCommitment === undefined) maximumCommitmentReason = copy.maximumUnavailable
	const sections = [
		{ id: 'deposit', label: copy.deposit, value: rep(snapshot?.ownerPrincipalAttoRep) },
		{ id: 'commitment', label: pageCopy.commitmentSection, value: collateral(snapshot?.ownerCommitmentRawCollateral) },
		{ id: 'withdraw', label: copy.withdraw, value: rep(snapshot?.withdrawableAttoRep) },
		{ id: 'earnings', label: accruedOnly ? copy.accruedOnly : copy.earnings, value: collateral(snapshot?.claimableEarnings?.feesRawCollateral ?? snapshot?.accruedFeesRawCollateral) },
	]
	let releaseLabel = copy.releaseReduction
	if (model.serveReason === undefined && actions.lastFailedAction === 'serveSecurityPoolReduction') releaseLabel = copy.retryRelease
	else if (snapshot !== undefined && queuedReduction !== undefined) releaseLabel = copy.releaseKeeping(formatCurrencyBalanceWithUnit(queuedReduction.targetCommitment, snapshot.collateral.symbol, snapshot.collateral.decimals))
	let reductionLabel = copy.reduceCommitment
	if (model.cancelling) reductionLabel = copy.cancelReduction
	else if (queued) reductionLabel = copy.changeReduction
	const previewStatus = queuedReduction?.reductionPreview?.status
	const waitingReasonId = previewStatus !== undefined && model.serveReason === copy.reductionPreviewStatus[previewStatus] ? `${capitalId}-waiting` : undefined
	const waitingUnchanged = queuedReduction !== undefined && model.commitmentRawCollateral === queuedReduction.targetCommitment
	const previewCommitment = waitingUnchanged ? queuedReduction.commitment : (model.commitmentRawCollateral ?? snapshot?.ownerCommitmentRawCollateral)
	const increasing = snapshot !== undefined && model.commitmentRawCollateral !== undefined && model.commitmentRawCollateral > snapshot.ownerCommitmentRawCollateral
	// A cancelled reduction is sent like any other lower or equal commitment, and needs no REP price.
	const reducing = (model.reducing || model.cancelling) && currentPosition !== undefined
	const previewReady = priceCurrent && snapshot !== undefined && previewCommitment !== undefined
	const previewRep = previewReady ? requiredSecurityPoolCollateral(snapshot, previewCommitment) : undefined
	const commitmentShortfall = increasing && previewRep !== undefined && previewRep > snapshot.ownerPrincipalAttoRep ? previewRep - snapshot.ownerPrincipalAttoRep : undefined
	// An increase that only waits for a larger price report still gets the warning, so the owner sees it before paying for that report.
	const increaseReason = increasing ? capitalAuthorizationReason(snapshot, model.commitmentRawCollateral) : undefined
	const increasePossible = increasing && commitmentShortfall === undefined && (increaseReason === undefined || increaseReason === transactionCopy.priceForLargerCommitment)
	// No spare REP means the health gauge would then show exactly full backing.
	const noSpareRep = positionMode === 'own' && increasePossible && previewRep !== undefined && formatHealthPercent(healthPercent(snapshot.ownerPrincipalAttoRep, previewRep)) === formatHealthPercent(fullBacking)
	let defaultCommitmentHint: string | undefined
	if (snapshot !== undefined)
		defaultCommitmentHint = queuedReduction === undefined ? copy.newCommitmentHint(snapshot.collateral.symbol, currentPosition !== undefined && !increasing) : copy.waitingCommitmentHint(formatCurrencyBalanceWithUnit(queuedReduction.commitment, snapshot.collateral.symbol, snapshot.collateral.decimals))
	const commitmentHint = commitmentShortfall === undefined ? defaultCommitmentHint : copy.commitmentShortfall(formatCurrencyBalanceWithUnit(commitmentShortfall, common.rep))
	let estimatedWithdrawal: bigint | undefined
	if (previewReady) estimatedWithdrawal = increasing ? withdrawableAfterIncrease(snapshot, previewCommitment) : snapshot.withdrawableAttoRep
	const currentRep = priceCurrent && snapshot !== undefined ? requiredSecurityPoolCollateral(snapshot, snapshot.ownerCommitmentRawCollateral) : undefined
	const reductionRow =
		queuedReduction === undefined
			? { label: copy.commitment, before: collateral(snapshot?.ownerCommitmentRawCollateral), after: collateral(previewCommitment) }
			: { label: copy.completedReductionCommitment, before: collateral(queuedReduction.targetCommitment), after: model.cancelling ? copy.noReduction : collateral(previewCommitment) }
	const previewRows = reducing
		? [reductionRow]
		: [
				{ label: copy.commitment, before: collateral(snapshot?.ownerCommitmentRawCollateral), after: collateral(previewCommitment) },
				{ label: copy.previewBacking, before: rep(currentRep), after: rep(previewRep) },
				{ label: copy.withdrawableRep, before: rep(snapshot?.withdrawableAttoRep), after: increasing && estimatedWithdrawal !== undefined && estimatedWithdrawal > 0n && estimatedWithdrawal < 10n ** 14n ? copy.smallWithdrawal : rep(estimatedWithdrawal) },
			]
	const opportunity = model.opportunity
	const collateralText = (amount: bigint) => formatCurrencyBalanceWithUnit(amount, snapshot?.collateral.symbol ?? collateralCopy.fallback, snapshot?.collateral.decimals ?? 0)
	const depositApproval = (
		<TokenApprovalControl
			actionLabel={copy.deposit}
			compact
			customAmountDisclosureLabel={copy.adjustApproval}
			allowanceError={snapshot !== undefined ? undefined : model.readError}
			allowanceLoading={fieldsLoading}
			approvedAmount={snapshot?.allowanceAttoRep}
			disabled={disabled}
			guardMessage={model.fundingReason}
			onApprove={value => {
				if (value !== undefined) void model.approve(value)
			}}
			pending={actions.busy === 'approveSecurityPoolRep'}
			pendingLabel={copy.approving}
			requiredAmount={model.depositAttoRep}
			resetKey={`${snapshot?.underwriterLedger}:${snapshot?.owner}:${model.depositAmount}`}
			tokenSymbol={common.rep}
			tokenUnits={18}
		/>
	)

	const depositAction = <SecurityPoolButton model={actions} action='depositSecurityPoolRep' label={copy.deposit} pendingLabel={copy.depositing} reason={model.depositReason} onClick={model.deposit} />

	return (
		<div className='statoblast-capital-layout'>
			<nav className='statoblast-capital-nav' aria-label={pageCopy.capitalSections}>
				{sections.map(section => (
					<button
						key={section.id}
						type='button'
						className='secondary'
						onClick={() => {
							const heading = document.getElementById(`${capitalId}-${section.id}`)
							heading?.scrollIntoView({ block: 'start' })
							heading?.focus({ preventScroll: true })
						}}
					>
						{section.label}
						{snapshot !== undefined && section.value !== undefined && <small>{section.value}</small>}
					</button>
				))}
			</nav>
			<SectionBlock className='statoblast-capital-position' title={positionTitle}>
				{snapshot !== undefined && snapshot.unclaimedRepairAuctionBids > 0n && <UserMessage tone='warning' detail={copy.unclaimedAuctionBidsDetail(snapshot.unclaimedRepairAuctionBids)} />}
				{currentPosition !== undefined && currentPosition.liquidationStarted !== 0n && <UserMessage tone='warning' detail={copy.auctionInProgress} />}
				<div className='statoblast-health-gauge'>
					<strong>{health === undefined ? pageCopy.healthUnavailable : pageCopy.formatHealth(formatHealthPercent(health))}</strong>
					{health !== undefined && (
						<div className='statoblast-marked-meter'>
							<meter min={0} max={gaugeMax} low={liquidation} high={fullBacking} optimum={gaugeMax} value={Math.min(health, gaugeMax)} aria-label={pageCopy.positionHealth} />
							{[liquidation, fullBacking].map((point, index) => (point === undefined ? undefined : <span key={index} aria-hidden='true' style={{ insetInlineStart: `${Math.min(99, (point * 100) / gaugeMax)}%` }} />))}
						</div>
					)}
					<p>
						{liquidation === undefined ? pageCopy.liquidationThresholdUnavailable : pageCopy.formatLiquidation(liquidation)}
						{pageCopy.backingTail(fullBacking)}
					</p>
				</div>

				<MetricGrid>
					<MetricField label={copy.withdrawableRep} loading={fieldsLoading}>
						<CurrencyValue value={snapshot?.withdrawableAttoRep} suffix={common.rep} />
					</MetricField>
					<MetricField label={copy.principalRep} loading={fieldsLoading}>
						<CurrencyValue value={snapshot?.ownerPrincipalAttoRep} suffix={common.rep} />
					</MetricField>
					<MetricField label={copy.commitment} loading={fieldsLoading}>
						<CurrencyValue value={snapshot?.ownerCommitmentRawCollateral} suffix={snapshot?.collateral.symbol ?? collateralCopy.fallback} units={snapshot?.collateral.decimals ?? 0} />
					</MetricField>
				</MetricGrid>
			</SectionBlock>
			<SectionBlock headingId={`${capitalId}-deposit`} title={copy.deposit} description={actionDescription(copy.idleDepositHint)}>
				<SecurityPoolInput label={copy.repAmount} value={model.depositAmount} onChange={model.setDepositAmount} disabled={disabled} hint={snapshot !== undefined ? copy.walletBalanceHint(formatCurrencyBalanceWithUnit(snapshot.walletAttoRep, common.rep)) : undefined} numeric />
				{model.depositNotice !== undefined && <UserMessage tone='warning' detail={model.depositNotice} />}
				<ol className='statoblast-capital-actions'>
					<li>{depositApproval}</li>
					<li>{depositAction}</li>
				</ol>
			</SectionBlock>
			<SectionBlock headingId={`${capitalId}-commitment`} title={pageCopy.commitmentSection} description={oldActionData}>
				{positionMode === 'own' && snapshot !== undefined && opportunity !== undefined && priceCurrent && (
					<UserMessage
						title={copy.backingShortage(collateralText(opportunity.shortageRawCollateral))}
						detail={<p>{copy.backingSummary(collateralText(snapshot.healthyCommitmentRawCollateral), collateralText(snapshot.demandRawCollateral))}</p>}
						actionHint={
							<>
								{copy.suggestedTotal(collateralText(opportunity.suggestedCommitmentRawCollateral), opportunity.suggestedCommitmentRawCollateral > snapshot.ownerCommitmentRawCollateral + opportunity.shortageRawCollateral)}
								{opportunity.requiresFundedReport && ` ${copy.largerReportRequired}`}
							</>
						}
						actions={<ActionLauncherButton tone='secondary' idleLabel={copy.useSuggestedTotal} pendingLabel={copy.useSuggestedTotal} availability={{ disabled, reason: disabled ? disabledReason : undefined }} onClick={model.useSuggestedCommitment} />}
					/>
				)}
				{stress}
				{snapshot !== undefined && queuedReduction !== undefined && (
					<div>
						<SecurityPoolReductionPreview snapshot={snapshot} position={queuedReduction} reasonId={waitingReasonId} />
						<UserMessage detail={copy.reductionLiquidationRisk} />
						<SecurityPoolButton model={actions} action='serveSecurityPoolReduction' label={releaseLabel} pendingLabel={copy.serving} reason={model.serveReason} sharedReasonId={actions.busy === undefined ? waitingReasonId : undefined} onClick={model.serve} />
					</div>
				)}
				{!reducing && (!queued || increasing) && <UserMessage tone='warning' detail={snapshot !== undefined && liquidationDuration === undefined ? `${copy.durationUnavailable} ${liquidationNotice}` : liquidationNotice} />}
				<div className='statoblast-capital-plan'>
					<div>
						<SecurityPoolInput label={copy.newCommitment} hint={commitmentHint} value={model.commitmentAmount} onChange={model.setCommitmentAmount} disabled={disabled} numeric />
						{snapshot !== undefined && (
							<div className='statoblast-capital-presets'>
								<button type='button' className='secondary' disabled={disabled} onClick={() => model.setCommitmentAmount(formatUnits(snapshot.ownerCommitmentRawCollateral, snapshot.collateral.decimals))}>
									{copy.currentCommitmentPreset}
								</button>
								<ActionLauncherButton tone='secondary' idleLabel={common.max} pendingLabel={common.max} availability={{ disabled: maximumCommitmentReason !== undefined, reason: maximumCommitmentReason }} onClick={model.useMaximumCommitment} />
							</div>
						)}
					</div>
					{snapshot !== undefined && !waitingUnchanged && (
						<table className='statoblast-capital-preview'>
							<caption>{copy.preview}</caption>
							<thead>
								<tr>
									<td />
									<th scope='col'>{reducing && queued ? copy.previewWaiting : copy.previewBefore}</th>
									<th scope='col'>{reducing && !queued ? copy.afterReduction : copy.previewAfter}</th>
								</tr>
							</thead>
							<tbody>
								{previewRows.map(row => (
									<tr key={row.label}>
										<th scope='row'>{row.label}</th>
										<td>{row.before}</td>
										<td>{row.after ?? '—'}</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</div>
				{snapshot !== undefined && previewCommitment !== undefined && previewCommitment >= snapshot.economics.minimumCommitmentRawCollateral && previewCommitment < 2n * snapshot.economics.minimumCommitmentRawCollateral && <UserMessage tone='warning' detail={copy.smallCommitmentRisk} />}
				{noSpareRep && <UserMessage tone='warning' announcement='polite' detail={copy.noSpareRep} />}
				{model.reducing && <UserMessage detail={queued ? copy.changeReductionHint : copy.reductionHint} />}
				{queued && increasing && <UserMessage detail={copy.raiseEndsReduction} />}
				{(increasing || reducing) && (
					<ol className='statoblast-capital-actions'>
						{increasing && (
							<li>
								<SecurityPoolButton model={actions} action='authorizeSecurityPoolCommitment' label={currentPosition === undefined ? copy.setCommitment : copy.increaseCommitment} pendingLabel={copy.authorizing} reason={model.authorizeReason} onClick={model.authorize} />
							</li>
						)}
						{reducing && (
							<li>
								<SecurityPoolButton
									model={actions}
									action={`reduceSecurityPool-${currentPosition.id}`}
									label={reductionLabel}
									pendingLabel={model.cancelling ? copy.cancellingReduction : copy.reducingCommitment}
									reason={model.positionReasons(currentPosition.id).reduceCommitment}
									onClick={() => model.reduceCommitment(currentPosition.id)}
								/>
							</li>
						)}
					</ol>
				)}
			</SectionBlock>
			<SectionBlock headingId={`${capitalId}-withdraw`} title={copy.withdraw} description={actionDescription(copy.withdrawHint)}>
				<SecurityPoolInput
					label={copy.repAmount}
					value={model.withdrawalAmount}
					onChange={model.setWithdrawalAmount}
					disabled={disabled}
					hint={snapshot !== undefined ? copy.maximumWithdrawalHint(formatValueWithUnit(formatRoundedCurrencyBalance(snapshot.withdrawableAttoRep, 18, 2, 'down'), common.rep)) : undefined}
					action={
						snapshot !== undefined && (
							<button type='button' className='secondary' disabled={disabled || snapshot.withdrawableAttoRep === 0n} onClick={() => model.setWithdrawalAmount(formatUnits(snapshot.withdrawableAttoRep, 18))}>
								{common.max}
							</button>
						)
					}
					numeric
				/>
				<SecurityPoolButton model={actions} action='withdrawSecurityPoolRep' label={copy.withdraw} pendingLabel={copy.withdrawing} reason={model.withdrawReason} onClick={model.withdraw} />
			</SectionBlock>
			<SectionBlock headingId={`${capitalId}-earnings`} title={copy.earnings} description={actionDescription(snapshot !== undefined ? copy.formatFeeVesting(formatDuration(snapshot.economics.purchaseFeePeriod), formatDuration(snapshot.economics.resolutionFeePeriod)) : copy.earningsHint)}>
				<MetricGrid>
					<MetricField label={accruedOnly ? copy.accruedOnly : copy.ethEarnings} loading={fieldsLoading}>
						<CurrencyValue value={snapshot?.claimableEarnings?.feesRawCollateral ?? snapshot?.accruedFeesRawCollateral} suffix={snapshot?.collateral.symbol ?? collateralCopy.fallback} units={snapshot?.collateral.decimals ?? 0} />
					</MetricField>
				</MetricGrid>
				{snapshot !== undefined && snapshot.claimableEarnings === undefined && <UserMessage tone='warning' announcement='polite' detail={copy.creditedOnly} />}
				<SecurityPoolButton model={actions} action='claimSecurityPoolEarnings' label={copy.claim} pendingLabel={copy.claiming} reason={model.claimReason} onClick={model.claim} />
			</SectionBlock>
		</div>
	)
}
