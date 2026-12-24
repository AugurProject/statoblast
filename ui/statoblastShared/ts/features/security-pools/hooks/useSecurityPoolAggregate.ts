import { capital as transactionCopy, newPriceRequired, poolChanged, refreshingBalances } from '../../../copy/securityPoolTransactions.js'
import { connectWallet } from '@zoltar/ui-core-shared/copy/common.js'
import { unsupportedAdmission } from '../../../copy/securityPool.js'
import { formatCurrencyBalance, formatRoundedCurrencyBalance, formatUnitSuffix } from '@zoltar/ui-core-shared/lib/formatters.js'
import { useSignal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { encodeFunctionData, formatUnits, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	buildSecurityPoolCapitalDepositRequest,
	buildSecurityPoolCapitalWithdrawPrincipalRequest,
	buildSecurityPoolCapitalSetHealthRequest,
	buildSecurityPoolCapitalDepositAndSetHealthRequest,
	buildSecurityPoolCapitalSetCommitmentRequest,
	buildSecurityPoolCapitalTryExecuteReductionRequest,
	buildSecurityPoolCapitalClaimEarningsRequest,
	loadSecurityPoolCapitalSnapshot,
	securityPoolBackingOpportunity,
	minimumSecurityPoolHealthFactorBps,
	type SecurityPoolCapitalSnapshot,
} from '@zoltar/statoblast-shared/statoblast/securityPool'
import { ABIS } from '@zoltar/ui-core-shared/abis.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { securityPoolReadClient, type SecurityPoolTransaction } from '../../../protocol/securityPool.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { currentStateCheckFailed } from '@zoltar/ui-core-shared/copy/transaction.js'
import { getErrorMessage } from '@zoltar/ui-core-shared/lib/errors.js'
import * as capitalCopy from '../../../copy/securityPoolCapital.js'
import { securityPoolAmountOrUndefined, securityPoolUnsignedId } from '../lib/draft.js'
import { securityPoolBasisPointsOrUndefined } from '../lib/creation.js'
import { capitalDepositReason, endsLiquidation, recoveryDepositNotice, capitalAuthorizationReason, capitalWithdrawalReason, requiredSecurityPoolCollateral, maximumSecurityPoolCommitment, capitalHealthReason, capitalReductionReason, coveredUnderwaterCommitment } from '../lib/capital.js'
import type { useSecurityPool } from './useSecurityPool.js'
import type { useSecurityPoolActions } from './useSecurityPoolActions.js'

const proofAbi = [
	{
		type: 'function',
		name: 'reportAuthorization',
		stateMutability: 'view',
		inputs: [
			{ name: 'reportId', type: 'uint256' },
			{ name: 'newExposure', type: 'uint256' },
		],
		outputs: [
			{ name: 'conservativeReportPrice', type: 'uint256' },
			{ name: 'epoch', type: 'uint256' },
		],
	},
] as const

/** Describe what a reduction can remove at once and the portion that can still queue. */
function reductionQueueDescription(snapshot: SecurityPoolCapitalSnapshot, position: SecurityPoolCapitalSnapshot['positions'][number] | undefined, targetCommitment: bigint, collateral: Readonly<{ decimals: number; symbol: string }>) {
	if (position !== undefined && position.liquidationStarted !== 0n) return targetCommitment === 0n ? capitalCopy.liquidatingExit : capitalCopy.liquidatingReduction
	const covered = position === undefined ? undefined : coveredUnderwaterCommitment(snapshot, position)
	const minimum = snapshot.economics.minimumCommitmentRawCollateral
	if (position === undefined || covered === undefined || position.commitment - covered < minimum) return capitalCopy.reductionWaits
	// Rounding down keeps "covers only" and the suggested commitment conservative.
	const display = (amount: bigint) => `${formatRoundedCurrencyBalance(amount, collateral.decimals, 4, 'down')} ${collateral.symbol}`
	// The queued rest must be a whole minimum, so a commitment this close below the covered amount removes less now.
	if (targetCommitment !== 0n && targetCommitment < covered && covered - targetCommitment < minimum) {
		const warning = capitalCopy.reductionJustBelowCovered(display(covered))
		// The suggestion is shown rounded down to four decimals, and that number must itself be an allowed commitment.
		const displayStep = 10n ** BigInt(Math.max(collateral.decimals - 4, 0))
		const safeCommitment = ((covered - minimum) / displayStep) * displayStep
		// A queued request cannot change its commitment.
		if (position.batch !== 0n || safeCommitment < minimum) return warning
		return `${warning} ${capitalCopy.removeUncoveredAtOnce(display(safeCommitment))}`
	}
	return capitalCopy.reductionWithImmediateRemoval(display(covered), targetCommitment >= covered)
}

async function readAuthorizationProof(snapshot: SecurityPoolCapitalSnapshot, reportId: bigint, commitment: bigint) {
	const client = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
	const totalCommitment = snapshot.totalCommitmentRawCollateral - snapshot.ownerCommitmentRawCollateral + commitment
	const exposure = totalCommitment > snapshot.demandRawCollateral ? totalCommitment : snapshot.demandRawCollateral
	const [price] = await client.readContract({ address: snapshot.priceFeed, abi: proofAbi, functionName: 'reportAuthorization', args: [reportId, exposure], blockNumber: snapshot.blockNumber })
	return price
}

function capitalComparison(label: string, before: bigint, after: bigint, units: number, symbol: string) {
	const first = formatCurrencyBalance(before, units)
	const last = formatCurrencyBalance(after, units)
	return { label, value: `${first}${symbol === '%' ? '%' : ''} → ${last}${formatUnitSuffix(symbol)}` }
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
	const healthPercent = useSignal('100')
	const commitmentAmount = useSignal<string>()
	const suggested = useSignal(false)
	const healthDepositAmount = useSignal('')
	const reportInput = useSignal('')
	const draftContext = useRef<{ key: string; savedHealth: bigint }>()
	const proof = useSignal<{ context: string; key: string; price?: bigint | undefined; error?: string; pending?: boolean }>()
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
	const healthBps = securityPoolBasisPointsOrUndefined(healthPercent.value)
	const reportId = reportInput.value.trim() === '' ? undefined : securityPoolUnsignedId(reportInput.value)
	const proofContext = `${snapshot?.chainId}:${snapshot?.securityPool}:${snapshot?.universeId}:${snapshot?.owner}:${snapshot?.blockHash}:${snapshot?.totalCommitmentRawCollateral}:${snapshot?.ownerCommitmentRawCollateral}:${snapshot?.demandRawCollateral}:${reportId}`
	const sizingProofPrice = proof.value?.context === proofContext ? proof.value.price : undefined
	const pledgedRep = snapshot?.positions.find(position => position.commitment > 0n)?.rep ?? 0n
	const targetRequiredRep = snapshot !== undefined && healthBps !== undefined && healthBps >= minimumSecurityPoolHealthFactorBps && healthBps < 1n << 256n && snapshot.ownerConservativePrice > 0n ? requiredSecurityPoolCollateral(snapshot, snapshot.ownerCommitmentRawCollateral, undefined, healthBps) : undefined
	let targetShortfall: bigint | undefined
	if (targetRequiredRep !== undefined && snapshot !== undefined) targetShortfall = targetRequiredRep > pledgedRep ? targetRequiredRep - pledgedRep : 0n
	const healthDepositAttoRep = securityPoolAmountOrUndefined(healthDepositAmount.value)
	const sizingRep = (snapshot?.ownerPrincipalAttoRep ?? 0n) + (healthDepositAttoRep ?? 0n)
	const targetCapacity = snapshot === undefined ? undefined : maximumSecurityPoolCommitment({ ...snapshot, ownerPrincipalAttoRep: sizingRep }, healthBps, sizingProofPrice)
	const opportunity = model.snapshot === undefined || ownerReason !== undefined || admissionReason !== undefined ? undefined : securityPoolBackingOpportunity(model.snapshot)
	const displayedCommitment = commitmentAmount.value ?? (snapshot === undefined ? '' : formatUnits(snapshot.ownerCommitmentRawCollateral, snapshot.collateral.decimals))
	const commitmentRawCollateral = securityPoolAmountOrUndefined(displayedCommitment, snapshot?.collateral.decimals ?? 18)
	const usingSuggestion = suggested.value
	const changedSuggestion = usingSuggestion && opportunity?.suggestedCommitmentRawCollateral !== commitmentRawCollateral ? capitalCopy.backingChanged : undefined
	const livePositions = snapshot?.positions.filter(position => position.commitment > 0n) ?? []
	const activePosition = livePositions.find(position => position.id === snapshot?.ownerAccount.positionId)
	const pendingReduction = livePositions.find(position => position.batch !== 0n)
	const reducing = pendingReduction === undefined && activePosition !== undefined && commitmentRawCollateral !== undefined && commitmentRawCollateral < activePosition.commitment
	const canReadProof = model.snapshot !== undefined && !reducing && pendingReduction === undefined
	const proofKey = `${proofContext}:${commitmentRawCollateral}`
	useEffect(() => {
		let active = true
		if (canReadProof && model.snapshot !== undefined && reportId !== undefined && reportId > 0n && commitmentRawCollateral !== undefined && commitmentRawCollateral > 0n) {
			proof.value = { context: proofContext, key: proofKey, price: sizingProofPrice, pending: true }
			void readAuthorizationProof(model.snapshot, reportId, commitmentRawCollateral)
				.then(price => {
					if (active) proof.value = { context: proofContext, key: proofKey, price }
				})
				.catch(error => {
					if (active) proof.value = { context: proofContext, key: proofKey, price: sizingProofPrice, error: getErrorMessage(error, capitalCopy.reportUnavailable) }
				})
		} else proof.value = undefined
		return () => {
			active = false
		}
	}, [proofKey, canReadProof])
	const proofPrice = proof.value?.key === proofKey && !proof.value.pending && proof.value.error === undefined ? proof.value.price : undefined
	let proofReason: string | undefined
	if (reportInput.value.trim() !== '') {
		if (reportId === undefined || reportId === 0n) proofReason = capitalCopy.reportInvalid
		else proofReason = proof.value?.key === proofKey && !proof.value.pending ? proof.value.error : capitalCopy.reportChecking
	}
	// Initialize drafts before an interactive render can accept input for the new identity.
	useLayoutEffect(() => {
		if (snapshot === undefined) return
		const key = `${snapshot.chainId}:${snapshot.securityPool}:${snapshot.owner}:${snapshot.universeId}`
		const savedHealth = snapshot.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps
		const previous = draftContext.current
		draftContext.current = { key, savedHealth }
		if (previous?.key === key) {
			if (previous.savedHealth !== savedHealth) healthPercent.value = formatUnits(savedHealth, 2)
			return
		}
		healthPercent.value = formatUnits(savedHealth, 2)
		depositAmount.value = ''
		withdrawalAmount.value = ''
		commitmentAmount.value = undefined
		suggested.value = false
		healthDepositAmount.value = ''
		reportInput.value = ''
	}, [snapshot?.chainId, snapshot?.securityPool, snapshot?.owner, snapshot?.universeId, snapshot?.ownerAccount.targetHealthFactorBps])
	const positive = (value: bigint | undefined) => (value === undefined || value === 0n ? transactionCopy.positiveAmountRequired : undefined)
	const fundingReason =
		ownerReason ?? inactiveReason ?? admissionReason ?? (snapshot === undefined ? undefined : capitalDepositReason(snapshot)) ?? positive(depositAttoRep) ?? (snapshot !== undefined && depositAttoRep !== undefined && depositAttoRep > snapshot.walletAttoRep ? transactionCopy.insufficientRep : undefined)
	const depositReason = fundingReason ?? (snapshot !== undefined && depositAttoRep !== undefined && depositAttoRep > snapshot.allowanceAttoRep ? transactionCopy.approveBeforeDeposit : undefined)
	const withdrawReason = ownerReason ?? (snapshot === undefined ? undefined : capitalWithdrawalReason(snapshot, withdrawAttoRep))
	const healthReason = ownerReason ?? (snapshot === undefined ? undefined : capitalHealthReason(snapshot, healthBps))
	const healthFundingReason =
		ownerReason ??
		inactiveReason ??
		admissionReason ??
		(snapshot === undefined ? undefined : capitalDepositReason(snapshot)) ??
		positive(healthDepositAttoRep) ??
		(snapshot !== undefined && healthDepositAttoRep !== undefined && healthDepositAttoRep > snapshot.walletAttoRep ? transactionCopy.insufficientRep : undefined) ??
		(snapshot === undefined ? undefined : capitalHealthReason(snapshot, healthBps, healthDepositAttoRep))
	const healthDepositReason = healthFundingReason ?? (snapshot !== undefined && healthDepositAttoRep !== undefined && healthDepositAttoRep > snapshot.allowanceAttoRep ? transactionCopy.approveBeforeDeposit : undefined)
	const unsavedTargetReason = snapshot !== undefined && healthBps !== (snapshot.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps) ? transactionCopy.saveTargetBeforeCommitment : undefined
	const authorizeReason = ownerReason ?? admissionReason ?? changedSuggestion ?? unsavedTargetReason ?? proofReason ?? (snapshot === undefined ? undefined : capitalAuthorizationReason(snapshot, commitmentRawCollateral, proofPrice))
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
		onConfirmed?: () => Promise<void>,
	) =>
		actions.runSecurityPoolAction(
			action,
			title,
			() => {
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
						if (action === 'setSecurityPoolHealth' && healthBps !== undefined) return [capitalComparison(capitalCopy.savedHealth, latest.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps, healthBps, 2, '%')]
						if (action === 'depositSecurityPoolHealthRep' && healthDepositAttoRep !== undefined && healthBps !== undefined) {
							return [capitalComparison(capitalCopy.principalRep, latest.ownerPrincipalAttoRep, latest.ownerPrincipalAttoRep + healthDepositAttoRep, 18, 'REP'), capitalComparison(capitalCopy.savedHealth, latest.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps, healthBps, 2, '%')]
						}
						return []
					},
					validateBeforeSubmit: async () => {
						const reader = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
						const latest = await loadSecurityPoolCapitalSnapshot({ client: securityPoolReadClient(reader), securityPool: selected.securityPool, owner: selected.owner, universeId: selected.universeId })
						if (latest.chainId !== selected.chainId || latest.underwriterLedger !== selected.underwriterLedger) throw new Error(poolChanged)
						if (['depositSecurityPoolRep', 'depositSecurityPoolHealthRep', 'approveSecurityPoolRep', 'approveSecurityPoolHealthRep'].includes(action)) {
							const before = selected.positions.find(position => position.liquidationStarted !== 0n)
							const after = latest.positions.find(position => position.liquidationStarted !== 0n)
							if (before?.id !== after?.id || before?.liquidationStarted !== after?.liquidationStarted) throw new Error(capitalCopy.liquidationChanged)
							const reason = capitalDepositReason(latest)
							if (reason !== undefined) throw new Error(reason)
							const amount = (action.includes('Health') ? healthDepositAttoRep : depositAttoRep) ?? 0n
							if (endsLiquidation(selected, amount) !== endsLiquidation(latest, amount)) throw new Error(capitalCopy.recoveryNeedChanged)
						}
						await validate?.(latest)
						if ((action === 'authorizeSecurityPoolCommitment' || action.startsWith('reduceSecurityPool-')) && latest.ownerCommitmentRawCollateral !== selected.ownerCommitmentRawCollateral) throw new Error(capitalCopy.commitmentChanged)
						await request.validateBeforeSubmit?.()
						freshReviewSnapshot = latest
					},
				}
			},
			undefined,
			onConfirmed,
		)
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
		healthPercent: healthPercent.value,
		setHealthPercent: (value: string) => {
			healthPercent.value = value
		},
		healthReason,
		commitmentAmount: displayedCommitment,
		commitmentRawCollateral,
		healthBps,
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
		useTargetCapacity: () => {
			if (snapshot === undefined || targetCapacity === undefined) return
			let amount = targetCapacity
			if (activePosition !== undefined && amount < activePosition.commitment) {
				const minimum = snapshot.economics.minimumCommitmentRawCollateral
				const maximumResidual = activePosition.commitment - minimum
				if (amount > maximumResidual) amount = maximumResidual
				if (amount < minimum) amount = 0n
			}
			suggested.value = false
			commitmentAmount.value = formatUnits(amount, snapshot.collateral.decimals)
		},
		targetCapacity,
		activePosition,
		pendingReduction,
		reducing,
		targetShortfall,
		healthDepositAmount: healthDepositAmount.value,
		setHealthDepositAmount: (value: string) => {
			healthDepositAmount.value = value
		},
		healthDepositAttoRep,
		healthFundingReason,
		healthDepositReason,
		healthDepositNotice: snapshot === undefined || healthDepositAttoRep === undefined || healthDepositAttoRep === 0n ? undefined : recoveryDepositNotice(snapshot, healthDepositAttoRep),
		reportInput: reportInput.value,
		setReportInput: (value: string) => {
			reportInput.value = value
		},
		proofPrice,
		authorizeReason,
		requiredCollateral: snapshot !== undefined && commitmentRawCollateral !== undefined && snapshot.acceptedPrice > 0n ? requiredSecurityPoolCollateral(snapshot, commitmentRawCollateral, proofPrice) : undefined,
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
		approveHealthDeposit: (amount: bigint) =>
			run('approveSecurityPoolHealthRep', transactionCopy.approveHealthDeposit, healthFundingReason, selected => ({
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
						reviewDescription: transactionCopy.reviewWithdrawal(formatCurrencyBalance(withdrawAttoRep), selected.owner, formatCurrencyBalance(selected.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps, 2)),
					}
				},
				latest => {
					const reason = capitalWithdrawalReason(latest, withdrawAttoRep)
					if (reason !== undefined) throw new Error(reason)
				},
			),
		setHealth: () =>
			run(
				'setSecurityPoolHealth',
				capitalCopy.saveHealth,
				healthReason,
				selected => {
					if (healthBps === undefined) throw new Error(transactionCopy.targetRequired)
					return {
						...buildSecurityPoolCapitalSetHealthRequest({ ...base(selected), targetHealthFactorBps: healthBps }),
						reviewDescription: transactionCopy.reviewTarget(formatCurrencyBalance(healthBps, 2)),
					}
				},
				latest => {
					const reason = capitalHealthReason(latest, healthBps)
					if (reason !== undefined) throw new Error(reason)
				},
			),
		depositAndSetHealth: () =>
			run(
				'depositSecurityPoolHealthRep',
				capitalCopy.depositHealth,
				healthDepositReason,
				selected => {
					if (healthDepositAttoRep === undefined || healthBps === undefined) throw new Error(transactionCopy.depositAndTargetRequired)
					return {
						...buildSecurityPoolCapitalDepositAndSetHealthRequest({ ...base(selected), amountAttoRep: healthDepositAttoRep, targetHealthFactorBps: healthBps }),
						reviewDescription: withRecoveryNotice(selected, capitalCopy.healthDepositReview, healthDepositAttoRep),
					}
				},
				async latest => {
					const reason = capitalHealthReason(latest, healthBps, healthDepositAttoRep)
					if (reason !== undefined) throw new Error(reason)
					if (healthDepositAttoRep === undefined) throw new Error(transactionCopy.repDepositRequired)
					const client = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
					const [balance, allowance] = await Promise.all([
						client.readContract({ address: latest.repToken, abi: ABIS.mainnet.erc20, functionName: 'balanceOf', args: [latest.owner] }),
						client.readContract({ address: latest.repToken, abi: ABIS.mainnet.erc20, functionName: 'allowance', args: [latest.owner, latest.underwriterLedger] }),
					])
					if (balance < healthDepositAttoRep) throw new Error(transactionCopy.insufficientRep)
					if (allowance < healthDepositAttoRep) throw new Error(transactionCopy.approveBeforeDeposit)
				},
				undefined,
				async () => {
					healthDepositAmount.value = ''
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
						...buildSecurityPoolCapitalSetCommitmentRequest({ ...base(selected), commitment: commitmentRawCollateral, ...(reportId === undefined ? {} : { reportId }) }),
						reviewDescription: transactionCopy.reviewCommitment(
							`${formatCurrencyBalance(commitmentRawCollateral, selected.collateral.decimals)} ${selected.collateral.symbol}`,
							formatCurrencyBalance(selected.ownerPrincipalAttoRep),
							formatCurrencyBalance(selected.ownerAccount.targetHealthFactorBps || minimumSecurityPoolHealthFactorBps, 2),
							reportId,
						),
					}
				},
				async latest => {
					if (usingSuggestion && securityPoolBackingOpportunity(latest)?.suggestedCommitmentRawCollateral !== commitmentRawCollateral) throw new Error(capitalCopy.backingChanged)
					if (latest.ownerAccount.targetHealthFactorBps !== snapshot?.ownerAccount.targetHealthFactorBps) throw new Error(transactionCopy.targetChanged)
					if (latest.ownerPrincipalAttoRep !== snapshot?.ownerPrincipalAttoRep) throw new Error(transactionCopy.pledgedRepChanged)
					const freshProofPrice = reportId !== undefined && commitmentRawCollateral !== undefined ? await readAuthorizationProof(latest, reportId, commitmentRawCollateral) : undefined
					if (freshProofPrice !== proofPrice) throw new Error(capitalCopy.reportChanged)
					const reason = capitalAuthorizationReason(latest, commitmentRawCollateral, freshProofPrice)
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
					const current = latest.positions.find(position => position.id === pendingReduction.id && position.commitment > 0n && position.batch !== 0n)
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
				livePositions.some(position => position.id === id && position.batch !== 0n) ? capitalCopy.resubmitReduction : capitalCopy.reduceCommitment,
				ownerReason ?? inactiveReason ?? changedSuggestion,
				selected => {
					const reason = capitalReductionReason(selected, id, requestedCommitment)
					if (reason !== undefined || requestedCommitment === undefined) throw new Error(reason ?? transactionCopy.remainingCommitmentRequired)
					const position = selected.positions.find(item => item.id === id && item.commitment > 0n)
					const queue = reductionQueueDescription(selected, position, requestedCommitment, selected.collateral)
					return {
						...buildSecurityPoolCapitalSetCommitmentRequest({ ...base(selected), commitment: requestedCommitment }),
						reviewDescription: capitalCopy.requestReductionReview(id, requestedCommitment === 0n, queue),
					}
				},
				latest => {
					const reason = capitalReductionReason(latest, id, requestedCommitment)
					if (reason !== undefined) throw new Error(reason)
				},
				(latest, collateral) => {
					const current = latest.positions.find(position => position.id === id)
					return current === undefined || requestedCommitment === undefined ? [] : [commitmentComparison(collateral, capitalCopy.completedReductionCommitment, current.commitment, requestedCommitment)]
				},
			),
	}
}
