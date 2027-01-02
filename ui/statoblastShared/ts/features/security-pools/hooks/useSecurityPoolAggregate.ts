import { capital as transactionCopy, newPriceRequired, poolChanged, refreshingBalances } from '../../../copy/securityPoolTransactions.js'
import { connectWallet } from '@zoltar/ui-core-shared/copy/common.js'
import { unsupportedAdmission } from '../../../copy/securityPool.js'
import { formatCurrencyBalance, formatRoundedCurrencyBalance, formatUnitSuffix } from '@zoltar/ui-core-shared/lib/formatters.js'
import { useSignal } from '@preact/signals'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { encodeFunctionData, formatUnits, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	buildSecurityPoolCapitalDepositRequest,
	buildSecurityPoolCapitalWithdrawPrincipalRequest,
	buildSecurityPoolCapitalSetCommitmentRequest,
	buildSecurityPoolCapitalTryExecuteReductionRequest,
	buildSecurityPoolCapitalClaimEarningsRequest,
	securityPoolBackingOpportunity,
	type SecurityPoolCapitalSnapshot,
} from '@zoltar/statoblast-shared/statoblast/securityPool'
import { ABIS } from '@zoltar/ui-core-shared/abis.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { loadCurrentCapitalSnapshot, type SecurityPoolTransaction } from '../../../protocol/securityPool.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { currentStateCheckFailed } from '@zoltar/ui-core-shared/copy/transaction.js'
import * as capitalCopy from '../../../copy/securityPoolCapital.js'
import { securityPoolAmountOrUndefined } from '../lib/draft.js'
import { capitalDepositReason, endsLiquidation, recoveryDepositNotice, capitalAuthorizationReason, capitalWithdrawalReason, requiredSecurityPoolCollateral, maximumSecurityPoolCommitment, capitalReductionReason, commitmentAfterFreeCut } from '../lib/capital.js'
import type { useSecurityPool } from './useSecurityPool.js'
import type { useSecurityPoolActions } from './useSecurityPoolActions.js'

/** Describe what a reduction can remove at once and the portion that can still wait. */
function reductionTimingDescription(snapshot: SecurityPoolCapitalSnapshot, position: SecurityPoolCapitalSnapshot['positions'][number] | undefined, targetCommitment: bigint, collateral: Readonly<{ decimals: number; symbol: string }>) {
	if (position !== undefined && position.liquidationStarted !== 0n) return targetCommitment === 0n ? capitalCopy.liquidatingExit : capitalCopy.liquidatingReduction
	const kept = position === undefined ? undefined : commitmentAfterFreeCut(snapshot, position)
	if (kept === undefined) return capitalCopy.reductionWaits
	return capitalCopy.reductionWithImmediateRemoval(`${formatRoundedCurrencyBalance(kept, collateral.decimals, 4, 'down')} ${collateral.symbol}`, targetCommitment >= kept)
}

function capitalComparison(label: string, before: bigint, after: bigint, units: number, symbol: string) {
	const first = formatCurrencyBalance(before, units)
	const last = formatCurrencyBalance(after, units)
	return { label, value: `${first} → ${last}${formatUnitSuffix(symbol)}` }
}

function commitmentComparison(collateral: { decimals: number; symbol: string }, label: string, before: bigint, after: bigint) {
	return capitalComparison(label, before, after, collateral.decimals, collateral.symbol)
}

export function useSecurityPoolAggregate(
	model: Pick<ReturnType<typeof useSecurityPool>, 'snapshot' | 'loading' | 'error' | 'refresh'> & Partial<Pick<ReturnType<typeof useSecurityPool>, 'presentationSnapshot' | 'displayedAt'>>,
	actions: Pick<ReturnType<typeof useSecurityPoolActions>, 'ownerReason' | 'runSecurityPoolAction'>,
	accountAddress: Address | undefined,
) {
	const depositAmount = useSignal('')
	const withdrawalAmount = useSignal('')
	const commitmentAmount = useSignal<string>()
	const suggested = useSignal(false)
	const draftContext = useRef<string>()
	const snapshot = model.snapshot ?? model.presentationSnapshot
	const showingPreviousSnapshot = model.snapshot === undefined && snapshot !== undefined
	let stateReason: string | undefined
	if (model.snapshot === undefined) {
		if (showingPreviousSnapshot) stateReason = capitalCopy.readUnavailable
		else stateReason = model.loading ? refreshingBalances : transactionCopy.positionRequired
	}
	const ownerReason = actions.ownerReason ?? stateReason
	const inactiveReason = snapshot !== undefined && (snapshot.forkTime > 0n || snapshot.frozen || snapshot.importing) ? transactionCopy.newCommitmentsClosed : undefined
	const admissionReason = snapshot?.admission.mode === 'custom' ? unsupportedAdmission : undefined
	const depositAttoRep = securityPoolAmountOrUndefined(depositAmount.value)
	const withdrawAttoRep = securityPoolAmountOrUndefined(withdrawalAmount.value)
	const maximumCommitment = snapshot === undefined ? undefined : maximumSecurityPoolCommitment(snapshot)
	const opportunity = model.snapshot === undefined || ownerReason !== undefined || admissionReason !== undefined ? undefined : securityPoolBackingOpportunity(model.snapshot)
	const livePositions = snapshot?.positions.filter(position => position.commitment > 0n) ?? []
	const activePosition = livePositions.find(position => position.id === snapshot?.ownerAccount.positionId)
	const pendingReduction = livePositions.find(position => position.queued)
	// A waiting reduction is what the owner asked for last, so the form starts from it.
	const displayedCommitment = commitmentAmount.value ?? (snapshot === undefined ? '' : formatUnits(pendingReduction?.targetCommitment ?? snapshot.ownerCommitmentRawCollateral, snapshot.collateral.decimals))
	const commitmentRawCollateral = securityPoolAmountOrUndefined(displayedCommitment, snapshot?.collateral.decimals ?? 18)
	const usingSuggestion = suggested.value
	const changedSuggestion = usingSuggestion && opportunity?.suggestedCommitmentRawCollateral !== commitmentRawCollateral ? capitalCopy.backingChanged : undefined
	const cancelling = pendingReduction !== undefined && commitmentRawCollateral === pendingReduction.commitment
	const reducing = activePosition !== undefined && commitmentRawCollateral !== undefined && commitmentRawCollateral < activePosition.commitment && commitmentRawCollateral !== pendingReduction?.targetCommitment
	// Initialize drafts before an interactive render can accept input for the new identity.
	useLayoutEffect(() => {
		if (snapshot === undefined) return
		const key = `${snapshot.chainId}:${snapshot.securityPool}:${snapshot.owner}:${snapshot.universeId}`
		if (draftContext.current === key) return
		draftContext.current = key
		depositAmount.value = ''
		withdrawalAmount.value = ''
		commitmentAmount.value = undefined
		suggested.value = false
	}, [snapshot?.chainId, snapshot?.securityPool, snapshot?.owner, snapshot?.universeId])
	const positive = (value: bigint | undefined) => (value === undefined || value === 0n ? transactionCopy.positiveAmountRequired : undefined)
	const fundingReason =
		ownerReason ?? inactiveReason ?? admissionReason ?? (snapshot === undefined ? undefined : capitalDepositReason(snapshot)) ?? positive(depositAttoRep) ?? (snapshot !== undefined && depositAttoRep !== undefined && depositAttoRep > snapshot.walletAttoRep ? transactionCopy.insufficientRep : undefined)
	const depositReason = fundingReason ?? (snapshot !== undefined && depositAttoRep !== undefined && depositAttoRep > snapshot.allowanceAttoRep ? transactionCopy.approveBeforeDeposit : undefined)
	const withdrawReason = ownerReason ?? (snapshot === undefined ? undefined : capitalWithdrawalReason(snapshot, withdrawAttoRep))
	const authorizeReason = ownerReason ?? admissionReason ?? changedSuggestion ?? (snapshot === undefined ? undefined : capitalAuthorizationReason(snapshot, commitmentRawCollateral))
	const claimReason = ownerReason
	const reductionReadinessReason = () => {
		if (pendingReduction === undefined) return transactionCopy.reductionRequired
		if (snapshot?.priceValid === false) return newPriceRequired
		const preview = pendingReduction.reductionPreview
		if (preview !== undefined && preview.status !== 'ready') return capitalCopy.reductionPreviewStatus[preview.status]
		return undefined
	}
	const serveReason = (accountAddress === undefined ? connectWallet : undefined) ?? stateReason ?? inactiveReason ?? reductionReadinessReason()
	const requireSnapshot = (permissionless = false) => {
		const current = model.snapshot
		if (current === undefined || accountAddress === undefined || (!permissionless && accountAddress.toLowerCase() !== current.owner.toLowerCase())) throw new Error(transactionCopy.connectPositionWallet)
		return current
	}
	const run = (
		action: string,
		title: string,
		reason: string | undefined,
		build: (selected: NonNullable<typeof snapshot>) => SecurityPoolTransaction,
		validate?: (latest: SecurityPoolCapitalSnapshot) => void | Promise<void>,
		compare?: (latest: SecurityPoolCapitalSnapshot, collateral: NonNullable<typeof snapshot>['collateral']) => readonly { label: string; value: string }[],
	) =>
		actions.runSecurityPoolAction(action, title, () => {
			if (reason !== undefined) throw new Error(reason)
			const selected = requireSnapshot(action === 'serveSecurityPoolReduction')
			const request = build(selected)
			let freshReviewSnapshot: SecurityPoolCapitalSnapshot | undefined
			return {
				...request,
				readReviewRows: () => {
					const latest = freshReviewSnapshot
					if (latest === undefined) return []
					if (compare !== undefined) return compare(latest, selected.collateral)
					if (action === 'depositSecurityPoolRep' && depositAttoRep !== undefined) return [capitalComparison(capitalCopy.principalRep, latest.ownerPrincipalAttoRep, latest.ownerPrincipalAttoRep + depositAttoRep, 18, 'REP')]
					if (action === 'withdrawSecurityPoolRep' && withdrawAttoRep !== undefined) return [capitalComparison(capitalCopy.principalRep, latest.ownerPrincipalAttoRep, latest.ownerPrincipalAttoRep - withdrawAttoRep, 18, 'REP')]
					if (action === 'authorizeSecurityPoolCommitment' && commitmentRawCollateral !== undefined) return [commitmentComparison(selected.collateral, capitalCopy.commitment, latest.ownerCommitmentRawCollateral, commitmentRawCollateral)]
					return []
				},
				validateBeforeSubmit: async () => {
					const reader = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
					const latest = await loadCurrentCapitalSnapshot(reader, { securityPool: selected.securityPool, owner: selected.owner, universeId: selected.universeId })
					if (latest.chainId !== selected.chainId || latest.underwriterLedger !== selected.underwriterLedger) throw new Error(poolChanged)
					if (action === 'depositSecurityPoolRep' || action === 'approveSecurityPoolRep') {
						const before = selected.positions.find(position => position.liquidationStarted !== 0n)
						const after = latest.positions.find(position => position.liquidationStarted !== 0n)
						// A worse report can move the reward clock during the same liquidation, so only its start and end count here.
						if (before?.id !== after?.id) throw new Error(capitalCopy.liquidationChanged)
						const reason = capitalDepositReason(latest)
						if (reason !== undefined) throw new Error(reason)
						const amount = depositAttoRep ?? 0n
						if (endsLiquidation(selected, amount) !== endsLiquidation(latest, amount)) throw new Error(capitalCopy.recoveryNeedChanged)
					}
					await validate?.(latest)
					if ((action === 'authorizeSecurityPoolCommitment' || action.startsWith('reduceSecurityPool-')) && latest.ownerCommitmentRawCollateral !== selected.ownerCommitmentRawCollateral) throw new Error(capitalCopy.commitmentChanged)
					await request.validateBeforeSubmit?.()
					freshReviewSnapshot = latest
				},
			}
		})
	const reductionTitle = (id: bigint, requestedCommitment: bigint | undefined) => {
		if (pendingReduction?.id !== id) return capitalCopy.reduceCommitment
		return requestedCommitment === pendingReduction.commitment ? capitalCopy.cancelReduction : capitalCopy.changeReduction
	}
	const withRecoveryNotice = (selected: NonNullable<typeof snapshot>, text: string, amount: bigint) => {
		const notice = recoveryDepositNotice(selected, amount, capitalCopy.partialRecoveryReview)
		return notice === undefined ? text : `${text} ${notice}`
	}
	const base = (selected: NonNullable<typeof snapshot>) => ({ owner: selected.owner, underwriterLedger: selected.underwriterLedger })
	return {
		snapshot,
		showingPreviousSnapshot,
		loading: model.loading,
		readError: model.error,
		displayedAt: model.displayedAt,
		refresh: model.refresh,
		depositAmount: depositAmount.value,
		setDepositAmount: (value: string) => {
			depositAmount.value = value
		},
		depositAttoRep,
		fundingReason,
		depositReason,
		depositNotice: snapshot === undefined ? undefined : recoveryDepositNotice(snapshot, depositAttoRep),
		withdrawalAmount: withdrawalAmount.value,
		setWithdrawalAmount: (value: string) => {
			withdrawalAmount.value = value
		},
		withdrawReason,
		commitmentAmount: displayedCommitment,
		commitmentRawCollateral,
		opportunity,
		useSuggestedCommitment: () => {
			if (opportunity === undefined || snapshot === undefined) return
			commitmentAmount.value = formatUnits(opportunity.suggestedCommitmentRawCollateral, snapshot.collateral.decimals)
			suggested.value = true
		},
		setCommitmentAmount: (value: string) => {
			suggested.value = false
			commitmentAmount.value = value
		},
		useMaximumCommitment: () => {
			if (snapshot === undefined || maximumCommitment === undefined) return
			let amount = maximumCommitment
			if (activePosition !== undefined && amount < activePosition.commitment) {
				const minimum = snapshot.economics.minimumCommitmentRawCollateral
				if (amount < minimum) amount = 0n
			}
			suggested.value = false
			commitmentAmount.value = formatUnits(amount, snapshot.collateral.decimals)
		},
		maximumCommitment,
		activePosition,
		pendingReduction,
		reducing,
		cancelling,
		authorizeReason,
		requiredCollateral: snapshot !== undefined && commitmentRawCollateral !== undefined && snapshot.acceptedPrice > 0n ? requiredSecurityPoolCollateral(snapshot, commitmentRawCollateral) : undefined,
		livePositions,
		claimReason,
		serveReason,
		positionReasons: (id: bigint, requestedCommitment = commitmentRawCollateral) => {
			const position = livePositions.find(item => item.id === id)
			const common = ownerReason ?? inactiveReason ?? (position === undefined ? transactionCopy.positionInactive : undefined)
			return {
				reduceCommitment: common ?? changedSuggestion ?? (snapshot === undefined ? undefined : capitalReductionReason(snapshot, id, requestedCommitment)),
			}
		},
		approve: (amount: bigint) =>
			run('approveSecurityPoolRep', transactionCopy.approveDeposit, fundingReason, selected => ({
				account: selected.owner,
				to: selected.repToken,
				value: 0n,
				data: encodeFunctionData({ abi: ABIS.mainnet.erc20, functionName: 'approve', args: [selected.underwriterLedger, amount] }),
				reviewDescription: transactionCopy.reviewDepositApproval(selected.underwriterLedger, formatCurrencyBalance(amount)),
			})),
		deposit: () =>
			run('depositSecurityPoolRep', capitalCopy.deposit, depositReason, selected => {
				if (depositAttoRep === undefined) throw new Error(transactionCopy.depositRequired)
				return { ...buildSecurityPoolCapitalDepositRequest({ ...base(selected), amountAttoRep: depositAttoRep }), reviewDescription: withRecoveryNotice(selected, transactionCopy.reviewDeposit(formatCurrencyBalance(depositAttoRep)), depositAttoRep) }
			}),
		withdraw: () =>
			run(
				'withdrawSecurityPoolRep',
				capitalCopy.withdraw,
				withdrawReason,
				selected => {
					if (withdrawAttoRep === undefined) throw new Error(transactionCopy.withdrawalRequired)
					return {
						...buildSecurityPoolCapitalWithdrawPrincipalRequest({ ...base(selected), amountAttoRep: withdrawAttoRep }),
						reviewDescription: transactionCopy.reviewWithdrawal(formatCurrencyBalance(withdrawAttoRep), selected.owner),
					}
				},
				latest => {
					const reason = capitalWithdrawalReason(latest, withdrawAttoRep)
					if (reason !== undefined) throw new Error(reason)
				},
			),
		authorize: () =>
			run(
				'authorizeSecurityPoolCommitment',
				capitalCopy.authorize,
				authorizeReason,
				selected => {
					if (commitmentRawCollateral === undefined) throw new Error(transactionCopy.commitmentRequired)
					return {
						...buildSecurityPoolCapitalSetCommitmentRequest({ ...base(selected), commitment: commitmentRawCollateral }),
						reviewDescription: `${transactionCopy.reviewCommitment(`${formatCurrencyBalance(commitmentRawCollateral, selected.collateral.decimals)} ${selected.collateral.symbol}`, formatCurrencyBalance(selected.ownerPrincipalAttoRep))}${pendingReduction === undefined ? '' : ` ${capitalCopy.raiseEndsReduction}`}`,
					}
				},
				latest => {
					if (usingSuggestion && securityPoolBackingOpportunity(latest)?.suggestedCommitmentRawCollateral !== commitmentRawCollateral) throw new Error(capitalCopy.backingChanged)
					if (latest.ownerPrincipalAttoRep !== snapshot?.ownerPrincipalAttoRep) throw new Error(transactionCopy.pledgedRepChanged)
					const reason = capitalAuthorizationReason(latest, commitmentRawCollateral)
					if (reason !== undefined) throw new Error(reason)
				},
			),
		claim: () =>
			run('claimSecurityPoolEarnings', capitalCopy.claim, claimReason, selected => ({
				...buildSecurityPoolCapitalClaimEarningsRequest(base(selected)),
				reviewDescription: transactionCopy.reviewClaim(selected.collateral.symbol),
			})),
		serve: () =>
			run(
				'serveSecurityPoolReduction',
				capitalCopy.releaseReduction,
				serveReason,
				selected => {
					if (pendingReduction === undefined) throw new Error(transactionCopy.reductionRequired)
					if (accountAddress === undefined) throw new Error(connectWallet)
					return {
						...buildSecurityPoolCapitalTryExecuteReductionRequest({ owner: accountAddress, underwriterLedger: selected.underwriterLedger, positionId: pendingReduction.id }),
						reviewDescription: capitalCopy.releaseReductionReview(selected.owner),
					}
				},
				latest => {
					if (!latest.priceValid) throw new Error(newPriceRequired)
					if (latest.forkTime > 0n || latest.frozen || latest.importing) throw new Error(transactionCopy.reductionsClosed)
					if (pendingReduction === undefined) throw new Error(transactionCopy.reductionRequired)
					const current = latest.positions.find(position => position.id === pendingReduction.id && position.commitment > 0n && position.queued)
					if (current === undefined || current.targetCommitment !== pendingReduction.targetCommitment) throw new Error(transactionCopy.reductionChanged)
					if (pendingReduction.reductionPreview?.status === 'ready' && current.reductionPreview?.status !== 'ready') throw new Error(transactionCopy.freeCapacityChanged)
				},
				(latest, collateral) => {
					const current = latest.positions.find(position => position.id === pendingReduction?.id)
					const label = accountAddress?.toLowerCase() === latest.owner.toLowerCase() ? capitalCopy.commitment : capitalCopy.positionCommitment
					return current === undefined ? [] : [commitmentComparison(collateral, label, current.commitment, current.targetCommitment)]
				},
			),
		reduceCommitment: (id: bigint, requestedCommitment = commitmentRawCollateral) =>
			run(
				`reduceSecurityPool-${id}`,
				reductionTitle(id, requestedCommitment),
				ownerReason ?? inactiveReason ?? changedSuggestion,
				selected => {
					const reason = capitalReductionReason(selected, id, requestedCommitment)
					if (reason !== undefined || requestedCommitment === undefined) throw new Error(reason ?? transactionCopy.remainingCommitmentRequired)
					const position = selected.positions.find(item => item.id === id && item.commitment > 0n)
					const cancels = position?.queued === true && requestedCommitment === position.commitment
					const reviewDescription = cancels
						? capitalCopy.cancelReductionReview(`${formatCurrencyBalance(requestedCommitment, selected.collateral.decimals)} ${selected.collateral.symbol}`)
						: capitalCopy.requestReductionReview(id, requestedCommitment === 0n, reductionTimingDescription(selected, position, requestedCommitment, selected.collateral))
					return {
						...buildSecurityPoolCapitalSetCommitmentRequest({ ...base(selected), commitment: requestedCommitment }),
						reviewDescription,
					}
				},
				latest => {
					const reason = capitalReductionReason(latest, id, requestedCommitment)
					if (reason !== undefined) throw new Error(reason)
				},
				(latest, collateral) => {
					const current = latest.positions.find(position => position.id === id)
					if (current === undefined || requestedCommitment === undefined) return []
					const requested = current.queued ? current.targetCommitment : current.commitment
					if (current.queued && requestedCommitment === current.commitment) return [{ label: capitalCopy.completedReductionCommitment, value: `${formatCurrencyBalance(requested, collateral.decimals)} ${collateral.symbol} → ${capitalCopy.noReduction}` }]
					return [commitmentComparison(collateral, capitalCopy.completedReductionCommitment, requested, requestedCommitment)]
				},
			),
	}
}
