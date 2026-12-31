import { serializeStoredValue } from '@zoltar/ui-core-shared/lib/localEntityStore.js'
import type { ReadClient, ReportingOutcomeKey } from '@zoltar/ui-core-shared/types/contracts.js'
import * as claimsCopy from '../../../copy/reportingClaims.js'
import * as pageCopy from '../../../copy/reportingDeposits.js'
import { createUserFacingError, getErrorMessage } from '@zoltar/ui-core-shared/lib/errors.js'
import { formatAmountDisplay, formatValueWithUnit } from '@zoltar/ui-core-shared/lib/formatters.js'
import { getVisualRatio } from '@zoltar/ui-core-shared/lib/visualMetrics.js'
import { usePageVisible } from '@zoltar/ui-core-shared/hooks/useDataRefresh.js'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import * as copy from '../../../copy/reporting.js'
import * as commonCopy from '@zoltar/ui-core-shared/copy/common.js'
import { getImportedEscalationDepositClaimAmount } from '../lib/reportingDomain.js'
import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { useSignal } from '@preact/signals'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import { AddressValue } from '@zoltar/ui-core-shared/components/AddressValue.js'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { ErrorNotice } from '@zoltar/ui-core-shared/components/ErrorNotice.js'
import { TransactionActionButton, TransactionActionGroup, usePendingTransactionReason } from '@zoltar/ui-core-shared/components/TransactionActionButton.js'
import { buildWriteActionConfig, runWriteAction } from '@zoltar/ui-core-shared/transactions/writeAction.js'
import { getWalletActiveAppChainGuardState } from '@zoltar/ui-core-shared/transactions/actionGuards.js'
import { isActiveAppChain } from '@zoltar/ui-core-shared/wallet/network.js'
import { createConnectedReadClient, createWalletWriteClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { loadForkCarriedEscalationDeposits, verifyForkCarriedEscalationClaims, withdrawForkedEscalationDeposits, type ParentClaimPreparation } from '../../../protocol/reportingCarriedClaims.js'
import { sizeInheritedClaimBatch, type InheritedClaimBatch } from '../../../protocol/inheritedClaimBatch.js'
import { loadReportingDetails } from '../../../protocol/reporting.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { useOldActionDataNotice } from '../../useStatoblastPageRefresh.js'
import type { ActiveReportingDetails, CarriedDepositClaim, ReportingDetails } from '../../../types/contracts.js'
import type { AccountState, WriteOperationsParameters } from '../../../types/app.js'

type Props = {
	actionDataReadAt?: number | undefined
	parameters: WriteOperationsParameters
	accountState: AccountState
	details: ReportingDetails | undefined
	onRefresh: () => Promise<unknown>
}

async function loadClaims(active: ActiveReportingDetails, wallet: Address, signal?: AbortSignal, preparation?: ParentClaimPreparation, singleFlight = { pending: false }, rpcSignal = signal) {
	const parent = active.parentQuestionLedgerAddress
	if (parent === undefined || parent === zeroAddress || active.forkContinuation !== true) return []
	const client = withStatoblastRequestTimeout(createConnectedReadClient(), pageCopy.inheritedClaimTimeout, rpcSignal, singleFlight)
	let queued = Promise.resolve()
	const readContract: typeof client.readContract = parameters => {
		const read = queued.then(async () => {
			signal?.throwIfAborted()
			try {
				return await client.readContract(parameters)
			} finally {
				signal?.throwIfAborted()
			}
		})
		queued = read.then(
			() => undefined,
			() => undefined,
		)
		return read
	}
	const reads: Pick<ReadClient, 'readContract' | 'getBlock' | 'getBlockNumber'> = { readContract, getBlock: args => client.getBlock(args), getBlockNumber: () => client.getBlockNumber() }
	const claims = []
	for (const side of active.sides) {
		const deposits = await loadForkCarriedEscalationDeposits(reads, active.escalationGameAddress, side.key, wallet, preparation)
		claims.push(...deposits.map(deposit => ({ side, deposit })))
	}
	return claims
}

function createClaimCheckpoint() {
	const checkpoints = new Map<string, Promise<unknown>>()
	return (client: Pick<ReadClient, 'readContract'>): Pick<ReadClient, 'readContract'> => {
		const useCheckpoint = <T,>(id: string, read: () => Promise<T>): Promise<T> => {
			const previous = checkpoints.get(id)
			if (previous !== undefined) return previous as Promise<T>
			const pending = read().catch(error => {
				checkpoints.delete(id)
				throw error
			})
			checkpoints.set(id, pending)
			return pending
		}
		return {
			readContract: async parameters => {
				// Only ancestor games, frozen once their universe forked, are read through this cache.
				const key = serializeStoredValue([parameters.address, parameters.functionName, parameters.args])
				return await useCheckpoint(key, () => client.readContract(parameters))
			},
		}
	}
}

const claimKey = ({ escalationGame, depositId }: CarriedDepositClaim) => `${escalationGame}:${depositId}`

/** Ticking several deposits in a row needs only one estimate. */
const SIZING_DELAY_MILLISECONDS = 250

/** Why the whole selection cannot be sent, or undefined when it fits. */
function getSelectionLimitReason(batch: InheritedClaimBatch, selected: number) {
	if (batch.count >= selected) return undefined
	return batch.gas === undefined && batch.count > 1 ? pageCopy.formatUncheckedSelection(batch.count) : pageCopy.formatOversizedSelection(batch.count, selected)
}

/** Inherited reporter claims are question claims, independent of underwriting ownership. */
export function InheritedReporterClaims({ actionDataReadAt, parameters, accountState, details, onRefresh }: Props) {
	const error = useSignal<string | undefined>(undefined)
	const loadError = useSignal<string | undefined>(undefined)
	const pending = useSignal(false)
	const selection = `${details?.questionLedgerAddress ?? ''}:${accountState.address ?? ''}:${accountState.chainId ?? ''}:${details?.universeId ?? ''}`
	const current = useRef(selection)
	current.current = selection
	useEffect(
		() => () => {
			current.current = ''
		},
		[],
	)
	const active = details?.status === 'active' ? details : undefined
	const [open, setOpen] = useState(false)
	const [loading, setLoading] = useState(false)
	const [retry, setRetry] = useState(0)
	const [progress, setProgress] = useState<ReadonlyMap<ReportingOutcomeKey, { done: bigint; total: bigint }>>(new Map())
	const checkpoint = useRef<{ selection: string; read: ReturnType<typeof createClaimCheckpoint> }>()
	const singleFlight = useRef({ pending: false })
	const [loaded, setLoaded] = useState<{ selection: string; claims: Awaited<ReturnType<typeof loadClaims>> }>()
	const [picked, setPicked] = useState<{ selection: string; keys: ReadonlySet<string> }>()
	const [sized, setSized] = useState<{ key: string; batch?: InheritedClaimBatch; failure?: string }>()
	const pendingTransactionReason = usePendingTransactionReason()
	const idPrefix = useId()
	const selectionButton = useRef<HTMLButtonElement>(null)
	const visible = usePageVisible()
	const oldActionData = useOldActionDataNotice(active?.settlementState === 'resolved' ? actionDataReadAt : undefined)
	const wallet = accountState.address
	const canLoad = active?.forkContinuation === true && wallet !== undefined
	useEffect(() => {
		if (!open || !visible || active === undefined || wallet === undefined || !canLoad) return
		const abort = new AbortController()
		let pendingRetry: ReturnType<typeof setTimeout> | undefined
		if (checkpoint.current?.selection !== selection) {
			checkpoint.current = { selection, read: createClaimCheckpoint() }
			setProgress(new Map())
		}
		const read = checkpoint.current.read
		const prepare = (attempt: number) => {
			const job = new AbortController()
			abort.signal.addEventListener('abort', () => job.abort(), { once: true })
			setLoading(true)
			error.value = undefined
			loadError.value = undefined
			void loadClaims(
				active,
				wallet,
				job.signal,
				{
					read,
					onProgress: (outcome, done, total) => {
						if (!job.signal.aborted) setProgress(previous => new Map([...previous, [outcome, { done, total }]]))
					},
				},
				singleFlight.current,
				abort.signal,
			).then(
				claims => {
					if (abort.signal.aborted) return
					setLoaded({ selection, claims })
					setLoading(false)
				},
				failure => {
					job.abort()
					if (abort.signal.aborted) return
					const delay = [500, 2000, 5000][attempt]
					if (delay !== undefined) pendingRetry = setTimeout(() => prepare(attempt + 1), delay)
					else {
						loadError.value = failure instanceof Error ? failure.message : pageCopy.inheritedClaimFailure
						setLoading(false)
					}
				},
			)
		}
		prepare(0)
		return () => {
			abort.abort()
			clearTimeout(pendingRetry)
		}
	}, [open, visible, canLoad, active?.escalationGameAddress, active?.parentQuestionLedgerAddress, wallet, selection, retry])
	const claims = loaded?.selection === selection ? loaded.claims : (active?.sides.flatMap(side => side.importedUserDeposits.map(deposit => ({ side, deposit }))) ?? [])
	const winningOutcome = active?.settlementState === 'resolved' ? active.questionOutcome : undefined
	const winners = claims.flatMap(({ side, deposit }) => (side.key === winningOutcome && deposit.claimIdentity !== undefined ? [{ side, deposit, claimIdentity: deposit.claimIdentity }] : []))
	const selectedKeys = picked?.selection === selection ? picked.keys : undefined
	const selected = winners.filter(({ claimIdentity }) => selectedKeys?.has(claimKey(claimIdentity)) === true)
	const selectedClaims = selected.map(({ claimIdentity }) => claimIdentity)
	const select = (keys: Iterable<string>) => {
		error.value = undefined
		setPicked({ selection, keys: new Set(keys) })
	}
	// One deposit needs no estimate, so it stays claimable when the RPC cannot answer.
	const batchKey = selected.length > 1 && wallet !== undefined ? `${selection}:${selectedClaims.map(claimKey).join()}` : undefined
	useEffect(() => {
		const game = selectedClaims[0]?.escalationGame
		if (batchKey === undefined || loading || wallet === undefined || game === undefined) return
		const abort = new AbortController()
		setSized(undefined)
		const delay = setTimeout(() => {
			const client = withStatoblastRequestTimeout(createConnectedReadClient(), pageCopy.inheritedClaimTimeout, abort.signal)
			void sizeInheritedClaimBatch(
				client,
				game,
				wallet,
				selectedClaims.map(({ depositId }) => depositId),
			).then(
				batch => {
					if (!abort.signal.aborted) setSized({ key: batchKey, batch })
				},
				failure => {
					if (!abort.signal.aborted) setSized({ key: batchKey, failure: getErrorMessage(failure, pageCopy.inheritedClaimBatchRefused) })
				},
			)
		}, SIZING_DELAY_MILLISECONDS)
		return () => {
			clearTimeout(delay)
			abort.abort()
		}
	}, [batchKey, loaded, loading])
	if (claims.length === 0 && !canLoad) return undefined
	const walletReason = getWalletActiveAppChainGuardState({ accountAddress: accountState.address, isOnActiveAppChain: isActiveAppChain(accountState.chainId) })?.reason
	const run = async (identities: readonly CarriedDepositClaim[]) => {
		const identity = identities[0]
		if (pending.value || active === undefined || identity === undefined) return
		const pool = active.questionLedgerAddress
		pending.value = true
		error.value = undefined
		const assertSelection = () => {
			if (current.current !== selection) throw new Error(copy.inheritedClaimContextChanged)
		}
		try {
			await runWriteAction(
				buildWriteActionConfig({ ...parameters, onTransactionCanceled: parameters.onTransactionCanceled, onTransactionFailed: parameters.onTransactionFailed, onTransactionPrepared: parameters.onTransactionPrepared }, error, commonCopy.formatConnectWalletBefore(copy.claimWalletAction), {
					action: 'settleForkedEscalation',
					source: copy.recoverySource,
					submittedTitle: copy.settleInheritedClaim,
					universeId: active.universeId,
				}),
				async (account, context) => {
					assertSelection()
					const read = withStatoblastRequestTimeout(createConnectedReadClient(), pageCopy.inheritedClaimTimeout, context.reviewSignal)
					const latest = await loadReportingDetails(read, pool, account)
					context.assertActive()
					assertSelection()
					const latestClaims = latest.status === 'active' ? await loadClaims(latest, account, context.reviewSignal) : []
					if (latest.settlementState !== 'resolved') throw new Error(copy.questionFinalizationRequired)
					if (latest.questionOutcome !== identity.outcome) throw new Error(copy.claimWinningOutcomeRequired)
					const claims = identities.map(item => {
						const deposit = latestClaims.find(candidate => candidate.side.key === item.outcome && candidate.deposit.depositId === item.depositId)?.deposit
						if (deposit?.claimIdentity === undefined || item.outcome !== identity.outcome || deposit.claimIdentity.escalationGame !== item.escalationGame || deposit.depositor.toLowerCase() !== account.toLowerCase()) throw new Error(copy.inheritedClaimDepositChanged)
						return deposit.claimIdentity
					})
					const client = createWalletWriteClient(account, { reviewSignal: context.reviewSignal, onTransactionPrepared: parameters.onTransactionPrepared, onTransactionSubmitted: parameters.onTransactionSubmitted })
					await verifyForkCarriedEscalationClaims(read, pool, account, claims)
					context.assertActive()
					assertSelection()
					const batch =
						claims.length === 1
							? undefined
							: await sizeInheritedClaimBatch(
									read,
									identity.escalationGame,
									account,
									claims.map(({ depositId }) => depositId),
								)
					context.assertActive()
					assertSelection()
					const limitReason = batch === undefined ? undefined : getSelectionLimitReason(batch, claims.length)
					if (batch !== undefined && limitReason !== undefined) {
						// The claims may have been reloaded and sized again meanwhile.
						if (batchKey !== undefined) setSized(previous => (previous?.key === batchKey ? { key: batchKey, batch } : previous))
						throw createUserFacingError(limitReason)
					}
					return await withdrawForkedEscalationDeposits(client, pool, identity.escalationGame, claims, batch?.gas)
				},
				copy.inheritedClaimSubmissionFailed,
				async result => {
					parameters.onTransactionPresented({ hash: result.hash, title: copy.claimSettled, tone: 'success', showStatusDialog: false, universeId: active.universeId })
					if (current.current === selection) {
						setPicked(undefined)
						setRetry(value => value + 1)
						await onRefresh()
					}
				},
			)
		} finally {
			pending.value = false
		}
	}
	const sizing = batchKey !== undefined && sized?.key === batchKey ? sized : undefined
	const limitReason = sizing?.batch === undefined ? undefined : getSelectionLimitReason(sizing.batch, selected.length)
	const selectionReason = (() => {
		if (selected.length === 0) return claimsCopy.selectDepositToClaim
		if (batchKey === undefined) return undefined
		if (sizing === undefined) return pageCopy.sizingInheritedClaims
		return sizing.failure ?? limitReason
	})()
	const stateReason = (() => {
		if (winningOutcome === undefined) return copy.claimResolutionRequired
		if (loading) return pageCopy.checkingInheritedClaims
		if (pending.value) return copy.claimPending
		return winners.length === 0 ? copy.claimAuthenticationRequired : undefined
	})()
	const claimReason = walletReason ?? stateReason ?? pendingTransactionReason ?? selectionReason
	const selectionLocked = walletReason !== undefined || stateReason !== undefined
	const hasOpenClaims = claims.some(({ side }) => winningOutcome === undefined || side.key === winningOutcome)
	const fittingCount = limitReason === undefined || selectionLocked ? undefined : sizing?.batch?.count
	// Shown with the actions, because the top of a long list can be out of view.
	const claimFailure = error.value === claimReason ? undefined : error.value
	const retryButton = (
		<button type='button' className='secondary' onClick={() => setRetry(value => value + 1)}>
			{pageCopy.tryAgain}
		</button>
	)
	const selectedPayout = formatValueWithUnit(formatAmountDisplay(selected.reduce((sum, { side, deposit }) => sum + (getImportedEscalationDepositClaimAmount(active, side.key, deposit) ?? 0n), 0n)), commonCopy.rep)
	const claimDataNotice = winners.length > 0 ? oldActionData : undefined
	const inspected = [...progress.values()].reduce((sum, item) => sum + item.done, 0n)
	const total = [...progress.values()].reduce((sum, item) => sum + item.total, 0n)
	const progressLabel = total > 0n ? pageCopy.formatInheritedClaimProgress(inspected, total) : undefined

	return (
		<SectionBlock title={copy.inheritedClaims} description={claimDataNotice ?? copy.inheritedClaimsDescription}>
			{claimDataNotice !== undefined && <p className='detail'>{copy.inheritedClaimsDescription}</p>}
			{canLoad && !open && (
				<button type='button' onClick={() => setOpen(true)}>
					{pageCopy.prepareInheritedClaims}
				</button>
			)}
			{loading && (
				<div role='status'>
					<progress max={1} aria-label={copy.inheritedClaims} aria-valuetext={progressLabel} value={getVisualRatio({ value: inspected, maxValue: total })} />
					<p>{progressLabel === undefined ? pageCopy.preparingInheritedClaims : `${pageCopy.preparingInheritedClaims} ${progressLabel}`}</p>
				</div>
			)}
			{open && !loading && loaded?.selection === selection && claims.length === 0 && <p>{pageCopy.emptyInheritedClaimsDetail}</p>}
			{open && !loading && loadError.value !== undefined && retryButton}
			<ErrorNotice message={loadError.value} />
			{claims.length > 0 && (
				<table className='statoblast-claim-table statoblast-claim-table--inherited' aria-label={copy.inheritedClaims}>
					<thead>
						<tr>
							<th scope='col'>
								<span className='visually-hidden'>{claimsCopy.selectDeposits}</span>
							</th>
							<th scope='col'>{claimsCopy.deposit}</th>
							<th scope='col'>{claimsCopy.youReceive}</th>
						</tr>
					</thead>
					<tbody>
						{claims.map(({ side, deposit }) => {
							const lost = winningOutcome !== undefined && winningOutcome !== side.key
							const key = deposit.claimIdentity === undefined ? undefined : claimKey(deposit.claimIdentity)
							const inputId = `${idPrefix}-${side.key}-${deposit.depositId}`
							const checked = !lost && key !== undefined && selectedKeys?.has(key) === true
							return (
								<tr key={`${side.key}:${deposit.depositId}`} data-selected={checked || undefined}>
									<td>
										{lost ? undefined : (
											<label className='statoblast-claim-select' htmlFor={inputId}>
												<input
													type='checkbox'
													id={inputId}
													aria-label={pageCopy.formatInheritedDepositCheckbox(claimsCopy.depositCheckboxLabel(deposit.depositIndex, side.label), deposit.originGame)}
													checked={checked}
													disabled={selectionLocked || key === undefined}
													onChange={event => {
														if (key === undefined) return
														const others = selectedClaims.map(claimKey).filter(candidate => candidate !== key)
														select(event.currentTarget.checked ? [...others, key] : others)
													}}
												/>
											</label>
										)}
									</td>
									<th scope='row'>
										{lost ? claimsCopy.depositLabel(deposit.depositIndex, side.label) : <label htmlFor={inputId}>{claimsCopy.depositLabel(deposit.depositIndex, side.label)}</label>}
										<small>
											{pageCopy.game} <AddressValue address={deposit.originGame} abbreviated />
										</small>
									</th>
									<td className={lost ? undefined : 'statoblast-claim-winning-value'}>
										<CurrencyValue value={lost ? 0n : getImportedEscalationDepositClaimAmount(active, side.key, deposit)} suffix={copy.repUnit} />
										{lost && <small>{claimsCopy.lostNoActionNeeded}</small>}
										{!lost && key === undefined && winners.length > 0 && <small>{copy.claimAuthenticationRequired}</small>}
									</td>
								</tr>
							)
						})}
					</tbody>
				</table>
			)}
			{hasOpenClaims && (
				<div className='statoblast-inherited-claim-actions'>
					<ErrorNotice message={claimFailure} />
					<TransactionActionGroup announce={claimReason !== pageCopy.sizingInheritedClaims} message={claimReason}>
						{winners.length > 1 && (
							<button ref={selectionButton} type='button' className='secondary' disabled={selectionLocked} onClick={() => select(selected.length > 0 ? [] : winners.map(({ claimIdentity }) => claimKey(claimIdentity)))}>
								{selected.length > 0 ? pageCopy.clearSelection : pageCopy.formatSelectAll(winners.length)}
							</button>
						)}
						{fittingCount !== undefined && (
							<button
								type='button'
								className='secondary'
								onClick={() => {
									select(selectedClaims.slice(0, fittingCount).map(claimKey))
									// This button goes away once the selection fits.
									selectionButton.current?.focus()
								}}
							>
								{pageCopy.formatKeepFitting(fittingCount)}
							</button>
						)}
						{open && !loading && (claimFailure !== undefined || sizing?.failure !== undefined) && retryButton}
						<TransactionActionButton
							idleLabel={selected.length === 0 ? pageCopy.claimRepDeposits : pageCopy.formatClaimRepDeposits(selectedPayout, selected.length)}
							pendingLabel={pageCopy.claimingDeposits}
							pending={pending.value}
							availability={{ disabled: claimReason !== undefined, reason: claimReason }}
							onClick={() => void run(selectedClaims)}
						/>
					</TransactionActionGroup>
				</div>
			)}
		</SectionBlock>
	)
}
