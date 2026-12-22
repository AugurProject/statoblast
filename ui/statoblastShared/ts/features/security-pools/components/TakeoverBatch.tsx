import { useSignal } from '@preact/signals'
import { useId, useState } from 'preact/hooks'
import { formatUnits } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolCapitalTakeOverBatchRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import { currentStateCheckFailed } from '@zoltar/ui-core-shared/copy/transaction.js'
import { eth, rep } from '@zoltar/ui-core-shared/copy/common.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { TRANSACTION_GAS_CAP } from '../../../protocol/transactionGas.js'
import * as copy from '../../../copy/securityPoolTakeover.js'
import type { TakeoverSnapshot } from '../hooks/useLiquidationTarget.js'
import { securityPoolAmountOrUndefined } from '../lib/draft.js'
import { SecurityPoolButton, SecurityPoolInput, type SecurityPoolActions } from './SecurityPoolControls.js'

type Leg = Parameters<typeof buildSecurityPoolCapitalTakeOverBatchRequest>[0]['legs'][number]
type Selection = { leg: Leg; review: { validateBeforeSubmit: (block: bigint) => Promise<void> } }
type Actions = Pick<SecurityPoolActions, 'ownerReason' | 'scope' | 'busy' | 'runSecurityPoolAction'>

function describe(leg: Leg, collateral: TakeoverSnapshot['collateral']) {
	const amount = (value: bigint) => `${formatUnits(value, collateral.decimals)} ${collateral.symbol}`
	return {
		label: copy.batchStep(leg.positionId),
		value: copy.batchTerms(amount(leg.commitment), formatUnits(leg.minimumTakeoverReward, 18)),
		caps: copy.batchCaps(formatUnits(leg.maximumOwnAttoRep, 18), formatUnits(leg.bounds.maximumOwnerPrincipal, 18), amount(leg.bounds.maximumOwnerCommitment)),
	}
}

/** Drafts never persist across wallet, chain or ledger changes. Keep each reviewed floor fixed:
 * a later leg runs against the previous transfers, so simulate the entire ordered call. */
export function TakeoverBatch({ selected, snapshot, actions }: { selected: Selection | undefined; snapshot: TakeoverSnapshot | undefined; actions: Actions }) {
	const [items, setItems] = useState<Selection[]>([])
	const budget = useSignal('')
	const started = useSignal(false)
	const addHint = useId()
	const first = items[0]?.leg.bounds
	if (snapshot === undefined || (!started.value && selected === undefined)) return undefined
	const busy = actions.busy !== undefined
	const maximumCost = securityPoolAmountOrUndefined(budget.value)
	const totalReward = items.reduce((sum, item) => sum + item.leg.minimumTakeoverReward, 0n)
	const rows = items.map(({ leg }) => describe(leg, snapshot.collateral))
	// Only a newly created receiver inherits the first source’s queue.
	// An existing active receiver stays active even when the source is queued.
	const receiverBatch = snapshot.ownerAccount.positionId === 0n ? first?.expectedSourceBatch : snapshot.positions.find(position => position.id === snapshot.ownerAccount.positionId)?.batch
	const compatible = (leg: Leg) => !receiverBatch || leg.bounds.expectedSourceBatch === receiverBatch
	let addReason = selected === undefined ? copy.batchSelect : undefined
	if (items.length >= 8) addReason = copy.batchFull
	else if (selected !== undefined) {
		const { positionId, minimumTakeoverReward, bounds } = selected.leg
		if (first && (bounds.expectedAcceptedPriceEpoch !== first.expectedAcceptedPriceEpoch || bounds.expectedTargetHealthFactorBps !== first.expectedTargetHealthFactorBps)) addReason = copy.batchChanged
		else if (items.some(item => item.leg.positionId === positionId)) addReason = copy.batchAlreadyAdded
		else if (!compatible(selected.leg)) addReason = copy.batchQueue
		else if (minimumTakeoverReward === 0n) addReason = copy.batchPositive
	}
	let reason = actions.ownerReason
	if (snapshot.frozen || snapshot.importing || snapshot.forkTime !== 0n) reason = copy.inactive
	else if (!items.every(item => compatible(item.leg))) reason ??= copy.batchQueue
	else if (items.length === 0) reason ??= copy.batchEmpty
	else if (items.length === 1) reason ??= copy.batchAnother
	else if (!maximumCost) reason ??= copy.batchGasRequired
	const clear = () => {
		setItems([])
		budget.value = ''
	}
	const submit = async () => {
		if (reason !== undefined || !maximumCost || busy) return
		await actions.runSecurityPoolAction(
			'takeOverSecurityPoolBatch',
			copy.batchSubmit,
			async () => {
				const client = withStatoblastRequestTimeout(createConnectedReadClient(), currentStateCheckFailed)
				const request = buildSecurityPoolCapitalTakeOverBatchRequest({ owner: snapshot.owner, underwriterLedger: snapshot.underwriterLedger, legs: items.map(item => item.leg) })
				const gasPrice = await client.getGasPrice()
				const estimate = await client.estimateGas({ ...request, gasPrice })
				const gas = (estimate * 120n + 99n) / 100n + 10_000n
				if (gas > TRANSACTION_GAS_CAP) throw new Error(copy.batchGasTooHigh)
				if (gasPrice <= 0n || gas * gasPrice > maximumCost) throw new Error(copy.batchFeeTooHigh)
				return {
					...request,
					gas,
					gasPrice,
					reviewDescription: copy.batchReview,
					readReviewRows: () => [...rows.map(({ label, value, caps }) => ({ label, value: `${value} · ${caps}` })), { label: copy.batchReward, value: `${formatUnits(totalReward, 18)} ${rep}` }, { label: copy.batchGas, value: copy.batchGasLimit(gas, formatUnits(gasPrice, 18), formatUnits(gas * gasPrice, 18)) }],
					validateBeforeSubmit: async () => {
						const { number, baseFeePerGas } = await client.getBlock()
						if (number === undefined) throw new Error(currentStateCheckFailed)
						if ((baseFeePerGas ?? 0n) > gasPrice) throw new Error(copy.batchFeeChanged)
						await Promise.all(items.map(item => item.review.validateBeforeSubmit(number)))
					},
				}
			},
			undefined,
			async () => clear(),
		)
	}
	return (
		<SectionBlock title={copy.batchTitle} description={copy.batchHint}>
			{rows.map(({ label, value, caps }, i) => {
				const item = items[i]
				if (!item) return undefined
				return (
					<div key={item.leg.positionId.toString()}>
						<strong>{label}</strong>
						<p>{value}</p>
						<p className='detail'>{caps}</p>
						<button type='button' className='secondary' disabled={busy} onClick={() => (items.length === 1 ? clear() : setItems(items.filter(entry => entry !== item)))}>
							{copy.batchRemove(item.leg.positionId)}
						</button>
					</div>
				)
			})}
			{addReason !== undefined && (
				<p id={addHint} className='detail'>
					{addReason}
				</p>
			)}
			<div className='actions'>
				<button
					type='button'
					className='secondary'
					aria-describedby={addReason ? addHint : undefined}
					disabled={busy || addReason !== undefined}
					onClick={() => {
						if (!selected || busy || addReason !== undefined) return
						started.value = true
						setItems([...items, selected])
					}}
				>
					{copy.batchAdd}
				</button>
				<button type='button' className='secondary' disabled={busy || items.length === 0} onClick={clear}>
					{copy.batchClear}
				</button>
			</div>

			<p>
				{copy.batchReward} · {formatUnits(totalReward, 18)} {rep}
			</p>
			<SecurityPoolInput
				label={copy.batchGas}
				hint={eth}
				numeric
				value={budget.value}
				onChange={value => {
					budget.value = value
				}}
				disabled={busy || items.length === 0}
			/>
			<div className='actions'>
				<SecurityPoolButton model={actions} action='takeOverSecurityPoolBatch' label={copy.batchSubmit} pendingLabel={copy.batchPending} reason={reason} onClick={submit} />
			</div>
		</SectionBlock>
	)
}
