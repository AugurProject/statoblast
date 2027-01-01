import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import type { RuntimeState } from '#state/operator-state'
import { openOracleAbi } from '@zoltar/bot-shared/contracts/abi'
import { encodeFunctionData, zeroAddress, type Account, type Chain, type Transport, type WalletClient, type createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { SecurityPoolGasBudgetExceeded, SecurityPoolOpportunityExpired, refreshSecurityPoolExecution } from './security-pool-executor.ts'
import { submitCall } from './submit-call.ts'

type Wallet = WalletClient<Transport, Chain, Account>
type RpcPool = ReturnType<typeof createRpcEndpointPool>

/** @internal The first OpenOracle balance worth more than the gas to withdraw it, plus the minimum profit. */
export function withdrawableReportFunding(observation: SecurityPoolObservation, settings: OperatorSettings) {
	const { reportAccount: returned, snapshot } = observation
	if (returned === undefined || !observation.selected || !observation.approvedUniverse) return undefined
	const minimum = settings.strategy.maximumGasCostAttoEth + settings.securityPoolPolicy.minimumNetRewardAttoEth
	if (observation.walletAttoEth < settings.strategy.maximumGasCostAttoEth + settings.securityPoolPolicy.walletReserveAttoEth) return undefined
	const repValue = snapshot.conservativePrice === 0n ? 0n : (returned.attoRep * 10n ** 18n) / snapshot.conservativePrice
	const balances = [
		{ name: 'WETH', token: settings.deployment.weth, amount: returned.rawWeth, value: returned.rawWeth },
		{ name: 'REP', token: snapshot.repToken, amount: returned.attoRep, value: repValue },
		{ name: 'ETH', token: zeroAddress, amount: returned.attoEth, value: returned.attoEth },
	]
	const balance = balances.find(({ value }) => value > 0n && value >= minimum)
	return balance === undefined ? undefined : { ...balance, oracle: returned.oracle }
}

/** Settled reports leave their WETH and REP in the sponsor's OpenOracle balance. Return them to the wallet, one token per cycle. */
export async function executeReturnedReportFunding(wallet: Wallet, settings: OperatorSettings, state: RuntimeState, pool: RpcPool, target: SecurityPoolObservation, execution = { refresh: refreshSecurityPoolExecution, submit: submitCall }) {
	const initial = withdrawableReportFunding(target, settings)
	if (initial === undefined) return false
	if (!settings.securityPoolPolicy.allowFundedTakeovers || !settings.runtime.execute) throw new Error('Security pool automation is disabled')
	if (state.pendingTransactions.length !== 0) throw new Error('Pending recovery blocks report funding withdrawal')
	const refresh = async () => {
		const { observation } = await execution.refresh(wallet, settings, state.securityPoolScopes, pool, target, undefined)
		const balance = withdrawableReportFunding(observation, settings)
		if (balance === undefined || balance.token !== initial.token || balance.oracle !== initial.oracle || balance.amount < initial.amount) throw new SecurityPoolOpportunityExpired('Returned report funding changed before withdrawal')
	}
	await refresh()
	await execution.submit(
		wallet,
		settings,
		state,
		pool,
		{
			to: initial.oracle,
			value: 0n,
			data: encodeFunctionData({ abi: openOracleAbi, functionName: 'withdraw', args: [initial.token, initial.amount] }),
			gas: 'estimate',
			label: `Withdraw returned price report ${initial.name}`,
			preSubmit: refresh,
			revalidateSimulationRevert: refresh,
			gasBudgetExceeded: () => {
				throw new SecurityPoolGasBudgetExceeded('Report funding withdrawal exceeds gas budget; retry later')
			},
		},
		'withdrawal',
	)
	return true
}
