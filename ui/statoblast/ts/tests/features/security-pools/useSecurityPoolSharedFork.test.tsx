import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { SecurityPoolSharedFork } from '@zoltar/ui-statoblast-shared/features/security-pools/components/SecurityPoolSharedFork.js'
import * as forkCopy from '@zoltar/ui-statoblast-shared/copy/securityPoolSharedFork.js'
import { expect, spyOn, test } from 'bun:test'
import { act } from 'preact/test-utils'
import { decodeFunctionData, parseAbi, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { getActiveBackend, installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createMockReadClient } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import { localEntityScopeForNetwork, setEntityFavorite } from '@zoltar/ui-core-shared/lib/localEntityStore.js'
import { fireEvent, waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { unscopedTransaction } from '@zoltar/ui-core-shared/transactions/transactionScope.js'
import { useSecurityPoolSharedFork, type SecurityPoolSharedForkParameters } from '@zoltar/ui-statoblast-shared/features/security-pools/hooks/useSecurityPoolSharedFork.js'
import type { SecurityPoolTransaction } from '@zoltar/ui-statoblast-shared/protocol/securityPool.js'
import { getInfraContractAddresses } from '@zoltar/ui-statoblast-shared/protocol/deploymentHelpers.js'
import { renderHookWithProps } from '../../support/renderHook.js'
import { capitalSnapshot, token, capital, owner, unit } from './capitalFixture.js'
import { capitalClient, expectForkCoordinatorDeadlineRead, modules } from './capitalClient.js'
const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
async function setup(overrides: Parameters<typeof capitalSnapshot>[0] = {}, extraValues: Record<string, unknown> = {}) {
	const snapshot = capitalSnapshot({ forkTime: 900n, ...overrides })
	const source = capitalClient(snapshot)
	let chosen = false
	let prepared = true
	let started = false
	let ready = false
	let forkReadError: Error | undefined
	let readDelay = 0
	const client = source.client.extend(() => ({
		...createMockReadClient(async request => {
			expectForkCoordinatorDeadlineRead(request)
			if (request.functionName === 'getForkSchedule' && forkReadError !== undefined) throw forkReadError
			if (readDelay > 0 && (request.functionName === 'getForkSchedule' || request.functionName === 'getChildUniverseId')) await Bun.sleep(readDelay)
			const { timestamp } = await source.client.getBlock()
			let phase = 2n
			if (timestamp >= 2000n) phase = 3n
			if (timestamp >= 3000n) phase = 4n
			let stage = 0n
			if (prepared || chosen) stage = 1n
			if (started) stage = 2n
			if (ready) stage = 3n
			const values: Record<string, unknown> = {
				getForkSchedule: [phase, snapshot.forkTime, 2000n, 3000n],
				forks: [100n * unit, 20n * unit, 10n * unit, 10n * unit, 5n * unit, true, true],
				lockedForkCash: 4n * unit,
				choices: [1n, chosen],
				getChildUniverseId: 42n,
				getRepToken: token,
				getBranchStatus: [stage, 0n, 1n, 0n, 0n, 0n, zeroAddress, 900n, 0n, started],
				universes: [900n, 7n, 0n, false, 0n],
				zoltarQuestionData: token,
				questions: ['Fork question', '', 0n, 0n, 1n, 0n, 0n, ''],
				getOutcomeLabel: 'Yes',
				...extraValues,
			}
			if (request.functionName in values) return values[request.functionName]
			return source.client.readContract(request)
		}),
	}))
	installActiveEnvironmentForTesting({ ...source.backend, createReadClient: () => client })
	const requests: SecurityPoolTransaction[] = []
	const opened: bigint[] = []
	const actions = {
		scope: unscopedTransaction,
		busy: undefined,
		ownerReason: undefined,
		runSecurityPoolAction: async (_a: string, _t: string, build: () => SecurityPoolTransaction | Promise<SecurityPoolTransaction>) => {
			requests.push(await build())
		},
	}
	const parameters: SecurityPoolSharedForkParameters = {
		snapshot,
		actions,
		bidder: owner,
		openUniverse: (universe: bigint) => {
			opened.push(universe)
		},
	}
	const hook = await renderHookWithProps(useSecurityPoolSharedFork, parameters)
	lifecycle.trackRendered(hook)
	await act(() => hook.state().setOutcome('1'))
	await waitFor(() => expect(hook.state().state?.branch).toBeDefined())
	return {
		hook,
		requests,
		parameters,
		source,
		snapshot,
		opened,
		setForkReadError: (error: Error | undefined) => {
			forkReadError = error
		},
		setReadDelay: (milliseconds: number) => {
			readDelay = milliseconds
		},
		setChosen: (v: boolean) => {
			chosen = v
		},
		setPrepared: (value: boolean) => {
			prepared = value
		},
		setStarted: (v: boolean) => {
			started = v
		},
		setReady: (v: boolean) => {
			ready = v
		},
	}
}

test('a previously verified branch identifies its saved views before live fork data returns', async () => {
	const { hook, parameters, snapshot, setChosen } = await setup()
	const branch = hook.state().state?.branch
	if (branch === undefined) throw new Error('Missing verified branch')
	setChosen(true)
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'aa'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.choice.recorded).toBe(true))
	const restored = await renderHookWithProps(useSecurityPoolSharedFork, { ...parameters, snapshot: undefined, presentationSnapshot: snapshot })
	lifecycle.trackRendered(restored)
	expect(restored.state().savedBranch?.universeId).toBe(branch.universeId)
	expect(restored.state().displayedState?.choice).toEqual({ recorded: true, outcomeIndex: 1n })
	expect(restored.state().displayedAt).toBeGreaterThan(0)
	await act(() => restored.state().setOutcome('1'))
	expect(restored.state().state).toBeUndefined()
	expect(restored.state().savedBranch?.universeId).toBe(branch.universeId)
	expect(restored.state().chooseReason).toContain('Checking fork status')
	await act(() => restored.state().setOutcome('2'))
	expect(restored.state().savedBranch).toBeUndefined()
})

test('the fork banner records a choice for the wallet’s own position only', async () => {
	const fixture = await setup()
	fixture.setChosen(true)
	const choices: boolean[] = []
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} bidder={token} onBranchCommitted={choice => choices.push(choice)} />))
	await waitFor(() => expect(view.container.textContent).toContain('Your branch choice is already recorded.'))
	await act(() => Bun.sleep(25))
	expect(choices).toEqual([])
})

test('a failed fork question read keeps the chooser visible with a retry', async () => {
	const fixture = await setup()
	let retries = 0
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} forkQuestionRead={{ loading: false, error: 'RPC could not load the fork question.', retry: () => retries++ }} />))
	await waitFor(() => expect(view.container.textContent).toContain('RPC could not load the fork question.'))
	const retry = [...view.container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Try again')
	await act(() => retry?.click())
	expect(retries).toBe(1)
})

test('the scalar fork diagram exposes every valid outcome in bounded pages', async () => {
	const fixture = await setup()
	const question = { title: 'Scalar fork', description: '', marketType: 'scalar' as const, outcomeLabels: ['Lower', 'Upper'], questionId: '0x7', createdAt: 1n, exists: true, startTime: 1n, endTime: 800n, displayValueMin: -2n * unit, displayValueMax: 5n * unit, numTicks: 7n, answerUnit: '' }
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} forkQuestion={question} />))
	const figure = () => view.container.querySelector('figure.statoblast-fork-diagram')
	const labels = () => [...(figure()?.querySelectorAll('li strong') ?? [])].map(label => label.textContent)
	await waitFor(() => expect(labels()).toEqual(['-2', '-1', '0', '1', '2', '3']))
	const next = [...(figure()?.querySelectorAll('button') ?? [])].find(button => button.textContent === 'Next page')
	await act(() => next?.click())
	expect(labels()).toEqual(['4', '5', 'Invalid'])
	expect(next?.getAttribute('aria-disabled') === 'true' || next?.disabled).toBe(true)
})

test('redesigned branch steps keep six rows and show confirmed progress after reloading', async () => {
	const fixture = await setup()
	fixture.setChosen(true)
	fixture.setStarted(true)
	fixture.setReady(true)
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />))
	const steps = () => [...view.container.querySelectorAll('.statoblast-fork-workflow > li')]
	await waitFor(() => expect(steps().filter(step => step.getAttribute('data-done') === 'true')).toHaveLength(4))
	expect(steps()).toHaveLength(6)
	for (const index of [0, 1, 2, 4]) {
		expect(steps()[index]?.textContent).toContain('Done')
		const button = steps()[index]?.querySelector('button')
		expect(button?.disabled === true || button?.getAttribute('aria-disabled') === 'true').toBe(true)
	}
	expect(view.container.textContent?.match(/Recapitalization deadline/g)).toHaveLength(1)
	expect(view.container.querySelector('.statoblast-price-summary')).toBeNull()
	expect(steps()[3]?.querySelector('h4')?.textContent).toContain('auction')
	expect(steps()[3]?.textContent).not.toContain('Bid for REP')
})

test('the auction step invites bids without naming a collateral token until the branch is active', async () => {
	const fixture = await setup()
	fixture.setStarted(true)
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />))
	await waitFor(() => expect(view.container.textContent).toContain('Optional. Bid for REP until the recapitalization deadline.'))
	expect(view.container.querySelectorAll('.statoblast-fork-workflow > li')[3]?.textContent).not.toContain('WETH')
})

test('the auction step stops inviting bids once the deadline has passed', async () => {
	const fixture = await setup({ timestamp: 3_000n })
	fixture.setChosen(true)
	fixture.setStarted(true)
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />))
	const step = () => view.container.querySelectorAll('.statoblast-fork-workflow > li')[3]
	await waitFor(() => expect(view.container.querySelectorAll('.statoblast-fork-workflow > li')[2]?.getAttribute('data-done')).toBe('true'))
	expect(step()?.textContent).not.toContain('Bid for REP')
})

test('a started branch without an auction disables the auction step and says why', async () => {
	const fixture = await setup({ timestamp: 2_500n }, { repairAuctions: zeroAddress })
	fixture.setChosen(true)
	fixture.setStarted(true)
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />))
	const step = () => view.container.querySelectorAll('.statoblast-fork-workflow > li')[3]
	await waitFor(() => expect(step()?.querySelector('.statoblast-fork-step-row')?.textContent).toContain('This branch has no repair auction.'))
	expect(step()?.textContent).not.toContain('Bid for REP')
	const button = step()?.querySelector('button')
	expect(button?.disabled === true || button?.getAttribute('aria-disabled') === 'true').toBe(true)
})

test('the choice page states that missing the deadline loses the pledged REP and ends the commitment', async () => {
	const fixture = await setup()
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />))
	await waitFor(() => expect(view.container.textContent).toContain('your commitment ends'))
	expect(view.container.textContent).toContain('you lose your pledged REP. In each branch, the repair auction sells it to replace any missing collateral, and the rest goes to the owners who chose that branch.')
})

test('a fork choice becomes neutral at the deadline and closes after verifying the block', async () => {
	const fixture = await setup()
	const nearDeadline = { ...fixture.snapshot, timestamp: 1_999n }
	fixture.source.setSnapshot(nearDeadline)
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} snapshot={nearDeadline} />))
	await waitFor(() => expect(view.container.textContent).toContain('1s left'))
	fixture.source.setSnapshot({ ...nearDeadline, timestamp: 2_000n })
	fixture.setReadDelay(250)
	await waitFor(() => expect(view.container.textContent).toContain('Ended · checking…'), { timeout: 3_000 })
	expect(view.container.textContent).not.toContain('1s left')
	await waitFor(() => expect(view.container.textContent).toContain('Branch choice closed'))
	expect(view.container.textContent).toContain('Unmoved pledged REP is lost and the commitment ends. In each branch, the repair auction sells the REP to replace any missing collateral, and the rest goes to the owners who chose that branch.')
	expect(view.container.textContent).not.toContain('Ended · checking…')
})

test('a failed fork refresh retains the completed steps and visibly retries the verified read', async () => {
	const { hook, snapshot, setForkReadError } = await setup()
	expect(hook.state().displayedState?.branch?.prepared).toBe(true)
	setForkReadError(new Error('Fork data unavailable'))
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'21'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().forkError).toContain('Fork data unavailable'))
	expect(hook.state().displayedState?.branch?.prepared).toBe(true)
	expect(hook.state().state).toBeUndefined()
	setForkReadError(undefined)
	await act(() => {
		hook.state().retryFork()
	})
	await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(true))
	expect(hook.state().forkError).toBeUndefined()
})

test('successive fork RPC reads keep the verified steps usable for display beyond one request timeout', async () => {
	const shortened = new Proxy(globalThis.setTimeout, {
		apply(schedule, receiver, [handler, delay, ...args]) {
			return Reflect.apply(schedule, receiver, [handler, delay === 15_000 ? 460 : delay, ...args])
		},
	})
	const timer = spyOn(globalThis, 'setTimeout').mockImplementation(shortened)
	try {
		const { hook, snapshot, setReadDelay } = await setup()
		const prepared = hook.state().displayedState?.branch
		setReadDelay(290)
		await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'42'.repeat(32)}` } })
		expect(hook.state().state).toBeUndefined()
		expect(hook.state().displayedState?.branch).toEqual(prepared)
		await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(true))
		expect(hook.state().forkError).toBeUndefined()
	} finally {
		timer.mockRestore()
	}
})

test('one irreversible choice has an explicit review and rechecks the strict native cutoff', async () => {
	const { hook, requests, source, snapshot } = await setup()
	expect(hook.state().chooseReason).toBeUndefined()
	await act(() => hook.state().choose())
	expect(requests).toHaveLength(1)
	const request = requests[0]
	if (request === undefined) throw new Error('Choice request missing')
	expect(request.to).toBe(modules.fork)
	expect(decodeFunctionData({ abi: parseAbi(['function choose(uint256 source,uint256 outcome,uint256 expectedRep,uint256 expectedCommitment,uint256 deadline) returns (uint256,uint256)']), data: request.data })).toEqual({ functionName: 'choose', args: [0n, 1n, 30n * unit, 10n * unit, 2_000n] })
	expect(request.reviewDescription).toContain('You lose your pledged REP in other branches: the repair auction there sells it to replace any missing collateral, and the rest goes to the owners who chose that branch.')
	expect(request.reviewDescription).toContain('This choice is irreversible.')
	source.setSnapshot({ ...snapshot, timestamp: 2_000n })
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow('no longer available')
})
test('shared preparation waits until cutoff and activation waits until the activation deadline', async () => {
	const { hook, source, snapshot, requests } = await setup()
	expect(hook.state().startReason).toContain('choice deadline')
	expect(hook.state().finalizeReason).toContain('earliest activation time')
	source.setSnapshot({ ...snapshot, timestamp: 2_000n, blockNumber: 11n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'11'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.timestamp).toBe(2_000n))
	expect(hook.state().startReason).toBeUndefined()
	await act(() => hook.state().start())
	expect(requests).toHaveLength(1)
})

test('a forked child whose own branch is not yet active waits for activation instead of reporting a closed choice window', async () => {
	const { hook } = await setup({}, { getForkSchedule: [0n, 900n, 0n, 0n] })
	const waiting = 'The fork choice window opens after this universe’s own branch activates.'
	expect(hook.state().chooseReason).toBe(waiting)
	expect(hook.state().startReason).toBe(waiting)
	expect(hook.state().finalizeReason).toBe(waiting)
	// The locked amount is still a projection, because no choice window has run.
	expect(hook.state().lockedCollateralFinal).toBe(false)
})

test('a viewer can prepare, start and activate a branch using their own wallet', async () => {
	const { hook, source, snapshot, requests, parameters, setPrepared } = await setup()
	const ownerReason = 'Connect the selected owner account'
	setPrepared(false)
	await hook.setProps({ bidder: token, actions: { ...parameters.actions, ownerReason }, snapshot: { ...snapshot, blockHash: `0x${'77'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(false))
	expect(hook.state().chooseReason).toBe(ownerReason)
	await act(() => hook.state().setQuestion('7'))
	expect(hook.state().prepareReason).toBe(ownerReason)
	expect(hook.state().prepareBranchReason).toBeUndefined()
	await act(() => hook.state().prepareBranch())

	setPrepared(true)
	source.setSnapshot({ ...snapshot, timestamp: 3_000n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'78'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.timestamp).toBe(3_000n))
	expect(hook.state().startReason).toBeUndefined()
	expect(hook.state().finalizeReason).toBeUndefined()
	await act(() => hook.state().start())
	await act(() => hook.state().finalize())
	expect(requests.map(request => request.account)).toEqual([token, token, token])
	const abi = parseAbi(['function prepareBranch(uint256 source,uint256 outcome) returns (uint256)', 'function startBranch(uint256 source,uint256 outcome) returns (uint256)', 'function activateBranch(uint256 child)'])
	expect(requests.map(request => decodeFunctionData({ abi, data: request.data }).functionName)).toEqual(['prepareBranch', 'startBranch', 'activateBranch'])
	await hook.setProps({ bidder: undefined })
	expect(hook.state().startReason).toContain('Connect a wallet')
	await expect(hook.state().start()).rejects.toThrow('Connect a wallet')
	expect(requests).toHaveLength(3)
})
test('fork drafts survive a transient snapshot reload so a prepared branch can be activated', async () => {
	const { hook, source, snapshot, requests, setStarted } = await setup()
	source.setSnapshot({ ...snapshot, timestamp: 3_001n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'44'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.timestamp).toBe(3_001n))
	await act(() => hook.state().setQuestion('7'))
	const draft = { sourceInput: '0', outcomeInput: '1', questionInput: '7' }
	await act(() => hook.state().start())
	expect(requests).toHaveLength(1)
	setStarted(true)
	await hook.setProps({ snapshot: undefined })
	expect(hook.state()).toMatchObject(draft)
	expect(hook.state().state).toBeUndefined()
	expect(hook.state().finalizeReason).toBe('Checking fork status…')
	await expect(hook.state().finalize()).rejects.toThrow('Checking fork status…')
	expect(requests).toHaveLength(1)
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'55'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.branch?.started).toBe(true))
	expect(hook.state()).toMatchObject(draft)
	expect(hook.state().startReason).toBe('Migration has already started for this branch.')
	expect(hook.state().finalizeReason).toBeUndefined()
	await act(() => hook.state().finalize())
	expect(requests).toHaveLength(2)
	const request = requests[1]
	if (request === undefined) throw new Error('Activation request missing')
	expect(decodeFunctionData({ abi: parseAbi(['function activateBranch(uint256 child)']), data: request.data })).toEqual({ functionName: 'activateBranch', args: [42n] })
})
test('fresh branches can prepare custody or start migration in a single transaction', async () => {
	const { hook, source, snapshot, requests, setPrepared, setStarted } = await setup()
	const refresh = async (id: string) => hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${id.repeat(32)}` } })
	setPrepared(false)
	source.setSnapshot({ ...snapshot, timestamp: 2_500n })
	await refresh('66')
	await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(false))
	expect(hook.state().prepareBranchReason).toBeUndefined()
	expect(hook.state().startReason).toBeUndefined()
	await act(() => hook.state().prepareBranch())
	const prepare = requests[0]
	if (prepare === undefined) throw new Error('Prepare branch request missing')
	expect(requests).toHaveLength(1)
	expect(decodeFunctionData({ abi: parseAbi(['function prepareBranch(uint256 source,uint256 outcome) returns (uint256)']), data: prepare.data })).toEqual({ functionName: 'prepareBranch', args: [0n, 1n] })
	await expect(prepare.validateBeforeSubmit?.()).resolves.toBeUndefined()
	setPrepared(true)
	await expect(prepare.validateBeforeSubmit?.()).rejects.toThrow('already prepared')
	setPrepared(false)
	await act(() => hook.state().start())
	const migrate = requests[1]
	if (migrate === undefined) throw new Error('Start branch request missing')
	expect(requests).toHaveLength(2)
	expect(decodeFunctionData({ abi: parseAbi(['function startBranch(uint256 source,uint256 outcome) returns (uint256)']), data: migrate.data })).toEqual({ functionName: 'startBranch', args: [0n, 1n] })
	await expect(migrate.validateBeforeSubmit?.()).resolves.toBeUndefined()
	setPrepared(true)
	setStarted(true)
	await expect(migrate.validateBeforeSubmit?.()).rejects.toThrow('already started')
	await refresh('aa')
	await waitFor(() => expect(hook.state().finalizeReason).toContain('earliest activation time'))
})
test.each([
	['securityPool', { securityPool: capital }],
	['owner', { owner: capital }],
	['universe', { universeId: 1n }],
])('fork drafts reset when the %s changes after a snapshot reload', async (_identity, changed) => {
	const { hook, snapshot } = await setup()
	await act(() => {
		hook.state().setSource('2')
		hook.state().setQuestion('7')
	})
	await hook.setProps({ snapshot: undefined })
	const next = { ...snapshot, ...changed }
	await hook.setProps({ snapshot: next })
	expect(hook.state()).toMatchObject({ sourceInput: next.universeId.toString(), outcomeInput: '', questionInput: '' })
})
test('replacing the backend clears fork drafts even when the same security pool identity reloads', async () => {
	const { hook, snapshot } = await setup()
	await act(() => hook.state().setQuestion('7'))
	installActiveEnvironmentForTesting({ ...getActiveBackend() })
	await hook.setProps({ snapshot: undefined })
	expect(hook.state()).toMatchObject({ sourceInput: '', outcomeInput: '', questionInput: '' })
	await hook.setProps({ snapshot })
	expect(hook.state()).toMatchObject({ sourceInput: '0', outcomeInput: '', questionInput: '' })
})
test('fork actions distinguish invalid source input from an automatic pending read', async () => {
	const { hook, source } = await setup()
	await act(() => hook.state().setSource('invalid'))
	expect(hook.state().chooseReason).toBe('Enter a valid parent universe.')
	const controller = createDeferred<typeof modules.fork>()
	source.setRead('forkController', controller.promise)
	await act(() => hook.state().setSource('0'))
	expect(hook.state().state).toBeUndefined()
	expect(hook.state().chooseReason).toBe('Checking fork status…')
	await act(() => controller.resolve(modules.fork))
	await waitFor(() => expect(hook.state().state).toBeDefined())
})
test('a recorded choice cannot be changed and a ready child opens its direct universe account', async () => {
	const { hook, setChosen, setStarted, setReady, snapshot, source, opened } = await setup()
	setChosen(true)
	setStarted(true)
	setReady(true)
	source.setSnapshot({ ...snapshot, timestamp: 3_001n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'22'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.branch?.ready).toBe(true))
	expect(hook.state().chooseReason).toContain('already recorded')
	expect(hook.state().startReason).toContain('already started')
	expect(hook.state().finalizeReason).toContain('already active')
	hook.state().open()
	expect(opened).toEqual([42n])
})

/** The factory registry holds the question's origin ledger, in a separate origin universe, but no ledger yet in the forked universe. */
function withUnpreparedForkedLedger(source: Awaited<ReturnType<typeof setup>>['source'], securityPool: Address) {
	const originUniverseId = 5n
	source.setRead('originUniverseId', originUniverseId, securityPool)
	source.setRead('getQuestionLedger', (args: readonly unknown[] | undefined) => (args?.[2] === originUniverseId ? token : zeroAddress), getInfraContractAddresses().securityPoolFactory)
}

async function questionSetup(extraValues: Record<string, unknown> = {}) {
	const fixture = await setup({}, extraValues)
	fixture.source.setRead('reporters', token)
	fixture.source.setRead('question', [{ balanceAttoRep: 0n, sourceGame: zeroAddress, finalAfter: 0, winnerHaircutPaidByFork: false }, false])
	fixture.source.setRead('getQuestionLedger', token)
	await act(() => fixture.hook.state().setQuestion('7'))
	return fixture
}
/** Moves past the choice deadline with question 7 unprepared in the forked universe, and builds its preparation. */
async function prepareForkQuestion(extraValues: Record<string, unknown> = {}) {
	const fixture = await questionSetup(extraValues)
	const { hook, source, snapshot, requests } = fixture
	withUnpreparedForkedLedger(source, snapshot.securityPool)
	source.setSnapshot({ ...snapshot, timestamp: 2_000n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'45'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().prepareReason).toBeUndefined())
	await act(() => hook.state().prepare())
	const validate = requests[0]?.validateBeforeSubmit
	if (validate === undefined) throw new Error('Question preparation request missing')
	await expect(validate()).resolves.toBeUndefined()
	return { ...fixture, validate }
}

test('question preparation opens saved questions or a submitted decimal or hexadecimal question ID', async () => {
	const fixture = await questionSetup()
	const scope = localEntityScopeForNetwork(getActiveBackend().profile, 'statoblast', 'question')
	setEntityFavorite(scope, `${fixture.snapshot.securityPool}:0x7`, true)
	setEntityFavorite(scope, `${capital}:0x8`, true)
	const view = await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} />)
	lifecycle.trackRendered(view)
	const preparation = view.container.querySelector('.statoblast-fork-question')
	const picker = preparation?.querySelector('select')
	if (picker === undefined || picker === null) throw new Error('Question picker missing')
	expect([...picker.options].map(option => option.value)).toContain('0x7')
	expect([...picker.options].map(option => option.value)).not.toContain('0x8')
	const openById = [...picker.options].find(option => option.textContent === 'Use a question ID')
	if (openById === undefined) throw new Error('Open by ID option missing')
	await act(() => {
		picker.value = openById.value
		picker.dispatchEvent(new Event('change', { bubbles: true }))
	})
	const input = [...(preparation?.querySelectorAll('input') ?? [])].find(field => field.labels?.[0]?.textContent === 'Question ID')
	const form = input?.form
	if (input === undefined || form === undefined || form === null) throw new Error('Open by ID input missing')
	for (const [entered, id] of [
		['8', 8n],
		['0xf', 15n],
	] as const) {
		await act(() => {
			input.value = entered
			input.dispatchEvent(new Event('input', { bubbles: true }))
		})
		const readId = () => fixture.source.reads.some(read => read.name === 'getQuestionLedger' && read.args?.[1] === id)
		expect(readId()).toBe(false)
		await act(() => {
			form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		})
		await waitFor(() => expect(readId()).toBe(true))
	}
})

test('locked collateral is a projection until choices close and uses collateral precision', async () => {
	const fixture = await setup({}, { forks: [100n * unit, 20n * unit, 10_000_000n, 10_000_000n, 5n * unit, true, true], lockedForkCash: 4_000_000n })
	const snapshot = capitalSnapshot({ ...fixture.snapshot, collateral: { address: token, symbol: 'USDC', decimals: 6 } })
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...fixture.parameters} snapshot={snapshot} />))
	const section = () => [...view.container.querySelectorAll('section')].find(candidate => candidate.querySelector('h3')?.textContent === 'Shares and collateral')
	await waitFor(() => expect(section()?.querySelector('.currency-value')?.getAttribute('title')?.trim()).toBe('4 USDC'))
	expect(section()?.textContent).toContain('Final when the choice window closes')
	expect(fixture.hook.state()).toMatchObject({ lockedCollateral: 4_000_000n, lockedCollateralFinal: false })
	fixture.source.setSnapshot({ ...fixture.snapshot, timestamp: 2_000n })
	await fixture.hook.setProps({ snapshot: { ...fixture.snapshot, blockHash: `0x${'47'.repeat(32)}` } })
	await waitFor(() => expect(fixture.hook.state().lockedCollateralFinal).toBe(true))
})

test('locked collateral stays hidden until the fork is frozen and its cash is known', async () => {
	const { hook } = await setup({}, { forks: [0n, 0n, 0n, 0n, 0n, false, false], lockedForkCash: 0n })
	expect(hook.state().lockedCollateral).toBeUndefined()
})

test('preparing a question waits for the choice deadline and a missing ledger', async () => {
	const { hook, source, snapshot } = await questionSetup()
	await waitFor(() => expect(hook.state().prepareReason).toContain('choice deadline'))
	source.setSnapshot({ ...snapshot, timestamp: 2_000n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'48'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().prepareReason).toContain('already prepared'))
	await expect(hook.state().prepare()).rejects.toThrow('already prepared')
})

test('a failed question read blocks preparation until retry', async () => {
	const { hook, source, snapshot } = await questionSetup()
	source.setRead('reporters', 'invalid')
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'44'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().questionError).toBeDefined())
	expect(hook.state().prepareReason).toBe(hook.state().questionError)
	source.setRead('reporters', token)
	await act(() => {
		hook.state().retryQuestion()
	})
	await waitFor(() => expect(hook.state().prepareReason).toContain('choice deadline'))
	expect(hook.state().questionError).toBeUndefined()
})

test('a failed question read states its reason once and the disabled button refers to it', async () => {
	const { parameters, source } = await setup()
	source.setRead('reporters', 'invalid')
	const view = lifecycle.trackRendered(await renderIntoDocument(<SecurityPoolSharedFork {...parameters} />))
	const picker = () => view.container.querySelector('.statoblast-fork-question-picker form')
	await waitFor(() => expect(picker()?.querySelector('input')?.disabled).toBe(false))
	const input = picker()?.querySelector('input')
	const form = picker()
	if (!input || !form) throw new Error('Question ID form missing')
	await act(() => {
		fireEvent.input(input, { target: { value: '7' } })
	})
	await act(() => {
		form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
	})
	const section = () => view.container.querySelector('.statoblast-fork-question')
	const button = () => [...(section()?.querySelectorAll('button') ?? [])].find(node => node.textContent === forkCopy.prepare)
	await waitFor(() => expect(section()?.querySelector('[role=alert]')).not.toBeNull())
	const message = section()?.querySelector('[role=alert]')?.textContent ?? ''
	expect(message).not.toBe('')
	expect(section()?.textContent?.split(message)).toHaveLength(2)
	expect(document.getElementById(button()?.getAttribute('aria-describedby') ?? '')?.textContent).toContain(message)
})

test('preparing a question rechecks that it still needs preparation', async () => {
	const { source, validate } = await prepareForkQuestion()
	source.setRead('getQuestionLedger', token, getInfraContractAddresses().securityPoolFactory)
	await expect(validate()).rejects.toThrow('question or its status changed')
})
test('preparing a question is not sent once the source fork has no schedule yet', async () => {
	// The coordinator reports zero deadlines for a forked universe whose own branch is not active.
	const extraValues: Record<string, unknown> = {}
	const { validate } = await prepareForkQuestion(extraValues)
	extraValues['getForkSchedule'] = [0n, 900n, 0n, 0n]
	await expect(validate()).rejects.toThrow('question or its status changed')
})
test('the first owner can record a choice for a fresh branch in one transaction', async () => {
	const { hook, snapshot, requests, setPrepared, setChosen } = await setup()
	setPrepared(false)
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'ab'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(false))
	expect(hook.state().chooseReason).toBeUndefined()
	await act(() => hook.state().choose())
	const choose = requests[0]
	if (choose === undefined) throw new Error('Choice request missing')
	expect(requests).toHaveLength(1)
	expect(decodeFunctionData({ abi: parseAbi(['function choose(uint256 source,uint256 outcome,uint256 expectedRep,uint256 expectedCommitment,uint256 deadline) returns (uint256,uint256)']), data: choose.data })).toEqual({ functionName: 'choose', args: [0n, 1n, 30n * unit, 10n * unit, 2_000n] })
	await expect(choose.validateBeforeSubmit?.()).resolves.toBeUndefined()
	setChosen(true)
	await expect(choose.validateBeforeSubmit?.()).rejects.toThrow('Fork choice is no longer available')
})

test('a prepared branch can activate without a separate migration-start transaction', async () => {
	const { hook, source, snapshot, requests, setPrepared } = await setup()
	source.setSnapshot({ ...snapshot, timestamp: 3_000n })
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'33'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.timestamp).toBe(3_000n))
	expect(hook.state().state?.branch?.started).toBe(false)
	expect(hook.state().finalizeReason).toBeUndefined()
	await act(() => hook.state().finalize())
	expect(requests).toHaveLength(1)
	const request = requests[0]
	if (request === undefined) throw new Error('Missing activation request')
	await expect(request.validateBeforeSubmit?.()).resolves.toBeUndefined()
	setPrepared(false)
	await expect(request.validateBeforeSubmit?.()).rejects.toThrow('Prepare branch capital first')
})

test('unclaimed repair auction bids in the source universe block the choice and offer the claim', async () => {
	const state = await setup({ unclaimedRepairAuctionBids: 2n }, { repairAuctions: zeroAddress })
	await waitFor(() => expect(state.hook.state().unclaimedBids).toBe(2n))
	expect(state.hook.state().chooseReason).toBe('Claim your repair auction bids before choosing a branch.')
	await expect(state.hook.state().choose()).rejects.toThrow('Claim your repair auction bids')
	// No closed auction is readable here, so the claim explains why it is unavailable.
	expect(state.hook.state().claimBidsReason).toBe(forkCopy.claimAfterClose)
	await expect(state.hook.state().claimBids()).rejects.toThrow(forkCopy.claimAfterClose)
	expect(state.requests).toHaveLength(0)
	const view = await renderIntoDocument(<SecurityPoolSharedFork {...state.parameters} />)
	lifecycle.trackRendered(view)
	await waitFor(() => expect(view.container.textContent).toContain(forkCopy.unclaimedBids(2n)))
	expect([...view.container.querySelectorAll('button')].some(node => node.textContent === forkCopy.claimBids)).toBe(true)
})

test('an auction that fails to load leaves the choice blocked with the claim unavailable', async () => {
	// An auction without branch REP fails its identity read.
	const state = await setup({ unclaimedRepairAuctionBids: 1n }, { repairAuctions: owner, getRepToken: zeroAddress })
	await waitFor(() => expect(state.hook.state().unclaimedBids).toBe(1n))
	expect(state.hook.state().chooseReason).toBe(forkCopy.claimBidsFirst)
	expect(state.hook.state().claimBidsReason).toBe(`${forkCopy.claimLoadError} Reason: Auction capital or REP is unavailable.`)
	expect(state.hook.state().error).toBeUndefined()
})

test('without unclaimed bids the choice is not blocked by the auction', async () => {
	const state = await setup()
	expect(state.hook.state().unclaimedBids).toBe(0n)
	expect(state.hook.state().chooseReason).not.toBe(forkCopy.claimBidsFirst)
	expect(state.hook.state().claimBidsReason).toBe(forkCopy.noBidsToClaim)
})

test('an inactive source blocks preparing a grandchild until activation', async () => {
	const { hook, snapshot, setPrepared } = await setup({}, { getForkSchedule: [0n, 900n, 0n, 0n] })
	setPrepared(false)
	await hook.setProps({ snapshot: { ...snapshot, blockHash: `0x${'66'.repeat(32)}` } })
	await waitFor(() => expect(hook.state().state?.branch?.prepared).toBe(false))
	expect(hook.state().prepareBranchReason).toBe('The fork choice window opens after this universe’s own branch activates.')
})
