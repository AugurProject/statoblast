import { executePendingSecurityPoolReport } from '#execution/security-pool-report'
import { executeSecurityPoolReport, previewSecurityPoolReport } from '#execution/security-pool-report-opening'
import { executeReturnedReportFunding } from '#execution/security-pool-returned-funding'
import { totalManagedPrincipalAttoRep } from '#core/security-pool-exposure'
import { executeUnusedSecurityPoolFunding, unusedSecurityPoolFunding } from '#execution/security-pool-unused-funding'
import { executeSecurityPoolInstruction } from '#execution/security-pool-instructions'
import { securityPoolTakeoverBatch, securityPoolTakeoverBatches } from '#core/security-pool-batch'
import { executeSecurityPoolBatch } from '#execution/security-pool-batch'
import { securityPoolTakeoverPlan } from '#core/security-pool-strategy'
import { SecurityPoolGasBudgetExceeded, SecurityPoolOpportunityExpired, executeSecurityPoolTakeover } from '#execution/security-pool-executor'
import type { SecurityPoolInstruction } from '#config/security-pool-instructions'
import { executeSecurityPoolEarnings } from '#execution/security-pool-earnings'
import { securityPoolEarningsCoverGas } from '#core/security-pool-earnings'
import { securityPoolTarget } from '#monitoring/security-pool-auction'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import type { RuntimeState } from '#state/operator-state'
import { recordActivity } from '#state/operator-state'
import { canonicalMarketPriceAllowsExecution, marketPriceAllowsExecution } from '#core/candidate-selection'
import { shouldStopAfterSuccessfulCycle } from '#core/cycle-control'
import { recoverPendingTransactions } from '#execution/recovery'
import { canonicalBlockHash } from '#monitoring/operator-chain'
import { saveDurableState } from '#state/operator-state'
import { requireCurrentDexEvidence } from './dex-pairs.ts'
import type { LiquidatorDeps, LiquidatorRuntime } from './liquidator-runtime.ts'

/** Recovers pending transactions, then performs at most one funded security pool action. */
export async function runLiveExecutionStep(runtime: LiquidatorRuntime, deps: LiquidatorDeps) {
	const { shutdown, state } = deps
	if (runtime.wallet === undefined) throw new Error('Live execution requires an active signer')
	const activeWallet = runtime.wallet
	if ((await recoverPendingTransactions(runtime.settings, activeWallet, state, runtime.readPool, shutdown.isRequested)) || state.pendingTransactions.length !== 0) {
		await saveDurableState(runtime.settings.runtime.stateFile, state)
		return shouldStopAfterSuccessfulCycle(runtime.settings.runtime.once)
	}
	if (shutdown.isRequested()) {
		await saveDurableState(runtime.settings.runtime.stateFile, state)
		return true
	}
	const { canonicalHash, requireDexEvidence, independentPrice } = marketEvidenceReaders(runtime, state)
	const instructionExecuted = await executeQueuedSecurityPoolInstructions(state, runtime.settings.securityPoolInstructions ?? [], instruction =>
		executeSecurityPoolInstruction(activeWallet, runtime.settings, state, runtime.readPool, instruction, current => canonicalMarketPriceAllowsExecution({ repToken: current.snapshot.repToken, lastPrice: current.snapshot.acceptedPrice }, runtime.settings, state, canonicalHash, requireDexEvidence)),
	)
	if (instructionExecuted) return shouldStopAfterSuccessfulCycle(runtime.settings.runtime.once)
	if (
		await executeSecurityPoolAutomation(
			runtime,
			state,
			current => canonicalMarketPriceAllowsExecution({ repToken: current.snapshot.repToken, lastPrice: current.snapshot.acceptedPrice }, runtime.settings, state, canonicalHash, requireDexEvidence, !current.snapshot.priceValid || current.snapshot.timestamp >= current.snapshot.priceValidUntil),
			undefined,
			undefined,
			{
				collect: securityPool => executeReturnedReportFunding(activeWallet, runtime.settings, state, runtime.readPool, securityPool),
				open: securityPool => executeSecurityPoolReport(activeWallet, runtime.settings, state, runtime.readPool, securityPool, independentPrice),
			},
		)
	) {
		await saveDurableState(runtime.settings.runtime.stateFile, state)
		return shouldStopAfterSuccessfulCycle(runtime.settings.runtime.once)
	}
	return undefined
}

function marketEvidenceReaders(runtime: LiquidatorRuntime, state: RuntimeState) {
	const canonicalHash = (blockNumber: bigint) => canonicalBlockHash(runtime.settings, blockNumber, runtime.readPool)
	const requireDexEvidence: Parameters<typeof canonicalMarketPriceAllowsExecution>[4] = (configuration, estimate) => requireCurrentDexEvidence(runtime, configuration, estimate)
	/** The market consensus a report may propose. It must pass the checks that an accepted price passes without a fresh report. */
	const independentPrice = async ({ snapshot: { repToken } }: SecurityPoolObservation) => {
		const price = state.marketConsensusByAsset.get(repToken.toLowerCase())?.priceRepPerEth
		if (price === undefined) return undefined
		return (await canonicalMarketPriceAllowsExecution({ repToken, lastPrice: price }, runtime.settings, state, canonicalHash, requireDexEvidence, true)) ? price : undefined
	}
	return { canonicalHash, requireDexEvidence, independentPrice }
}

type ReportActions = {
	collect: (securityPool: SecurityPoolObservation) => Promise<boolean>
	open: (securityPool: SecurityPoolObservation) => Promise<'none' | 'waiting' | 'submitted'>
}

/**
 * @internal Runs queued instructions in order and stops at the first submission. An instruction whose
 * opportunity has expired stays queued without blocking later instructions or automation.
 */
export async function executeQueuedSecurityPoolInstructions(state: RuntimeState, instructions: readonly SecurityPoolInstruction[], execute: (instruction: SecurityPoolInstruction) => Promise<boolean>) {
	for (const instruction of instructions) {
		try {
			if (await execute(instruction)) return true
		} catch (error) {
			if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
			recordActivity(state, { kind: 'liquidation', status: 'info', message: `Security pool instruction ${instruction.id} deferred; retry next cycle`, details: error.message })
		}
	}
	return false
}

/** @internal Waiting candidates reserve only their own security pool; a submission ends the cycle. */
export async function executeSecurityPoolAutomation(
	runtime: Pick<LiquidatorRuntime, 'wallet' | 'settings' | 'readPool'>,
	state: RuntimeState,
	priceAllowsExecution: (observation: SecurityPoolObservation) => Promise<boolean>,
	execution = { pendingReport: executePendingSecurityPoolReport, earnings: executeSecurityPoolEarnings, takeover: executeSecurityPoolTakeover, unusedFunding: executeUnusedSecurityPoolFunding },
	executeBatch = executeSecurityPoolBatch,
	reports?: ReportActions,
) {
	const activeWallet = runtime.wallet
	if (activeWallet === undefined) throw new Error('Live execution requires an active signer')
	const waiting = new Set<SecurityPoolObservation>()
	if (runtime.settings.securityPoolPolicy.allowFundedTakeovers) {
		const totalPrincipal = totalManagedPrincipalAttoRep(state.securityPools)
		for (const securityPool of state.securityPools) {
			const pending = await execution.pendingReport(activeWallet, runtime.settings, state, runtime.readPool, securityPool).catch(error => {
				if (!(error instanceof SecurityPoolGasBudgetExceeded) || state.pendingTransactions.length !== 0) throw error
				recordActivity(state, { kind: 'liquidation', status: 'info', message: error.message })
				return 'waiting' as const
			})
			if (pending === 'submitted') return true
			if (pending === 'waiting') {
				waiting.add(securityPool)
				continue
			}
			try {
				if ((await reports?.collect(securityPool)) === true) return true
			} catch (error) {
				if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
				recordActivity(state, { kind: 'withdrawal', status: 'info', message: error.message })
			}
			const price = { repToken: securityPool.snapshot.repToken, lastPrice: securityPool.snapshot.acceptedPrice }
			const priceAllowed = priceAllowsExecution
			if (securityPoolEarningsCoverGas(securityPool, runtime.settings)) {
				try {
					await execution.earnings(activeWallet, runtime.settings, state, runtime.readPool, securityPool)
					return true
				} catch (error) {
					if (!(error instanceof SecurityPoolGasBudgetExceeded) || state.pendingTransactions.length !== 0) throw error
					recordActivity(state, { kind: 'fees', status: 'info', message: error.message })
				}
			}
			const marketAllowed = marketPriceAllowsExecution(price, runtime.settings, state, !securityPool.snapshot.priceValid || securityPool.snapshot.timestamp >= securityPool.snapshot.priceValidUntil)
			for (const batch of securityPoolTakeoverBatches(securityPool, runtime.settings, totalPrincipal, marketAllowed)) {
				try {
					await executeBatch(
						activeWallet,
						runtime.settings,
						state,
						runtime.readPool,
						securityPool,
						batch.legs.map(leg => leg.positionId),
						priceAllowed,
					)
					return true
				} catch (error) {
					if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
					recordActivity(state, { kind: 'liquidation', status: 'info', message: error.message })
					if (!(error instanceof SecurityPoolGasBudgetExceeded)) break
				}
			}
			for (const position of securityPool.positions) {
				const { plan } = securityPoolTakeoverPlan(securityPool, position, runtime.settings, totalPrincipal, marketAllowed)
				if (plan === undefined) continue
				try {
					await execution.takeover(activeWallet, runtime.settings, state, runtime.readPool, securityPool, securityPoolTarget(position), priceAllowed)
					return true
				} catch (error) {
					if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
					recordActivity(state, { kind: 'liquidation', status: 'info', message: error.message })
				}
			}
			// A takeover at the accepted price always comes first. A report pays its bounty only when none is available.
			const opened = await reports?.open(securityPool)
			if (opened === 'submitted') return true
			// Funding deposited for a report stays in place for a limited time.
			if (opened === 'waiting') waiting.add(securityPool)
		}
	}
	for (const securityPool of state.securityPools) {
		if (waiting.has(securityPool) || unusedSecurityPoolFunding(state, securityPool).amount === 0n) continue
		try {
			if (await execution.unusedFunding(activeWallet, runtime.settings, state, runtime.readPool, securityPool, priceAllowsExecution)) return true
		} catch (error) {
			if (!(error instanceof SecurityPoolOpportunityExpired) || state.pendingTransactions.length !== 0) throw error
			recordActivity(state, { kind: 'withdrawal', status: 'info', message: 'Unused takeover funding kept for now', details: error.message })
		}
	}
	return false
}

/** Records the best dry-run candidate once per distinct pool, target, debt, and price. */
export async function runDryRunStep(runtime: LiquidatorRuntime, deps: LiquidatorDeps) {
	const { state } = deps
	const totalPrincipal = totalManagedPrincipalAttoRep(state.securityPools)
	for (const securityPool of state.securityPools) {
		const marketAllowed = marketPriceAllowsExecution({ repToken: securityPool.snapshot.repToken, lastPrice: securityPool.snapshot.acceptedPrice }, runtime.settings, state, !securityPool.snapshot.priceValid || securityPool.snapshot.timestamp >= securityPool.snapshot.priceValidUntil)
		const batch = securityPoolTakeoverBatch(securityPool, runtime.settings, totalPrincipal, marketAllowed)
		if (batch !== undefined) {
			const ids = batch.legs.map(leg => leg.positionId).join(', ')
			const key = `batch:${securityPool.snapshot.underwriterLedger}:${ids}:${securityPool.acceptedPriceEpoch}`
			if (runtime.lastDryRunKey !== key) recordActivity(state, { kind: 'liquidation', status: 'dry-run', message: 'Prefunded takeover batch candidate', details: `${securityPool.selection.address} universe=${securityPool.selection.universeId} positions=${ids} netAttoEth=${batch.netRewardAttoEth}` })
			runtime.lastDryRunKey = key
			return
		}
		for (const position of securityPool.positions) {
			const result = securityPoolTakeoverPlan(securityPool, position, runtime.settings, totalPrincipal, marketAllowed)
			if (result.plan === undefined) continue
			const label = position.auctionTarget === undefined ? `position=${position.id}` : `auction=${position.auctionTarget.auction} bid=${position.auctionTarget.bidId}`
			const key = `securityPool:${securityPool.snapshot.underwriterLedger}:${label}:${position.commitment}:${securityPool.acceptedPriceEpoch}`
			if (runtime.lastDryRunKey !== key)
				recordActivity(state, {
					kind: 'liquidation',
					status: 'dry-run',
					message: 'Security pool funded takeover candidate',
					details: `${securityPool.selection.address} universe=${securityPool.selection.universeId} ${label} ownREP=${result.plan.ownFunding}; ${result.reason}`,
				})
			runtime.lastDryRunKey = key
			return
		}
	}
	const { wallet } = runtime
	if (wallet === undefined) return
	const { independentPrice } = marketEvidenceReaders(runtime, state)
	for (const securityPool of state.securityPools) {
		const candidate = await previewSecurityPoolReport(wallet, runtime.settings, state, runtime.readPool, securityPool, independentPrice)
		if (candidate === undefined) continue
		const { plan, funding, price } = candidate
		const key = `report:${securityPool.snapshot.underwriterLedger}:${plan.position.id}:${price}`
		if (runtime.lastDryRunKey !== key)
			recordActivity(state, {
				kind: 'liquidation',
				status: 'dry-run',
				message: 'Price report with takeover candidate',
				details: `${securityPool.selection.address} universe=${securityPool.selection.universeId} position=${plan.position.id} price=${price} reportWETH=${funding.amountRawCollateral} reportREP=${funding.rep} bountyAttoEth=${funding.bounty} ownREP=${plan.takeover.ownFunding} netAttoEth=${plan.netRewardAttoEth}`,
			})
		runtime.lastDryRunKey = key
		return
	}
}
