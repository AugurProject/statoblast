import type { ReadClient, WriteClient } from '#core/operator-types'
import { positionConsumesRisk } from '#core/safety-controls'
import { processPositionLifecycle, reconcileExpiredAttemptsWithQuorum } from '#execution/position-lifecycle'
import { recordOperation, type OperatorState } from '#state/operator-state'
import type { PositionRecord } from '#state/position-store'
import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import type { BotShutdownController } from '@zoltar/bot-shared/execution/bot-process-locks'
import { operationalFailureDisposition } from '@zoltar/bot-shared/monitoring/resilience'
import { completeSuccessfulPoll } from './poll-completion.ts'
import type { OperatorContext, OperatorRuntime, ScanPass } from './operator-runtime.ts'

type PositionMaintenanceRuntime = Pick<OperatorRuntime, 'positions'> & { client: ReadClient; readClients: readonly ReadClient[]; wallet: WriteClient | undefined }
type PositionMaintenanceContext = Pick<OperatorContext, 'config' | 'persistPosition' | 'state' | 'trackTransaction'> & { readonly shutdown: Pick<BotShutdownController, 'isRequested'> | undefined }

/** How a failed position step ends: finish the poll with `result`, or record the failure and continue. */
type PositionFailureOutcome = { finish: true; result: boolean } | { finish: false }

/**
 * A shutdown stops the poll and a degraded connection propagates;
 * any other failure fails the position closed and lets the scan continue with the next position.
 */
function positionFailureOutcome(context: PositionMaintenanceContext, scan: ScanPass, error: unknown, position: PositionRecord, failure: { message: string; describe: (reason: string) => string }): PositionFailureOutcome {
	const { shutdown, state } = context
	if (shutdown?.isRequested()) return { finish: true, result: true }
	if (operationalFailureDisposition(error) === 'connectivity-degraded') throw error
	const message = failure.describe(errorMessage(error))
	scan.nextError = message
	recordOperation(state, {
		category: 'transaction',
		details: undefined,
		level: 'error',
		message: failure.message,
		reason: message,
		reportId: position.reportId,
	})
	return { finish: false }
}

function lifecycleOperationSummary(result: 'processed' | 'progressed', reportId: string, updatedPosition: PositionRecord | undefined) {
	if (updatedPosition?.status === 'expired-not-included') return { message: 'Entry expired without inclusion', reason: `Report ${reportId} entry was absent from its canonical target block; its signed attempt remains monitored for late inclusion` }
	if (updatedPosition?.status === 'replaced') return { message: 'Replacement credit claimed', reason: `Report ${reportId} credit is final; the one-sided inventory remains risk-consuming until reconciled` }
	if (result === 'processed') return { message: 'Position lifecycle completed', reason: `Report ${reportId} was settled and withdrawn` }
	return { message: 'Position lifecycle advanced', reason: `Report ${reportId} completed one durable public lifecycle transaction` }
}

function recordLifecycleProgress(state: OperatorState, result: 'processed' | 'progressed', position: PositionRecord) {
	const updatedPosition = state.positions.find(candidate => candidate.reportId === position.reportId && (candidate.positionId ?? candidate.entryTransactionHash) === (position.positionId ?? position.entryTransactionHash))
	const summary = lifecycleOperationSummary(result, position.reportId, updatedPosition)
	recordOperation(state, {
		category: 'transaction',
		details: `withdrawn=${updatedPosition?.withdrawnWeth ?? 'unknown'} ${updatedPosition?.collateral?.symbol ?? 'WETH'}; ${updatedPosition?.withdrawnToken ?? 'unknown'} ${updatedPosition?.tokenSymbol ?? 'token'}`,
		level: 'info',
		message: summary.message,
		reason: summary.reason,
		reportId: position.reportId,
	})
}

/**
 * Reconciles expired transaction attempts and advances every risk-consuming position before new reports are
 * considered. Returns the poll result when this phase ends the poll, or `undefined` when the scan continues.
 */
export async function maintainPositions(runtime: PositionMaintenanceRuntime, context: PositionMaintenanceContext, scan: ScanPass, blockNumber: bigint): Promise<boolean | undefined> {
	const { config, shutdown, state } = context
	const wallet = runtime.wallet
	if (!config.execute || wallet === undefined) return undefined
	let lifecycleProcessed = false
	for (const position of runtime.positions.filter(candidate => candidate.status !== 'recovery-required' && candidate.manualReconciliation === undefined && (candidate.expiredTransactionAttempts?.length ?? 0) !== 0)) {
		try {
			const reconciled = await reconcileExpiredAttemptsWithQuorum(runtime.readClients, config, position, blockNumber)
			if (reconciled !== position) {
				await context.persistPosition(reconciled)
				recordOperation(state, {
					category: 'transaction',
					details: `entryGas=${reconciled.actualEntryGasCostEth} ETH lifecycleGas=${reconciled.lifecycleGasCostEth} ETH`,
					level: 'info',
					message: 'Late atomic revert gas reconciled',
					reason: (reconciled.expiredTransactionAttempts?.length ?? 0) === 0 ? `Report ${position.reportId} expired transaction monitoring completed` : `Report ${position.reportId} expired transaction monitoring remains active`,
					reportId: position.reportId,
				})
			}
		} catch (error) {
			const outcome = positionFailureOutcome(context, scan, error, position, { message: 'Expired transaction monitoring failed closed', describe: reason => `Position ${position.reportId} expired transaction requires attention: ${reason}` })
			if (outcome.finish) return outcome.result
		}
	}
	const active = runtime.positions.filter(candidate => candidate.status !== 'replaced' && positionConsumesRisk(candidate.status))
	// Retain the last confirmed warning if a reader fails before the next status is known.
	const overdue = new Set(active.map(position => position.reportId).filter(id => state.overdueSettlementReports?.includes(id)))
	state.overdueSettlementReports = [...overdue]
	for (const position of active) {
		try {
			if (shutdown?.isRequested()) break
			const result = await processPositionLifecycle(
				runtime.client,
				runtime.readClients,
				wallet,
				config,
				position,
				blockNumber,
				context.persistPosition,
				context.trackTransaction,
				// Pause stops new entries only: a funded position keeps settling and withdrawing until shutdown.
				() => shutdown?.isRequested() === true,
				awaitingSettlement => {
					if (awaitingSettlement) overdue.add(position.reportId)
					else overdue.delete(position.reportId)
					state.overdueSettlementReports = [...overdue]
				},
			)
			if (result === 'processed' || result === 'progressed') {
				lifecycleProcessed = true
				recordLifecycleProgress(state, result, position)
			}
		} catch (error) {
			const outcome = positionFailureOutcome(context, scan, error, position, { message: 'Position lifecycle failed closed', describe: reason => `Position ${position.reportId} lifecycle requires attention: ${reason}` })
			if (outcome.finish) return outcome.result
		}
	}
	if (!lifecycleProcessed) return undefined
	state.lastPollAt = new Date().toISOString()
	return completeSuccessfulPoll(state, scan.nextError, config.once)
}
