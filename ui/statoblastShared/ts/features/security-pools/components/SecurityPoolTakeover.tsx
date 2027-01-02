import { emitFlowAlert } from '@zoltar/ui-core-shared/lib/flowAlerts.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import { getBrowserStorage } from '@zoltar/ui-core-shared/lib/browserStorage.js'
import { usePageVisible } from '@zoltar/ui-core-shared/hooks/useDataRefresh.js'
import { formatUnits, type Address } from '@zoltar/core-shared/evm/ethereum'
import { getVisualRatio } from '@zoltar/ui-core-shared/lib/visualMetrics.js'
import { formatDuration, formatTimestamp, formatTimestampDateTime } from '@zoltar/ui-core-shared/lib/formatters.js'
import { Badge } from '@zoltar/ui-core-shared/components/Badge.js'
import { currentStateCheckFailed, formatOldDataCheck } from '@zoltar/ui-core-shared/copy/transaction.js'
import { requiredSecurityPoolCollateral } from '../lib/capital.js'
import * as collateralCopy from '../../../copy/collateral.js'
import { useSignal } from '@preact/signals'
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks'
import {
	minimumSecurityPoolHealthFactorBps,
	securityPoolReporterFeeBps,
	buildSecurityPoolCapitalSettleFreeCutRequest,
	buildSecurityPoolCapitalTakeOverWithBoundsRequest,
	securityPoolTakeoverSource,
	securityPoolTakeoverFill,
	securityPoolFillRestoresSource,
	securityPoolRestorativeFill,
	SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS,
	securityPoolTakeoverRewardFloor,
} from '@zoltar/statoblast-shared/statoblast/securityPool'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capital, statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as index } from '../../../contractArtifact.js'
import { securityPoolAmountOrUndefined, securityPoolUnsignedId } from '../lib/draft.js'
import { securityPoolBasisPointsOrUndefined } from '../lib/creation.js'
import { SecurityPoolButton, SecurityPoolInput, type SecurityPoolActions } from './SecurityPoolControls.js'
import { InlineHint } from '@zoltar/ui-core-shared/components/InlineHint.js'
import * as copy from '../../../copy/securityPoolTakeover.js'
import { changedSinceReview } from '../../../copy/app.js'
import * as common from '@zoltar/ui-core-shared/copy/common.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { reviewBalance, type ReviewRow } from '../lib/reviewRows.js'

import { liquidationHealth, readKnownLiquidationTargets, readTakeoverTerms, useLiquidationTarget, type LiquidationTarget, type TakeoverSnapshot } from '../hooks/useLiquidationTarget.js'
import { useStatoblastRefreshError } from '../../useStatoblastPageRefresh.js'
import { UpdatedAgo } from '@zoltar/ui-core-shared/components/UpdatedAgo.js'
import { RetryableNotice } from '@zoltar/ui-core-shared/components/RetryableNotice.js'
import { tryAgain } from '../../../copy/securityPoolPage.js'
import { followWithAutoRefresh } from '../../../copy/questionPage.js'
import { TakeoverBatch } from './TakeoverBatch.js'
import { LiquidationPositionsTable, type LiquidationPositionRow } from './LiquidationPositionsTable.js'

/** The target as the quote reads it, `liquidationElapsed` seconds into its reward clock. */
function takeoverPosition({ position, triggerPrice, repairPrice, spare, started, takeoverRewardPaidAttoRep, reporterBudget }: LiquidationTarget, liquidationElapsed: bigint) {
	return { ...position, liquidationTerms: [triggerPrice, repairPrice, spare] as const, liquidationStarted: started, takeoverRewardPaidAttoRep, reporterBudget, liquidationElapsed }
}

function LiquidationTime({ timestamp }: { timestamp: bigint }) {
	const dateTime = formatTimestampDateTime(timestamp)
	if (dateTime === undefined) return undefined
	return (
		<time dateTime={dateTime} title={formatTimestamp(timestamp)}>
			{copy.formatUtcTime(dateTime.slice(11, 16))}
		</time>
	)
}

function TakeoverAmounts({ snapshot, source, projected, disabled, onUse }: { snapshot: TakeoverSnapshot; source: ReturnType<typeof securityPoolTakeoverSource>; projected: ReturnType<typeof securityPoolTakeoverSource>; disabled: boolean; onUse: (value: string, smaller: boolean) => void }) {
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	const minimumReason = useId()
	if (source.maximumTakeoverCommitment !== source.commitment) return undefined
	// Size against another minute of vesting, but display and sign the current
	// quote. The user must explicitly apply a new amount after any drift.
	const candidate = securityPoolRestorativeFill(projected, minimum)
	if (candidate === undefined) return undefined
	const smaller = securityPoolTakeoverFill(source, candidate.commitment, minimum)
	if (!securityPoolFillRestoresSource(source, smaller, minimum)) return undefined
	const receiver = snapshot.positions.find(position => position.id === snapshot.ownerAccount.positionId)
	const belowMinimum = (receiver?.commitment ?? 0n) + smaller.commitment < minimum
	const { symbol, decimals } = snapshot.collateral
	const full = securityPoolTakeoverFill(source, source.maximumTakeoverCommitment, minimum)
	return (
		<div className='statoblast-liquidation-reward'>
			<strong>{copy.compareAmounts}</strong>
			<p className='detail'>{copy.smallerRepairHint}</p>
			<dl className='statoblast-liquidation-reward-values'>
				{[
					{ label: copy.smallerAmount, fill: smaller, button: copy.useSmaller, blocked: belowMinimum },
					{ label: copy.fullAmount, fill: full, button: copy.useFull, blocked: false },
				].map(({ label, fill, button, blocked }) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>
							<CurrencyValue value={fill.commitment} suffix={symbol} units={decimals} decimals={6} exactWhenRoundedToZero />
						</dd>
						<dt>{copy.estimatedReward}</dt>
						<dd>
							<CurrencyValue value={fill.takeoverReward} suffix={common.rep} decimals={6} exactWhenRoundedToZero />
						</dd>
						<dd>
							<button type='button' className='secondary' disabled={disabled || blocked} aria-describedby={blocked ? minimumReason : undefined} onClick={() => onUse(formatUnits(fill.commitment, decimals), fill === smaller)}>
								{button}
							</button>
						</dd>
					</div>
				))}
			</dl>
			{belowMinimum && <InlineHint id={minimumReason} message={copy.receiverMinimum} />}
		</div>
	)
}

type ReviewTarget = Pick<LiquidationTarget, 'epoch' | 'position'> & { source: ReturnType<typeof securityPoolTakeoverSource> }

function liquidationReview(snapshot: TakeoverSnapshot, expected: ReviewTarget, positionId: bigint, build: (target: ReviewTarget) => { data: `0x${string}` }, compare: (target: ReviewTarget) => readonly ReviewRow[]) {
	let rows: readonly ReviewRow[] = []
	const readTarget = async (block?: bigint) => {
		const client = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
		const blockNumber = block ?? (await client.getBlock()).number
		if (typeof blockNumber !== 'bigint') throw new Error(currentStateCheckFailed)
		const [epoch, [, totalCommitmentRawCollateral], { position, demandRawCollateral, liquidationTerms, liquidationElapsed, takeoverRewardPaidAttoRep, reporterBudget }] = await Promise.all([
			client.readContract({ address: snapshot.commitmentIndex, abi: index.abi, functionName: 'latestObservationEpoch', blockNumber }),
			client.readContract({ address: snapshot.underwriterLedger, abi: capital.abi, functionName: 'totals', blockNumber }),
			readTakeoverTerms(client, snapshot, positionId, blockNumber),
		])
		// A covering report ends the auction. A change in backing or demand can
		// also switch between a paid transfer and a standalone removal.
		if (liquidationTerms[0] === 0n) throw new Error(changedSinceReview)
		const source = securityPoolTakeoverSource({ ...snapshot, totalCommitmentRawCollateral, demandRawCollateral }, { ...position, liquidationTerms, liquidationElapsed, takeoverRewardPaidAttoRep, reporterBudget }, snapshot.owner)
		if (source.minimumBlocked !== expected.source.minimumBlocked || source.healthy !== expected.source.healthy) throw new Error(changedSinceReview)
		return { epoch, position, source }
	}
	let baseline = expected
	return {
		readReviewRows: () => rows,
		refreshReviewData: async () => {
			const target = await readTarget()
			const data = build(target).data
			baseline = target
			return data
		},
		validateBeforeSubmit: async (block?: bigint) => {
			const target = await readTarget(block)
			const { epoch, position, source } = target
			const original = baseline.position
			if (epoch !== baseline.epoch || position.rep !== original.rep || position.commitment !== original.commitment || position.owner !== original.owner || ((source.healthy || source.minimumBlocked) && source.removed !== baseline.source.removed) || build(target).data !== build(baseline).data)
				throw new Error(changedSinceReview)
			rows = compare(target)
		},
	}
}

export function SecurityPoolTakeover({
	model,
	actions,
	positionId,
	wallet,
	autoRefresh = false,
}: {
	autoRefresh?: boolean
	positionId?: bigint | undefined
	wallet?: Address | undefined
	model: { snapshot: TakeoverSnapshot | undefined; presentationSnapshot?: TakeoverSnapshot | undefined }
	actions: Pick<SecurityPoolActions, 'ownerReason' | 'scope' | 'busy' | 'runSecurityPoolAction'>
}) {
	const positionInput = useSignal(positionId?.toString() ?? '')
	const openedPosition = useSignal(positionId)
	const commitmentInput = useSignal('')
	const usingSmaller = useSignal(false)
	const ownInput = useSignal('')
	const principalInput = useSignal('')
	const totalCommitmentInput = useSignal('')
	const rewardInput = useSignal('')
	const healthInput = useSignal(copy.defaultMinimumHealthPercent)
	const sharedReasonId = useId()
	const openReasonId = useId()
	const removalReasonId = useId()
	const snapshot = model.snapshot
	const draftPosition = securityPoolUnsignedId(positionInput.value, 96)
	const id = openedPosition.value
	const canOpenPosition = draftPosition !== undefined && draftPosition > 0n
	const pool = snapshot ?? model.presentationSnapshot
	const target = useLiquidationTarget(snapshot, model.presentationSnapshot, id)
	const preview = target.target
	const displayedSnapshot = target.displaySnapshot
	const fresh = target.fresh
	const refreshError = useStatoblastRefreshError(target.error, target.displayedAt)
	const ledgerKey = pool === undefined ? undefined : `zoltar-ui:positions:${pool.chainId}:${pool.underwriterLedger}`
	const [known, setKnown] = useState<{ ledgerKey: string; positions: string[] }>()
	const walletPosition = wallet !== undefined && pool?.owner.toLowerCase() === wallet.toLowerCase() && pool.ownerAccount.positionId !== 0n ? pool.ownerAccount.positionId.toString() : undefined
	const selectablePositions = useMemo(() => {
		const positions = known?.ledgerKey === ledgerKey ? (known?.positions ?? []) : []
		return walletPosition === undefined || positions.includes(walletPosition) ? positions : [walletPosition, ...positions]
	}, [known, ledgerKey, walletPosition])
	const savedTargets = useMemo(() => (pool !== undefined && selectablePositions.length > 0 ? readKnownLiquidationTargets(pool, selectablePositions) : undefined), [pool, selectablePositions, fresh])
	const positionRows: LiquidationPositionRow[] = selectablePositions.map(knownId => {
		if (id?.toString() === knownId && preview !== undefined) return { id: knownId, position: preview.position, started: preview.started, health: target.health }
		const position = pool?.positions.find(candidate => candidate.id.toString() === knownId)
		if (position !== undefined && pool !== undefined) return { id: knownId, position, started: position.liquidationStarted, health: liquidationHealth(pool, position) }
		const saved = savedTargets?.get(knownId)
		return { id: knownId, position: saved?.value.target.position, started: saved?.value.target.started, health: saved?.value.health, savedAt: saved?.savedAt }
	})
	const [clock, setClock] = useState(Date.now)
	const readAge = target.displayedAt === undefined ? 0 : Math.max(0, clock - target.displayedAt)
	const elapsedSinceRead = BigInt(Math.floor(readAge / 1000))
	const visible = usePageVisible()
	useEffect(() => {
		if (ledgerKey === undefined) return
		try {
			const positions = (getBrowserStorage('localStorage')?.getItem(ledgerKey) ?? '').split(',').filter(value => /^\d{1,29}$/.test(value) && securityPoolUnsignedId(value, 96) !== undefined && BigInt(value) > 0n)
			setKnown({ ledgerKey, positions: [...new Set(positions.map(value => BigInt(value).toString()))].slice(0, 50) })
		} catch (error) {
			if (!(error instanceof DOMException)) throw error
		}
	}, [ledgerKey])
	// Bounds are consent for one position of one owner, so another target starts with none. A snapshot refresh or a half-typed ID is not a new target.
	const boundsTarget = pool === undefined || id === undefined ? undefined : `${pool.chainId}:${pool.universeId}:${pool.underwriterLedger}:${pool.owner}:${id}`
	const lastBoundsTarget = useRef(boundsTarget)
	useEffect(() => {
		if (boundsTarget === undefined || boundsTarget === lastBoundsTarget.current) return
		const replacedTarget = lastBoundsTarget.current !== undefined
		lastBoundsTarget.current = boundsTarget
		if (!replacedTarget) return
		usingSmaller.value = false
		healthInput.value = copy.defaultMinimumHealthPercent
		for (const bound of [commitmentInput, ownInput, principalInput, totalCommitmentInput, rewardInput]) bound.value = ''
	}, [boundsTarget])
	useEffect(() => {
		if (ledgerKey === undefined || id === undefined || fresh === undefined || fresh.position.commitment === 0n) return
		const selected = id.toString()
		setKnown(previous => {
			const positions = previous?.ledgerKey === ledgerKey ? previous.positions : []
			if (positions.includes(selected)) return previous
			const updated = [selected, ...positions].slice(0, 50)
			try {
				getBrowserStorage('localStorage')?.setItem(ledgerKey, updated.join(','))
			} catch (error) {
				if (!(error instanceof DOMException)) throw error
			}
			return { ledgerKey, positions: updated }
		})
	}, [ledgerKey, id, fresh])
	useEffect(() => {
		if (!visible || preview === undefined || preview.started === 0n || target.displayedAt === undefined) return
		setClock(Date.now())
		const timer = setInterval(() => setClock(Date.now()), 1000)
		return () => clearInterval(timer)
	}, [preview, target.displayedAt, visible])
	const displayedSource =
		displayedSnapshot !== undefined && preview !== undefined && displayedSnapshot.conservativePrice > 0n && displayedSnapshot.liquidationPrice > 0n && displayedSnapshot.securityMultiplierBps > 0n
			? securityPoolTakeoverSource({ ...displayedSnapshot, demandRawCollateral: preview.demandRawCollateral }, takeoverPosition(preview, preview.elapsed), displayedSnapshot.owner)
			: undefined
	const source = fresh === undefined ? undefined : displayedSource
	const commitment = securityPoolAmountOrUndefined(commitmentInput.value, snapshot?.collateral.decimals ?? 18)
	const maximumOwnAttoRep = securityPoolAmountOrUndefined(ownInput.value)
	const maximumOwnerPrincipal = securityPoolAmountOrUndefined(principalInput.value)
	const rewardFloor = securityPoolAmountOrUndefined(rewardInput.value)
	const maximumOwnerCommitment = securityPoolAmountOrUndefined(totalCommitmentInput.value, snapshot?.collateral.decimals ?? 18)
	const healthBps = securityPoolBasisPointsOrUndefined(healthInput.value)
	const minimumHealthBps = healthBps === undefined || healthBps < minimumSecurityPoolHealthFactorBps ? undefined : healthBps
	let reason = actions.ownerReason
	if (reason === undefined && draftPosition !== id) reason = canOpenPosition ? copy.openPositionFirst : copy.enterTarget
	if (reason === undefined && (id === undefined || id === 0n)) reason = copy.enterTarget
	if (reason === undefined && fresh === undefined) reason = target.error !== undefined ? copy.currentTargetRequired : (target.error ?? copy.loading)
	if (reason === undefined && snapshot !== undefined && (snapshot.forkTime !== 0n || snapshot.frozen || snapshot.importing)) reason = copy.inactive
	const distressed = preview !== undefined && displayedSnapshot !== undefined && preview.position.commitment !== 0n && preview.started !== 0n
	// While the pool covers demand, nobody can take over and the owner can cut the unbacked commitment without a transfer.
	const cutAvailable = distressed && source !== undefined && (source.healthy || source.minimumBlocked) && source.removed !== 0n && source.commitment > 0n
	if (reason === undefined && fresh?.aggregateAuction) reason = copy.aggregateAuction
	const ownPosition = preview !== undefined && preview.position.owner === displayedSnapshot?.owner
	let removalReason = reason
	if (reason === undefined && (!distressed || (source?.healthy === true && !cutAvailable))) reason = removalReason = copy.notEligible
	if (reason === undefined && source?.minimumBlocked === true && !cutAvailable) reason = removalReason = copy.minimumBlocked
	if (reason === undefined && cutAvailable) {
		// The ledger lets only the owner cut.
		const cutHint = source?.minimumBlocked ? copy.minimumBlocked : copy.removeUnbackedInstead
		reason = ownPosition ? cutHint : copy.ownerCutOnly
		if (!ownPosition) removalReason = copy.ownerCutOnly
	}
	if (reason === undefined && ownPosition) reason = removalReason = copy.notEligible
	if (reason === undefined && source?.maximumTakeoverCommitment === 0n) reason = copy.additionalBacking
	if (removalReason === undefined && !cutAvailable) removalReason = copy.takeOverInstead
	const canSuggestAmount = reason === undefined
	if (reason === undefined && fresh !== undefined && commitment !== undefined && commitment > fresh.position.commitment) reason = copy.commitmentTooHigh
	if (reason === undefined && (commitment === undefined || commitment === 0n || maximumOwnAttoRep === undefined || maximumOwnerPrincipal === undefined || maximumOwnerCommitment === undefined)) reason = copy.enterBounds
	if (reason === undefined && minimumHealthBps === undefined) reason = copy.minimumHealthError
	if (reason === undefined && snapshot !== undefined && source !== undefined && commitment !== undefined && maximumOwnAttoRep !== undefined && maximumOwnerPrincipal !== undefined && maximumOwnerCommitment !== undefined) {
		const selectedFill = securityPoolTakeoverFill(source, commitment, snapshot.economics.minimumCommitmentRawCollateral)
		const { commitment: transferred, takeoverReward } = selectedFill
		const receiver = snapshot.positions.find(position => position.id === snapshot.ownerAccount.positionId)
		// The ledger pledges idle REP only up to the signed limit.
		const idle = snapshot.ownerAccount.freeAttoRep < maximumOwnAttoRep ? snapshot.ownerAccount.freeAttoRep : maximumOwnAttoRep
		const principal = (receiver?.rep ?? 0n) + idle + takeoverReward
		const available = principal - idle + snapshot.ownerAccount.freeAttoRep
		const totalCommitment = (receiver?.commitment ?? 0n) + transferred
		const required = requiredSecurityPoolCollateral(snapshot, totalCommitment, minimumHealthBps)
		if (transferred === 0n) reason = copy.wholeCommitmentRequired
		else if (usingSmaller.value && !securityPoolFillRestoresSource(source, selectedFill, snapshot.economics.minimumCommitmentRawCollateral)) reason = copy.repairChanged
		else if (rewardInput.value.trim() !== '' && (rewardFloor === undefined || rewardFloor === 0n || rewardFloor > takeoverReward)) reason = copy.rewardFloorError
		else if (snapshot.ownerAccount.positionId !== 0n && receiver === undefined) reason = copy.receiverMissing
		else if (receiver?.queued === true) reason = copy.receiverBatch
		else if (available < requiredSecurityPoolCollateral(snapshot, totalCommitment)) reason = copy.receiverCollateral
		else if (available < required) reason = copy.receiverHealth
		else if (principal < required) reason = copy.receiverOwnRepLimit
		else if (totalCommitment < snapshot.economics.minimumCommitmentRawCollateral) reason = copy.receiverMinimum
		else if (principal > maximumOwnerPrincipal) reason = copy.receiverPrincipalBound
		else if (totalCommitment > maximumOwnerCommitment) reason = copy.receiverCommitmentBound
	}

	const removeUnbackedCommitment = async () => {
		if (removalReason !== undefined || snapshot === undefined || fresh === undefined || source === undefined || id === undefined) throw new Error(removalReason ?? copy.notEligible)
		const reviewed = { ...fresh, source }
		const build = () => buildSecurityPoolCapitalSettleFreeCutRequest({ owner: snapshot.owner, underwriterLedger: snapshot.underwriterLedger, positionId: id })
		await actions.runSecurityPoolAction('removeSecurityPoolUnbackedCommitment', copy.removeUnbacked, () => ({
			...build(),
			reviewDescription: source.minimumBlocked ? copy.cutToMinimumReview : copy.removeUnbackedReview,
			...liquidationReview(snapshot, reviewed, id, build, target => {
				const { position, source: reduced } = target
				if (!(reduced.healthy || reduced.minimumBlocked) || reduced.removed === 0n || reduced.commitment === 0n) throw new Error(changedSinceReview)
				return [reviewBalance(copy.targetCommitment, position.commitment, reduced.commitment, snapshot.collateral.decimals, snapshot.collateral.symbol)]
			}),
		}))
	}
	const selectedTakeover = (() => {
		if (reason !== undefined || snapshot === undefined || fresh === undefined || source === undefined || id === undefined || commitment === undefined || maximumOwnAttoRep === undefined || maximumOwnerPrincipal === undefined || maximumOwnerCommitment === undefined || minimumHealthBps === undefined) return undefined
		const minimum = snapshot.economics.minimumCommitmentRawCollateral
		const reviewedFill = securityPoolTakeoverFill(source, commitment, minimum)
		const preserveRepair = usingSmaller.value || (reviewedFill.commitment < source.maximumTakeoverCommitment && securityPoolFillRestoresSource(source, reviewedFill, minimum))
		const minimumTakeoverReward = rewardFloor ?? securityPoolTakeoverRewardFloor(reviewedFill.takeoverReward)
		const reviewed = { ...fresh, source }
		const legFor = (target: ReviewTarget) => {
			if (commitment > target.position.commitment) throw new Error(changedSinceReview)
			const freshFill = securityPoolTakeoverFill(target.source, commitment, minimum)
			if (preserveRepair && !securityPoolFillRestoresSource(target.source, freshFill, minimum)) throw new Error(changedSinceReview)
			const { takeoverReward } = freshFill
			if (takeoverReward < minimumTakeoverReward) throw new Error(changedSinceReview)
			return {
				owner: snapshot.owner,
				underwriterLedger: snapshot.underwriterLedger,
				positionId: id,
				commitment,
				minimumTakeoverReward,
				maximumOwnAttoRep,
				bounds: { maximumOwnerPrincipal, maximumOwnerCommitment, minimumHealthBps, expectedAcceptedPriceEpoch: target.epoch },
			}
		}
		const build = (target: ReviewTarget) => buildSecurityPoolCapitalTakeOverWithBoundsRequest(legFor(target))
		const review = {
			reviewDescription: copy.review,
			...liquidationReview(snapshot, reviewed, id, build, ({ position }) => {
				const maximumTransfer = [position.commitment, commitment, maximumOwnerCommitment].reduce((least, next) => (least < next ? least : next))
				const { symbol, decimals } = snapshot.collateral
				const rows = [{ label: copy.additionalCommitment, value: copy.addedUpTo(formatUnits(maximumTransfer, decimals), symbol) }]
				if (maximumOwnAttoRep > 0n) rows.push({ label: copy.ownRepPledged, value: copy.addedUpTo(formatUnits(maximumOwnAttoRep, 18), common.rep) })
				// Quote the encoded floor. The live reward grows over time and does not invalidate the reviewed limits.
				if (minimumTakeoverReward > 0n) rows.push({ label: copy.takeoverReward, value: copy.rewardAtLeast(formatUnits(minimumTakeoverReward, 18), common.rep) })
				return rows
			}),
		}
		return { leg: legFor(reviewed), review }
	})()
	const takeOver = async () => {
		if (selectedTakeover === undefined) throw new Error(reason ?? copy.enterBounds)
		await actions.runSecurityPoolAction('takeOverSecurityPoolPosition', copy.takeOver, () => ({ ...buildSecurityPoolCapitalTakeOverWithBoundsRequest(selectedTakeover.leg), ...selectedTakeover.review }))
	}
	const duration = displayedSnapshot?.liquidationDuration
	const missingTiming = useRef<{ key: string; snapshot: typeof snapshot; alerted: boolean } | undefined>(undefined)
	useEffect(() => {
		if (snapshot === undefined || fresh === undefined) return
		if (!distressed || duration !== undefined) {
			missingTiming.current = undefined
			return
		}
		const key = `${snapshot.chainId}:${snapshot.commitmentIndex}:${snapshot.universeId}:${id}:${fresh.started}`
		if (missingTiming.current?.key !== key) missingTiming.current = { key, snapshot, alerted: false }
		else if (missingTiming.current.snapshot !== snapshot && !missingTiming.current.alerted) {
			missingTiming.current.alerted = true
			emitFlowAlert('liquidation_timing_unavailable')
		}
	}, [snapshot, fresh, distressed, duration, id])
	const liveElapsed = preview === undefined ? undefined : preview.elapsed + elapsedSinceRead
	const now = displayedSnapshot === undefined ? undefined : displayedSnapshot.timestamp + elapsedSinceRead
	const fullRewardAt = displayedSnapshot === undefined || preview === undefined || duration === undefined || displayedSnapshot.timestamp < preview.elapsed ? undefined : displayedSnapshot.timestamp - preview.elapsed + duration
	const quoteAt = (elapsed: bigint | undefined) =>
		displayedSnapshot === undefined || preview === undefined || displayedSource === undefined || elapsed === undefined ? undefined : securityPoolTakeoverSource({ ...displayedSnapshot, demandRawCollateral: preview.demandRawCollateral }, takeoverPosition(preview, elapsed), displayedSnapshot.owner)
	const liveTakeover = elapsedSinceRead === 0n ? displayedSource : quoteAt(liveElapsed)
	const projected = liveElapsed === undefined ? undefined : quoteAt(liveElapsed + 60n)
	const laterTakeover = quoteAt(duration)
	const rewardProgress = getVisualRatio({ value: liveTakeover?.maximumTakeoverReward, maxValue: laterTakeover?.maximumTakeoverReward })
	const receiver = displayedSnapshot?.positions.find(position => position.id === displayedSnapshot.ownerAccount.positionId)
	const fill = displayedSnapshot === undefined || displayedSource === undefined || commitment === undefined ? undefined : securityPoolTakeoverFill(displayedSource, commitment, displayedSnapshot.economics.minimumCommitmentRawCollateral)
	const pledgedBefore = receiver?.rep ?? 0n
	const unpledged = displayedSnapshot?.ownerAccount.freeAttoRep ?? 0n
	const pledging = maximumOwnAttoRep !== undefined && maximumOwnAttoRep < unpledged ? maximumOwnAttoRep : unpledged
	const commitmentBefore = receiver?.commitment ?? 0n
	const pledgedAfter = fill === undefined ? undefined : pledgedBefore + pledging + fill.takeoverReward
	const commitmentAfter = fill === undefined ? undefined : commitmentBefore + fill.commitment
	const repNeededBefore = displayedSnapshot === undefined ? undefined : requiredSecurityPoolCollateral(displayedSnapshot, commitmentBefore, minimumHealthBps)
	const repNeededAfter = displayedSnapshot === undefined || commitmentAfter === undefined ? undefined : requiredSecurityPoolCollateral(displayedSnapshot, commitmentAfter, minimumHealthBps)
	const healthAt = (rep: bigint | undefined, commitment: bigint | undefined) => {
		if (displayedSnapshot === undefined || rep === undefined || commitment === undefined || commitment === 0n) return undefined
		const backing = requiredSecurityPoolCollateral(displayedSnapshot, commitment)
		return backing === 0n ? undefined : copy.formatHealth(formatUnits((rep * 10_000n) / backing, 2))
	}
	const applySuggestedBound = () => {
		if (source === undefined) return
		principalInput.value = formatUnits(pledgedBefore + unpledged + source.rep, 18)
	}
	const displayCollateral = (value: bigint | undefined) => <CurrencyValue value={value} suffix={pool?.collateral.symbol ?? collateralCopy.fallback} units={pool?.collateral.decimals ?? 0} />
	const displayRep = (value: bigint | undefined) => <CurrencyValue value={value} suffix={common.rep} />
	const formAge = readAge > 60_000 ? formatDuration(elapsedSinceRead) : undefined
	const staleFormDescription = formAge === undefined ? undefined : formatOldDataCheck(formAge)
	// Both actions often rest disabled for one shared cause, such as a missing position ID; that reason renders once for the pair.
	const sharedReason = actions.busy === undefined && reason !== undefined && reason === removalReason ? reason : undefined
	const reasonShownInForm = !canOpenPosition && sharedReason === copy.enterTarget
	let reasonId = sharedReason === undefined ? undefined : sharedReasonId
	if (reasonShownInForm) reasonId = openReasonId
	const positionField = (
		<SecurityPoolInput
			label={copy.position}
			value={positionInput.value}
			onChange={value => {
				positionInput.value = value
			}}
			disabled={actions.busy !== undefined}
		/>
	)
	const openPosition = (position: string) => {
		positionInput.value = position
		openedPosition.value = BigInt(position)
	}
	const showTakeoverOnly = distressed && removalReason === copy.takeOverInstead
	const commitmentField = (
		<SecurityPoolInput
			label={copy.commitment}
			hint={pool?.collateral.symbol}
			value={commitmentInput.value}
			onChange={value => {
				commitmentInput.value = value
				usingSmaller.value = false
			}}
			disabled={actions.busy !== undefined}
			numeric
		/>
	)
	const limitFields = (
		<div className='form-grid'>
			{[
				{ label: copy.maximumOwnAttoRep, input: ownInput, units: common.rep },
				{ label: copy.maximumPrincipal, input: principalInput, units: common.rep },
				{ label: copy.maximumCommitment, input: totalCommitmentInput, units: pool?.collateral.symbol },
				{ label: copy.minimumReward, input: rewardInput, units: common.rep },
				{ label: copy.minimumHealth, input: healthInput, units: minimumHealthBps === undefined ? undefined : copy.minimumHealthHint, error: minimumHealthBps === undefined ? copy.minimumHealthError : undefined },
			].map(field => (
				<SecurityPoolInput
					key={field.label}
					label={field.label}
					hint={field.units}
					error={field.error}
					value={field.input.value}
					onChange={value => {
						field.input.value = value
					}}
					disabled={actions.busy !== undefined}
					numeric
				/>
			))}
		</div>
	)
	const work = (
		<SectionBlock title={id !== undefined && id > 0n ? copy.formatTargetPosition(id.toString()) : copy.title} description={staleFormDescription} badge={showTakeoverOnly ? <Badge tone='warning'>{copy.takeoverOnly}</Badge> : undefined}>
			{showTakeoverOnly && <InlineHint id={removalReasonId} message={copy.takeOverInstead} />}
			{distressed && preview !== undefined && (
				<div className='statoblast-liquidation-reward'>
					<strong>{copy.takeoverReward}</strong>
					{duration === undefined ? <UserMessage tone='warning' announcement='polite' detail={copy.timingUnavailable} /> : <p className='detail'>{copy.formatRewardGrowth(formatDuration(duration), String(Number(securityPoolReporterFeeBps) / 100))}</p>}
					<div className='statoblast-liquidation-timeline'>
						<div>
							<span>{copy.startedPoint}</span>
							<LiquidationTime timestamp={preview.started} />
						</div>
						<div>
							<span>{copy.nowPoint}</span>
							{now === undefined ? undefined : <LiquidationTime timestamp={now} />}
						</div>
						<div>
							<span>{copy.fullRewardPoint}</span>
							{fullRewardAt === undefined ? common.metricUnavailablePlaceholder : <LiquidationTime timestamp={fullRewardAt} />}
						</div>
					</div>
					{rewardProgress === undefined ? undefined : <progress aria-label={copy.takeoverReward} max={1} value={rewardProgress} />}
					<dl className='statoblast-liquidation-reward-values'>
						<div>
							<dt>{copy.rewardNow}</dt>
							<dd>{displayRep(liveTakeover?.maximumTakeoverReward)}</dd>
							<dt>{copy.takeoverNow}</dt>
							<dd>{displayCollateral(liveTakeover?.maximumTakeoverCommitment)}</dd>
						</div>
						<div>
							<dt>{copy.rewardMax}</dt>
							<dd>{displayRep(laterTakeover?.maximumTakeoverReward)}</dd>
							<dt>{copy.takeoverLater}</dt>
							<dd>{displayCollateral(laterTakeover?.maximumTakeoverCommitment)}</dd>
						</div>
					</dl>
					{formAge === undefined ? undefined : <p className='detail'>{copy.formatDataAge(formAge)}</p>}
					{!autoRefresh && <p className='detail'>{followWithAutoRefresh}</p>}
				</div>
			)}
			{distressed && displayedSnapshot !== undefined && displayedSource !== undefined && projected !== undefined && !preview.aggregateAuction && preview.position.owner !== displayedSnapshot.owner && (
				<TakeoverAmounts
					snapshot={displayedSnapshot}
					source={displayedSource}
					projected={projected}
					disabled={!canSuggestAmount || actions.busy !== undefined}
					onUse={(value, smaller) => {
						commitmentInput.value = value
						usingSmaller.value = smaller
					}}
				/>
			)}
			{commitmentField}
			<fieldset className='statoblast-liquidation-limits'>
				<legend>{copy.limits}</legend>
				<p className='detail'>{copy.limitsHint(formatUnits(SECURITY_POOL_REPORT_REWARD_TOLERANCE_BPS, 2))}</p>
				{limitFields}
				<button type='button' className='secondary' disabled={!distressed || cutAvailable || source === undefined || source.maximumTakeoverCommitment === 0n || actions.busy !== undefined} onClick={applySuggestedBound}>
					{copy.suggestLimit}
				</button>
			</fieldset>
			{distressed && <p className='detail'>{copy.fillHint}</p>}
			<div className='actions statoblast-takeover-actions'>
				<SecurityPoolButton model={actions} action='takeOverSecurityPoolPosition' label={copy.takeOver} pendingLabel={copy.takingOver} reason={reason} sharedReasonId={reasonId} onClick={takeOver} />
				<SecurityPoolButton model={actions} action='removeSecurityPoolUnbackedCommitment' label={copy.removeUnbacked} pendingLabel={copy.removingUnbacked} reason={removalReason} sharedReasonId={showTakeoverOnly ? removalReasonId : reasonId} onClick={removeUnbackedCommitment} />
			</div>
			{sharedReason === undefined || reasonShownInForm ? undefined : (
				<div className='tx-action-feedback shared-action-reason'>
					<InlineHint id={sharedReasonId} message={sharedReason} />
				</div>
			)}
		</SectionBlock>
	)
	const comparison = distressed && displayedSnapshot !== undefined && displayedSnapshot.owner.toLowerCase() === wallet?.toLowerCase() && (
		<aside className='statoblast-liquidation-comparison'>
			<SectionBlock title={copy.afterTakeover}>
				<dl>
					{[
						{ label: copy.commitmentColumn, before: displayCollateral(commitmentBefore), after: displayCollateral(commitmentAfter) },
						{ label: copy.pledgedColumn, before: displayRep(pledgedBefore), after: displayRep(pledgedAfter) },
						{ label: copy.formatRepNeeded(copy.formatHealth(formatUnits(minimumHealthBps ?? minimumSecurityPoolHealthFactorBps, 2))), before: displayRep(repNeededBefore), after: displayRep(repNeededAfter) },
						{ label: copy.healthColumn, before: healthAt(pledgedBefore, commitmentBefore) ?? copy.healthUnavailable, after: healthAt(pledgedAfter, commitmentAfter) ?? copy.healthUnavailable },
					].map(({ label, before, after }) => (
						<div key={label}>
							<dt>{label}</dt>
							<dd>
								{before} → {after}
							</dd>
						</div>
					))}
				</dl>
				{minimumHealthBps !== undefined && pledgedAfter !== undefined && repNeededAfter !== undefined && pledgedAfter >= repNeededAfter && <p className='detail'>{copy.noDepositNeeded}</p>}
			</SectionBlock>
		</aside>
	)
	return (
		<>
			<SectionBlock title={copy.knownPositions} description={copy.description}>
				<form
					className='statoblast-liquidation-lookup'
					onSubmit={event => {
						event.preventDefault()
						if (!canOpenPosition || actions.busy !== undefined) return
						if (openedPosition.value === draftPosition) target.retry()
						else openedPosition.value = draftPosition
					}}
				>
					{positionField}
					<div className='actions'>
						<button type='submit' className='secondary' disabled={!canOpenPosition || actions.busy !== undefined} aria-describedby={canOpenPosition ? undefined : openReasonId}>
							{copy.openPosition}
						</button>
					</div>
					{!canOpenPosition && <InlineHint id={openReasonId} message={copy.enterTarget} />}
				</form>
				{target.displayedAt !== undefined && <UpdatedAgo updatedAt={target.displayedAt} refreshing={target.loading} />}
				<RetryableNotice message={refreshError} retryLabel={tryAgain} onRetry={target.retry} />
				<LiquidationPositionsTable rows={positionRows} selected={id} collateral={pool?.collateral ?? { symbol: collateralCopy.fallback, decimals: 0 }} disabled={actions.busy !== undefined} onOpen={openPosition} />
				<p className='detail'>{copy.devicePositions}</p>
			</SectionBlock>
			{comparison ? (
				<div className='statoblast-liquidation-workspace'>
					{work}
					{comparison}
				</div>
			) : (
				work
			)}
			{pool !== undefined && <TakeoverBatch key={`${ledgerKey}:${pool.universeId}:${pool.owner}:${wallet}`} snapshot={snapshot} actions={actions} selected={selectedTakeover} />}
		</>
	)
}
