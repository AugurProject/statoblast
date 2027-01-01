import { canonicalExecutorIdentity } from '#execution/executor-identity'
import { afterEach, expect, test } from 'bun:test'
import { acceptOperatorDialog, element, operatorDialogText } from '../support/dashboard-elements.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot, type OperatorState, type QueuedSettingsSection } from '#state/operator-state'
import example from '../../config/operator.example.json'
import { parseOperatorSettings, serializeOperatorSettings } from '#config/settings-store'
import { mergeStoredDeploymentUpdate } from '#config/deployment-settings'
import { requiredDeploymentRoles } from '#config/deployment-roles'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { operatorState, address, releaseDashboards, mountDashboard } from '../support/dashboard-page.ts'

afterEach(releaseDashboards)

test('go-live checklist unlocks the switch once every prerequisite holds, reports the armed state, and the RPC form carries quorum URLs', async () => {
	let settings = parseOperatorSettings({
		...example,
		connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: ['https://quorum-one.example/', 'https://quorum-two.example/'], readRpcUrl: 'https://rpc.example/', rpcQuorum: 2 },
		network: 'sepolia',
		networkConfigured: true,
	})
	const queued: QueuedSettingsSection[] = []
	let execute = false
	const connectivityRequests: unknown[] = []
	const deploymentRequests: unknown[] = []
	let holdConnectivity: Promise<void> | undefined
	const executor = canonicalExecutorIdentity().address
	// The running V3-only profile has been inspected once; the V3 router is the only contract still missing.
	const inspectedContracts = (routerDeployed: boolean) => requiredDeploymentRoles({ v2: false, v3: true, v4: false }).map(role => ({ address, deployed: routerDeployed || role !== 'uniswap-router', role }))
	let canonicalDeployments: OperatorState['canonicalDeployments'] = { contracts: inspectedContracts(false), executorDeployed: false }
	const snapshot = () =>
		operatorSnapshot(
			{ ...operatorState(), canonicalDeployments },
			settings.strategy,
			settings.submission,
			settings.connectivity,
			{
				deployment: settings.deployment,
				execute,
				executor,
				expectedChainId: 11_155_111,
				explorerUrl: 'https://sepolia.etherscan.io',
				network: 'sepolia',
				networkConfigured: true,
				openOracle: settings.deployment.openOracle,
				queuedSigner: undefined,
				savedWallet: undefined,
				wallet: address,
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
		deployExecutor: () => {
			canonicalDeployments = { contracts: inspectedContracts(true), executorDeployed: true }
			return { address: executor, alreadyDeployed: false, transactionHash: undefined }
		},
		predictExecutor: () => ({ address: executor, salt: '0x0' }),
		// Mirrors the bot's serialized settings queue: the connectivity write lands first and a later save reads it.
		updateConnectivity: async value => {
			connectivityRequests.push(value)
			if (typeof value !== 'object' || value === null || !('quorumRpcUrls' in value) || !Array.isArray(value.quorumRpcUrls)) throw new Error('Expected quorum RPC URLs')
			const quorumRpcUrls = value.quorumRpcUrls.map(String)
			settings = { ...settings, connectivity: { ...settings.connectivity, quorumRpcUrls } }
			queued.push('connectivity', 'universes')
			if (holdConnectivity !== undefined) await holdConnectivity
			return { connectivity: { publicRpcUrls: settings.connectivity.publicRpcUrls, readRpcUrl: settings.connectivity.readRpcUrl }, network: 'sepolia', quorumRpcUrls, rpcQuorum: 2 }
		},
		updateDeployment: async value => {
			deploymentRequests.push(value)
			if (holdConnectivity !== undefined) await holdConnectivity
			settings = { ...settings, deployment: mergeStoredDeploymentUpdate(settings.deployment, value, 'sepolia') }
			queued.push('deployment')
			return settings.deployment
		},
		updateExecution: value => {
			if (typeof value !== 'object' || value === null || !('execute' in value) || typeof value.execute !== 'boolean') throw new Error('Expected execute')
			settings = { ...settings, paused: true, runtime: { ...settings.runtime, execute: value.execute } }
			// The bot keeps reporting live until the boundary, so only an enable flips the snapshot immediately.
			if (value.execute) execute = true
			queued.push('execution')
			return { execute: value.execute }
		},
		updateSigner: () => ({ wallet: address }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { page, window } = await mountDashboard(server, '/settings')
	const checklistReady = () => Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children, item => item.getAttribute('data-ready'))
	const checklistDetail = (label: string) =>
		Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children)
			.find(item => item.querySelector('.readiness-label')?.textContent === label)
			?.querySelector('strong')?.textContent
	await waitFor(() => checklistReady().length !== 0, 'the go-live checklist')
	// The saved settings are complete, but the scan found no executor bytecode, so the switch stays locked until it is deployed.
	expect(checklistReady()).toEqual(['true', 'true', 'true', 'false', 'false', 'true', 'false'])
	expect(checklistDetail('Executor')).toBe('Deploy it under Venues and executor')
	expect(checklistDetail('Canonical contracts')).toBe('Missing Uniswap V3 router')
	expect(checklistDetail('Pool coordinators')).toBe('None discovered · optional')
	// The advisory row is announced as optional, not as a missing prerequisite.
	expect(Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children, item => item.querySelector('.visually-hidden')?.textContent)).toEqual([' ready', ' ready', ' ready', ' missing', ' missing', ' ready', ' optional'])
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Dry run · prerequisites missing')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).disabled).toBe(true)
	element(window, 'create2-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window, 'DEPLOY EXECUTOR')
	await page.waitUntilComplete()
	await waitFor(() => element(window, 'create2-status', window.HTMLElement).textContent.startsWith('Deployed'), 'the executor deployment to finish')
	expect(element(window, 'create2-status', window.HTMLElement).textContent).toBe(`Deployed ${executor} in transaction unknown.`)
	await waitFor(() => checklistDetail('Executor') === `${executor.slice(0, 8)}…${executor.slice(-6)}`, 'the deployed executor in the checklist')
	expect(checklistReady()).toEqual(['true', 'true', 'true', 'true', 'true', 'true', 'false'])
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Dry run · ready to go live')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).disabled).toBe(false)
	expect(element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).value).toBe('https://quorum-one.example/\nhttps://quorum-two.example/')

	const submit = async (formId: string, statusId: string, pendingPrefix: string) => {
		element(window, formId, window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
		// Endpoint changes are reviewed before the bot checks and saves them.
		if (formId === 'connectivity-form') {
			expect(await operatorDialogText(window)).toContain('https://quorum-two.example/→https://quorum-three.example/')
			expect(connectivityRequests).toEqual([])
			await acceptOperatorDialog(window)
		}
		await page.waitUntilComplete()
		await waitFor(() => !element(window, statusId, window.HTMLElement).textContent.startsWith(pendingPrefix), `${formId} to finish saving`)
		return element(window, statusId, window.HTMLElement).textContent
	}
	element(window, 'execution-enabled', window.HTMLInputElement).checked = true
	expect(await submit('execution-form', 'execution-status', 'Saving execution mode…')).toBe('Live execution saved.')
	expect(settings.runtime.execute).toBe(true)
	await waitFor(() => element(window, 'execution-mode-summary', window.HTMLElement).textContent.startsWith('Armed'), 'the armed execution summary')
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Armed · bot paused')
	expect(Array.from(window.document.querySelectorAll('.settings-badges[data-form="execution-form"] .settings-badge'), badge => badge.textContent)).toEqual(['Queued · next scan'])
	// Queuing a switch back to dry run on a live operator is not an armed state.
	element(window, 'execution-enabled', window.HTMLInputElement).checked = false
	expect(await submit('execution-form', 'execution-status', 'Saving execution mode…')).toBe('Dry-run mode saved.')
	await waitFor(() => element(window, 'execution-mode-summary', window.HTMLElement).textContent.startsWith('Live'), 'the queued return to dry run')
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Live · dry run at the next scan')

	element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).value = 'https://quorum-one.example/\nhttps://quorum-three.example/'
	expect(await submit('connectivity-form', 'connectivity-status', 'Checking every endpoint')).toBe('Chain and RPCs passed validation and were saved.')
	expect(connectivityRequests).toEqual([{ connectivity: { publicRpcUrls: ['https://rpc.example/'], readRpcUrl: 'https://rpc.example/' }, network: 'sepolia', quorumRpcUrls: ['https://quorum-one.example/', 'https://quorum-three.example/'], rpcQuorum: 2 }])
	expect(settings.connectivity.quorumRpcUrls).toEqual(['https://quorum-one.example/', 'https://quorum-three.example/'])
	expect(element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).value).toBe('https://quorum-one.example/\nhttps://quorum-three.example/')
	await waitFor(() => window.document.querySelectorAll('.settings-badges[data-form="connectivity-form"] .settings-badge').length !== 0, 'the queued RPC badge')

	// A venue save that overlaps a slow RPC save must not resurrect the previous quorum URLs:
	// each form sends only its own fields.
	let releaseConnectivity: (() => void) | undefined
	holdConnectivity = new Promise(resolve => {
		releaseConnectivity = resolve
	})
	element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).value = 'https://quorum-four.example/\nhttps://quorum-five.example/'
	element(window, 'connectivity-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window)
	await waitFor(() => connectivityRequests.length === 2, 'the held connectivity save')
	element(window, 'deployment-v4-enabled', window.HTMLInputElement).checked = true
	element(window, 'deployment-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window)
	await waitFor(() => element(window, 'deployment-status', window.HTMLElement).textContent.includes('Operator settings changed'), 'the stale venue save to be refused')
	expect(deploymentRequests).toHaveLength(0)
	expect(element(window, 'deployment-status', window.HTMLElement).textContent).toContain('Operator settings changed')
	releaseConnectivity?.()
	holdConnectivity = undefined
	await waitFor(() => element(window, 'connectivity-status', window.HTMLElement).textContent.startsWith('Chain and RPCs passed'), 'the held connectivity save to finish')
	// The stale form must be reviewed again against the new revision.
	element(window, 'deployment-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window)
	await waitFor(() => element(window, 'deployment-status', window.HTMLElement).textContent === 'Venues saved.', 'the reviewed venue save')
	expect(deploymentRequests.at(-1)).toEqual({ uniswapV2Enabled: true, uniswapV3Enabled: true, uniswapV4Enabled: true })
	expect(element(window, 'deployment-status', window.HTMLElement).textContent).toBe('Venues saved.')
	expect(settings.connectivity.quorumRpcUrls).toEqual(['https://quorum-four.example/', 'https://quorum-five.example/'])
	expect(settings.deployment.uniswapV4Enabled).toBe(true)
	expect(element(window, 'quorum-rpc-urls', window.HTMLTextAreaElement).value).toBe('https://quorum-four.example/\nhttps://quorum-five.example/')
	expect(element(window, 'deployment-v4-enabled', window.HTMLInputElement).checked).toBe(true)
	expect(Array.from(window.document.querySelectorAll('.settings-badges[data-form="deployment-form"] .settings-badge'), badge => badge.textContent)).toEqual(['Queued · next scan'])
	// The saved V4 venue needs contracts the last scan never inspected, so the verified V3-only inspection no longer unlocks arming.
	expect(checklistDetail('Canonical contracts')).toBe('Waiting for the next scan')
	expect(checklistReady()).toEqual(['true', 'true', 'true', 'true', 'false', 'true', 'false'])
	expect(element(window, 'execution-mode-summary', window.HTMLElement).textContent).toBe('Live · dry run at the next scan')
	expect(element(window, 'execution-enabled', window.HTMLInputElement).disabled).toBe(true)
	// The universe form has no controls of its own, yet it joins the same clean/queued model as every other panel.
	expect(Array.from(window.document.querySelectorAll('.settings-badges[data-form="tokens-form"] .settings-badge'), badge => badge.textContent)).toEqual(['Queued · next scan'])
	const universeSave = element(window, 'tokens-form', window.HTMLFormElement).querySelector('button[type="submit"]')
	if (!(universeSave instanceof window.HTMLButtonElement)) throw new Error('Missing universe save button')
	expect(universeSave.disabled).toBe(true)
})
