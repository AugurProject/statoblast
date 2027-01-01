import { afterEach, expect, test } from 'bun:test'
import { acceptOperatorDialog, element } from '../support/dashboard-elements.ts'
import { waitFor } from '../../../shared/tests/support/wait-for.ts'
import { getAddress } from '@zoltar/bot-shared/ethereum'
import { startDashboardServer } from '#dashboard/dashboard-server'
import { operatorSnapshot } from '#state/operator-state'
import example from '../../config/operator.example.json'
import { parseOperatorSettings, serializeOperatorSettings } from '#config/settings-store'
import { validateSubmissionSettings } from '#execution/transaction-submission'
import { address, releaseDashboards, operatorState, mountDashboard, reviewFixture, settingsLoaded } from '../support/dashboard-page.ts'

afterEach(releaseDashboards)

test('pending executor deployment recovery owns the overview notice, the executor form, and the resume refusal until it is reconciled', async () => {
	const settings = parseOperatorSettings({
		...example,
		connectivity: { publicRpcUrls: ['https://rpc.example/'], quorumRpcUrls: [], readRpcUrl: 'https://rpc.example/' },
		network: 'sepolia',
		networkConfigured: true,
	})
	const transactionHash = `0x${'ab'.repeat(32)}` as const
	let recovery: { transactionHash: typeof transactionHash } | undefined = { transactionHash }
	// The bot refuses from its on-disk journal, which it can see before the dashboard's next poll reports the recovery.
	let refusal: string | undefined = 'Recover the pending executor deployment before resuming execution'
	let paused = true
	const pauseRequests: boolean[] = []
	const snapshot = () =>
		operatorSnapshot({ ...operatorState(), paused, status: paused ? 'paused' : 'running' }, settings.strategy, settings.submission, settings.connectivity, {
			deployment: settings.deployment,
			execute: false,
			executor: address,
			executorDeploymentRecovery: recovery,
			expectedChainId: 11_155_111,
			explorerUrl: 'https://sepolia.etherscan.io',
			network: 'sepolia',
			networkConfigured: true,
			openOracle: settings.deployment.openOracle,
			queuedSigner: undefined,
			savedWallet: undefined,
			wallet: address,
		})
	const server = startDashboardServer(0, {
		getConfiguration: () => ({ configuration: serializeOperatorSettings(settings), effectiveRpcQuorum: settings.connectivity.rpcQuorum, revision: 'fixture' }),
		getSnapshot: snapshot,
		hostname: '127.0.0.1',
		isNetworkConfigured: () => true,
		setPaused: paused => {
			pauseRequests.push(paused)
			if (!paused && refusal !== undefined) throw new Error(refusal)
		},
		deployExecutor: () => {
			recovery = undefined
			refusal = undefined
			return { address, alreadyDeployed: true, transactionHash }
		},
		predictExecutor: () => ({ address, salt: `0x${'00'.repeat(32)}` }),
		updateConnectivity: value => value,
		updateSigner: () => ({ wallet: address }),
		updateStrategy: () => snapshot().settings,
		updateSubmission: value => validateSubmissionSettings(value),
	})
	const { page, triggerRefresh, window } = await mountDashboard(server, '/overview')
	const noticeTitle = element(window, 'notice-title', window.HTMLElement)
	const noticeCopy = element(window, 'notice-copy', window.HTMLElement)
	const executorRecovery = element(window, 'create2-recovery', window.HTMLElement)
	await waitFor(() => noticeTitle.textContent === 'Executor deployment recovery required', 'the executor recovery notice')
	expect(noticeTitle.textContent).toBe('Executor deployment recovery required')
	expect(noticeCopy.textContent).toContain(`Executor deployment ${transactionHash.slice(0, 10)}…${transactionHash.slice(-8)}`)
	expect(noticeCopy.textContent).toContain('Run Deploy predictable executor under Settings › Venues and executor with the same signer')
	expect(element(window, 'notice', window.HTMLElement).dataset['tone']).toBe('danger')
	expect(executorRecovery.hidden).toBe(false)
	expect(element(window, 'create2-recovery-copy', window.HTMLElement).textContent).toBe(
		`The executor deployment was signed but its receipt was never confirmed. Deploying again with the same signer confirms or rebroadcasts it; Resume stays blocked until then. Transaction ${transactionHash.slice(0, 8)}…${transactionHash.slice(-6)}`,
	)
	const recoveryTransaction = element(window, 'create2-recovery-copy', window.HTMLElement).querySelector('a')
	expect(recoveryTransaction?.getAttribute('href')).toBe(`https://sepolia.etherscan.io/tx/${transactionHash}`)
	expect(recoveryTransaction?.getAttribute('title')).toBe(transactionHash)
	const executorReadiness = () => Array.from(element(window, 'execution-checklist', window.HTMLUListElement).children).find(item => item.querySelector('.readiness-label')?.textContent === 'Executor')
	await waitFor(() => executorReadiness() !== undefined, 'the executor readiness row')
	expect(executorReadiness()?.getAttribute('data-ready')).toBe('false')
	expect(executorReadiness()?.querySelector('strong')?.textContent).toBe('Recover the pending deployment under Venues and executor')

	// The refused resume names the recovery step and stays on the notice across later polls instead of reverting to "Bot paused".
	const pauseButton = element(window, 'pause-button', window.HTMLButtonElement)
	expect(pauseButton.disabled).toBe(false)
	pauseButton.click()
	await waitFor(() => noticeTitle.textContent === 'Unable to change bot state', 'the resume refusal')
	expect(pauseRequests).toEqual([false])
	const refusalCopy = 'Recover the pending executor deployment before resuming execution. Run Deploy predictable executor under Settings › Venues and executor with the same signer to confirm or rebroadcast it.'
	expect(noticeTitle.textContent).toBe('Unable to change bot state')
	expect(noticeCopy.textContent).toBe(refusalCopy)
	triggerRefresh()
	await page.waitUntilComplete()
	await Bun.sleep(20)
	expect(noticeTitle.textContent).toBe('Unable to change bot state')
	expect(noticeCopy.textContent).toBe(refusalCopy)

	// Reconciling the deployment from another dashboard client retires the refusal on the next poll; the snapshot notice takes over and every recovery surface clears.
	recovery = undefined
	refusal = undefined
	triggerRefresh()
	await page.waitUntilComplete()
	await waitFor(() => noticeTitle.textContent !== 'Unable to change bot state', 'the resume refusal to clear')
	expect(noticeTitle.textContent).toBe('Bot paused')
	expect(executorRecovery.hidden).toBe(true)
	expect(executorReadiness()?.querySelector('strong')?.textContent).toBe('Waiting for the first scan')

	// A refusal that lands before the poll reports the journal is kept until a poll has shown the recovery and a later one shows it cleared.
	refusal = 'Recover the pending executor deployment before resuming execution'
	pauseButton.click()
	await waitFor(() => noticeTitle.textContent === 'Unable to change bot state', 'the second resume refusal')
	expect(pauseRequests).toEqual([false, false])
	expect(noticeCopy.textContent).toBe(refusalCopy)
	triggerRefresh()
	await page.waitUntilComplete()
	await Bun.sleep(20)
	expect(noticeTitle.textContent).toBe('Unable to change bot state')

	// Deploying from this page clears that refusal even though no poll ever showed the journal, so a later poll cannot revive it.
	element(window, 'create2-form', window.HTMLFormElement).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
	await acceptOperatorDialog(window, 'DEPLOY EXECUTOR')
	await page.waitUntilComplete()
	await waitFor(() => noticeTitle.textContent !== 'Unable to change bot state', 'the deployment to clear the refusal')
	expect(element(window, 'create2-status', window.HTMLElement).textContent).toBe(`Verified existing executor at ${address}.`)
	expect(noticeTitle.textContent).toBe('Bot paused')
	expect(executorRecovery.hidden).toBe(true)
	triggerRefresh()
	await page.waitUntilComplete()
	await Bun.sleep(20)
	expect(noticeTitle.textContent).toBe('Bot paused')

	pauseButton.click()
	await waitFor(() => pauseRequests.length >= 3, 'the third resume request')
	await page.waitUntilComplete()
	expect(pauseRequests).toEqual([false, false, false])
	expect(noticeTitle.textContent).toBe('Bot paused')

	// Any refusal retires once a poll shows the requested run state applied after all, for example by another client.
	refusal = 'Configure the chain and RPC endpoints before resuming'
	pauseButton.click()
	await waitFor(() => noticeTitle.textContent === 'Unable to change bot state', 'the RPC setup refusal')
	expect(noticeCopy.textContent).toBe('Configure the chain and RPC endpoints before resuming')
	triggerRefresh()
	await page.waitUntilComplete()
	await Bun.sleep(20)
	expect(noticeTitle.textContent).toBe('Unable to change bot state')
	paused = false
	triggerRefresh()
	await page.waitUntilComplete()
	await waitFor(() => noticeTitle.textContent !== 'Unable to change bot state', 'the applied run state to clear the refusal')
	// The fixture has no completed poll yet, so the snapshot's own readiness notice takes over instead of the refusal.
	expect(noticeTitle.textContent).toBe('Operator not ready')
})

test('the resume readiness check follows each poll, names a queued signer, survives a failed poll, and a refused resume leaves the dashboard connected', async () => {
	const { failures, fixed, requests, server } = reviewFixture()
	const queued = getAddress('0x00000000000000000000000000000000000000aa')
	fixed.execute = true
	fixed.queuedSigner = { kind: 'apply', address: queued }
	const { triggerRefresh, window } = await mountDashboard(server, '/settings')
	await settingsLoaded(window)
	const dialog = element(window, 'resume-dialog', window.HTMLElement)
	const rows = () => Array.from(element(window, 'resume-preflight', window.HTMLElement).children, item => item.textContent)
	const signerRow = () => rows().find(row => row.startsWith('Execution signer'))
	element(window, 'pause-button', window.HTMLButtonElement).click()
	expect(dialog.hasAttribute('open')).toBe(true)
	// The signer that will sign after resuming is the queued one, not the absent active signer.
	expect(signerRow()).toContain('queued for the next scan · no active signer')
	expect(signerRow()).toContain('0x000000')

	// The scan boundary applies the signer while the dialog is open; the open dialog shows the new fact.
	fixed.queuedSigner = undefined
	fixed.wallet = queued
	triggerRefresh()
	await waitFor(() => signerRow()?.includes('queued') !== true, 'the applied signer in the open dialog')
	expect(signerRow()).not.toContain('queued')
	expect(rows()[0]).toBe('ModeLive execution')

	// One failed poll keeps the check open, says the facts are stale, and locks Resume until the next successful poll.
	failures.state = true
	triggerRefresh()
	await waitFor(() => (rows()[0] ?? '').startsWith('Dashboard state'), 'the stale state row')
	expect(dialog.hasAttribute('open')).toBe(true)
	expect(rows()[0]).toContain('Stale')
	expect(element(window, 'confirm-resume', window.HTMLButtonElement).disabled).toBe(true)
	failures.state = false
	triggerRefresh()
	await waitFor(() => !element(window, 'confirm-resume', window.HTMLButtonElement).disabled, 'Resume to unlock after a successful poll')
	expect(rows()[0]).toBe('ModeLive execution')

	// A refusal from the bot is not a lost connection: the check closes, the notice explains, and Settings stay editable.
	failures.paused = new Error('Recover the pending executor deployment before resuming execution')
	element(window, 'confirm-resume', window.HTMLButtonElement).click()
	await waitFor(() => !element(window, 'pause-button', window.HTMLButtonElement).disabled, 'the refused resume to finish')
	expect(requests.paused).toEqual([false])
	expect(element(window, 'notice-title', window.HTMLElement).textContent).toBe('Unable to change bot state')
	expect(dialog.hasAttribute('open')).toBe(false)
	expect(element(window, 'strategy-fieldset', window.HTMLFieldSetElement).disabled).toBe(false)
	expect(element(window, 'pause-button', window.HTMLButtonElement).disabled).toBe(false)
})
