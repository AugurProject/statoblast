import { collateralPresentation } from '../../../protocol/collateral.js'
import { useSignal } from '@preact/signals'
import { useEffect, useMemo, useRef } from 'preact/hooks'
import { formatEther, formatUnits, getAddress, isAddress, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import {
	buildSecurityPoolPriceApprovalRequest,
	buildSecurityPoolPricePreparationRequest,
	buildSecurityPoolPriceRequest,
	buildSecurityPoolPriceTakeoverRequest,
	buildSecurityPoolPriceWrapRequest,
	quoteSecurityPoolPriceFunding,
	SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS,
	securityPoolSettlementBountyRampSeconds,
	type SecurityPoolForkSnapshot,
	type SecurityPoolPriceSnapshot,
} from '@zoltar/statoblast-shared/statoblast/securityPool'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { getActiveBackend, getActiveNetworkProfile } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { formatDuration } from '@zoltar/ui-core-shared/lib/formatters.js'
import { getErrorMessage } from '@zoltar/ui-core-shared/lib/errors.js'
import { currentStateCheckFailed } from '@zoltar/ui-core-shared/copy/transaction.js'
import { sameAddress } from '@zoltar/ui-core-shared/lib/address.js'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { reportOperationsSucceeded } from '../../../protocol/securityPoolReportTakeover.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import {
	acceptedSecurityPoolPriceCache,
	acceptedSecurityPoolPriceReport,
	buildSecurityPoolPriceTokenWithdrawal,
	buildSecurityPoolPriceRecovery,
	buildSecurityPoolPriceSettlement,
	loadSecurityPoolBranchPrice,
	loadSecurityPoolPriceBalance,
	loadSecurityPoolPriceReport,
	rememberSecurityPoolPriceReport,
	securityPoolPriceReportCache,
	submittedSecurityPoolPriceReport,
	type SecurityPoolPriceBalance,
	type SecurityPoolPriceToken,
	type SecurityPoolPriceReport,
} from '../../../protocol/securityPoolPrice.js'
import type { SecurityPoolAccountSnapshot, SecurityPoolTransaction } from '../../../protocol/securityPool.js'
import type { SecurityPoolSharedForkParameters } from './useSecurityPoolSharedFork.js'
import { securityPoolAmountOrUndefined, securityPoolUnsignedId } from '../lib/draft.js'
import { reportTakeoverData } from '../lib/reportTakeover.js'
import { useReportTakeoverDraft, useReportTakeoverQuote } from './useReportTakeover.js'
import { reviewBalance, type ReviewRow } from '../lib/reviewRows.js'
import * as copy from '../../../copy/securityPoolPrice.js'
import * as takeoverCopy from '../../../copy/securityPoolReportTakeover.js'
import { addedUpTo, rewardAtLeast } from '../../../copy/securityPoolTakeover.js'
import { walletBalance } from '../../../copy/collateral.js'

/** The shared price feed one report funds. */
export type SecurityPoolPriceTarget = {
	securityPool: Address
	owner: Address
	universeId: bigint
	blockHash: string
	/** Reporting can open: a branch has started migrating, or the account's universe is not still importing one. */
	started: boolean
	/** A branch report must settle before the branch activates. */
	reportingDeadline: bigint | undefined
	underwriterLedger?: Address | undefined
}
export function branchPriceTarget(fork: SecurityPoolForkSnapshot | undefined): SecurityPoolPriceTarget | undefined {
	const branch = fork?.branch
	if (fork === undefined || branch === undefined) return undefined
	return { securityPool: fork.securityPool, owner: fork.owner, universeId: branch.universeId, blockHash: fork.blockHash, started: branch.started, reportingDeadline: branch.ready ? undefined : fork.activationDeadline, underwriterLedger: branch.underwriterLedger }
}
/** A universe still importing a fork reports through its branch, which knows the activation deadline. */
export function accountPriceTarget(account: Pick<SecurityPoolAccountSnapshot, 'securityPool' | 'owner' | 'universeId' | 'blockHash' | 'importing' | 'underwriterLedger'> | undefined): SecurityPoolPriceTarget | undefined {
	if (account === undefined) return undefined
	return { securityPool: account.securityPool, owner: account.owner, universeId: account.universeId, blockHash: account.blockHash, started: !account.importing, reportingDeadline: undefined, underwriterLedger: account.underwriterLedger }
}
const actionNames = {
	prepare: 'prepareSecurityPoolPrice',
	wrap: 'wrapSecurityPoolPrice',
	approveCollateral: 'approveSecurityPoolPriceCollateral',
	approveRep: 'approveSecurityPoolPriceRep',
	request: 'requestSecurityPoolPrice',
	settle: 'settleSecurityPoolPrice',
	recover: 'recoverSecurityPoolPrice',
	withdrawCollateral: 'withdrawSecurityPoolPriceCollateral',
	withdrawRep: 'withdrawSecurityPoolPriceRep',
	withdrawEth: 'withdrawSecurityPoolPriceEth',
}
/** The page shows a universe report and a branch report together, so each owns its action IDs and a pending transaction marks only the button that started it. */
function securityPoolPriceAction(scope: copy.SecurityPoolPriceScope, name: keyof typeof actionNames) {
	return scope === 'branch' ? actionNames[name] : `${actionNames[name]}:universe`
}
export type SecurityPoolPriceParameters = {
	scope: copy.SecurityPoolPriceScope
	target: SecurityPoolPriceTarget | undefined
	displayTarget?: SecurityPoolPriceTarget | undefined
	bidder?: Address | undefined
	defaultReportId?: bigint | undefined
	actions: SecurityPoolSharedForkParameters['actions']
	/** Compared with the proposed price until this branch's feed has accepted one of its own. */
	referencePrice?: bigint | undefined
}
export function useSecurityPoolPrice({ scope, target, displayTarget = target, bidder, actions, referencePrice, defaultReportId }: SecurityPoolPriceParameters) {
	const backend = getActiveBackend()
	const profile = getActiveNetworkProfile()
	const scoped = copy.scopes[scope]
	const priceInput = useSignal('')
	const collateralInput = useSignal('')
	const reportInput = useSignal('')
	const recipientInput = useSignal('')
	const version = useSignal(0)
	const shownTarget = target ?? displayTarget
	const shownLedger = shownTarget?.underwriterLedger
	// A fork branch has no active positions to take over before it activates.
	const takeover = useReportTakeoverDraft(scope === 'branch' || shownLedger === zeroAddress ? undefined : shownLedger)
	const operationsGas = takeover.attached ? SECURITY_POOL_REPORT_TAKEOVER_BATCH_GAS : 0n
	const takeoverResult = useSignal<{ identity: string | undefined; reportId: bigint; outcome: 'waiting' | 'succeeded' | 'failed' } | undefined>(undefined)
	const loaded = useSignal<{ backend: typeof backend; key: string; snapshot?: SecurityPoolPriceSnapshot; balance?: SecurityPoolPriceBalance | undefined; readAt?: number; error?: string } | undefined>(undefined)
	const reports = useSignal<{ backend: typeof backend; key: string; report?: SecurityPoolPriceReport; readAt?: number; error?: string } | undefined>(undefined)
	const sponsor = bidder ?? shownTarget?.owner
	const identity = shownTarget === undefined ? undefined : `${shownTarget.securityPool}:${sponsor}:${shownTarget.universeId}`
	const previous = useRef<{ backend: typeof backend; identity: string | undefined }>()
	const loadedReference = useRef<{ backend: typeof backend; identity: string; price: bigint | undefined; collateralToken: Address | undefined; latestReport: bigint | undefined }>()
	useEffect(() => {
		const last = previous.current
		if (last?.backend === backend && (identity === undefined || last.identity === identity)) return
		previous.current = { backend, identity }
		// The first verified read fills the route's identity without replacing a draft entered while it loaded.
		if (last?.backend === backend && last.identity === undefined) return
		priceInput.value = ''
		collateralInput.value = ''
		reportInput.value = ''
		recipientInput.value = ''
		takeover.reset()
	}, [backend, identity])
	const key = `${backend.id}:${identity}:${target?.blockHash}:${version.value}`
	useEffect(() => {
		const abort = new AbortController()
		loaded.value = undefined
		if (target !== undefined && sponsor !== undefined) {
			const client = withStatoblastRequestTimeout(createConnectedReadClient(), copy.readTimeout, abort.signal)
			void loadSecurityPoolBranchPrice(client, target.securityPool, sponsor, target.universeId)
				.then(async snapshot => {
					const balance = await loadSecurityPoolPriceBalance(client, snapshot)
					if (!abort.signal.aborted && getActiveBackend() === backend) loaded.value = { backend, key, snapshot, balance, readAt: Date.now() }
				})
				.catch(error => {
					if (!abort.signal.aborted && getActiveBackend() === backend) loaded.value = { backend, key, error: getErrorMessage(error, copy.requirementsReadFailed) }
				})
		}
		return () => abort.abort()
	}, [backend, key])
	const current = loaded.value?.backend === backend && loaded.value.key === key ? loaded.value : undefined
	const snapshot = current?.snapshot
	const acceptedCache = useMemo(() => (shownTarget === undefined ? undefined : acceptedSecurityPoolPriceCache(profile, shownTarget.securityPool, shownTarget.universeId)), [profile, shownTarget?.securityPool, shownTarget?.universeId])
	const knownAccepted = useMemo(() => acceptedCache?.read()?.value, [acceptedCache, version.value, snapshot?.blockHash])
	const acceptedReportId = knownAccepted !== undefined && knownAccepted.feed === snapshot?.feed && knownAccepted.price === snapshot.observation?.lastPrice && knownAccepted.observedAt === snapshot.observation.lastSettlementTimestamp ? knownAccepted.reportId : undefined
	// The target reloads on every block, so its last loaded reference stands in until the next load instead of the security pool's price.
	if (loadedReference.current?.backend !== backend || (identity !== undefined && loadedReference.current.identity !== identity)) loadedReference.current = undefined
	// `previous` updates after the render that follows a backend change, so a snapshot from the old environment cannot set the new reference.
	if (identity !== undefined && snapshot !== undefined && previous.current?.backend === backend) {
		const observation = snapshot.observation
		const pending = observation?.pendingReportId
		loadedReference.current = {
			backend,
			identity,
			collateralToken: observation?.collateralToken,
			price: observation !== undefined && observation.lastSettlementTimestamp !== 0n ? observation.lastPrice : referencePrice,
			latestReport: pending !== undefined && pending > 0n ? pending : loadedReference.current?.latestReport,
		}
	}
	const reportId = reportInput.value.trim() === '' ? (defaultReportId ?? loadedReference.current?.latestReport) : securityPoolUnsignedId(reportInput.value)
	const cache = useMemo(() => (shownTarget === undefined || sponsor === undefined || reportId === undefined || reportId === 0n ? undefined : securityPoolPriceReportCache(profile, shownTarget.securityPool, shownTarget.universeId, sponsor, reportId)), [profile, identity, reportId])
	const saved = useMemo(() => cache?.read(), [cache, version.value, snapshot?.blockHash])
	const reportKey = `${key}:${snapshot?.blockHash}:${reportId}`
	useEffect(() => {
		const abort = new AbortController()
		reports.value = undefined
		if (snapshot !== undefined && snapshot.observation !== undefined && reportId !== undefined && reportId > 0n) {
			const collateralToken = snapshot.observation.collateralToken
			void loadSecurityPoolPriceReport(withStatoblastRequestTimeout(createConnectedReadClient(), copy.readTimeout, abort.signal), snapshot, reportId)
				.then(report => {
					if (abort.signal.aborted || getActiveBackend() !== backend) return
					const { sponsor, outcome, reportedAt, eligibleAt, bounty, baseFeePerGas, maxSettlementBaseFee } = report
					cache?.write({ reportId, sponsor, outcome, state: { settled: report.state.settled }, reportedAt, eligibleAt, bounty, baseFeePerGas, maxSettlementBaseFee, collateralToken }, { number: snapshot.blockNumber, timestamp: snapshot.timestamp })
					reports.value = { backend, key: reportKey, report, readAt: Date.now() }
				})
				.catch(error => {
					if (!abort.signal.aborted && getActiveBackend() === backend) reports.value = { backend, key: reportKey, error: getErrorMessage(error, copy.reportReadFailed) }
				})
		}
		return () => abort.abort()
	}, [backend, cache, reportKey])
	const reportState = reports.value?.backend === backend && reports.value.key === reportKey ? reports.value : undefined
	const report = reportState?.report
	const loading = target !== undefined && current === undefined
	const reportLoading = snapshot?.observation !== undefined && reportId !== undefined && reportId > 0n && reportState === undefined
	const refreshWaiters = useRef(new Set<() => void>())
	const finishRefresh = () => {
		for (const finish of refreshWaiters.current) finish()
		refreshWaiters.current.clear()
	}
	useEffect(() => finishRefresh, [])
	useEffect(() => {
		if (!loading && !reportLoading) finishRefresh()
	}, [loading, reportLoading, version.value])
	const savedReport = report === undefined ? saved : undefined
	const collateral = collateralPresentation(snapshot?.observation?.collateralToken ?? savedReport?.value.collateralToken ?? loadedReference.current?.collateralToken)
	const price = securityPoolAmountOrUndefined(priceInput.value, 36 - collateral.decimals)
	const requestedRawCollateral = collateralInput.value.trim() === '' ? 0n : securityPoolAmountOrUndefined(collateralInput.value, collateral.decimals)
	let funding: ReturnType<typeof quoteSecurityPoolPriceFunding> | undefined
	let minimumRawCollateral: bigint | undefined
	let fundingError: string | undefined
	if (snapshot?.reportingOpen && snapshot.observation !== undefined && price !== undefined && price > 0n && requestedRawCollateral !== undefined) {
		try {
			funding = quoteSecurityPoolPriceFunding(snapshot, price, requestedRawCollateral, operationsGas)
			minimumRawCollateral = funding.minimumRawCollateral
		} catch (error) {
			fundingError = getErrorMessage(error, copy.invalidReportFunding)
		}
	}
	const baseReason = (bidder === undefined ? actions.ownerReason : undefined) ?? (target === undefined ? scoped.missingTarget : undefined) ?? current?.error ?? (snapshot === undefined ? scoped.loading : undefined)
	const startReason = baseReason ?? (!target?.started ? scoped.waitForStart : undefined)
	const prepareReason = startReason ?? (snapshot?.feed !== zeroAddress ? scoped.prepared : undefined)
	const reportingDeadline = target?.reportingDeadline
	const earliestSettlement = snapshot?.reportingOpen && snapshot.observation !== undefined ? snapshot.timestamp + snapshot.observation.settlementSeconds : undefined
	const tooLate = earliestSettlement !== undefined && reportingDeadline !== undefined && earliestSettlement >= reportingDeadline
	const reportWindowReason = startReason ?? (snapshot?.observation === undefined ? scoped.prepareFirst : undefined) ?? (!snapshot?.reportingOpen ? scoped.closed : undefined) ?? (tooLate ? copy.tooLate : undefined)
	const fundingReason = reportWindowReason ?? (price === undefined || price <= 0n ? copy.priceInvalid : undefined) ?? (requestedRawCollateral === undefined ? copy.collateralInvalid : undefined) ?? fundingError
	const takeoverQuote = useReportTakeoverQuote(takeover, snapshot, funding, collateral, fundingReason, `${identity}:${priceInput.value}:${collateralInput.value}`, current?.error !== undefined)
	const walletReason =
		fundingReason ?? (snapshot !== undefined && funding !== undefined && snapshot.ethBalanceAttoEth < funding.requiredEth ? copy.insufficientEth : undefined) ?? (snapshot?.observation !== undefined && funding !== undefined && snapshot.observation.repBalanceAttoRep < funding.rep ? scoped.insufficientRep : undefined)
	const wrapReason = walletReason ?? (collateral.symbol !== 'WETH' ? copy.wrappingUnavailable : undefined) ?? (funding?.wrap === 0n ? copy.noWrap : undefined)
	const pendingReason = (observation: SecurityPoolPriceSnapshot['observation']) => (observation !== undefined && observation.pendingReportId !== 0n ? copy.reportPending(observation.pendingReportId) : undefined)
	const requestReason =
		reportWindowReason ??
		pendingReason(snapshot?.observation) ??
		walletReason ??
		(snapshot?.observation !== undefined && funding !== undefined && snapshot.observation.balanceRawCollateral < funding.amountRawCollateral ? copy.insufficientCollateral : undefined) ??
		(snapshot?.observation !== undefined && funding !== undefined && (snapshot.observation.allowanceRawCollateral < funding.amountRawCollateral || snapshot.observation.repAllowanceAttoRep < funding.rep) ? copy.approvalRequired : undefined) ??
		takeoverQuote.reason
	const selectedReportReason =
		baseReason ??
		(snapshot?.observation === undefined ? scoped.prepareFirst : undefined) ??
		(reportInput.value.trim() !== '' && (reportId === undefined || reportId === 0n) ? copy.reportInvalid : undefined) ??
		(reportId === undefined || reportId === 0n ? copy.noReport : undefined) ??
		reportState?.error ??
		(report === undefined ? scoped.reportLoading : undefined)
	// Nothing loads without a target, so the report waits for one instead of showing a load that never ends.
	const refreshReason = (target === undefined ? scoped.missingTarget : undefined) ?? (current === undefined ? scoped.loading : undefined)
	const feeReason = (selected: SecurityPoolPriceReport | undefined) => (selected?.recoveryBaseFeeBlocked === true ? copy.waitForBaseFee : undefined)
	// The feed refuses to settle above the ceiling, because the price would only be deferred and pay nothing.
	const settleFeeReason = (selected: SecurityPoolPriceReport | undefined) => (selected?.baseFeePerGas !== undefined && selected.baseFeePerGas > selected.maxSettlementBaseFee ? copy.waitForBaseFee : undefined)
	const settleReason = selectedReportReason ?? (report?.state.settled ? copy.alreadySettled : undefined) ?? (snapshot !== undefined && report !== undefined && snapshot.timestamp < report.eligibleAt ? copy.waitForSettlement : undefined) ?? settleFeeReason(report)
	const recoverReason = selectedReportReason ?? (!report?.state.settled ? copy.notSettled : undefined) ?? (report?.outcome !== 0n ? copy.callbackComplete : undefined) ?? feeReason(report)
	// The connected wallet withdraws its own OpenOracle balance, which every report it funded shares.
	const balance = current?.balance
	const balanceReason = baseReason ?? (snapshot?.observation === undefined || balance === undefined ? scoped.prepareFirst : undefined)
	const recipientDraft = recipientInput.value.trim()
	const parsedRecipient = isAddress(recipientDraft) ? getAddress(recipientDraft) : undefined
	const recipient = recipientDraft === '' ? snapshot?.owner : parsedRecipient
	const recipientError = recipientDraft !== '' && (recipient === undefined || recipient === zeroAddress || recipient === snapshot?.observation?.openOracle) ? copy.invalidWithdrawalRecipient : undefined
	const tokenSymbol = (token: SecurityPoolPriceToken) => ({ collateral: collateral.symbol, rep: 'REP', eth: 'ETH' })[token]
	const tokenWithdrawReason = (token: SecurityPoolPriceToken) => balanceReason ?? recipientError ?? (balance?.[token] === 0n ? copy.noTokenFunding(tokenSymbol(token)) : undefined)

	const run = (action: string, label: string, reason: string | undefined, build: (selected: SecurityPoolPriceSnapshot) => SecurityPoolTransaction, check: (latest: SecurityPoolPriceSnapshot, client: ReadClient) => Promise<readonly ReviewRow[] | void> = async () => undefined, captureReport = false) =>
		actions.runSecurityPoolAction(
			action,
			label,
			() => {
				if (reason !== undefined || snapshot === undefined) throw new Error(reason ?? scoped.loading)
				const selected = snapshot
				let reviewRows: readonly ReviewRow[] = []
				return {
					...build(selected),
					readReviewRows: () => reviewRows,
					validateBeforeSubmit: async () => {
						if (getActiveBackend() !== backend || previous.current?.identity !== identity) throw new Error(copy.priceEnvironmentChanged)
						const client = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
						const latest = await loadSecurityPoolBranchPrice(client, selected.securityPool, selected.owner, selected.universeId)
						if (latest.chainId !== selected.chainId || latest.feed !== selected.feed || latest.repToken !== selected.repToken || latest.factory !== selected.factory || latest.observation?.collateralToken !== selected.observation?.collateralToken || latest.observation?.openOracle !== selected.observation?.openOracle)
							throw new Error(copy.priceIdentityChanged)
						reviewRows = (await check(latest, client)) ?? []
						if (getActiveBackend() !== backend || previous.current?.identity !== identity) throw new Error(copy.priceEnvironmentChanged)
					},
				}
			},
			async () => undefined,
			async result => {
				if (getActiveBackend() !== backend) return
				if (snapshot !== undefined) {
					const accepted = acceptedSecurityPoolPriceReport(result.receipt, snapshot.feed)
					if (accepted !== undefined) acceptedCache?.write({ ...accepted, feed: snapshot.feed }, { number: result.receipt.blockNumber, timestamp: accepted.observedAt })
				}
				if (snapshot !== undefined && report !== undefined && sameAddress(report.sponsor, snapshot.owner)) {
					const succeeded = reportOperationsSucceeded(result.receipt, snapshot.feed, report.reportId)
					if (succeeded !== undefined) takeoverResult.value = { identity, reportId: report.reportId, outcome: succeeded ? 'succeeded' : 'failed' }
				}
				let createdReportId: bigint | undefined
				if (captureReport && snapshot !== undefined) {
					createdReportId = submittedSecurityPoolPriceReport(result.receipt, snapshot.feed)
					if (createdReportId !== undefined) rememberSecurityPoolPriceReport(profile, snapshot.securityPool, snapshot.universeId, snapshot.owner, createdReportId, { number: result.receipt.blockNumber, timestamp: snapshot.timestamp })
				}
				if (previous.current?.identity !== identity) return
				if (createdReportId !== undefined) {
					// Only one report can be pending, so the blank field follows this one until the next opens.
					reportInput.value = ''
					if (loadedReference.current !== undefined) loadedReference.current.latestReport = createdReportId
					if (takeover.attached) takeoverResult.value = { identity, reportId: createdReportId, outcome: 'waiting' }
					// The report now carries this takeover, so a later report must choose its own.
					takeover.reset()
				}
				version.value += 1
			},
		)
	const freshFunding = (latest: SecurityPoolPriceSnapshot, submitsRequest = false) => {
		if (!latest.reportingOpen) throw new Error(scoped.closed)
		if (reportingDeadline !== undefined && latest.observation !== undefined && latest.timestamp + latest.observation.settlementSeconds >= reportingDeadline) throw new Error(copy.tooLate)
		if (price === undefined || requestedRawCollateral === undefined || funding === undefined) throw new Error(copy.priceInvalid)
		const fresh = quoteSecurityPoolPriceFunding(latest, price, requestedRawCollateral, operationsGas)
		if (fresh.amountRawCollateral !== funding.amountRawCollateral || fresh.rep !== funding.rep || (submitsRequest && fresh.bounty > funding.bounty)) {
			version.value += 1
			throw new Error(copy.fundingChanged)
		}
		return submitsRequest ? { ...fresh, bounty: funding.bounty, requiredEth: fresh.wrap + funding.bounty } : fresh
	}
	const withReport = (build: (selected: SecurityPoolPriceSnapshot, selectedReport: SecurityPoolPriceReport) => SecurityPoolTransaction) => (selected: SecurityPoolPriceSnapshot) => {
		if (report === undefined) throw new Error(copy.noReport)
		return build(selected, report)
	}
	const freshReport = async (latest: SecurityPoolPriceSnapshot, client: ReadClient) => {
		if (report === undefined) throw new Error(copy.noReport)
		const fresh = await loadSecurityPoolPriceReport(client, latest, report.reportId)
		if (fresh.sponsor !== report.sponsor || fresh.state.stateHash !== report.state.stateHash) throw new Error(copy.reportChanged)
		return fresh
	}
	const withdrawToken = (token: SecurityPoolPriceToken) => {
		const symbol = tokenSymbol(token)
		return run(
			securityPoolPriceAction(scope, ({ collateral: 'withdrawCollateral', rep: 'withdrawRep', eth: 'withdrawEth' } as const)[token]),
			copy.withdrawToken(symbol),
			tokenWithdrawReason(token),
			selected => {
				if (recipient === undefined) throw new Error(copy.invalidWithdrawalRecipient)
				return { ...buildSecurityPoolPriceTokenWithdrawal(selected, token, recipient), reviewDescription: copy.tokenWithdrawalReview(symbol, recipient) }
			},
			async (latest, client) => {
				const released = (await loadSecurityPoolPriceBalance(client, latest))?.[token]
				if (released === undefined || released === 0n) throw new Error(copy.noTokenFunding(symbol))
				return [reviewBalance(copy.releasedToken(symbol), released, 0n, token === 'collateral' ? collateral.decimals : 18, symbol)]
			},
		)
	}
	const takeoverRecord = takeoverResult.value
	const reportTakeover = takeoverRecord !== undefined && takeoverRecord.identity === identity && takeoverRecord.reportId === reportId ? takeoverRecord.outcome : undefined
	const unattendedOutcome = report?.outcome === 0n ? ('recover' as const) : ('settled' as const)
	return {
		collateral,
		takeover: { ...takeover, available: scope === 'universe', ready: takeover.underwriterLedger !== undefined, reason: takeoverQuote.reason, loading: takeoverQuote.loading, fieldErrors: takeoverQuote.fieldErrors, estimate: takeoverQuote.estimate },
		/** Only this app's own settlement shows whether the takeover ran. After someone else settles, the position does. */
		takeoverOutcome: reportTakeover === 'waiting' && report?.state.settled ? unattendedOutcome : reportTakeover,
		proposedPrice: price,
		comparisonPrice: loadedReference.current?.price,
		acceptedReportId,
		snapshot,
		snapshotReadAt: current?.readAt,
		report: report ?? savedReport?.value,
		reportReadAt: reportState?.readAt ?? savedReport?.savedAt,
		reportLoading,
		savedReportAt: savedReport?.savedAt,
		savedReportTimestamp: savedReport?.timestamp,
		funding,
		minimumRawCollateral,
		reportingDeadline,
		earliestSettlement,
		fundingReadError: current?.error ?? fundingError,
		error: current?.error ?? reportState?.error ?? fundingError,
		loading,
		priceInput: priceInput.value,
		collateralInput: collateralInput.value,
		reportInput: reportInput.value,
		setPrice: (value: string) => {
			priceInput.value = value
		},
		setCollateral: (value: string) => {
			collateralInput.value = value
		},
		setReportId: (value: string) => {
			reportInput.value = value
		},
		prepareReason,
		reportWindowReason,
		fundingReason,
		wrapReason,
		requestReason,
		settleReason,
		recoverReason,
		balance,
		withdrawCollateralReason: tokenWithdrawReason('collateral'),
		withdrawRepReason: tokenWithdrawReason('rep'),
		withdrawEthReason: tokenWithdrawReason('eth'),
		withdrawToken,
		recipientInput: recipientInput.value,
		recipientError,
		setRecipient: (value: string) => {
			recipientInput.value = value
		},
		refreshReason,
		/** Changes only when the drafts reset (another security pool, sponsor, universe or environment), never on a block reload or while folded. */
		draftKey: previous.current?.identity,
		refresh: () => {
			version.value += 1
		},
		refreshAndWait: () =>
			new Promise<void>(resolve => {
				refreshWaiters.current.add(resolve)
				version.value += 1
			}),
		actionId: (name: keyof typeof actionNames) => securityPoolPriceAction(scope, name),
		prepare: () => run(securityPoolPriceAction(scope, 'prepare'), copy.prepare, prepareReason, buildSecurityPoolPricePreparationRequest),
		wrap: () =>
			run(
				securityPoolPriceAction(scope, 'wrap'),
				copy.wrap,
				wrapReason,
				selected => {
					if (funding === undefined) throw new Error(copy.priceInvalid)
					return buildSecurityPoolPriceWrapRequest(selected, funding.wrap)
				},
				async latest => {
					const fresh = freshFunding(latest)
					if (fresh.wrap !== funding?.wrap || latest.ethBalanceAttoEth < fresh.requiredEth) throw new Error(copy.wrapFundingChanged)
					const weth = latest.observation?.balanceRawCollateral
					if (weth === undefined) throw new Error(scoped.loading)
					return [reviewBalance(walletBalance('ETH'), latest.ethBalanceAttoEth, latest.ethBalanceAttoEth - fresh.wrap, 18, 'ETH'), reviewBalance(walletBalance('WETH'), weth, weth + fresh.wrap, 18, 'WETH')]
				},
			),
		approve: (token: 'collateral' | 'rep', amount: bigint) =>
			run(
				securityPoolPriceAction(scope, token === 'collateral' ? 'approveCollateral' : 'approveRep'),
				token === 'collateral' ? copy.approveCollateral : copy.approveRep,
				fundingReason,
				selected => ({
					...buildSecurityPoolPriceApprovalRequest(selected, token, amount),
					reviewDescription: scoped.formatApprovalReview(selected.feed, formatUnits(amount, token === 'collateral' ? collateral.decimals : 18), token, collateral.symbol),
				}),
				async latest => {
					freshFunding(latest)
				},
			),
		request: () =>
			run(
				securityPoolPriceAction(scope, 'request'),
				takeover.attached ? takeoverCopy.request : scoped.request,
				requestReason,
				selected => {
					if (price === undefined || requestedRawCollateral === undefined || funding === undefined) throw new Error(copy.priceInvalid)
					const reportReview = scoped.formatRequestReview(formatUnits(funding.amountRawCollateral, collateral.decimals), formatEther(funding.rep), formatEther(funding.bounty), collateral.symbol, formatDuration(securityPoolSettlementBountyRampSeconds))
					if (!takeover.attached) return { ...buildSecurityPoolPriceRequest(selected, price, requestedRawCollateral), reviewDescription: reportReview }
					const preview = takeoverQuote.preview
					if (preview === undefined || takeover.underwriterLedger === undefined) throw new Error(takeoverCopy.readFailed)
					return {
						...buildSecurityPoolPriceTakeoverRequest(selected, price, funding.amountRawCollateral, preview.uncertainty, reportTakeoverData(selected.owner, takeover.underwriterLedger, preview)),
						reviewDescription: `${reportReview} ${takeoverCopy.review(preview.positionId.toString(), formatUnits(preview.commitment, collateral.decimals), collateral.symbol, formatEther(preview.minimumReward))}`,
					}
				},
				async (latest, client) => {
					const observation = latest.observation
					const pending = pendingReason(observation)
					if (pending !== undefined) throw new Error(pending)
					const fresh = freshFunding(latest, true)
					if (observation === undefined || observation.balanceRawCollateral < fresh.amountRawCollateral || observation.repBalanceAttoRep < fresh.rep || latest.ethBalanceAttoEth < fresh.bounty) throw new Error(copy.insufficientReportFunding)
					if (observation.allowanceRawCollateral < fresh.amountRawCollateral || observation.repAllowanceAttoRep < fresh.rep) throw new Error(copy.approvalRequired)
					const preview = takeoverQuote.preview
					if (preview !== undefined) await takeoverQuote.revalidate(preview, latest, client)
					return [
						reviewBalance(walletBalance(collateral.symbol), observation.balanceRawCollateral, observation.balanceRawCollateral - fresh.amountRawCollateral, collateral.decimals, collateral.symbol),
						reviewBalance(scoped.walletRep, observation.repBalanceAttoRep, observation.repBalanceAttoRep - fresh.rep, 18, 'REP'),
						...(fresh.bounty === 0n ? [] : [reviewBalance(walletBalance('ETH'), latest.ethBalanceAttoEth, latest.ethBalanceAttoEth - fresh.bounty, 18, 'ETH')]),
						...(preview === undefined
							? []
							: [
									{ label: takeoverCopy.reviewCommitment, value: addedUpTo(formatUnits(preview.commitment, collateral.decimals), collateral.symbol) },
									...(preview.maximumOwnAttoRep === 0n ? [] : [{ label: takeoverCopy.reviewPledge, value: addedUpTo(formatEther(preview.maximumOwnAttoRep), 'REP') }]),
									{ label: takeoverCopy.reviewReward, value: rewardAtLeast(formatEther(preview.minimumReward), 'REP') },
								]),
					]
				},
				true,
			),
		settle: () =>
			run(
				securityPoolPriceAction(scope, 'settle'),
				copy.settle,
				settleReason,
				withReport((selected, selectedReport) => ({
					...buildSecurityPoolPriceSettlement(selected, selectedReport),
					reviewDescription: copy.formatSettlementReview(selectedReport.baseFeePerGas === undefined ? undefined : formatUnits(selectedReport.baseFeePerGas, 9), formatUnits(selectedReport.maxSettlementBaseFee, 9)),
				})),
				async (latest, client) => {
					const fresh = await freshReport(latest, client)
					if (fresh.state.settled || latest.timestamp < fresh.eligibleAt) throw new Error(copy.reportNotReady)
					if (settleFeeReason(fresh) !== undefined) throw new Error(copy.waitForBaseFee)
				},
			),
		recover: () =>
			run(securityPoolPriceAction(scope, 'recover'), copy.recover, recoverReason, withReport(buildSecurityPoolPriceRecovery), async (latest, client) => {
				const fresh = await freshReport(latest, client)
				if (!fresh.state.settled || fresh.outcome !== 0n) throw new Error(copy.callbackComplete)
				if (feeReason(fresh) !== undefined) throw new Error(copy.waitForBaseFee)
			}),
	}
}
