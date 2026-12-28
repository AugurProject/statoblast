import { securityPoolTakeoverBatch } from '#core/security-pool-batch'
import type { SecurityPoolTakeover } from '#core/security-pool-strategy'
import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import type { RuntimeState } from '#state/operator-state'
import { buildSecurityPoolCapitalTakeOverBatchRequest, securityPoolTakeoverRewardFloor } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { assertSecurityPoolPlanStillAllowed, refreshSecurityPoolTargets, SecurityPoolGasBudgetExceeded, SecurityPoolOpportunityExpired } from './security-pool-executor.ts'
import { submitCall } from './submit-call.ts'

/** One authenticated snapshot for every source and every managed exposure. The keeper
 * never funds an approval or deposit on the strength of a multi-position opportunity. */
export async function executeSecurityPoolBatch(
	wallet: Parameters<typeof submitCall>[0],
	settings: OperatorSettings,
	state: RuntimeState,
	pool: Parameters<typeof submitCall>[3],
	target: SecurityPoolObservation,
	ids: bigint[],
	priceAllowed: (observation: SecurityPoolObservation) => Promise<boolean>,
	execution = { refresh: refreshSecurityPoolTargets, submit: submitCall },
) {
	if (!settings.securityPoolPolicy.allowFundedTakeovers || !settings.runtime.execute) throw new Error('Funded security pool automation is disabled')
	if (state.pendingTransactions.length !== 0) throw new Error('Pending recovery blocks security pool exposure changes')
	const expectedEpoch = target.acceptedPriceEpoch
	const expectedPrice = target.snapshot.conservativePrice
	const underwriterLedger = target.snapshot.underwriterLedger
	const refresh = async (pinnedRepair?: SecurityPoolTakeover) => {
		const { observation, totalPrincipal } = await execution.refresh(wallet, settings, state.securityPoolScopes, pool, target, ids)
		const batch = securityPoolTakeoverBatch(observation, settings, totalPrincipal, await priceAllowed(observation), pinnedRepair)
		if (batch === undefined || batch.legs.length !== ids.length || batch.legs.some((leg, index) => leg.positionId !== ids[index])) throw new SecurityPoolOpportunityExpired('Security pool batch composition changed')
		if (observation.acceptedPriceEpoch !== expectedEpoch || observation.snapshot.conservativePrice !== expectedPrice || observation.snapshot.underwriterLedger !== underwriterLedger) throw new SecurityPoolOpportunityExpired('Security pool batch ledger, price or epoch changed')
		return batch
	}
	const { legs: plans, restorative } = await refresh()
	const owner = wallet.account.address
	const request = buildSecurityPoolCapitalTakeOverBatchRequest({
		owner,
		underwriterLedger,
		legs: plans.map((plan, index) => ({
			positionId: plan.positionId,
			commitment: plan.requestedCommitment ?? plan.commitment,
			minimumTakeoverReward: securityPoolTakeoverRewardFloor(plan.minimumTakeoverReward),
			// The first leg sweeps the receiver's idle principal.
			maximumOwnAttoRep: index === 0 ? plan.maximumOwnAttoRep : 0n,
			bounds: {
				maximumOwnerPrincipal: plan.maximumOwnerPrincipal,
				maximumOwnerCommitment: plan.maximumOwnerCommitment,
				expectedTargetHealthFactorBps: settings.securityPoolPolicy.targetHealthFactorBps,
				expectedAcceptedPriceEpoch: expectedEpoch,
				expectedSourceQueued: plan.expectedSourceQueued,
				liquidationEpoch: plan.liquidationEpoch,
			},
		})),
	})
	const preSubmit = async () => {
		const { legs: latest } = await refresh(restorative)
		for (const [index, original] of plans.entries()) {
			const current = latest[index]
			if (current === undefined) throw new SecurityPoolOpportunityExpired('Missing batch leg')
			assertSecurityPoolPlanStillAllowed(original, current, 'takeover')
		}
	}
	await execution.submit(
		wallet,
		settings,
		state,
		pool,
		{
			...request,
			securityPoolFunding: { key: `${underwriterLedger.toLowerCase()}:${owner.toLowerCase()}`, operation: 'consume', amount: 0n },
			capFeeToGasBudget: true,
			gas: 'estimate',
			gasBudgetExceeded: () => {
				throw new SecurityPoolGasBudgetExceeded(`Takeover batch of ${ids.length} exceeds the transaction gas budget`)
			},
			label: `Take over security pool positions ${ids.join(', ')}`,
			preSubmit,
			revalidateSimulationRevert: async () => {
				await preSubmit()
				// Quotes can be viable alone yet incompatible in this order. Only
				// unanimous explicit reverts reach here, before any intent exists.
				throw new SecurityPoolOpportunityExpired('Takeover batch cannot execute atomically at the signed limits')
			},
		},
		'liquidation',
	)
}
