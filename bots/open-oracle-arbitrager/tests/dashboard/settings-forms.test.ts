import { parseSettlementSettings, settlementSettings } from '#state/settlement-store'
import { canonicalExecutorIdentity } from '#execution/executor-identity'
import { afterEach, expect, test } from 'bun:test'
import { acceptOperatorDialog, element, operatorDialogText } from '../support/dashboard-elements.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { getAddress } from '@zoltar/bot-shared/ethereum'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot, type QueuedSettingsSection } from '#state/operator-state'
import example from '../../config/operator.example.json'
import { parseOperatorSettings, parseRuntimeLimitsRequest, parseStoredCentralizedMarkets, serializeOperatorSettings, serializeRuntimeLimits, serializeStoredCentralizedMarkets } from '#config/settings-store'
import { mergeStoredDeploymentUpdate } from '#config/deployment-settings'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { releaseDashboards, operatorState, mountDashboard, sepoliaSnapshot, reviewFixture, settingsLoaded, panelBadges, saveButton } from '../support/dashboard-page.ts'

afterEach(releaseDashboards)

test('starts an unconfigured profile at the effective environment RPC agreement requirement', async () => {
	const settings = parseOperatorSettings(example)
	const snapshot = () =>
		operatorSnapshot(operatorState(), settings.strategy, settings.submission, settings.connectivity, {
			deployment: settings.deployment,
			execute: false,
			executor: undefined,
			expectedChainId: 1,
			explorerUrl: 'https://etherscan.io',
			network: 'mainnet',
			networkConfigured: false,
			openOracle: settings.deployment.openOracle,
			queuedSigner: undefined,
			savedWallet: undefined,
			wallet: undefined,
		})
	const server = startDashboardServer(0, {
		// ZOLTAR_BOT_RPC_QUORUM=2 supplies the requirement because the unconfigured file stores no connectivity.
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: 2, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => false,
		setPaused: () => undefined,
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { window } = await mountDashboard(server, '/settings')
	const quorum = element(window, 'rpc-quorum', window.HTMLSelectElement)
	await waitFor(() => quorum.value === '2', 'the environment RPC quorum')
	expect(quorum.value).toBe('2')
})

test('deployment form saves venue switches without configurable Uniswap addresses', async () => {
	let settings = parseOperatorSettings({ ...example, network: 'sepolia', networkConfigured: true, connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' } })
	const venueRequests: unknown[] = []
	const snapshot = () => sepoliaSnapshot(operatorState(), settings)
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: settings.connectivity.rpcQuorum, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		updateConnectivity: value => value,
		updateDeployment: value => {
			venueRequests.push(value)
			settings = { ...settings, deployment: mergeStoredDeploymentUpdate(settings.deployment, value, 'sepolia') }
			return settings.deployment
		},
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { page, window } = await mountDashboard(server, '/settings')
	await waitFor(() => element(window, 'deployment-v2-enabled', window.HTMLInputElement).checked, 'the saved venue switches to load')
	const form = element(window, 'deployment-form', window.HTMLFormElement)
	const save = async (review = true) => {
		form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
		if (review) await acceptOperatorDialog(window)
		await page.waitUntilComplete()
		await waitFor(() => element(window, 'deployment-status', window.HTMLElement).textContent !== 'Validating venues…', 'the venue save to finish')
		expect(element(window, 'deployment-status', window.HTMLElement).textContent).toContain('Venues saved')
	}
	expect(form.checkValidity()).toBe(true)
	for (const id of ['deployment-v3-factory', 'deployment-v3-quoter', 'deployment-v3-router', 'deployment-v2-router', 'deployment-v4-pool-manager', 'deployment-v4-quoter']) expect(window.document.getElementById(id)).toBeNull()
	expect(window.document.getElementById('deployment-executor')?.tagName).toBe('P')
	expect(window.document.getElementById('deployment-coordinators')?.tagName).toBe('P')
	expect(window.document.getElementById('create2-salt')).toBeNull()
	expect(window.document.getElementById('deployment-quorum-rpcs')).toBeNull()
	expect(element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).closest('form')?.id).toBe('connectivity-form')
	await save(false)
	const restored = () => parseOperatorSettings({ ...JSON.parse(JSON.stringify(serializeOperatorSettings(settings))), network: 'mainnet' }).deployment
	expect(settings.deployment.executor).toBe(canonicalExecutorIdentity().address)
	expect(settings.deployment.uniswapV2Router).toBeUndefined()
	expect(restored().uniswapV2Router).toBe(getAddress('0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D'))
	element(window, 'deployment-v2-enabled', window.HTMLInputElement).checked = false
	element(window, 'deployment-v3-enabled', window.HTMLInputElement).checked = false
	element(window, 'deployment-v4-enabled', window.HTMLInputElement).checked = true
	form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	const review = await operatorDialogText(window)
	expect(review).toContain('Uniswap V2Enabled→Disabled')
	expect(review).toContain('Uniswap V3Enabled→Disabled')
	expect(review).toContain('Uniswap V4Disabled→Enabled')
	expect(venueRequests).toHaveLength(1)
	const cancel = window.document.querySelector('.operator-confirm-dialog .dialog-actions button.secondary')
	if (!(cancel instanceof window.HTMLButtonElement)) throw new Error('Expected venue review cancel control')
	cancel.click()
	await page.waitUntilComplete()
	expect(venueRequests).toHaveLength(1)
	await save()
	expect(venueRequests.at(-1)).toEqual({ uniswapV2Enabled: false, uniswapV3Enabled: false, uniswapV4Enabled: true })
	expect(settings.deployment.uniswapV4PoolManager).toBeDefined()
	expect(settings.deployment.uniswapV4Quoter).toBeDefined()
	expect(restored().uniswapV2Router).toBeUndefined()
	expect(restored().uniswapRouter).toBeUndefined()
	expect(serializeOperatorSettings(settings).deployment).toEqual({ uniswapV2Enabled: false, uniswapV3Enabled: false, uniswapV4Enabled: true })
	element(window, 'deployment-v2-enabled', window.HTMLInputElement).checked = true
	await save()
	expect(settings.deployment.uniswapV2Router).toBeUndefined()
	expect(restored().uniswapV2Router).toBeDefined()
})

test('focused risk, settlement, execution, and market forms load the saved configuration and save through their endpoints', async () => {
	let settings = parseOperatorSettings({ ...example, network: 'sepolia', networkConfigured: true, connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' } })
	const executionRequests: unknown[] = []
	const queued: QueuedSettingsSection[] = []
	let holdRuntimeSave: Promise<void> | undefined
	const snapshot = () =>
		operatorSnapshot(
			operatorState(),
			settings.strategy,
			settings.submission,
			settings.connectivity,
			{
				deployment: settings.deployment,
				execute: false,
				executor: undefined,
				expectedChainId: 11_155_111,
				explorerUrl: 'https://sepolia.etherscan.io',
				network: 'sepolia',
				networkConfigured: true,
				openOracle: settings.deployment.openOracle,
				queuedSigner: undefined,
				savedWallet: undefined,
				wallet: undefined,
			},
			settings.runtime.riskLimits,
			queued,
		)
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: settings.connectivity.rpcQuorum, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: () => undefined,
		updateCentralizedMarkets: value => {
			settings = { ...settings, centralizedMarkets: parseStoredCentralizedMarkets(value, settings.deployment.rep, settings.network) }
			return serializeStoredCentralizedMarkets(settings.centralizedMarkets)
		},
		updateConnectivity: value => value,
		updateExecution: value => {
			executionRequests.push(value)
			throw new Error('Execution requires an active signer')
		},
		updateRuntimeLimits: async value => {
			settings = { ...settings, runtime: { ...settings.runtime, ...parseRuntimeLimitsRequest(value) } }
			queued.push('risk')
			if (holdRuntimeSave !== undefined) await holdRuntimeSave
			return serializeRuntimeLimits(settings.runtime)
		},
		updateSettlement: value => {
			settings = { ...settings, settlement: parseSettlementSettings(value) }
			queued.push('settlement')
			return settlementSettings(settings.settlement)
		},
		updateSigner: () => ({ wallet: undefined }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { page, window } = await mountDashboard(server, '/settings')
	const runtimeInput = (name: string) => {
		const found = element(window, 'runtime-form', window.HTMLFormElement).querySelector(`[name="${name}"]`)
		if (!(found instanceof window.HTMLInputElement)) throw new Error(`Missing runtime input ${name}`)
		return found
	}
	const settlementInput = (name: string) => {
		const found = element(window, 'settlement-form', window.HTMLFormElement).querySelector(`[name="${name}"]`)
		if (!(found instanceof window.HTMLInputElement)) throw new Error(`Missing settlement input ${name}`)
		return found
	}
	await waitFor(() => runtimeInput('maxTotalLockedWeth').value !== '', 'the saved risk limits to load')
	for (const id of ['runtime-fieldset', 'settlement-fieldset', 'execution-fieldset', 'market-fieldset']) expect(element(window, id, window.HTMLFieldSetElement).disabled).toBe(false)
	expect(runtimeInput('maxPositionNotionalWeth').value).toBe('5')
	expect(runtimeInput('maxTotalLockedWeth').value).toBe('10')
	expect(runtimeInput('maxConcurrentPositions').value).toBe('1')
	expect(runtimeInput('maxDailyGasSpendWeth').value).toBe('0.05')
	expect(runtimeInput('lifecycleGasReserveWeth').value).toBe('0.01')
	expect(runtimeInput('maxHedgeSlippageBps').value).toBe('50')
	expect(runtimeInput('logLookbackBlocks').value).toBe('256')
	expect(runtimeInput('pollMilliseconds').value).toBe('1000')
	expect(element(window, 'settlement-enabled', window.HTMLInputElement).checked).toBe(false)
	expect(settlementInput('settlementMinimumProfitWeth').value).toBe('0.001')
	expect(settlementInput('settlementMaxGasPriceNanoEth').value).toBe('50')
	expect(settlementInput('settlementRewardWithdrawThresholdEth').value).toBe('0.01')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).checked).toBe(false)
	// Usage beside the caps, the settlement queue in the panel summary, and the go-live checklist all read the snapshot.
	expect(element(window, 'usage-locked', window.HTMLElement).textContent).toBe('0 WETH / 10 WETH')
	expect(element(window, 'usage-positions', window.HTMLElement).textContent).toBe('0 / 1')
	expect(element(window, 'settlement-panel-summary', window.HTMLElement).textContent).toBe('Disabled · 0 reports awaiting settlement')
	const checklist = () => Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children, item => `${item.getAttribute('data-ready') ?? ''}:${item.querySelector('.readiness-label')?.textContent ?? ''}`)
	// No scan has inspected the chain yet, so the on-chain rows wait; pool coordinators are advisory and never block arming.
	expect(checklist()).toEqual(['false:Execution signer', 'true:Independent quorum RPCs', 'true:Trading venue', 'false:Executor', 'false:Canonical contracts', 'true:Delivery', 'false:Pool coordinators'])
	expect(Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children, item => item.getAttribute('data-advisory'))).toEqual([null, null, null, null, null, null, 'true'])
	expect(window.document.getElementById('manifest-configuration')).toBeNull()
	expect(window.document.getElementById('manifest-form')).toBeNull()
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Dry run · prerequisites missing')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).disabled).toBe(true)
	const marketRows = () => Array.from(element(window, 'market-source-rows', window.HTMLTableSectionElement).querySelectorAll('tr'))
	expect(marketRows()).toHaveLength(0)
	expect(element(window, 'market-sources-empty', window.HTMLElement).hidden).toBe(false)
	const marketInput = (name: string) => {
		const found = element(window, 'market-form', window.HTMLFormElement).querySelector(`[name="${name}"]`)
		if (!(found instanceof window.HTMLInputElement)) throw new Error(`Missing market input ${name}`)
		return found
	}
	expect(marketInput('minimumSourceCount').value).toBe('2')
	// Browser-side bounds mirror the parser so a rejected value never needs a round trip to explain itself.
	expect([marketInput('minimumSourceCount').min, marketInput('minimumSourceCount').max]).toEqual(['1', '100'])
	expect([marketInput('maximumObservationAgeMilliseconds').min, marketInput('maximumObservationAgeMilliseconds').max]).toEqual(['1000', '3600000'])
	expect([marketInput('requestTimeoutMilliseconds').min, marketInput('requestTimeoutMilliseconds').max]).toEqual(['250', '60000'])
	expect(window.document.querySelector('#settings-nav a[aria-current="true"]')?.getAttribute('data-settings-target')).toBe('settings-connect')
	expect(marketInput('minimumBidDepthEth').value).toBe('2')
	const minimumAskDepth = marketInput('minimumAskDepthEth')
	minimumAskDepth.value = '0.0000000000000000001'
	minimumAskDepth.dispatchEvent(new window.Event('input', { bubbles: true }))
	element(window, 'market-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await waitFor(() => element(window, 'market-status', window.HTMLElement).textContent !== 'Validating market sources…', 'the ask depth rejection')
	expect(window.document.querySelector('.operator-confirm-dialog') === null).toBe(true)
	expect(element(window, 'market-status', window.HTMLElement).textContent).toContain('centralizedMarkets.minimumAskDepthEth')
	minimumAskDepth.value = '2'
	minimumAskDepth.dispatchEvent(new window.Event('input', { bubbles: true }))
	const venueEnabled = element(window, 'venue-consensus-enabled', window.HTMLInputElement)
	const wasVenueEnabled = venueEnabled.checked
	venueEnabled.checked = true
	venueEnabled.dispatchEvent(new window.Event('change', { bubbles: true }))
	const venueDepth = element(window, 'market-form', window.HTMLFormElement).querySelector('[name="venue-dexProbeDepthEth"]')
	if (!(venueDepth instanceof window.HTMLInputElement)) throw new Error('Expected venue depth input')
	const savedVenueDepth = venueDepth.value
	venueDepth.value = '0.0000000000000000001'
	element(window, 'market-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await waitFor(() => element(window, 'market-status', window.HTMLElement).textContent !== 'Validating market sources…', 'the venue depth rejection')
	expect(window.document.querySelector('.operator-confirm-dialog') === null).toBe(true)
	expect(element(window, 'market-status', window.HTMLElement).textContent).toContain('centralizedMarkets.venueConsensus.dexProbeDepthEth')
	venueDepth.value = savedVenueDepth
	venueEnabled.checked = wasVenueEnabled
	venueEnabled.dispatchEvent(new window.Event('change', { bubbles: true }))
	expect(element(window, 'market-required', window.HTMLInputElement).checked).toBe(false)
	expect(element(window, 'venue-consensus-enabled', window.HTMLInputElement).checked).toBe(settings.centralizedMarkets.venueConsensus !== undefined)
	expect(window.document.querySelectorAll('#venue-dex-source-rows tr')).toHaveLength(settings.centralizedMarkets.venueConsensus?.dexSources.length ?? 0)

	// Save buttons stay disabled until an edit differs from the loaded values; the panel summary shows the unsaved state.
	const saveButton = (formId: string) => {
		const found = element(window, formId, window.HTMLFormElement).querySelector('button[type="submit"]')
		if (!(found instanceof window.HTMLButtonElement)) throw new Error(`Missing save button for ${formId}`)
		return found
	}
	const badges = (formId: string) => Array.from(window.document.querySelectorAll(`.settings-badges[data-form="${formId}"] .settings-badge`), badge => badge.textContent)
	expect(saveButton('runtime-form').disabled).toBe(true)
	expect(badges('runtime-form')).toEqual([])
	runtimeInput('maxTotalLockedWeth').value = '12.5'
	runtimeInput('maxTotalLockedWeth').dispatchEvent(new window.Event('input', { bubbles: true }))
	expect(saveButton('runtime-form').disabled).toBe(false)
	expect(badges('runtime-form')).toEqual(['Unsaved changes'])

	const submit = async (formId: string, statusId: string, pendingMessage: string) => {
		element(window, formId, window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
		if (formId === 'runtime-form' && Number(runtimeInput('maxPositionNotionalWeth').value) <= Number(runtimeInput('maxTotalLockedWeth').value)) await acceptOperatorDialog(window)
		if (formId === 'settlement-form' && settlementInput('settlementRewardWithdrawThresholdEth').value !== '0') await acceptOperatorDialog(window)
		if (formId === 'market-form') await acceptOperatorDialog(window)
		await page.waitUntilComplete()
		await waitFor(() => element(window, statusId, window.HTMLElement).textContent !== pendingMessage, `${formId} to finish saving`)
		return element(window, statusId, window.HTMLElement).textContent
	}

	runtimeInput('maxConcurrentPositions').value = '2'
	runtimeInput('logLookbackBlocks').value = '64'
	// While the save is in flight the form is still dirty, yet a re-evaluation (as every snapshot refresh performs) must not re-enable Save.
	let releaseRuntimeSave: (() => void) | undefined
	holdRuntimeSave = new Promise(resolve => {
		releaseRuntimeSave = resolve
	})
	element(window, 'runtime-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window)
	await waitFor(() => element(window, 'runtime-status', window.HTMLElement).textContent === 'Saving risk limits…', 'the risk limits save to start')
	expect(element(window, 'runtime-status', window.HTMLElement).textContent).toBe('Saving risk limits…')
	// The whole fieldset locks during the request, so a later edit cannot be replaced silently by the response.
	expect(element(window, 'runtime-fieldset', window.HTMLFieldSetElement).disabled).toBe(true)
	runtimeInput('maxTotalLockedWeth').dispatchEvent(new window.Event('input', { bubbles: true }))
	expect(saveButton('runtime-form').disabled).toBe(true)
	releaseRuntimeSave?.()
	holdRuntimeSave = undefined
	await waitFor(() => element(window, 'runtime-status', window.HTMLElement).textContent !== 'Saving risk limits…', 'the risk limits save to finish')
	expect(element(window, 'runtime-status', window.HTMLElement).textContent).toBe('Risk limits saved.')
	expect(element(window, 'runtime-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(settings.runtime.riskLimits.maxTotalLockedAttoWeth).toBe(125n * 10n ** 17n)
	expect(settings.runtime.riskLimits.maxConcurrentPositions).toBe(2)
	expect(settings.runtime.logLookbackBlocks).toBe(64n)
	expect(settings.runtime.execute).toBe(false)
	expect(saveButton('runtime-form').disabled).toBe(true)
	expect(badges('runtime-form')).toEqual(['Queued · next scan'])
	for (const [field, value, label] of [
		['maxHedgeSlippageBps', '75', 'Maximum hedge slippage'],
		['logLookbackBlocks', '32', 'Event lookback'],
		['pollMilliseconds', '5000', 'Poll interval'],
	] as const) {
		const previous = settings.runtime[field]
		runtimeInput(field).value = value
		runtimeInput(field).dispatchEvent(new window.Event('input', { bubbles: true }))
		element(window, 'runtime-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
		const review = await operatorDialogText(window)
		expect(review).toContain(label)
		const unit = { logLookbackBlocks: 'blocks', maxHedgeSlippageBps: 'bps', pollMilliseconds: 'ms' }[field]
		expect(review).toContain(`${previous} ${unit}→${value} ${unit}`)
		expect(settings.runtime[field]).toBe(previous)
		await acceptOperatorDialog(window)
		await page.waitUntilComplete()
		// Wait for the client save to finish, not only the server write: its response reloads every input, which would otherwise overwrite the next edit.
		// The pending status is set before the request, so once the server holds the new value, "saved" can only come from this save.
		await waitFor(() => settings.runtime[field] !== previous && element(window, 'runtime-status', window.HTMLElement).textContent === 'Risk limits saved.', `the ${field} save`)
		expect(element(window, 'runtime-status', window.HTMLElement).textContent).toBe('Risk limits saved.')
		expect(settings.runtime[field]).toBe(field === 'pollMilliseconds' ? Number(value) : BigInt(value))
	}
	runtimeInput('maxHedgeSlippageBps').value = ''
	element(window, 'runtime-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await waitFor(() => element(window, 'runtime-status', window.HTMLElement).textContent.startsWith('Maximum hedge slippage'), 'the hedge slippage rejection')
	expect(element(window, 'runtime-status', window.HTMLElement).textContent).toBe('Maximum hedge slippage must be a whole number from 0 to 1000 bps.')
	expect(settings.runtime.maxHedgeSlippageBps).toBe(75n)
	runtimeInput('maxHedgeSlippageBps').value = '75'
	runtimeInput('maxPositionNotionalWeth').value = '20'
	runtimeInput('maxPositionNotionalWeth').dispatchEvent(new window.Event('input', { bubbles: true }))
	expect(await submit('runtime-form', 'runtime-status', 'Saving risk limits…')).toBe('Maximum position notional cannot exceed maximum total locked.')
	expect(settings.runtime.riskLimits.maxPositionNotionalAttoWeth).toBe(5n * 10n ** 18n)
	expect(saveButton('runtime-form').disabled).toBe(false)

	element(window, 'settlement-enabled', window.HTMLInputElement).checked = true
	settlementInput('settlementMaxGasPriceNanoEth').value = '30'
	expect(await submit('settlement-form', 'settlement-status', 'Saving settlement…')).toBe('Settlement enabled.')
	expect(settings.settlement).toEqual({ enabled: true, maxGasPriceAttoEthPerGas: 30n * 10n ** 9n, minimumProfitAttoWeth: 10n ** 15n, rewardWithdrawThresholdAttoEth: 10n ** 16n })
	expect(element(window, 'settlement-enabled', window.HTMLInputElement).checked).toBe(true)
	// The running bot still reports the old value until the boundary, so the summary names the saved switch instead.
	await waitFor(() => element(window, 'settlement-panel-summary', window.HTMLElement).textContent.startsWith('Enabling'), 'the settlement summary to show the saved switch')
	expect(element(window, 'settlement-panel-summary', window.HTMLElement).textContent).toBe('Enabling at the next scan · 0 reports awaiting settlement')
	settlementInput('settlementRewardWithdrawThresholdEth').value = '0'
	expect(await submit('settlement-form', 'settlement-status', 'Saving settlement…')).toBe('Reward withdraw threshold must be from 0.000000000000000001 to 100 ETH.')
	expect(settings.settlement.rewardWithdrawThresholdAttoEth).toBe(10n ** 16n)

	// The switch is locked while prerequisites are missing; a direct submit is still rejected by the bot and reset.
	element(window, 'execution-enabled', window.HTMLInputElement).checked = true
	expect(await submit('execution-form', 'execution-status', 'Saving execution mode…')).toBe('Execution requires an active signer')
	expect(executionRequests).toEqual([{ execute: true }])
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Dry run · prerequisites missing')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).checked).toBe(false)

	// The source table and thresholds rebuild the stored document; the bot binds the asset identity to the chain.
	element(window, 'market-source-add', window.HTMLButtonElement).click()
	expect(marketRows()).toHaveLength(1)
	expect(element(window, 'market-sources-empty', window.HTMLElement).hidden).toBe(true)
	expect(saveButton('market-form').disabled).toBe(false)
	const rowInput = (name: string) => {
		const found = marketRows()[0]?.querySelector(`[name="${name}"]`)
		if (!(found instanceof window.HTMLInputElement)) throw new Error(`Missing source input ${name}`)
		return found
	}
	rowInput('sourceExchangeId').value = 'kraken'
	rowInput('sourceExchangeId').dispatchEvent(new window.Event('input', { bubbles: true }))
	expect(marketRows()[0]?.querySelector('button')?.getAttribute('aria-label')).toBe('Remove kraken')
	rowInput('sourceRepMarket').value = 'REP/USDC'
	rowInput('sourceEthMarket').value = 'ETH/USDC'
	marketInput('minimumSourceCount').value = '1'
	element(window, 'market-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	const sourceReview = await operatorDialogText(window)
	expect(sourceReview).toContain('Source 1 · Exchange ID—→kraken')
	expect(sourceReview).toContain('Source 1 · REP market—→REP/USDC')
	await acceptOperatorDialog(window)
	await page.waitUntilComplete()
	await waitFor(() => element(window, 'market-status', window.HTMLElement).textContent !== 'Validating market sources…', 'the market sources save to finish')
	expect(element(window, 'market-status', window.HTMLElement).textContent).toBe('Market sources saved.')
	expect(settings.centralizedMarkets.sources).toEqual([{ ethMarket: 'ETH/USDC', exchangeId: 'kraken', repMarket: 'REP/USDC' }])
	expect(settings.centralizedMarkets.minimumSourceCount).toBe(1)
	expect(settings.centralizedMarkets.assetAddress).toBe(settings.deployment.rep)
	expect(marketRows()).toHaveLength(1)
	expect(saveButton('market-form').disabled).toBe(true)
	rowInput('sourceEthMarket').value = ''
	expect(await submit('market-form', 'market-status', 'Validating market sources…')).toBe('centralizedMarkets.sources[0].ethMarket must be ETH/USDC')
	expect(settings.centralizedMarkets.sources[0]?.ethMarket).toBe('ETH/USDC')
	element(window, 'venue-consensus-enabled', window.HTMLInputElement).checked = true
	element(window, 'venue-consensus-enabled', window.HTMLInputElement).dispatchEvent(new window.Event('change', { bubbles: true }))
	expect(await submit('market-form', 'market-status', 'Validating market sources…')).not.toBe('Market sources saved.')
	const removeButton = marketRows()[0]?.querySelector('button')
	if (!(removeButton instanceof window.HTMLButtonElement)) throw new Error('Missing remove button')
	removeButton.click()
	expect(marketRows()).toHaveLength(0)
	expect(element(window, 'market-sources-empty', window.HTMLElement).hidden).toBe(false)
})

test('browsing the universe explorer leaves the approvals form clean, and a changed approval is reviewed before it is saved', async () => {
	const { requests, server } = reviewFixture()
	const { triggerRefresh, window } = await mountDashboard(server, '/settings')
	await settingsLoaded(window)
	triggerRefresh()
	const explorer = element(window, 'approved-universes', window.HTMLElement)
	await waitFor(() => explorer.querySelector('.ue-approve') !== null, 'the universe approvals')
	expect(explorer.querySelector('.ue-approve')).not.toBeNull()
	expect(panelBadges(window, 'tokens-form')).toEqual([])

	// Searching, filtering, and expanding only browse the tree; none of them is an edit to save.
	const search = explorer.querySelector('.ue-search')
	const filter = explorer.querySelector('.ue-filter')
	if (!(search instanceof window.HTMLInputElement) || !(filter instanceof window.HTMLSelectElement)) throw new Error('Missing universe explorer controls')
	search.value = '11'
	search.dispatchEvent(new window.Event('input', { bubbles: true }))
	filter.value = 'approved'
	filter.dispatchEvent(new window.Event('input', { bubbles: true }))
	filter.dispatchEvent(new window.Event('change', { bubbles: true }))
	triggerRefresh()
	await Bun.sleep(30)
	expect(panelBadges(window, 'tokens-form')).toEqual([])
	expect(saveButton(window, 'tokens-form').disabled).toBe(true)
	search.value = ''
	search.dispatchEvent(new window.Event('input', { bubbles: true }))
	filter.value = 'all'
	filter.dispatchEvent(new window.Event('input', { bubbles: true }))

	const approval = Array.from(explorer.querySelectorAll('.ue-approve')).find(input => input instanceof window.HTMLInputElement && input.value === '11')
	if (!(approval instanceof window.HTMLInputElement)) throw new Error('Missing universe 11 approval')
	approval.checked = true
	approval.dispatchEvent(new window.Event('change', { bubbles: true }))
	await waitFor(() => !saveButton(window, 'tokens-form').disabled, 'the universe approval edit')
	expect(panelBadges(window, 'tokens-form')).toEqual(['Unsaved changes'])

	element(window, 'tokens-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	const review = await operatorDialogText(window)
	expect(review).toContain('Review approved universes')
	expect(review).toContain('Universe 11Not approved→Approved')
	expect(requests.universes).toEqual([])
	await acceptOperatorDialog(window)
	await waitFor(() => element(window, 'tokens-status', window.HTMLElement).textContent === 'Universe approvals saved.', 'the universe approvals save')
	expect(element(window, 'tokens-status', window.HTMLElement).textContent).toBe('Universe approvals saved.')
	expect(requests.universes).toEqual([['0', '11']])
	expect(saveButton(window, 'tokens-form').disabled).toBe(true)

	// The read-only operator file view follows the save instead of showing the file from before it.
	const savedFile = () => JSON.stringify(Reflect.get(JSON.parse(element(window, 'configuration-json', window.HTMLTextAreaElement).value), 'approvedUniverses'))
	await waitFor(() => savedFile() === '["0","11"]', 'the saved approvals in the operator file view')
	expect(savedFile()).toBe('["0","11"]')
})

test('reloading the configuration asks before discarding unsaved edits, and field mistakes are named before anything is sent', async () => {
	const { requests, server } = reviewFixture()
	const { page, window } = await mountDashboard(server, '/settings')
	await settingsLoaded(window)
	const blocks = window.document.querySelector('[name="minimumRemainingBlocks"]')
	if (!(blocks instanceof window.HTMLInputElement)) throw new Error('Missing minimum remaining blocks input')
	const saved = blocks.value
	blocks.value = '010'
	blocks.dispatchEvent(new window.Event('input', { bubbles: true }))
	expect(panelBadges(window, 'strategy-form')).toEqual(['Unsaved changes'])

	// A number input accepts `010`, which the bot stores as an integer string and rejects; the form says so itself.
	element(window, 'strategy-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await page.waitUntilComplete()
	await waitFor(() => element(window, 'form-status', window.HTMLElement).textContent !== 'Saving strategy…', 'the strategy rejection')
	expect(element(window, 'form-status', window.HTMLElement).textContent).toBe('Minimum remaining blocks must be a whole number written in plain digits, such as 12.')
	expect(requests.strategy).toEqual([])

	const reload = element(window, 'reload-configuration-button', window.HTMLButtonElement)
	reload.click()
	expect(await operatorDialogText(window)).toContain('Unsaved edits will be lost in: Strategy.')
	const cancel = window.document.querySelector('.operator-confirm-dialog .dialog-actions button[type="button"]')
	if (!(cancel instanceof window.HTMLButtonElement)) throw new Error('Missing cancel button')
	cancel.click()
	await Bun.sleep(30)
	expect(blocks.value).toBe('010')
	expect(panelBadges(window, 'strategy-form')).toEqual(['Unsaved changes'])

	reload.click()
	await acceptOperatorDialog(window)
	await waitFor(() => blocks.value === saved, 'the discarded strategy edit')
	expect(blocks.value).toBe(saved)
	await settingsLoaded(window)
	expect(panelBadges(window, 'strategy-form')).toEqual([])

	// With nothing unsaved the reload needs no confirmation.
	reload.click()
	await Bun.sleep(30)
	expect(window.document.querySelector('.operator-confirm-dialog')).toBeNull()
	await settingsLoaded(window)

	// Private delivery without a relay is refused in the form; leaving private relays for the public mempool is reviewed.
	const mode = element(window, 'submission-mode', window.HTMLSelectElement)
	const relays = element(window, 'relay-urls', window.HTMLTextAreaElement)
	const submitSubmission = () => element(window, 'submission-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	const submissionStatus = async (pending: string) => {
		await page.waitUntilComplete()
		await waitFor(() => element(window, 'submission-status', window.HTMLElement).textContent !== pending, 'the submission form outcome')
		return element(window, 'submission-status', window.HTMLElement).textContent
	}
	mode.value = 'private'
	relays.value = ''
	submitSubmission()
	expect(await submissionStatus('Saving submission…')).toBe('Private delivery requires at least one relay URL.')
	expect(requests.submission).toEqual([])
	relays.value = 'https://relay.example/'
	submitSubmission()
	await acceptOperatorDialog(window)
	expect(await submissionStatus('Saving submission…')).toBe('Submission settings saved.')
	mode.value = 'public'
	submitSubmission()
	const review = await operatorDialogText(window)
	expect(review).toContain('Public mempool delivery shows every entry transaction to other searchers')
	expect(review).toContain('private→public')
	expect(requests.submission).toHaveLength(1)
	await acceptOperatorDialog(window)
	await waitFor(() => requests.submission.length >= 2, 'the second submission request')
	expect(requests.submission.at(-1)).toEqual({ minimumBundleRelaySuccesses: 1, mode: 'public', relayUrls: ['https://relay.example/'] })
	expect(await submissionStatus('Saving submission…')).toBe('Submission settings saved.')
})
