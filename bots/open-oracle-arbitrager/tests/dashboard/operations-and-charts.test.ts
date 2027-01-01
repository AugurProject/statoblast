import { parseSettlementSettings, settlementSnapshot } from '#state/settlement-store'
import { afterEach, expect, test } from 'bun:test'
import { element } from '../support/dashboard-elements.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { getAddress, type Address } from '@zoltar/bot-shared/ethereum'
import { startDashboardServer } from '#dashboard/dashboard-server'
import example from '../../config/operator.example.json'
import { parseOperatorSettings, serializeOperatorSettings } from '#config/settings-store'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { address, releaseDashboards, operatorState, mountDashboard, sepoliaSnapshot, reviewFixture } from '../support/dashboard-page.ts'

afterEach(releaseDashboards)

test('lists skipped reports beside priced ones with their scan reason and token', async () => {
	const settings = parseOperatorSettings({ ...example, network: 'sepolia', networkConfigured: true, connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' } })
	const state = operatorState()
	state.overdueSettlementReports = ['22', '31']
	state.opportunities = [
		{ collateralSymbol: 'USDC', decision: 'skipped', reason: '2 pools exceed the 100 tick spot/TWAP limit', reportId: '11', token: address, tokenSymbol: 'REP', timeRemaining: '241', windowUnit: 'seconds' },
		{
			centralizedPriceDeviationBps: undefined,
			decision: 'unprofitable',
			direction: 'sell-rep',
			estimatedNetProfitWeth: '-0.0031',
			executablePriceRepPerEth: '10.284',
			hasRequiredInventory: undefined,
			pool: address,
			poolFee: 3_000,
			reportId: '12',
			requiredToken: '38',
			requiredWeth: '0.151',
			token: address,
			tokenSymbol: 'REP',
			timeRemaining: '27',
			venue: 'uniswap-v3',
			windowUnit: 'blocks',
		},
	]
	const coordinator = `0x${'c'.repeat(40)}` as Address
	const settlementHash = `0x${'5'.repeat(64)}` as const
	state.settlements = settlementSnapshot({
		now: new Date('2026-09-19T10:05:00.000Z'),
		queue: [
			{ callbackGasLimit: '4000000', coordinator, decision: 'dry-run-settlement', elapsed: '95', projectedGasCostEth: '0.008746984', projectedNetEth: '0.008296326270400101', reportId: '11', rewardEth: '0.017043310270400101', token: address, tokenSymbol: 'REP', windowUnit: 'seconds' },
			{ callbackGasLimit: '4000000', coordinator, decision: 'settled', elapsed: '3', projectedGasCostEth: '0.008', projectedNetEth: '0.009', reportId: '10', rewardEth: '0.017', token: address, tokenSymbol: 'REP', windowUnit: 'seconds' },
		],
		records: [
			{
				account: address,
				actualGasCostEth: '0.004',
				coordinator,
				finalized: true,
				kind: 'settlement',
				lastValidBlockNumber: '115',
				includedAt: '2026-09-19T10:01:00.000Z',
				nonce: '7',
				projectedGasCostEth: '0.0087',
				receiptBlock: { hash: settlementHash, number: '91' },
				replacedBy: undefined,
				reportId: '9',
				rewardEth: '0.017',
				status: 'confirmed',
				submissionBlockNumber: '90',
				submissionMode: 'public',
				submittedAt: '2026-09-19T10:00:00.000Z',
				transactionHash: settlementHash,
				transactionIntent: { data: '0x', to: address, value: '0' },
				updatedAt: '2026-09-19T10:01:00.000Z',
			},
		],
		settings: { ...parseSettlementSettings(undefined), enabled: true },
		unclaimedRewardAttoEth: 17n * 10n ** 15n,
		withdrawalDecision: 'dry-run',
	})
	const snapshot = () => sepoliaSnapshot(state, settings)
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: settings.connectivity.rpcQuorum, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { window, triggerRefresh } = await mountDashboard(server, '/operations')
	const settlementQueue = element(window, 'settlement-queue-body', window.HTMLTableSectionElement)
	await waitFor(() => settlementQueue.children.length >= 2, 'both settlement queue rows')
	const settlementCells = (bodyId: string) => Array.from(element(window, bodyId, window.HTMLTableSectionElement).children[0]?.querySelectorAll('td') ?? [], cell => cell.textContent)
	const notice = element(window, 'settlement-notice', window.HTMLElement)
	expect(notice.hidden).toBe(false)
	expect(notice.textContent).toContain('another account settle reports 22, 31')
	state.overdueSettlementReports = []
	triggerRefresh()
	await waitFor(() => notice.hidden, 'the overdue settlement notice to clear')
	expect(notice.hidden).toBe(true)
	expect(settlementCells('settlement-queue-body')).toEqual(['11', 'dry run settlement', 'Reward covers gas and the minimum net; the bot is in dry-run mode', '0.017043310270400101 ETH', '0.008746984 ETH', '0.008296326270400101 ETH', '95 seconds', 'WETH/REP', `${coordinator.slice(0, 8)}…${coordinator.slice(-6)}`])
	expect(settlementCells('settlement-history-body').slice(1, 7)).toEqual(['settle', '9', 'confirmed', '0.017 ETH', '0.0087 ETH', '0.004 ETH'])
	expect(element(window, 'settlement-count', window.HTMLElement).textContent).toBe('1 awaiting settlement')
	expect(element(window, 'settlement-history-count', window.HTMLElement).textContent).toBe('1 transaction')
	expect(element(window, 'settlement-summary', window.HTMLElement).textContent).toContain('0.017 ETH · withdrawal waits for live execution')
	expect(element(window, 'settlement-summary', window.HTMLElement).textContent).not.toContain('withdrawal due')
	expect(element(window, 'settlement-summary', window.HTMLElement).textContent).toContain('0.013 ETH')
	expect(element(window, 'settlement-summary', window.HTMLElement).textContent).toContain('0.013 ETH')
	expect(element(window, 'settlement-queue-empty', window.HTMLElement).hidden).toBe(true)
	const body = element(window, 'opportunities-body', window.HTMLTableSectionElement)
	await waitFor(() => body.children.length >= 2, 'both opportunity rows')
	const cells = (rowIndex: number) => Array.from(body.children[rowIndex]?.querySelectorAll('td') ?? [], cell => cell.textContent)
	expect(cells(0)).toEqual(['11', 'skipped', '—', '—', '2 pools exceed the 100 tick spot/TWAP limit', 'USDC/REP', '—', '—', '—', '241 seconds', '—', '—'])
	expect(cells(1).slice(0, 8)).toEqual(['12', 'unprofitable', 'Unavailable', '10.284 REP / ETH', 'Modeled profit is below configured thresholds', 'sell REP', '-0.0031 ETH', '0.151 WETH'])
	expect(body.children[0]?.querySelector('.decision')?.getAttribute('data-decision')).toBe('skipped')
	expect(element(window, 'opportunity-count', window.HTMLElement).textContent).toBe('1 evaluated · 1 skipped')
	expect(element(window, 'opportunities-empty', window.HTMLElement).hidden).toBe(true)
})

test('uses one activity view, groups repeats, and keeps diagnostics expanded across refreshes', async () => {
	const settings = parseOperatorSettings({ ...example, network: 'sepolia', networkConfigured: true, connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' } })
	const state = operatorState()
	const diagnostic = `Venue quote failed: 0x${'a'.repeat(300)}`
	state.opportunities = [{ decision: 'skipped', reason: 'Uniswap V3: Not enough token liquidity', reasonDetails: diagnostic, reportId: '8', token: address, tokenSymbol: 'REP', timeRemaining: '240', windowUnit: 'seconds' }]
	const operation = { category: 'decision' as const, level: 'info' as const, message: 'Skipped report', reason: 'Not enough token liquidity', details: diagnostic, reportId: '8', timestamp: '2026-10-02T06:50:00Z' }
	state.operationLog = [operation, { ...operation, timestamp: '2026-10-02T06:49:00Z' }]
	const snapshot = () => sepoliaSnapshot(state, settings)
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { window, triggerRefresh } = await mountDashboard(server, '/operations#transaction-tracking')
	const views = () => [...window.document.querySelectorAll('[data-activity-view]')].filter(view => !view.hasAttribute('hidden')).map(view => view.id)
	expect(views()).toEqual(['transaction-tracking'])
	const select = element(window, 'activity-view', window.HTMLSelectElement)
	select.value = 'operations-log'
	select.dispatchEvent(new window.Event('change'))
	expect(views()).toEqual(['operations-log'])
	const body = element(window, 'operations-body', window.HTMLTableSectionElement)
	expect(body.children).toHaveLength(1)
	expect(body.children[0]?.lastElementChild?.textContent).toBe('2')
	const details = body.querySelector('details')
	if (!(details instanceof window.HTMLDetailsElement)) throw new Error('Missing operation details')
	expect(details.open).toBe(false)
	expect(details.querySelector('pre')?.textContent).toBe(diagnostic)
	details.open = true
	state.operationLog.unshift({ ...operation, timestamp: '2026-10-02T06:51:00Z' })
	triggerRefresh()
	await waitFor(() => body.children[0]?.lastElementChild?.textContent === '3', 'the third repeat of the operation')
	expect(body.querySelector('details')?.hasAttribute('open')).toBe(true)
	expect(body.children[0]?.lastElementChild?.textContent).toBe('3')
	expect(views()).toEqual(['operations-log'])
	const reason = element(window, 'opportunities-body', window.HTMLTableSectionElement).querySelector('details')
	expect(reason?.hasAttribute('open')).toBe(false)
	expect(reason?.querySelector('pre')?.textContent).toBe(diagnostic)
	window.location.hash = '#position-lifecycle'
	window.dispatchEvent(new window.HashChangeEvent('hashchange'))
	expect(views()).toEqual(['position-lifecycle'])
})

test('polls leave an unchanged price chart in place so an open selector and a scrolled samples table survive', async () => {
	const { server, state } = reviewFixture()
	const pool = getAddress('0x0000000000000000000000000000000000000002')
	state.priceHistory = [
		{ blockNumber: '100', pool, priceWeth: '0.01', sampledAt: '2026-01-01T00:00:00.000Z', symbol: 'REP', token: address, venue: 'Uniswap V3' },
		{ blockNumber: '101', pool, priceWeth: '0.02', sampledAt: '2026-01-01T00:00:12.000Z', symbol: 'REP', token: address, venue: 'Uniswap V3' },
	]
	const { triggerRefresh, window } = await mountDashboard(server, '/markets')
	const chart = element(window, 'market-price-chart', window.HTMLElement)
	const settle = async () => {
		triggerRefresh()
		await Bun.sleep(30)
	}
	await waitFor(() => chart.querySelector('details.chart-data') !== null, 'the price chart')
	// The first poll after the selector is filled may redraw once for the now-selected token.
	await settle()
	const samples = chart.querySelector('details.chart-data')
	const option = element(window, 'price-token', window.HTMLSelectElement).options[0]
	expect(samples).not.toBeNull()
	await settle()
	await settle()
	expect(chart.querySelector('details.chart-data')).toBe(samples)
	expect(element(window, 'price-token', window.HTMLSelectElement).options[0]).toBe(option)

	// A new sample still redraws the chart.
	state.priceHistory = [...state.priceHistory, { blockNumber: '102', pool, priceWeth: '0.03', sampledAt: '2026-01-01T00:00:24.000Z', symbol: 'REP', token: address, venue: 'Uniswap V3' }]
	triggerRefresh()
	await waitFor(() => element(window, 'price-point-count', window.HTMLElement).textContent === '3 persisted samples', 'the new price sample')
	expect(chart.querySelector('details.chart-data')).not.toBe(samples)
	expect(element(window, 'price-point-count', window.HTMLElement).textContent).toBe('3 persisted samples')
})
