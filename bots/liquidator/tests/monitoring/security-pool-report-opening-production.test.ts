import { describe, expect, test } from 'bun:test'
import { erc20Abi, securityPoolUnderwriterLedgerAbi, sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { createPublicClient, createWalletClient, privateKeyToAccount } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { securityPoolReporterBudgetAttoRep } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { mainnet } from '@zoltar/core-shared/evm/ethereum'
import { useSecurityPoolFixture, unit } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { createWriteClient, writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { getInfraContractAddresses } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/deployStatoblast'
import { openOracleSettle } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/statoblast'
import { getRepTokenAddress, getZoltarAddress } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { projectReportedPool } from '../../src/core/security-pool-report-strategy.ts'
import { executeSecurityPoolReport, previewSecurityPoolReport } from '../../src/execution/security-pool-report-opening.ts'
import { executeReturnedReportFunding } from '../../src/execution/security-pool-returned-funding.ts'
import { clampSecurityPoolFunding } from '../../src/execution/security-pool-unused-funding.ts'
import { loadSecurityPoolObservation } from '../../src/monitoring/security-pool-monitor.ts'
import { chainFor } from '../../src/monitoring/operator-chain.ts'
import { loadReportConditions } from '../../src/monitoring/security-pool-report-conditions.ts'
import { executeSecurityPoolAutomation } from '../../src/runtime/scan-execution.ts'
import { loadDurableState } from '../../src/state/operator-state.ts'
import { serveMockChainRpc } from '../support/mock-chain-rpc.ts'
import { securityPoolSettings } from '../support/security-pool-observation.ts'

describe('liquidator price report integration', () => {
	const fixture = useSecurityPoolFixture()

	async function reportingBot() {
		await fixture.prepare(800n * unit, 200n * unit)
		await fixture.mint(200n * unit)
		await fixture.base.mockWindow.advanceTime(7201n)
		const account = privateKeyToAccount(`0x${'01'.repeat(32)}`)
		const settings = securityPoolSettings()
		await fixture.base.mockWindow.setBalance(account.address, 100n * unit)
		const reader = createPublicClient({ chain: mainnet, transport: custom(fixture.base.mockWindow) })
		const wallet = createWalletClient({ account, chain: chainFor(settings), transport: custom(fixture.base.mockWindow) })
		const rep = getRepTokenAddress(fixture.base.genesisUniverse)
		const { weth } = settings.deployment
		for (const [address, amount] of [
			[rep, 5_000n * unit],
			[weth, 20n * unit],
		] as const) {
			await writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ abi: erc20Abi, address, functionName: 'transfer', args: [account.address, amount] }))
		}
		await reader.waitForTransactionReceipt({ hash: await wallet.writeContract({ abi: securityPoolUnderwriterLedgerAbi, address: fixture.underwriterLedger, functionName: 'setHealthTarget', args: [15_000n] }) })
		settings.deployment.securityPoolFactory = getInfraContractAddresses().securityPoolFactory
		settings.deployment.zoltar = getZoltarAddress()
		const scope = { address: fixture.securityPool, universeId: fixture.base.genesisUniverse, nextPositionId: 1n, sweepEnd: 0n }
		settings.selectedSecurityPools = [scope]
		settings.approvedUniverses = [scope.universeId]
		settings.securityPoolPolicy.maximumOwnFundingAttoRep = 4_000n * unit
		settings.securityPoolPolicy.maximumPrincipalAttoRep = 20_000n * unit
		settings.securityPoolPolicy.maximumTotalPrincipalAttoRep = 30_000n * unit
		settings.securityPoolPolicy.maximumReportRawCollateral = 10n * unit
		settings.strategy.maximumGasCostAttoEth = unit / 50n
		/** `acceptedPriceAgrees` is the market check that ordinary takeovers need; `timeOverrides` lets the RPC simulate a later time; `nextBlockTime` is when the next sent transaction is mined. */
		const conditions: { acceptedPriceAgrees: boolean; timeOverrides: boolean; nextBlockTime?: bigint } = { acceptedPriceAgrees: true, timeOverrides: true }
		const request = async (call: { method: string; params?: unknown }) => {
			if (!conditions.timeOverrides && call.method === 'eth_call' && Array.isArray(call.params) && call.params.length > 3) throw new Error('too many arguments, want at most 3')
			if (conditions.nextBlockTime !== undefined && call.method === 'eth_sendRawTransaction') {
				// The simulator would mine one second after the latest block.
				await fixture.base.mockWindow.requestRaw({ method: 'evm_setNextBlockTimestamp', params: [`0x${conditions.nextBlockTime.toString(16)}`] })
				delete conditions.nextBlockTime
				return fixture.base.mockWindow.requestRaw(call)
			}
			return fixture.base.mockWindow.request(call)
		}
		const chain = await serveMockChainRpc({ request }, settings, account.address, scope)
		const { state, pool } = chain
		const price = 4n * unit
		const observe = async () => {
			const current = state.securityPoolScopes[0] ?? scope
			const observation = await loadSecurityPoolObservation(reader, settings, account.address, current, await reader.getBlockNumber())
			state.securityPools = [observation]
			state.securityPoolScopes = [observation.nextScope]
			return observation
		}
		/** One scheduler pass with the production report actions and an independent market at `price`. */
		const cycle = async () => {
			await observe()
			clampSecurityPoolFunding(state)
			return executeSecurityPoolAutomation({ wallet, settings, readPool: pool }, state, async () => conditions.acceptedPriceAgrees, undefined, undefined, {
				collect: securityPool => executeReturnedReportFunding(wallet, settings, state, pool, securityPool),
				open: securityPool => executeSecurityPoolReport(wallet, settings, state, pool, securityPool, async () => price),
			})
		}
		const balance = (token: typeof rep) => reader.readContract({ abi: erc20Abi, address: token, functionName: 'balanceOf', args: [account.address] })
		return { account, conditions, settings, reader, wallet, rep, weth, price, observe, cycle, balance, ...chain }
	}

	const labels = (state: Awaited<ReturnType<typeof reportingBot>>['state']) => state.activities.filter(({ message }) => message.startsWith('Preparing: ')).map(({ message }) => message.slice('Preparing: '.length))

	test('opens a report, takes the position when another account settles it, and collects the returned funding', async () => {
		const bot = await reportingBot()
		const { state, settings, reader } = bot
		try {
			const before = await bot.observe()
			const target = before.positions.find(position => position.owner === fixture.owner().account.address)
			if (target === undefined) throw new Error('Source missing')
			expect(target.liquidationStarted).toBe(0n)
			expect((await previewSecurityPoolReport(bot.wallet, settings, state, bot.pool, before, async () => bot.price))?.plan.position.id).toBe(target.id)
			const [walletRawWeth, walletAttoRep] = [await bot.balance(bot.weth), await bot.balance(bot.rep)]

			for (let step = 0; step < 5; step++) expect(await bot.cycle()).toBe(true)
			expect(labels(state).reverse()).toEqual(['Approve bounded WETH for price reports', 'Approve bounded REP for price reports', 'Approve bounded REP funding for the security pool', 'Fund security pool owner principal; rescreen next cycle', `Open price report with takeover of security pool position ${target.id}`])
			const pending = await bot.observe()
			const report = pending.pendingOperationReport
			if (report === undefined) throw new Error('Report missing')
			expect(report.game[0]).toBeGreaterThan(0n)
			expect(pending.managedPrincipalAttoRep).toBeGreaterThan(pending.snapshot.ownerPrincipalAttoRep)
			// The deposit is reserved for the attached takeover, and the challenge period is still open.
			expect(await bot.cycle()).toBe(false)

			const deposited = pending.snapshot.ownerPrincipalAttoRep
			await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(fixture.owner(), report.id)
			const after = await bot.observe()
			expect(after.acceptedPriceEpoch).toBe(before.acceptedPriceEpoch + 1n)
			expect(after.snapshot.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
			const reward = after.snapshot.ownerPrincipalAttoRep - deposited
			expect(reward).toBeGreaterThan(0n)
			// The clock has just started, so the wallet earns only its reporter fee, which stops at a tenth of the minimum report.
			const minimumReport = await reader.readContract({ abi: sharedPoolPriceFeedAbi, address: after.snapshot.priceFeed, functionName: 'minimumToken1ReportRawCollateral' })
			const fee = securityPoolReporterBudgetAttoRep(minimumReport, after.snapshot.acceptedPrice)
			// Accepting the price released a little demand, which lowers the minimum read afterwards.
			expect(reward).toBeGreaterThanOrEqual(fee)
			expect(reward - fee).toBeLessThan(fee / 10_000n)
			expect(after.pendingOperationReport).toBeUndefined()

			expect(await bot.cycle()).toBe(true)
			expect(await bot.cycle()).toBe(true)
			expect(await bot.balance(bot.weth)).toBeGreaterThanOrEqual(walletRawWeth - 1n)
			expect(await bot.balance(bot.rep)).toBeGreaterThanOrEqual(walletAttoRep - deposited - 1n)
			// The journal no longer claims the deposit that the attached takeover spent.
			expect(Object.values(state.securityPoolFunding ?? {}).reduce((sum, { amount }) => sum + amount, 0n)).toBeLessThanOrEqual(after.snapshot.ownerAccount.freeAttoRep)
			expect(state.pendingTransactions).toHaveLength(0)
			expect(await reader.readContract({ abi: securityPoolUnderwriterLedgerAbi, address: fixture.underwriterLedger, functionName: 'isPriceValid' })).toBe(true)
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('at a real base fee it opens only a report it can settle, then settles it in the first eligible block', async () => {
		const bot = await reportingBot()
		const { state, settings, reader } = bot
		const { mockWindow } = fixture.base
		const baseFee = 10n ** 8n
		const setBaseFee = () => mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${baseFee.toString(16)}`] })
		const cycle = async () => {
			await setBaseFee()
			await mockWindow.request({ method: 'evm_mine', params: [] })
			await setBaseFee()
			return bot.cycle()
		}
		const skipped = () => state.activities.filter(({ message }) => message === 'Price report not opened').map(({ details }) => details)
		try {
			// Settling needs about 10 million signed gas at up to 2.2 nanoETH each.
			settings.strategy.maximumGasCostAttoEth = unit / 50n
			expect(await cycle()).toBe(false)
			expect(labels(state)).toEqual([])
			expect(skipped()).toEqual([expect.stringContaining('strategy.maximumGasCostEth')])

			settings.strategy.maximumGasCostAttoEth = (22n * unit) / 1000n
			for (let step = 0; step < 5; step++) expect(await cycle()).toBe(true)
			const report = (await bot.observe()).pendingOperationReport
			if (report === undefined) throw new Error('Report missing')
			const eligibleAt = report.game[3] + report.game[7]
			// Two slots early the report waits. One slot early the bot sends the settlement for the next block.
			await setBaseFee()
			await mockWindow.setTime(eligibleAt - 24n)
			expect(await bot.cycle()).toBe(false)
			await setBaseFee()
			await mockWindow.setTime(eligibleAt - 12n)
			await setBaseFee()
			// A provider that cannot simulate the next block's time only costs the bot its head start.
			bot.conditions.timeOverrides = false
			expect(await bot.cycle()).toBe(false)
			expect(state.paused).toBe(false)
			expect(state.pendingTransactions).toHaveLength(0)
			expect(state.activities[0]?.message).toBe('Early report settlement unavailable; retry when the report is eligible')
			bot.conditions.timeOverrides = true
			await setBaseFee()
			bot.conditions.nextBlockTime = eligibleAt
			expect(await bot.cycle()).toBe(true)
			expect(labels(state)[0]).toBe('Settle sponsored takeover report')
			const [observation] = await reader.readContract({ abi: sharedPoolPriceFeedAbi, address: (await bot.observe()).snapshot.priceFeed, functionName: 'canonicalObservation' })
			expect(observation.price).toBe(bot.price)
			expect((await bot.observe()).snapshot.ownerCommitmentRawCollateral).toBeGreaterThan(0n)
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('a failed attached takeover returns the deposit and bounty instead of reporting again', async () => {
		const bot = await reportingBot()
		const { state } = bot
		try {
			for (let step = 0; step < 5; step++) expect(await bot.cycle()).toBe(true)
			const report = (await bot.observe()).pendingOperationReport
			if (report === undefined) throw new Error('Report missing')
			// The signed bounds name a health target, so changing it makes the attached takeover fail.
			await bot.reader.waitForTransactionReceipt({ hash: await bot.wallet.writeContract({ abi: securityPoolUnderwriterLedgerAbi, address: fixture.underwriterLedger, functionName: 'setHealthTarget', args: [16_000n] }) })
			await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(fixture.owner(), report.id)
			expect((await bot.observe()).snapshot.ownerCommitmentRawCollateral).toBe(0n)
			state.activities = []
			// Keep the ordinary path from taking the position as its reward grows.
			bot.conditions.acceptedPriceAgrees = false
			for (let step = 0; step < 4; step++) expect(await bot.cycle()).toBe(true)
			expect(await bot.cycle()).toBe(false)
			// The other account settled in OpenOracle directly, so the whole bounty came back too.
			expect(labels(state).reverse()).toEqual(['Withdraw returned price report WETH', 'Withdraw returned price report REP', 'Withdraw returned price report ETH', 'Return unused takeover funding to operator wallet'])
			const observation = await bot.observe()
			expect(observation.snapshot.ownerPrincipalAttoRep).toBe(0n)

			bot.settings.securityPoolPolicy.targetHealthFactorBps = 16_000n
			// Present the target as recovered, so the report path considers it again.
			for (const position of observation.positions) position.liquidationStarted = 0n
			expect(await executeSecurityPoolReport(bot.wallet, bot.settings, state, bot.pool, observation, async () => bot.price)).toBe('none')
			expect(state.activities[0]?.details).toContain('already opened a report')
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('a manual deposit made before the bot sees the settled takeover is never returned as its own', async () => {
		const bot = await reportingBot()
		const { state } = bot
		try {
			for (let step = 0; step < 5; step++) expect(await bot.cycle()).toBe(true)
			const report = (await bot.observe()).pendingOperationReport
			const [journaled] = Object.values(state.securityPoolFunding ?? {})
			if (report === undefined || journaled === undefined) throw new Error('Report missing')
			// The bot is offline while another account settles and the operator deposits REP by hand.
			await fixture.base.mockWindow.advanceTime(481n)
			await openOracleSettle(fixture.owner(), report.id)
			await writeContractAndWait(fixture.owner(), () => fixture.owner().writeContract({ abi: erc20Abi, address: bot.rep, functionName: 'transfer', args: [bot.account.address, journaled.amount] }))
			await fixture.base.mockWindow.impersonateAccount(bot.account.address)
			const operator = createWriteClient(fixture.base.mockWindow, BigInt(bot.account.address))
			await fixture.deposit(journaled.amount, operator)
			const manual = (await bot.observe()).snapshot.ownerPrincipalAttoRep
			expect(manual).toBeGreaterThanOrEqual(2n * journaled.amount)

			state.activities = []
			for (let step = 0; step < 4; step++) await bot.cycle()
			expect(labels(state)).not.toContain('Return unused takeover funding to operator wallet')
			expect(state.securityPoolFunding).toEqual({})
			expect((await bot.observe()).snapshot.ownerPrincipalAttoRep).toBeGreaterThanOrEqual(manual)
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('a deposit waits a day for its report, then returns even if the accepted price disagrees with the market', async () => {
		const bot = await reportingBot()
		const { state, settings, conditions } = bot
		try {
			conditions.acceptedPriceAgrees = false
			for (let step = 0; step < 4; step++) expect(await bot.cycle()).toBe(true)
			const deposited = (await bot.observe()).snapshot.ownerPrincipalAttoRep
			expect(deposited).toBeGreaterThan(0n)
			state.activities = []
			// A higher bounty or price move can make the report unprofitable for a while. That must not move the deposit.
			settings.securityPoolPolicy.minimumNetRewardAttoEth = 50n * unit
			for (let step = 0; step < 3; step++) expect(await bot.cycle()).toBe(false)
			expect((await bot.observe()).snapshot.ownerPrincipalAttoRep).toBe(deposited)
			// The hold survives a restart.
			expect(Object.values((await loadDurableState(settings.runtime.stateFile, 1)).securityPoolFunding ?? {})).toEqual([expect.objectContaining({ amount: deposited, reportFundedAt: expect.any(BigInt) })])

			await fixture.base.mockWindow.advanceTime(86_400n)
			expect(await bot.cycle()).toBe(true)
			expect(labels(state)).toEqual(['Return unused takeover funding to operator wallet'])
			expect((await bot.observe()).snapshot.ownerPrincipalAttoRep).toBe(0n)
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('an RPC endpoint that rejects time overrides skips the report without failing the cycle', async () => {
		const bot = await reportingBot()
		try {
			bot.conditions.timeOverrides = false
			expect(await bot.cycle()).toBe(false)
			expect(labels(bot.state)).toEqual([])
			expect(bot.state.activities[0]?.details).toContain('cannot simulate a price report')
			expect(await previewSecurityPoolReport(bot.wallet, bot.settings, bot.state, bot.pool, await bot.observe(), async () => bot.price)).toBeUndefined()
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('projects the pool that an accepted report produces', async () => {
		const bot = await reportingBot()
		try {
			const before = await bot.observe()
			const conditions = await loadReportConditions(bot.reader, before, bot.settings.deployment.multicall3, bot.price)
			if (conditions.status !== 'open') throw new Error('Reporting closed')
			const projected = projectReportedPool(before, conditions.reported)
			await fixture.refreshPrice(fixture.base.questionId, bot.price)
			const actual = await bot.observe()
			for (const field of ['acceptedPrice', 'conservativePrice', 'liquidationPrice', 'healthyCommitmentRawCollateral', 'totalCommitmentRawCollateral'] as const) expect(projected.snapshot[field]).toBe(actual.snapshot[field])
			// Holding fees accrue for a few seconds of difference between the projected and the actual settlement.
			const drift = projected.snapshot.demandRawCollateral - actual.snapshot.demandRawCollateral
			expect(drift < 0n ? -drift : drift).toBeLessThan(unit / 10_000n)
			expect(projected.positions.map(({ id, rep, commitment, liquidationTerms }) => [id, rep, commitment, liquidationTerms?.[0], liquidationTerms?.[1]])).toEqual(actual.positions.map(({ id, rep, commitment, liquidationTerms }) => [id, rep, commitment, liquidationTerms?.[0], liquidationTerms?.[1]]))
			expect(projected.positions.map(({ liquidationStarted }) => liquidationStarted > 0n)).toEqual(actual.positions.map(({ liquidationStarted }) => liquidationStarted > 0n))
		} finally {
			await bot.stop()
		}
	}, 120_000)

	test('spends nothing when a report would exceed its limits or not pay', async () => {
		const bot = await reportingBot()
		const { settings, state } = bot
		const policy = settings.securityPoolPolicy
		try {
			const limits = { ...policy }
			for (const [change, reason] of [
				[{ maximumReportRawCollateral: 0n }, undefined],
				[{ maximumReportRawCollateral: 1n }, 'configured report limit'],
				[{ minimumNetRewardAttoEth: 50n * unit }, 'profitability floor'],
				[{ maximumPrincipalAttoRep: 100n * unit }, 'exposure limit'],
			] as const) {
				Object.assign(policy, limits, change)
				state.activities = []
				expect(await bot.cycle()).toBe(false)
				expect(labels(state)).toEqual([])
				const skipped = state.activities.find(({ message }) => message === 'Price report not opened')
				if (reason === undefined) expect(skipped).toBeUndefined()
				else expect(skipped?.details).toContain(reason)
			}
		} finally {
			await bot.stop()
		}
	}, 120_000)
})
