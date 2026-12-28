import type { OperatorSettings } from '#config/settings'
import { securityPoolTakeoverPlan, type SecurityPoolTakeover } from '#core/security-pool-strategy'
import type { SecurityPoolObservation, SecurityPoolScope } from '#monitoring/security-pool-monitor'
import type { RuntimeState } from '#state/operator-state'
import { erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import { securityPoolTarget, sameSecurityPoolTarget, type SecurityPoolTarget } from '#monitoring/security-pool-auction'
import { encodeFunctionData, type Account, type Chain, type Transport, type WalletClient, type createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { readSecurityPoolExecutionSnapshot } from './security-pool-execution-snapshot.ts'
import { buildSecurityPoolCapitalDepositRequest, buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest, buildSecurityPoolCapitalTakeOverWithBoundsRequest, securityPoolTakeoverRewardFloor } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { submitCall } from './submit-call.ts'

export class SecurityPoolOpportunityExpired extends Error {
	override name = 'SecurityPoolOpportunityExpired'
}

export class SecurityPoolGasBudgetExceeded extends SecurityPoolOpportunityExpired {}

type Wallet = WalletClient<Transport, Chain, Account>
type RpcPool = ReturnType<typeof createRpcEndpointPool>

/** Authenticate exposure and the exact target again at an agreed RPC height before execution. */
export async function refreshSecurityPoolExecution(
	wallet: Wallet,
	settings: OperatorSettings,
	scopes: readonly SecurityPoolScope[],
	pool: RpcPool,
	target: SecurityPoolObservation,
	positionId: SecurityPoolTarget | undefined,
	readers?: Parameters<typeof readSecurityPoolExecutionSnapshot>[6],
): Promise<{ observation: SecurityPoolObservation; totalPrincipal: bigint | undefined; allowance: bigint }> {
	return refreshSecurityPoolTargets(wallet, settings, scopes, pool, target, positionId === undefined ? [] : [positionId], readers)
}

export async function refreshSecurityPoolTargets(wallet: Wallet, settings: OperatorSettings, scopes: readonly SecurityPoolScope[], pool: RpcPool, target: SecurityPoolObservation, targets: SecurityPoolTarget[], readers?: Parameters<typeof readSecurityPoolExecutionSnapshot>[6]) {
	const result = await readSecurityPoolExecutionSnapshot(
		wallet,
		settings,
		pool,
		scopes.map(scope => ({ scope, targets: scope.address === target.selection.address && scope.universeId === target.selection.universeId ? targets : [] })),
		target.selection,
		async ({ client, observation, blockNumber }) => client.readContract({ address: observation.snapshot.repToken, abi: erc20Abi, functionName: 'allowance', args: [wallet.account.address, observation.snapshot.underwriterLedger], blockNumber }),
		readers,
	)
	return { observation: result.observation, totalPrincipal: result.totalPrincipal, allowance: result.details }
}

/** The approval or deposit a takeover plan still needs, or undefined once the ledger holds enough principal. */
export function takeoverFundingStep({ snapshot }: SecurityPoolObservation, plan: SecurityPoolTakeover, allowance: bigint) {
	if (plan.ownFunding === 0n) return undefined
	if (allowance < plan.ownFunding) {
		return { action: 'approval' as const, label: 'Approve bounded REP funding for the security pool', request: { to: snapshot.repToken, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [snapshot.underwriterLedger, plan.approvalRep] }), value: 0n } }
	}
	return { action: 'principal' as const, label: 'Fund security pool owner principal; rescreen next cycle', request: buildSecurityPoolCapitalDepositRequest({ owner: snapshot.owner, underwriterLedger: snapshot.underwriterLedger, amountAttoRep: plan.ownFunding }) }
}

/** One durable action per cycle. Each prerequisite settles before a fresh, independent cycle can take over. */
export async function executeSecurityPoolTakeover(
	wallet: Wallet,
	settings: OperatorSettings,
	state: RuntimeState,
	pool: RpcPool,
	target: SecurityPoolObservation,
	positionId: SecurityPoolTarget,
	priceAllowed: (observation: SecurityPoolObservation) => Promise<boolean>,
	execution = { refresh: refreshSecurityPoolExecution, submit: submitCall },
) {
	if (!settings.securityPoolPolicy.allowFundedTakeovers || !settings.runtime.execute) throw new Error('Funded security pool automation is disabled')
	if (state.pendingTransactions.length !== 0) throw new Error('Pending recovery blocks security pool exposure changes')
	const refresh = async (request?: bigint | { restore: bigint }) => {
		const current = await execution.refresh(wallet, settings, state.securityPoolScopes, pool, target, positionId)
		const position = current.observation.positions.find(position => sameSecurityPoolTarget(securityPoolTarget(position), positionId))
		if (position === undefined) throw new SecurityPoolOpportunityExpired('Security pool target position is missing')
		const marketAllowed = await priceAllowed(current.observation)
		const result = securityPoolTakeoverPlan(current.observation, position, settings, current.totalPrincipal, marketAllowed, request, current.allowance)
		if (result.plan === undefined) throw new SecurityPoolOpportunityExpired(result.reason)
		return { ...current, plan: result.plan, repair: result.repair }
	}
	const current = await refresh()
	const { observation, plan } = current
	const expectedAcceptedPriceEpoch = observation.acceptedPriceEpoch
	const base = { owner: wallet.account.address, underwriterLedger: observation.snapshot.underwriterLedger }
	const kind = plan.ownFunding > 0n ? 'deposit' : 'liquidation'
	const funding = takeoverFundingStep(observation, plan, current.allowance)
	let request: { to: typeof base.underwriterLedger; data: `0x${string}`; value: bigint }
	let label: string
	let action: 'approval' | 'principal' | 'takeover'
	if (funding !== undefined) {
		;({ action, request, label } = funding)
	} else {
		action = 'takeover'
		const bounds = {
			maximumOwnerPrincipal: plan.maximumOwnerPrincipal,
			maximumOwnerCommitment: plan.maximumOwnerCommitment,
			expectedTargetHealthFactorBps: settings.securityPoolPolicy.targetHealthFactorBps,
			expectedAcceptedPriceEpoch,
			expectedSourceQueued: plan.expectedSourceQueued,
			liquidationEpoch: plan.liquidationEpoch,
		}
		const terms = { ...base, commitment: plan.requestedCommitment ?? plan.commitment, minimumTakeoverReward: securityPoolTakeoverRewardFloor(plan.minimumTakeoverReward), maximumOwnAttoRep: plan.maximumOwnAttoRep, bounds }
		request = typeof positionId === 'bigint' ? buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...terms, positionId: plan.positionId }) : buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest({ ...terms, bidId: positionId.bidId })
		label = typeof positionId === 'bigint' ? `Take over security pool position ${positionId}` : `Take over auction bid ${positionId.bidId} bidder ${positionId.bidder} position`
	}
	const preSubmit = async () => {
		const latest = await refresh(action === 'takeover' && plan.requestedCommitment === undefined ? (current.repair ?? plan.commitment) : undefined)
		assertSecurityPoolPlanStillAllowed(plan, latest.plan, action)
		if (latest.observation.acceptedPriceEpoch !== expectedAcceptedPriceEpoch) throw new SecurityPoolOpportunityExpired('Security pool accepted price epoch changed before signing')
	}
	await execution.submit(
		wallet,
		settings,
		state,
		pool,
		{
			...request,
			securityPoolFunding: action === 'approval' ? undefined : { key: `${base.underwriterLedger.toLowerCase()}:${base.owner.toLowerCase()}`, operation: action === 'principal' ? 'fund' : 'consume', target: positionId, amount: action === 'principal' ? plan.ownFunding : 0n },
			capFeeToGasBudget: action === 'takeover',
			gas: 'estimate',
			gasBudgetExceeded: () => {
				throw new SecurityPoolOpportunityExpired('Estimated security pool gas exceeds strategy.maximumGasCostEth')
			},
			label,
			preSubmit,
			revalidateSimulationRevert: preSubmit,
		},
		kind,
	)
}

/** Revalidate funding, exposure and queue consent after each prerequisite. */
export function assertSecurityPoolPlanStillAllowed(original: SecurityPoolTakeover, current: SecurityPoolTakeover, action: 'approval' | 'principal' | 'takeover') {
	if (original.liquidationEpoch !== current.liquidationEpoch) throw new SecurityPoolOpportunityExpired('Security pool liquidation start changed before submission')
	if (original.expectedTotalCommitment !== current.expectedTotalCommitment || original.expectedDemand !== current.expectedDemand) throw new SecurityPoolOpportunityExpired('Security pool spare commitment changed before submission')
	const commitmentCovered = original.requestedCommitment !== undefined && current.commitment >= original.commitment && current.commitment <= original.requestedCommitment
	if ((!commitmentCovered && original.commitment !== current.commitment) || original.expectedSourceQueued !== current.expectedSourceQueued || original.maximumOwnerPrincipal > current.maximumOwnerPrincipal || original.maximumOwnerCommitment > current.maximumOwnerCommitment)
		throw new SecurityPoolOpportunityExpired('Security pool exposure or reduction queue changed before submission')
	if ((action === 'approval' || action === 'principal') && original.ownFunding !== current.ownFunding) throw new SecurityPoolOpportunityExpired('Security pool funding requirement changed before submission')
	if (action === 'takeover' && (current.ownFunding !== 0n || current.minimumTakeoverReward < securityPoolTakeoverRewardFloor(original.minimumTakeoverReward) || current.maximumOwnAttoRep > original.maximumOwnAttoRep)) throw new SecurityPoolOpportunityExpired('Security pool takeover terms changed before submission')
}
