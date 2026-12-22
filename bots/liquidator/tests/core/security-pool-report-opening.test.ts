import { afterEach, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { executeSecurityPoolReport } from '#execution/security-pool-report-opening'
import { executeReturnedReportFunding, withdrawableReportFunding } from '#execution/security-pool-returned-funding'
import { SecurityPoolOpportunityExpired, type refreshSecurityPoolExecution } from '#execution/security-pool-executor'
import { clampSecurityPoolFunding } from '#execution/security-pool-unused-funding'
import { executeSecurityPoolAutomation } from '../../src/runtime/scan-execution.ts'
import { createRpcEndpointPool, createWalletClient, zeroAddress } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { chainFor } from '#monitoring/operator-chain'
import { recordingSubmit, securityPoolTakeoverFixture } from '../support/security-pool-execution.ts'
import { unit } from '../support/security-pool-observation.ts'

const pool = createRpcEndpointPool(['https://unused.example'])
const directories: string[] = []
afterEach(async () => {
	await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})
async function fixture() {
	const context = await securityPoolTakeoverFixture('security-pool-report-')
	directories.push(context.directory)
	context.settings.securityPoolPolicy.maximumReportRawCollateral = 10n * unit
	context.state.securityPools = [context.observation]
	const [target] = context.observation.positions
	if (target === undefined) throw new Error('Target missing')
	target.liquidationStarted = 0n
	context.observation.snapshot.healthyCommitmentRawCollateral = context.observation.snapshot.demandRawCollateral
	return { ...context, target }
}

test('no report is evaluated without a limit, an independent price or a target it would liquidate', async () => {
	const { wallet, settings, state, observation, target } = await fixture()
	const open = (price: bigint | undefined) =>
		executeSecurityPoolReport(wallet, settings, state, pool, observation, async () => price, {
			evaluate: async () => {
				throw new Error('Unexpected evaluation')
			},
			submit: recordingSubmit().submit,
		})
	expect(await open(undefined)).toBe('none')
	expect(await open(target.maxHealthyPrice)).toBe('none')
	await expect(open(4n * unit)).rejects.toThrow('Unexpected evaluation')
	settings.securityPoolPolicy.maximumReportRawCollateral = 0n
	expect(await open(4n * unit)).toBe('none')
	settings.runtime.execute = false
	await expect(open(4n * unit)).rejects.toThrow('disabled')
})

test('each obstacle is recorded once, and only a recent deposit for a report waits for it to clear', async () => {
	const { wallet, settings, state, observation } = await fixture()
	const { snapshot } = observation
	snapshot.timestamp = 1_000_000n
	const key = `${snapshot.underwriterLedger.toLowerCase()}:${snapshot.owner.toLowerCase()}`
	const open = (evaluate: NonNullable<Parameters<typeof executeSecurityPoolReport>[6]>['evaluate']) => executeSecurityPoolReport(wallet, settings, state, pool, observation, async () => 4n * unit, { evaluate, submit: recordingSubmit().submit })
	const blocked = () => open(async () => ({ status: 'blocked', reason: 'Wallet WETH does not cover the report' }))
	const expired = () =>
		open(async () => {
			throw new SecurityPoolOpportunityExpired('RPC endpoint cannot simulate a price report')
		})
	for (let scan = 0; scan < 3; scan++) expect(await blocked()).toBe('none')
	for (let scan = 0; scan < 3; scan++) expect(await expired()).toBe('none')
	expect(state.activities).toHaveLength(2)
	const outcomes = async () => [await blocked(), await expired()]
	state.securityPoolFunding = { [key]: { amount: unit, target: 1n } }
	expect(await outcomes()).toEqual(['none', 'none'])
	state.securityPoolFunding = { [key]: { amount: unit, target: 1n, reportFundedAt: snapshot.timestamp - 86_399n } }
	expect(await outcomes()).toEqual(['waiting', 'waiting'])
	expect(await open(async () => ({ status: 'closed', reason: 'Price reporting is closed' }))).toBe('none')
	observation.reportAccount = { oracle: snapshot.priceFeed, attoEth: 0n, rawWeth: 0n, attoRep: 0n, lastReportedAt: snapshot.timestamp - 1n }
	expect(await outcomes()).toEqual(['none', 'none'])
	delete observation.reportAccount
	state.securityPoolFunding = { [key]: { amount: unit, target: 1n, reportFundedAt: snapshot.timestamp - 86_400n } }
	expect(await outcomes()).toEqual(['none', 'none'])
})

test('returned report funding is withdrawn only when it covers gas and the minimum profit', async () => {
	const { wallet, settings, state, observation } = await fixture()
	const minimum = settings.strategy.maximumGasCostAttoEth + settings.securityPoolPolicy.minimumNetRewardAttoEth
	const returned = { oracle: observation.snapshot.priceFeed, attoEth: 0n, rawWeth: minimum - 1n, attoRep: 0n, lastReportedAt: 0n }
	observation.reportAccount = returned
	expect(withdrawableReportFunding(observation, settings)).toBeUndefined()
	returned.attoEth = minimum
	expect(withdrawableReportFunding(observation, settings)).toMatchObject({ name: 'ETH', token: zeroAddress, amount: minimum })
	returned.rawWeth = minimum
	const refresh: typeof refreshSecurityPoolExecution = async () => ({ observation, totalPrincipal: 0n, allowance: 0n })
	const { calls, submit } = recordingSubmit()
	expect(await executeReturnedReportFunding(wallet, settings, state, pool, observation, { refresh, submit })).toBe(true)
	expect(calls[0]).toMatchObject({ to: returned.oracle, label: 'Withdraw returned price report WETH' })
	const spent: typeof refreshSecurityPoolExecution = async () => ({ observation: { ...observation, reportAccount: { ...returned, rawWeth: 0n } }, totalPrincipal: 0n, allowance: 0n })
	await expect(executeReturnedReportFunding(wallet, settings, state, pool, observation, { refresh: spent, submit })).rejects.toThrow('changed before withdrawal')
	observation.walletAttoEth = 0n
	expect(await executeReturnedReportFunding(wallet, settings, state, pool, observation, { refresh, submit })).toBe(false)
})

test('the funding journal never claims more than the idle ledger REP', async () => {
	const { state, observation } = await fixture()
	const { snapshot } = observation
	const key = `${snapshot.underwriterLedger.toLowerCase()}:${snapshot.owner.toLowerCase()}`
	state.securityPoolFunding = { [key]: { amount: 60n * unit, target: 1n }, other: { amount: unit, target: 2n } }
	clampSecurityPoolFunding(state)
	expect(state.securityPoolFunding[key]?.amount).toBe(60n * unit)
	snapshot.ownerAccount.freeAttoRep = 10n * unit
	clampSecurityPoolFunding(state)
	expect(state.securityPoolFunding[key]).toEqual({ amount: 10n * unit, target: 1n })
	snapshot.ownerAccount.freeAttoRep = 0n
	clampSecurityPoolFunding(state)
	expect(state.securityPoolFunding).toEqual({ other: { amount: unit, target: 2n } })
})

test.each(['submitted', 'waiting', 'none'] as const)('automation keeps deposited funding while its report is %s', async outcome => {
	const context = await fixture()
	const { settings, state, observation } = context
	const wallet = createWalletClient({
		account: context.wallet.account,
		chain: chainFor(settings),
		transport: custom({
			request: async () => {
				throw new Error('Unexpected signer RPC')
			},
		}),
	})
	observation.positions = []
	const { snapshot } = observation
	snapshot.withdrawableAttoRep = snapshot.ownerAccount.freeAttoRep
	state.securityPoolFunding = { [`${snapshot.underwriterLedger.toLowerCase()}:${snapshot.owner.toLowerCase()}`]: { amount: unit, target: 1n } }
	const steps: string[] = []
	const unexpected = async () => {
		throw new Error('Unexpected action')
	}
	const executed = await executeSecurityPoolAutomation(
		{ wallet, settings, readPool: pool },
		state,
		async () => true,
		{
			pendingReport: async () => 'none',
			earnings: unexpected,
			takeover: unexpected,
			unusedFunding: async () => {
				steps.push('withdraw')
				return true
			},
		},
		undefined,
		{
			collect: async () => {
				steps.push('collect')
				return false
			},
			open: async () => {
				steps.push('open')
				return outcome
			},
		},
	)
	expect(steps).toEqual(outcome === 'none' ? ['collect', 'open', 'withdraw'] : ['collect', 'open'])
	expect(executed).toBe(outcome === 'submitted' || outcome === 'none')
})
