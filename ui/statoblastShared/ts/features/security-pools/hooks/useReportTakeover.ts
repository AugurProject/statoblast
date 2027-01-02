import { useSignal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { minimumSecurityPoolHealthFactorBps, type SecurityPoolPriceSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { createActiveEnvironmentGuard, getActiveBackend } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { loadSecurityPoolReportTakeover, type SecurityPoolReportTakeover } from '../../../protocol/securityPoolReportTakeover.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import { weth } from '../../../copy/collateral.js'
import { changedSinceReview } from '../../../copy/app.js'
import { readTimeout } from '../../../copy/securityPoolPrice.js'
import { defaultMinimumHealthPercent, enterTarget, minimumHealthError } from '../../../copy/securityPoolTakeover.js'
import * as copy from '../../../copy/securityPoolReportTakeover.js'
import { securityPoolBasisPointsOrUndefined } from '../lib/creation.js'
import { securityPoolAmountOrUndefined, securityPoolUnsignedId } from '../lib/draft.js'
import { quoteReportTakeover, reportTakeoverStillFits, type ReportTakeoverPreview } from '../lib/reportTakeover.js'

// Typing a price or an ID changes the question on every key.
const readDelay = 250

/** The user's choice to attach a takeover, kept apart from its quote because the choice changes how the report is funded. */
export function useReportTakeoverDraft(underwriterLedger: Address | undefined) {
	const attached = useSignal(false)
	const positionInput = useSignal('')
	const commitmentInput = useSignal('')
	const rewardInput = useSignal('')
	const healthInput = useSignal(defaultMinimumHealthPercent)
	return {
		underwriterLedger,
		attached: attached.value && underwriterLedger !== undefined,
		positionInput: positionInput.value,
		commitmentInput: commitmentInput.value,
		rewardInput: rewardInput.value,
		healthInput: healthInput.value,
		setAttached: (value: boolean) => {
			attached.value = value
		},
		setPosition: (value: string) => {
			positionInput.value = value
		},
		setCommitment: (value: string) => {
			commitmentInput.value = value
		},
		setReward: (value: string) => {
			rewardInput.value = value
		},
		setHealth: (value: string) => {
			healthInput.value = value
		},
		reset: () => {
			attached.value = false
			positionInput.value = ''
			commitmentInput.value = ''
			rewardInput.value = ''
			healthInput.value = defaultMinimumHealthPercent
		},
	}
}

type ReportFunding = { amountRawCollateral: bigint; rep: bigint; bounty: bigint }

/**
 * Price the drafted takeover as it would run when a report with this funding settles. `fundingReason` explains missing
 * funding, and `fundingInputs` identifies the price and amount it came from.
 */
export function useReportTakeoverQuote(draft: ReturnType<typeof useReportTakeoverDraft>, snapshot: SecurityPoolPriceSnapshot | undefined, funding: ReportFunding | undefined, collateral: { symbol: string; decimals: number }, fundingReason: string | undefined, fundingInputs: string, readFailed: boolean) {
	const { attached, underwriterLedger, positionInput, commitmentInput, rewardInput, healthInput } = draft
	const loaded = useSignal<{ key: string; state?: SecurityPoolReportTakeover } | undefined>(undefined)
	const lastEstimate = useRef<{ inputs: string; estimate: { preview: ReportTakeoverPreview; rewardBelowBounty: boolean; rewardTooHigh: boolean } }>()
	const parsedId = securityPoolUnsignedId(positionInput, 96)
	const positionId = parsedId === 0n ? undefined : parsedId
	const key = !attached || snapshot === undefined || funding === undefined || positionId === undefined ? undefined : [getActiveBackend().id, underwriterLedger, snapshot.owner, snapshot.blockHash, positionId, funding.amountRawCollateral, funding.rep].join(':')
	useEffect(() => {
		if (key === undefined || underwriterLedger === undefined || snapshot === undefined || funding === undefined || positionId === undefined) return
		const abort = new AbortController()
		const environment = createActiveEnvironmentGuard()
		const finish = (state?: SecurityPoolReportTakeover) => {
			if (!abort.signal.aborted && environment.isCurrent()) loaded.value = state === undefined ? { key } : { key, state }
		}
		const timer = setTimeout(() => {
			const client = withStatoblastRequestTimeout(createConnectedReadClient(), readTimeout, abort.signal)
			void loadSecurityPoolReportTakeover(client, snapshot, underwriterLedger, positionId, funding).then(finish, () => finish())
		}, readDelay)
		return () => {
			clearTimeout(timer)
			abort.abort()
		}
	}, [key])
	const current = key !== undefined && loaded.value?.key === key ? loaded.value : undefined
	const requested = securityPoolAmountOrUndefined(commitmentInput, collateral.decimals)
	const floor = securityPoolAmountOrUndefined(rewardInput)
	const healthBps = securityPoolBasisPointsOrUndefined(healthInput)
	const minimumHealthBps = healthBps === undefined || healthBps < minimumSecurityPoolHealthFactorBps ? undefined : healthBps
	const quoted = current?.state === undefined || minimumHealthBps === undefined ? undefined : quoteReportTakeover(current.state, requested, floor, minimumHealthBps)
	const fieldErrors = {
		position: positionInput.trim() !== '' && positionId === undefined ? enterTarget : undefined,
		commitment: commitmentInput.trim() !== '' && (requested === undefined || requested === 0n) ? copy.commitmentInvalid : undefined,
		reward: (rewardInput.trim() !== '' && (floor === undefined || floor === 0n)) || quoted?.reason === copy.minimumRewardError ? copy.minimumRewardError : undefined,
		health: minimumHealthBps === undefined ? minimumHealthError : undefined,
	}
	const fieldError = fieldErrors.position ?? fieldErrors.commitment ?? fieldErrors.reward ?? fieldErrors.health
	const loading = attached && fieldError === undefined && positionId !== undefined && ((snapshot === undefined && !readFailed) || (funding !== undefined && current === undefined))
	let reason = fieldError ?? quoted?.reason
	if (positionId === undefined) reason = enterTarget
	else if (loading) reason = copy.loading
	else if (fieldError === undefined && funding === undefined) reason = fundingReason
	else if (fieldError === undefined && current !== undefined && current.state === undefined) reason = copy.readFailed
	// Every new block reloads the pool. The last estimate for the same inputs stays on screen while that happens.
	const inputs = [getActiveBackend().id, underwriterLedger, positionInput, commitmentInput, rewardInput, healthInput, fundingInputs].join(':')
	if (attached && quoted?.preview !== undefined && funding !== undefined && fieldErrors.commitment === undefined) {
		// The bounty is ETH, so only a WETH pool's report price converts the reward to the same unit.
		const rewardBelowBounty = collateral.symbol === weth && (quoted.preview.reward * funding.amountRawCollateral) / funding.rep < funding.bounty
		lastEstimate.current = { inputs, estimate: { preview: quoted.preview, rewardBelowBounty, rewardTooHigh: quoted.reason === copy.minimumRewardError } }
	} else if (!loading || lastEstimate.current?.inputs !== inputs) lastEstimate.current = undefined
	/** Quote again at the latest block and reject a change the signed limits do not cover. */
	const revalidate = async (signed: ReportTakeoverPreview, latest: SecurityPoolPriceSnapshot, client: ReadClient) => {
		if (underwriterLedger === undefined || funding === undefined) throw new Error(copy.readFailed)
		const fresh = quoteReportTakeover(await loadSecurityPoolReportTakeover(client, latest, underwriterLedger, signed.positionId, funding), signed.commitment, signed.minimumReward, signed.minimumHealthBps)
		if (fresh.reason !== undefined || fresh.preview === undefined || !reportTakeoverStillFits(signed, fresh.preview)) throw new Error(fresh.reason ?? changedSinceReview)
	}
	return {
		reason: attached ? reason : undefined,
		loading,
		fieldErrors: { ...fieldErrors, reward: fieldErrors.reward ?? (lastEstimate.current?.estimate.rewardTooHigh ? copy.minimumRewardError : undefined) },
		/** Shown estimate, which can be one block old while a new one loads. Only `preview` may be signed. */
		estimate: lastEstimate.current?.estimate,
		preview: attached && reason === undefined ? quoted?.preview : undefined,
		revalidate,
	}
}
