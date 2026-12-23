import type { OperatorSettings } from '#config/settings'
import { REPORT_INTERVAL_SECONDS, REPORT_OPERATIONS_GAS, reportCandidates, securityPoolReportPlan } from '#core/security-pool-report-strategy'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import { loadReportConditions } from '#monitoring/security-pool-report-conditions'
import { recordActivity, type RuntimeState } from '#state/operator-state'
import { erc20Abi } from '@zoltar/bot-shared/contracts/abi'
import type { Account, Chain, Transport, WalletClient, createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import { SECURITY_POOL_REPORT_INCLUSION_SECONDS, buildSecurityPoolCapitalTakeOverWithBoundsRequest, buildSecurityPoolPriceApprovalRequest, buildSecurityPoolPriceOperationsRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { SecurityPoolGasBudgetExceeded, SecurityPoolOpportunityExpired, takeoverFundingStep } from './security-pool-executor.ts'
import { readSecurityPoolExecutionSnapshot } from './security-pool-execution-snapshot.ts'
import { submitCall } from './submit-call.ts'

type Wallet = WalletClient<Transport, Chain, Account>
type RpcPool = ReturnType<typeof createRpcEndpointPool>
type IndependentPrice = (observation: SecurityPoolObservation) => Promise<bigint | undefined>

const UNIT = 10n ** 18n
const ORACLE_PERCENTAGE_PRECISION = 10_000_000n
const REPORT_OPERATION_GAS_OVERHEAD = 100_000n
// Stop offering the transaction two slots before the report's 120-second inclusion deadline.
const REPORT_INCLUSION_BLOCKS = SECURITY_POOL_REPORT_INCLUSION_SECONDS / 12n - 2n

/** Price a report at one quorum-agreed block. `undefined` means no scanned position would start liquidating at `price`. */
async function evaluateReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, price: bigint, ids: bigint[]) {
	const { observation, totalPrincipal, details } = await readSecurityPoolExecutionSnapshot(
		wallet,
		settings,
		pool,
		state.securityPoolScopes.map(scope => ({ scope, targets: scope.address === target.selection.address && scope.universeId === target.selection.universeId ? ids : [] })),
		target.selection,
		async ({ client, blockNumber, observation }) => {
			const [allowance, collateralBalance, conditions] = await Promise.all([
				client.readContract({ address: observation.snapshot.repToken, abi: erc20Abi, functionName: 'allowance', args: [wallet.account.address, observation.snapshot.underwriterLedger], blockNumber }),
				client.readContract({ address: settings.deployment.weth, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.account.address], blockNumber }),
				loadReportConditions(client, observation, settings.deployment.multicall3, price),
			])
			return { allowance, collateralBalance, conditions }
		},
	).catch(error => {
		// Opening a report is optional. A provider that cannot simulate it must not stop ordinary takeovers.
		if (error instanceof ConnectivityDegradedError) throw new SecurityPoolOpportunityExpired(error.message)
		throw error
	})
	const { allowance, collateralBalance, conditions } = details
	const blocked = (reason: string) => ({ status: 'blocked' as const, reason })
	if (observation.pendingOperationReport !== undefined || conditions.status === 'pending') return blocked('Another price report is pending')
	if (conditions.status === 'closed') return { status: 'closed' as const, reason: 'Price reporting is closed' }
	if (conditions.status === 'recent') return blocked('This wallet already opened a report for this pool in the past day')
	const { funding, oracle } = conditions
	if (funding.amountRawCollateral > settings.securityPoolPolicy.maximumReportRawCollateral) return blocked('The report needs more WETH than the configured report limit')
	if (collateralBalance < funding.amountRawCollateral) return blocked('Wallet WETH does not cover the report')
	const approvals = [
		{ token: 'collateral' as const, missing: oracle.allowanceRawCollateral < funding.amountRawCollateral, amount: settings.securityPoolPolicy.maximumReportRawCollateral },
		{ token: 'rep' as const, missing: oracle.repAllowanceAttoRep < funding.rep, amount: ceilDiv(settings.securityPoolPolicy.maximumReportRawCollateral * price, UNIT) },
	].filter(approval => approval.missing)
	const reportFunding = { rawCollateral: funding.amountRawCollateral, attoRep: funding.rep, bountyAttoEth: funding.bounty, missingApprovals: BigInt(approvals.length) }
	const result = securityPoolReportPlan(observation, conditions.reported, reportFunding, settings, totalPrincipal, allowance)
	if (result.plan === undefined) return blocked(result.reason)
	return { status: 'ready' as const, observation, conditions, allowance, approval: approvals[0], plan: result.plan }
}

type ReadyReport = Extract<Awaited<ReturnType<typeof evaluateReport>>, { status: 'ready' }>

function reportCall({ observation, conditions, plan }: ReadyReport, settings: OperatorSettings, price: bigint) {
	const { snapshot } = observation
	const { priceSnapshot, funding, oracle, uncertainty } = conditions
	const { takeover, position } = plan
	const { data } = buildSecurityPoolCapitalTakeOverWithBoundsRequest({
		owner: snapshot.owner,
		underwriterLedger: snapshot.underwriterLedger,
		positionId: position.id,
		commitment: takeover.requestedCommitment ?? takeover.commitment,
		minimumTakeoverReward: plan.signedMinimumReward,
		maximumOwnAttoRep: takeover.maximumOwnAttoRep,
		// Zero accepts the epoch that this report creates. The batch price range bounds the price instead.
		bounds: { maximumOwnerPrincipal: takeover.maximumOwnerPrincipal, maximumOwnerCommitment: takeover.maximumOwnerCommitment, expectedTargetHealthFactorBps: settings.securityPoolPolicy.targetHealthFactorBps, expectedAcceptedPriceEpoch: 0n, expectedSourceBatch: takeover.expectedSourceBatch },
	})
	return buildSecurityPoolPriceOperationsRequest(priceSnapshot, price, funding.amountRawCollateral, {
		gasLimit: REPORT_OPERATIONS_GAS,
		// Disputes can move the final price. Outside the dispute tolerance the decision is no longer the one evaluated here.
		minimumPrice: (price * (ORACLE_PERCENTAGE_PRECISION - uncertainty)) / ORACLE_PERCENTAGE_PRECISION,
		maximumPrice: ceilDiv(price * (ORACLE_PERCENTAGE_PRECISION + uncertainty), ORACLE_PERCENTAGE_PRECISION),
		deadline: snapshot.timestamp + SECURITY_POOL_REPORT_INCLUSION_SECONDS + oracle.settlementSeconds + oracle.validitySeconds,
		operations: [{ gasLimit: REPORT_OPERATIONS_GAS - REPORT_OPERATION_GAS_OVERHEAD, data }],
	})
}

/** Repeated scans meet the same obstacle, so record each reason once while it remains in the activity log. */
function recordReportSkip(state: RuntimeState, { selection }: SecurityPoolObservation, reason: string) {
	const details = `${selection.address} universe=${selection.universeId}: ${reason}`
	const message = 'Price report not opened'
	if (state.activities.some(activity => activity.message === message && activity.details === details)) return
	recordActivity(state, { kind: 'liquidation', status: 'info', message, details })
}

async function screenReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, independentPrice: IndependentPrice, evaluate: typeof evaluateReport) {
	const policy = settings.securityPoolPolicy
	if (policy.maximumReportRawCollateral === 0n || !target.selected || !target.approvedUniverse) return undefined
	const price = await independentPrice(target)
	if (price === undefined) return undefined
	const ids = reportCandidates(target, price).map(position => position.id)
	if (ids.length === 0) return undefined
	const report = await evaluate(wallet, settings, state, pool, target, price, ids).catch((error: unknown) => {
		if (!(error instanceof SecurityPoolOpportunityExpired)) throw error
		return { status: 'blocked' as const, reason: error.message }
	})
	if (report.status !== 'ready') recordReportSkip(state, target, report.reason)
	return { price, report }
}

/** Describe the report a live operator would open next, without sending anything. */
export async function previewSecurityPoolReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, independentPrice: IndependentPrice, evaluate = evaluateReport) {
	const screened = await screenReport(wallet, settings, state, pool, target, independentPrice, evaluate)
	return screened?.report.status === 'ready' ? { price: screened.price, plan: screened.report.plan, funding: screened.report.conditions.funding } : undefined
}

/** True while a deposit made for a report should wait: no report has opened since, and the waiting period has not ended. */
function awaitsReport(state: RuntimeState, { snapshot, reportAccount }: SecurityPoolObservation) {
	const fundedAt = state.securityPoolFunding?.[`${snapshot.underwriterLedger.toLowerCase()}:${snapshot.owner.toLowerCase()}`]?.reportFundedAt
	return fundedAt !== undefined && snapshot.timestamp < fundedAt + REPORT_INTERVAL_SECONDS && (reportAccount?.lastReportedAt ?? 0n) < fundedAt
}

/**
 * Open a price report at the independent market price with a takeover attached, when that price would start a
 * liquidation and the starting reward pays for it. Runs one durable step per cycle: token approvals and ledger
 * funding first, then the report. The pending-report pass settles it.
 */
export async function executeSecurityPoolReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, independentPrice: IndependentPrice, execution = { evaluate: evaluateReport, submit: submitCall }): Promise<'none' | 'waiting' | 'submitted'> {
	if (!settings.securityPoolPolicy.allowFundedTakeovers || !settings.runtime.execute) throw new Error('Funded security pool automation is disabled')
	if (state.pendingTransactions.length !== 0) throw new Error('Pending recovery blocks security pool exposure changes')
	if (settings.securityPoolPolicy.maximumReportRawCollateral === 0n || !target.selected || !target.approvedUniverse) return 'none'
	const outcome = await openReport(wallet, settings, state, pool, target, independentPrice, execution).catch(error => {
		if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
		recordActivity(state, { kind: 'liquidation', status: 'info', message: error.message })
		return 'unavailable' as const
	})
	if (outcome !== 'unavailable') return outcome
	return awaitsReport(state, target) ? 'waiting' : 'none'
}

async function openReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, independentPrice: IndependentPrice, execution: { evaluate: typeof evaluateReport; submit: typeof submitCall }) {
	const screened = await screenReport(wallet, settings, state, pool, target, independentPrice, execution.evaluate)
	if (screened === undefined) return 'unavailable'
	const { price, report } = screened
	if (report.status === 'closed') return 'none'
	if (report.status !== 'ready') return 'unavailable'
	const { observation, plan, approval, conditions } = report
	const { takeover, position } = plan
	const funding = approval === undefined ? takeoverFundingStep(observation, takeover, report.allowance) : undefined
	const refresh = async () => {
		if ((await independentPrice(target)) !== price) throw new SecurityPoolOpportunityExpired('Independent REP price changed before the report was signed')
		const latest = await execution.evaluate(wallet, settings, state, pool, target, price, [position.id])
		if (latest.status !== 'ready') throw new SecurityPoolOpportunityExpired(latest.reason)
		if (latest.conditions.funding.minimumRawCollateral > conditions.funding.amountRawCollateral) throw new SecurityPoolOpportunityExpired('The minimum report size rose before signing')
		const next = latest.plan.takeover
		if (next.ownFunding > takeover.ownFunding || next.expectedSourceBatch !== takeover.expectedSourceBatch) throw new SecurityPoolOpportunityExpired('Reported takeover funding or batch changed before signing')
		if (next.minimumTakeoverReward < plan.signedMinimumReward || next.maximumOwnerPrincipal < takeover.maximumOwnerPrincipal || next.maximumOwnerCommitment < takeover.maximumOwnerCommitment) throw new SecurityPoolOpportunityExpired('Reported takeover terms changed before signing')
	}
	const shared = {
		gas: 'estimate' as const,
		preSubmit: refresh,
		revalidateSimulationRevert: refresh,
		gasBudgetExceeded: () => {
			throw new SecurityPoolGasBudgetExceeded('Price report step no longer fits its gas budget or inclusion window; retry later')
		},
	}
	const { snapshot } = observation
	if (approval !== undefined) {
		const request = buildSecurityPoolPriceApprovalRequest(conditions.priceSnapshot, approval.token, approval.amount)
		await execution.submit(wallet, settings, state, pool, { ...shared, to: request.to, value: request.value, data: request.data, label: `Approve bounded ${approval.token === 'rep' ? 'REP' : 'WETH'} for price reports` }, 'deposit')
		return 'submitted' as const
	}
	if (funding !== undefined) {
		const key = `${snapshot.underwriterLedger.toLowerCase()}:${snapshot.owner.toLowerCase()}`
		const securityPoolFunding = funding.action === 'principal' ? { key, operation: 'fund' as const, target: position.id, amount: takeover.ownFunding, reportFundedAt: snapshot.timestamp } : undefined
		await execution.submit(wallet, settings, state, pool, { ...shared, ...funding.request, label: funding.label, securityPoolFunding }, 'deposit')
		return 'submitted' as const
	}
	const request = reportCall(report, settings, price)
	await execution.submit(
		wallet,
		settings,
		state,
		pool,
		{
			...shared,
			to: request.to,
			value: request.value,
			data: request.data,
			label: `Open price report with takeover of security pool position ${position.id}`,
			// The bounty covers any base fee up to this cap, so a signed report cannot be included underpaid.
			maxFeePerGasCap: conditions.maximumBaseFeePerGas,
			lastValidBlockNumber: snapshot.blockNumber + REPORT_INCLUSION_BLOCKS,
		},
		'liquidation',
	)
	return 'submitted' as const
}
