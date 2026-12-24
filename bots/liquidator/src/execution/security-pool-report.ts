import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import type { OperatorSettings } from '#config/settings'
import { recordActivity, type RuntimeState } from '#state/operator-state'
import { reportSettlementGas } from '#core/security-pool-report-strategy'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import { sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { encodeFunctionData, type Account, type Chain, type Transport, type WalletClient, type createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { SecurityPoolGasBudgetExceeded, SecurityPoolOpportunityExpired } from './security-pool-executor.ts'
import { readSecurityPoolExecutionSnapshot } from './security-pool-execution-snapshot.ts'
import { EarlySimulationFailed, submitCall } from './submit-call.ts'

// Ethereum blocks are at least one slot apart, so a settlement sent this early can only land once it is valid.
const SLOT_SECONDS = 12n

type Wallet = WalletClient<Transport, Chain, Account>
type RpcPool = ReturnType<typeof createRpcEndpointPool>

/** Discover and settle a pending operations report sponsored by the operator wallet, such as one created by hand. */
export async function executePendingSecurityPoolReport(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, submit = submitCall, readers?: Parameters<typeof readSecurityPoolExecutionSnapshot>[6]): Promise<'none' | 'waiting' | 'submitted'> {
	if (target.pendingOperationReport === undefined) return 'none'
	const refresh = () =>
		readSecurityPoolExecutionSnapshot(
			wallet,
			settings,
			pool,
			state.securityPoolScopes.map(scope => ({ scope, targets: [] })),
			target.selection,
			async ({ client, blockNumber, observation }) => {
				const block = await client.getBlock({ blockNumber })
				if (block.baseFeePerGas === undefined) throw new Error('Sponsored report block has no base fee')
				const pending = observation.pendingOperationReport
				let terminalRecovery = false
				if (pending !== undefined && pending.game[4] !== 0n && block.baseFeePerGas > pending.maxSettlementBaseFee) {
					try {
						// Geth can zero BASEFEE in eth_call unless a nonzero gas price is supplied.
						await client.simulateContract({ account: wallet.account.address, abi: sharedPoolPriceFeedAbi, address: observation.snapshot.priceFeed, functionName: 'recoverReport', args: [pending.id], blockNumber, gasPrice: block.baseFeePerGas })
						terminalRecovery = true
					} catch (error) {
						if (!errorMessage(error).includes('Base fee too high')) throw error
					}
				}
				return { baseFee: block.baseFeePerGas, terminalRecovery }
			},
			readers,
		)
	const initial = await refresh()
	const current = initial.observation
	const pending = current.pendingOperationReport
	if (pending === undefined) return 'none'
	const [amount1, amount2, reporter, reportedAt, settledAt, token1, oppoTime, settlementTime, halt, recipient, bounty, token2, count, delay, fee, multiplier, callback, callbackGas, protocolFee, flags] = pending.game
	// Recovery can execute canonical operations when a candidate is rejected. Keep its
	// settlement ceiling even when the candidate's own price window has closed.
	if (initial.details.baseFee > pending.maxSettlementBaseFee && !initial.details.terminalRecovery) return 'waiting'
	if (!current.selected || !current.approvedUniverse || !settings.runtime.execute || !settings.securityPoolPolicy.allowFundedTakeovers) return 'waiting'
	const eligibleAt = reportedAt + settlementTime
	if (settledAt === 0n && current.snapshot.timestamp + SLOT_SECONDS < eligibleAt) return 'waiting'
	const request =
		settledAt !== 0n
			? { to: current.snapshot.priceFeed, value: 0n, data: encodeFunctionData({ abi: sharedPoolPriceFeedAbi, functionName: 'recoverReport', args: [pending.id] }) }
			: {
					// The feed holds the bounty and pays it only for settlements it relays.
					to: current.snapshot.priceFeed,
					value: 0n,
					data: encodeFunctionData({
						abi: sharedPoolPriceFeedAbi,
						functionName: 'settle',
						args: [pending.id, [amount1, amount2, reporter, reportedAt, settledAt, token1, oppoTime, settlementTime, halt, recipient, bounty, token2, count, delay, fee, multiplier, callback, callbackGas, protocolFee, flags], [pending.id, ...pending.helper]],
					}),
				}
	const gas = settledAt !== 0n ? 'estimate' : reportSettlementGas(callbackGas)
	const label = settledAt === 0n ? 'Settle sponsored takeover report' : 'Recover settled sponsored report'
	const revalidate = async () => {
		const refreshed = await refresh()
		const next = refreshed.observation.pendingOperationReport
		if (next !== undefined && refreshed.details.baseFee > next.maxSettlementBaseFee && !refreshed.details.terminalRecovery) throw new SecurityPoolOpportunityExpired('Report settlement base fee exceeds its ceiling')
		if (next === undefined || next.id !== pending.id || next.game.some((value, index) => value !== pending.game[index])) throw new SecurityPoolOpportunityExpired('Sponsored report changed before settlement')
	}
	if (current.walletAttoEth < settings.strategy.maximumGasCostAttoEth + settings.securityPoolPolicy.walletReserveAttoEth) throw new SecurityPoolOpportunityExpired('Report settlement would consume ETH reserve')
	const submission = submit(
		wallet,
		settings,
		state,
		pool,
		{
			...request,
			gas,
			// A lower fee cap keeps the settlement inside the operator's budget when the base fee has risen.
			capFeeToGasBudget: true,
			simulationTimestamp: settledAt === 0n && current.snapshot.timestamp < eligibleAt ? eligibleAt : undefined,
			maxFeePerGasCap: initial.details.terminalRecovery ? undefined : pending.maxSettlementBaseFee,
			reportOperations: { feed: current.snapshot.priceFeed, reportId: pending.id },
			label,
			preSubmit: revalidate,
			revalidateSimulationRevert: revalidate,
			gasBudgetExceeded: () => {
				throw new SecurityPoolGasBudgetExceeded('Sponsored report settlement exceeds gas budget; retry later')
			},
		},
		'liquidation',
	)
	try {
		await submission
	} catch (error) {
		// Sending early is only a head start. If the endpoint cannot simulate the next block's time, try again once the
		// report is eligible. Failures after signing keep their ordinary handling.
		if (!(error instanceof EarlySimulationFailed)) throw error
		if (error.cause instanceof SecurityPoolOpportunityExpired) throw error.cause
		recordActivity(state, { kind: 'liquidation', status: 'info', message: 'Early report settlement unavailable; retry when the report is eligible', details: errorMessage(error.cause) })
		return 'waiting'
	}
	return 'submitted'
}
