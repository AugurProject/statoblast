import { errorChain } from '@zoltar/core-shared/errors/errorChain'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { hasErrorMessage } from '@zoltar/ui-core-shared/lib/errors.js'
import type { ReadClient, ReportingOutcomeKey } from '@zoltar/ui-core-shared/types/contracts.js'
import { isSubmissionRevert } from '@zoltar/ui-zoltar-shared/protocol/core.js'
import type { CarriedDepositClaim } from '../types/contracts.js'
import { getForkedEscalationWithdrawal } from './reportingCarriedClaims.js'
import { TRANSACTION_GAS_CAP } from './transactionGas.js'

const MAX_CLAIMS_PER_TRANSACTION = 40
/** Used when the RPC cannot estimate. The largest batch measured under the cap with 252 questions was 15. */
const UNESTIMATED_CLAIMS_PER_TRANSACTION = 8
/** An eighth of the cap stays free for state changes between the estimate and inclusion. */
const ESTIMATED_GAS_BUDGET = (TRANSACTION_GAS_CAP * 7n) / 8n

/** `gas` is the limit to request; it is missing when the batch size does not come from an estimate. */
export type InheritedClaimBatch = { count: number; gas?: bigint }

/**
 * Whether the estimate says the call cannot run, rather than the RPC being unable to answer.
 * A claim that runs out of gas in a nested call reverts without a reason, so a revert can also mean the batch is too large.
 */
function isRefusedCall(error: unknown) {
	return isSubmissionRevert(error) || [...errorChain(error)].some(cause => hasErrorMessage(cause) && /\bout of gas\b|\bgas required exceeds\b|\bgas limit\b|\bgas too (?:high|large)\b/i.test(cause.message))
}

/**
 * Finds how many leading `claims` fit in one transaction, with at most seven gas estimates.
 * Throws the contract's error when even the first claim alone cannot run.
 */
export async function sizeInheritedClaimBatch(client: Pick<ReadClient, 'estimateContractGas'>, questionLedgerAddress: Address, account: Address, outcome: ReportingOutcomeKey, claims: readonly Pick<CarriedDepositClaim, 'originGame' | 'depositIndex'>[]): Promise<InheritedClaimBatch> {
	let fitting: InheritedClaimBatch = { count: 0 }
	let tooLarge = Math.min(claims.length, MAX_CLAIMS_PER_TRANSACTION) + 1
	let refusal: unknown
	let count = tooLarge - 1
	while (count > fitting.count) {
		try {
			const estimate = await client.estimateContractGas({ ...getForkedEscalationWithdrawal(questionLedgerAddress, outcome, claims.slice(0, count)), account })
			refusal = undefined
			if (estimate <= ESTIMATED_GAS_BUDGET) fitting = { count, gas: (estimate * 8n + 6n) / 7n }
			else tooLarge = count
		} catch (error) {
			if (!isRefusedCall(error)) return fitting.count > 0 ? fitting : { count: Math.min(UNESTIMATED_CLAIMS_PER_TRANSACTION, tooLarge - 1) }
			refusal = error
			tooLarge = count
		}
		count = Math.floor((fitting.count + tooLarge) / 2)
	}
	if (fitting.count > 0 || claims.length === 0) return fitting
	if (refusal !== undefined) throw refusal
	return { count: 1 }
}
