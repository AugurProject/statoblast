import { describe, expect, test } from 'bun:test'
import { privateKeyToAccount, zeroAddress, zeroHash, type Hex } from '@zoltar/bot-shared/ethereum'
import { createSignerOperationGate } from '@zoltar/bot-shared/execution/signer-operation-gate'
import { assertSignerCompatibleWithPending, assertSignerCompatibleWithDurableScope, assertSettingsUpdatePaused, connectivityCandidate, pausedCandidate, restartSafeSettings, settingsPatchCandidate, signerCandidateSettings } from '../../src/runtime/configuration-candidates.ts'
import { parseSettings, serializedSettings, type OperatorSettings } from '../../src/config/settings.ts'
import { bindRuntimeStateToSigner } from '../../src/state/operator-state.ts'
import { initialDurableState, initialRuntimeState } from '../../src/state/initial-state.ts'
import { settings, firstPrivateKey, configuredSettings, settingsUpdate, runtimeState, canonicalRepToken, completeSignerScan, noopController, captureFailure } from '../support/dashboard-controller.ts'

describe('chaos dashboard configuration boundary', () => {
	test('brings only the current running schedule forward', async () => {
		const current = configuredSettings(false, false)
		const state = runtimeState(current)
		state.scheduler = { ...state.scheduler, status: 'scheduled', nextRunAt: '2099-01-01T00:00:00.000Z' }
		const { controller } = noopController(current, state)
		if (controller.setSchedule === undefined) throw new Error('Schedule control is unavailable')
		const request = { revision: 'revision', nextRunAt: state.scheduler.nextRunAt }
		await expect(controller.setSchedule({ ...request, nextRunAt: 'stale' })).rejects.toThrow('changed')
		await controller.setSchedule(request)
		expect(state.scheduler.status).toBe('due')
		expect(Date.parse(state.scheduler.nextRunAt ?? '')).toBeLessThanOrEqual(Date.now())
		await expect(controller.setSchedule(request)).rejects.toThrow('changed')
		state.paused = true
		await expect(controller.setSchedule({ revision: 'revision', nextRunAt: state.scheduler.nextRunAt })).rejects.toThrow('Resume')
	})

	test('does not advance or wake a schedule whose persistence failed', async () => {
		const current = configuredSettings(false, false)
		const state = runtimeState(current)
		state.scheduler = { ...state.scheduler, status: 'scheduled', nextRunAt: '2099-01-01T00:00:00.000Z' }
		let woken = false
		const { controller } = noopController(current, state, {
			saveState: async () => {
				throw new Error('disk unavailable')
			},
			onScheduleRequested: () => {
				woken = true
			},
		})
		if (controller.setSchedule === undefined) throw new Error('Schedule control is unavailable')
		await expect(controller.setSchedule({ revision: 'revision', nextRunAt: state.scheduler.nextRunAt })).rejects.toThrow('disk unavailable')
		expect(state.scheduler).toMatchObject({ status: 'scheduled', nextRunAt: '2099-01-01T00:00:00.000Z' })
		expect(woken).toBe(false)
	})

	test('disabling one catalog entry preserves other explicit selections', async () => {
		const current = configuredSettings(true, false)
		current.strategy.selectableOperationAllowlist = ['open-oracle.weth.wrap', 'zoltar.question.create-binary']
		const state = runtimeState(current)
		const { controller, configuration } = noopController(current, state)
		if (controller.setSelection === undefined) throw new Error('Selection control is unavailable')
		await controller.setSelection({ revision: 'revision', operationId: 'open-oracle.weth.wrap', enabled: false })
		const allowed = configuration.settings.strategy.selectableOperationAllowlist
		expect(allowed).not.toContain('open-oracle.weth.wrap')
		expect(allowed).toContain('zoltar.question.create-binary')
		expect(allowed).not.toContain('open-oracle.settle')
	})

	test('updates catalog selection without replacing other execution policy', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		const { controller, configuration } = noopController(current, state)
		if (controller.setSelection === undefined) throw new Error('Selection control is unavailable')
		await controller.setSelection({ revision: 'revision', operationId: 'open-oracle.weth.wrap', enabled: true })
		expect(configuration.settings.strategy.selectableOperationAllowlist).toEqual(['open-oracle.weth.wrap'])
		expect(configuration.settings.strategy).toEqual({ ...current.strategy, selectableOperationAllowlist: ['open-oracle.weth.wrap'] })
		await expect(controller.setSelection({ revision: 'revision', operationId: 'open-oracle.weth.wrap', enabled: false })).rejects.toThrow('changed')
		await expect(controller.setSelection({ revision: configuration.revision, operationId: 'open-oracle.settle', enabled: true })).rejects.toThrow('selectable')
		await controller.setSelection({ revision: configuration.revision, operationId: 'open-oracle.weth.wrap', enabled: false })
		expect(configuration.settings.strategy.selectableOperationAllowlist).toEqual([])
		state.paused = false
		await expect(controller.setSelection({ revision: configuration.revision, operationId: 'open-oracle.weth.wrap', enabled: true })).rejects.toThrow('Pause')
	})

	test('persists profile- and recipient-bound Drain & Retire controls', async () => {
		const current = configuredSettings(false, true)
		const state = runtimeState(current)
		state.profileId = 'profile:test'
		completeSignerScan(state, current)
		const { controller } = noopController(current, state)
		if (controller.setRetirement === undefined) throw new Error('Retirement controller is unavailable')
		const recipient = state.signerAddress
		if (recipient === undefined) throw new Error('Expected a bound signer')
		await controller.setRetirement({
			action: 'request',
			confirmation: `DRAIN profile:test TO ${recipient}`,
			policies: { exitAfterCompletion: false, exitUnmatchedShares: false, maximumExitLossBps: 0, migrateExistingClaims: false, sweepAssets: true, unwrapWeth: true },
			profileId: 'profile:test',
		})
		expect(state.retirement).toMatchObject({ recipient, status: 'requested' })
		await controller.setRetirement({ action: 'cancel', confirmation: 'CANCEL DRAIN' })
		expect(state.retirement.status).toBe('inactive')
	})

	test('rejects externally supplied retirement recipients at the dashboard API boundary', async () => {
		const current = configuredSettings(false, true)
		const state = runtimeState(current)
		state.profileId = 'profile:test'
		completeSignerScan(state, current)
		const { controller } = noopController(current, state)
		if (controller.setRetirement === undefined || state.signerAddress === undefined) throw new Error('Retirement controller is unavailable')
		for (const recipient of ['0x0000000000000000000000000000000000000000', state.signerAddress]) {
			const error = await captureFailure(
				async () =>
					await controller.setRetirement?.({
						action: 'request',
						confirmation: `DRAIN profile:test TO ${recipient}`,
						policies: { exitAfterCompletion: false, exitUnmatchedShares: false, maximumExitLossBps: 0, migrateExistingClaims: false, sweepAssets: true, unwrapWeth: true },
						profileId: 'profile:test',
						recipient,
					}),
			)
			expect(String(error)).toContain('unsupported field recipient')
			expect(state.retirement.status).toBe('inactive')
		}
	})

	test('registers only durable-signer V3 positions with explicit profile confirmation', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		state.profileId = 'profile:test'
		completeSignerScan(state, current)
		const { controller } = noopController(current, state)
		if (controller.setRetirement === undefined || state.signerAddress === undefined) throw new Error('Retirement controller is unavailable')
		await controller.setRetirement({
			action: 'register-v3-position',
			confirmation: 'REGISTER V3 profile:test',
			fee: 3000,
			owner: state.signerAddress,
			pool: '0x0000000000000000000000000000000000000020',
			profileId: 'profile:test',
			tickLower: -120,
			tickUpper: 120,
			token0: '0x0000000000000000000000000000000000000021',
			token1: '0x0000000000000000000000000000000000000022',
			workflowId: 'legacy:receipt',
		})
		expect(state.retirement.positions[0]).toMatchObject({ registeredBy: 'operator', status: 'pending-confirmation' })
	})

	test('binds dashboard residual acceptance to the current profile and completion proof', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		if (current.privateKey === undefined) throw new Error('Expected a configured signer')
		const signer = privateKeyToAccount(current.privateKey).address
		bindRuntimeStateToSigner(state, signer)
		state.profileId = 'profile:test'
		state.retirement.status = 'drained-with-residuals'
		state.retirement.recipient = signer
		state.retirement.completionEvidence = {
			blockHash: zeroHash,
			blockNumber: '42',
			completedAt: '2026-09-07T00:00:00.000Z',
			profileId: state.profileId,
			proof: { actionableObligations: 0, claimableAssets: 0, collectableV3Positions: 0, knownApprovals: 0, ownedLiquidityPositions: 0, partialWorkflows: 0, pendingTransactions: 0 },
			residuals: [{ amount: '1', asset: 'TEST', category: 'operator-accepted', reason: 'Retained test asset' }],
			signerAddress: signer,
		}
		const { controller } = noopController(current, state)
		if (controller.setRetirement === undefined) throw new Error('Retirement controller is unavailable')
		await controller.setRetirement({ action: 'accept-residuals', evidence: state.retirement.completionEvidence, confirmation: 'ACCEPT RESIDUALS FOR profile:next', reason: 'Reviewed residual assets and accepted replacement.', targetProfileId: 'profile:next' })
		expect(state.retirement.profileReplacementOverride).toMatchObject({ completionBlockHash: zeroHash, completionBlockNumber: '42', recipient: state.retirement.recipient, sourceProfileId: 'profile:test', targetProfileId: 'profile:next' })
	})

	test('builds a focused server-side RPC connectivity update', () => {
		const candidate = connectivityCandidate(settings(), {
			connectivity: {
				publicRpcUrls: ['http://reth:8545'],
				quorumRpcUrls: [],
				readRpcUrl: 'http://reth:8545',
				rpcQuorum: 1,
			},
			revision: 'revision',
		})
		expect(candidate.revision).toBe('revision')
		expect(candidate.settings.networkConfigured).toBeTrue()
		expect(candidate.settings.connectivity).toEqual({
			publicRpcUrls: ['http://reth:8545/'],
			quorumRpcUrls: [],
			readRpcUrl: 'http://reth:8545/',
			rpcQuorum: 1,
		})
	})

	test('preflights and applies RPC connectivity in the server controller', async () => {
		const current = settings()
		const state = runtimeState(current)
		let checkedSettings: OperatorSettings | undefined
		let activatedSettings: OperatorSettings | undefined
		const { configuration, controller } = noopController(current, state, {
			checkConnectivityUpdate: async candidate => {
				checkedSettings = candidate
				return [{ chainId: candidate.network.chainId, checkedAt: '2026-09-01T00:00:00.000Z', error: undefined, kind: 'read-rpc', status: 'healthy', target: 'http://reth:8545' }]
			},
			onConnectivityUpdated: candidate => {
				activatedSettings = candidate
			},
			saveConfiguration: async () => 'revision:next',
		})
		if (controller.setConnectivity === undefined) throw new Error('Connectivity controller is unavailable')
		await controller.setConnectivity({
			connectivity: { publicRpcUrls: ['http://reth:8545'], quorumRpcUrls: [], readRpcUrl: 'http://reth:8545', rpcQuorum: 1 },
			revision: 'revision',
		})
		expect(checkedSettings?.connectivity?.readRpcUrl).toBe('http://reth:8545/')
		expect(activatedSettings).toBe(configuration.settings)
		expect(configuration.revision).toBe('revision:next')
		expect(state.rpcEndpointHealth).toMatchObject([{ chainId: 11_155_111, kind: 'read-rpc', status: 'healthy' }])
	})

	test('rejects a public RPC that reports the configured chain but cannot submit transactions', async () => {
		const current = settings()
		const state = runtimeState(current)
		const requestedMethods: string[] = []
		const server = Bun.serve({
			port: 0,
			fetch: async request => {
				const body: unknown = await request.json()
				if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('RPC capability fixture requires an object request')
				const method = Reflect.get(body, 'method')
				if (typeof method !== 'string') throw new Error('RPC capability fixture requires a method')
				requestedMethods.push(method)
				if (method === 'eth_chainId') return Response.json({ id: 1, jsonrpc: '2.0', result: `0x${current.network.chainId.toString(16)}` })
				return Response.json({ error: { code: -32_601, message: 'method not found' }, id: 1, jsonrpc: '2.0' })
			},
		})
		try {
			if (server.port === undefined) throw new Error('RPC capability fixture did not expose a port')
			const endpoint = `http://127.0.0.1:${server.port.toString()}`
			let saved = false
			const { controller } = noopController(current, state, {
				saveConfiguration: async () => {
					saved = true
					return 'revision:next'
				},
			})
			if (controller.setConnectivity === undefined) throw new Error('Connectivity controller is unavailable')
			await expect(
				controller.setConnectivity({
					connectivity: { publicRpcUrls: [endpoint], quorumRpcUrls: [], readRpcUrl: endpoint, rpcQuorum: 1 },
					revision: 'revision',
				}),
			).rejects.toThrow('method not found')
			expect(requestedMethods).toContain('eth_sendRawTransaction')
			expect(saved).toBeFalse()
		} finally {
			server.stop(true)
		}
	})

	test('rejects a complete public RPC set when one endpoint is transport-degraded', async () => {
		const current = settings()
		const state = runtimeState(current)
		const requestedMethods = new Map<string, string[]>()
		const server = Bun.serve({
			port: 0,
			fetch: async request => {
				const body: unknown = await request.json()
				if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('RPC degradation fixture requires an object request')
				const method = Reflect.get(body, 'method')
				if (typeof method !== 'string') throw new Error('RPC degradation fixture requires a method')
				const path = new URL(request.url).pathname
				requestedMethods.set(path, [...(requestedMethods.get(path) ?? []), method])
				if (path === '/unavailable') return new Response('temporarily unavailable', { status: 503 })
				if (method === 'eth_chainId') return Response.json({ id: 1, jsonrpc: '2.0', result: `0x${current.network.chainId.toString(16)}` })
				return Response.json({ error: { code: -32_602, message: 'failed to recover the signer' }, id: 1, jsonrpc: '2.0' })
			},
		})
		try {
			if (server.port === undefined) throw new Error('RPC degradation fixture did not expose a port')
			const origin = `http://127.0.0.1:${server.port.toString()}`
			let saved = false
			const { controller } = noopController(current, state, {
				saveConfiguration: async () => {
					saved = true
					return 'revision:next'
				},
			})
			if (controller.setConnectivity === undefined) throw new Error('Connectivity controller is unavailable')
			await expect(
				controller.setConnectivity({
					connectivity: { publicRpcUrls: [`${origin}/capable`, `${origin}/unavailable`], quorumRpcUrls: [], readRpcUrl: `${origin}/capable`, rpcQuorum: 1 },
					revision: 'revision',
				}),
			).rejects.toThrow('HTTP 503')
			expect(requestedMethods.get('/capable')).toContain('eth_sendRawTransaction')
			expect(requestedMethods.get('/unavailable')).toEqual(['eth_chainId'])
			expect(saved).toBeFalse()
		} finally {
			server.stop(true)
		}
	})

	test('validates the full execution-policy patch through the canonical parser', () => {
		const candidate = settingsPatchCandidate(settings(), {
			patch: {
				runtime: { execute: false },
				scheduler: { maximumDelaySeconds: 180, minimumDelaySeconds: 90 },
				strategy: {
					allowHighRiskOperations: false,
					allowIrreversibleOperations: false,
					initializeGenesisUniverse: true,
					enabledEcosystems: ['zoltar', 'open-oracle'],
					maximumEthPerOperation: '0.01',
					maximumGasCostEth: '0.005',
					maximumRepPerOperation: '1',
					minimumEthReserve: '0.1',
					minimumRepReserve: '2',
					selectableOperationAllowlist: ['open-oracle.weth.wrap'],
					workflowValidForBlocks: 288,
				},
			},
			revision: 'revision',
		})
		expect(candidate.settings.scheduler).toEqual({ maximumDelaySeconds: 180, minimumDelaySeconds: 90 })
		expect(candidate.settings.strategy.enabledEcosystems).toEqual(['zoltar', 'open-oracle'])
		expect(candidate.settings.strategy.selectableOperationAllowlist).toEqual(['open-oracle.weth.wrap'])
		expect(candidate.settings.strategy.initializeGenesisUniverse).toBe(true)
	})

	test('accepts a dashboard transition from single-reader dry run to live execution', () => {
		const configured = configuredSettings(true, false)
		const singleReader = parseSettings({
			...serializedSettings(configured),
			connectivity: {
				publicRpcUrls: ['https://public.example'],
				quorumRpcUrls: [],
				readRpcUrl: 'https://read.example',
				rpcQuorum: 1,
			},
		})

		const live = settingsPatchCandidate(singleReader, settingsUpdate(singleReader, 'revision', true))
		expect(live.settings.runtime.execute).toBe(true)
		expect(live.settings.connectivity).toMatchObject({
			quorumRpcUrls: [],
			rpcQuorum: 1,
		})
		expect(settingsPatchCandidate(singleReader, settingsUpdate(singleReader, 'revision', false)).settings.connectivity).toMatchObject({
			quorumRpcUrls: [],
			rpcQuorum: 1,
		})
	})

	test('requires both persisted and runtime pause before any execution-policy change', () => {
		const running = configuredSettings(false, false)
		const paused = configuredSettings(true, false)

		expect(() => assertSettingsUpdatePaused(running, false)).toThrow('changing execution policy')
		expect(() => assertSettingsUpdatePaused(paused, true)).not.toThrow()
		expect(() => assertSettingsUpdatePaused(paused, false)).toThrow('running chaos bot')
	})

	test('rejects a direct settings mutation while running before persistence', async () => {
		const current = configuredSettings(false, false)
		const state = runtimeState(current)
		let persisted = false
		const { controller } = noopController(current, state, {
			saveConfiguration: async () => {
				persisted = true
				return 'unexpected-revision'
			},
		})

		await expect(controller.setSettings(settingsUpdate(current, 'revision', false, 90))).rejects.toThrow('changing execution policy')
		expect(persisted).toBeFalse()
	})

	test('invalidates a keyless wallet index during the first dashboard signer binding', async () => {
		const current = settings()
		const state = runtimeState(current)
		state.protocolIndex = {
			auctionBids: {},
			auctionRefunds: {},
			chainId: current.network.chainId,
			cursor: { blockHash: zeroHash, blockNumber: current.runtime.protocolStartBlock.toString() },
			escalationDeposits: [],
			migrationRepSplits: [],
			openOracle: current.deployment.openOracle,
			reports: [],
			schemaVersion: 5,
			questionForker: current.deployment.questionForker,
			startBlock: current.runtime.protocolStartBlock.toString(),
			wallet: zeroAddress,
			zoltar: current.deployment.zoltar,
		}
		state.inventory = {
			eth: '1000000000000000000',
			rep: [{ balance: '1000000000000000000', symbol: 'REP', token: canonicalRepToken, universeId: 'root' }],
			weth: '1000000000000000000',
		}
		state.lastScanAt = new Date().toISOString()
		state.lastScannedBlock = 42n
		state.topology = {
			anchor: { blockNumber: 42n, timestamp: 1_777_075_200n },
			auctions: [],
			complete: true,
			pairs: [],
			pools: [],
			reports: [],
			universes: [{ forkQuestionId: zeroHash, forkTime: '0', id: 'root', knownChildOutcomeCount: 0, repToken: canonicalRepToken }],
		}
		state.warnings = ['Keyless scan warning']
		const { controller } = noopController(current, state, {
			saveConfiguration: async () => 'next-revision',
		})

		await controller.setSigner({ privateKey: firstPrivateKey, remember: true, revision: 'revision' })

		expect(state.signerAddress).toBe(privateKeyToAccount(firstPrivateKey).address)
		expect(state.protocolIndex).toBeUndefined()
		expect(state.inventory).toEqual({ eth: '0', rep: [], weth: '0' })
		expect(state.lastScanAt).toBeUndefined()
		expect(state.lastScannedBlock).toBeUndefined()
		expect(state.topology).toBeUndefined()
		expect(state.warnings).toEqual([])
		expect(state.activities[0]?.message).toContain('wallet-scoped protocol index invalidated')
	})

	test('requires a complete current-signer scan before live resume', async () => {
		const current = configuredSettings(true, true)
		const state = runtimeState(current)
		if (current.privateKey === undefined) throw new Error('Expected a configured signer')
		bindRuntimeStateToSigner(state, privateKeyToAccount(current.privateKey).address)
		state.lastScanAt = new Date().toISOString()
		state.lastScannedBlock = 42n
		state.topology = {
			anchor: { blockNumber: 42n, timestamp: 1_777_075_200n },
			auctions: [],
			complete: false,
			pairs: [],
			pools: [],
			reports: [],
			universes: [],
		}
		const { controller } = noopController(current, state)

		await expect(controller.setPaused({ paused: false, revision: 'revision' })).rejects.toThrow('fresh, complete canonical scan for the configured signer')
		expect(state.paused).toBeTrue()
		expect(state.activities).toEqual([])
	})

	test('allows dry-run resume before the first canonical scan', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		const { configuration, controller } = noopController(current, state)

		await controller.setPaused({ paused: false, revision: 'revision' })

		expect(configuration.settings.paused).toBeFalse()
		expect(state.paused).toBeFalse()
		expect(state.status).toBe('dry-run')
	})

	test('rejects live enable when the scanned signer has no ETH', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		completeSignerScan(state, current, { eth: 0n })
		const { controller } = noopController(current, state)

		await expect(controller.setSettings(settingsUpdate(current, 'revision', true))).rejects.toThrow('minimumEthReserve plus one strategy.maximumEthPerOperation principal')
		expect(state.paused).toBeTrue()
		expect(state.activities).toEqual([])
	})

	test('rejects live enable when the scanned signer has no canonical REP', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		completeSignerScan(state, current, { rep: 0n })
		const { controller } = noopController(current, state)

		await expect(controller.setSettings(settingsUpdate(current, 'revision', true))).rejects.toThrow('canonical REP inventory balance')
		expect(state.paused).toBeTrue()
		expect(state.activities).toEqual([])
	})

	test('enables and resumes live execution from an exactly funded current-signer scan', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		completeSignerScan(state, current)
		const { configuration, controller } = noopController(current, state)

		await controller.setSettings(settingsUpdate(current, 'revision', true))
		expect(configuration.settings.runtime.execute).toBeTrue()
		expect(configuration.revision).toBe('revision:1')
		await controller.setPaused({ paused: false, revision: 'revision:1' })

		expect(configuration.settings.paused).toBeFalse()
		expect(state.paused).toBeFalse()
		expect(state.status).toBe('running')
	})

	test('arms and disarms live execution through the execution mode switch alone', async () => {
		const current = configuredSettings(true, false)
		const state = runtimeState(current)
		const { configuration, controller } = noopController(current, state)
		const setExecution = controller.setExecution
		if (setExecution === undefined) throw new Error('Expected the execution mode control')
		// The switch needs the same funded current-signer scan as the policy form did.
		await expect(setExecution({ execute: true, revision: 'revision' })).rejects.toThrow('fresh, complete canonical scan for the configured signer')
		expect(configuration.settings.runtime.execute).toBeFalse()
		completeSignerScan(state, current, { eth: 0n })
		await expect(setExecution({ execute: true, revision: 'revision' })).rejects.toThrow('minimumEthReserve plus one strategy.maximumEthPerOperation principal')
		completeSignerScan(state, current)
		await expect(setExecution({ execute: true, revision: 'stale' })).rejects.toThrow('configuration changed after this editor loaded')
		await expect(setExecution({ execute: true, revision: 'revision', paused: false })).rejects.toThrow('Execution mode update')
		await expect(setExecution({ execute: 'yes', revision: 'revision' })).rejects.toThrow('requires execute')
		await setExecution({ execute: true, revision: 'revision' })
		expect(configuration.settings.runtime.execute).toBeTrue()
		expect(configuration.settings.paused).toBeTrue()
		expect(configuration.revision).toBe('revision:1')
		expect(state.activities[0]?.message).toBe('Live execution enabled; resume to start signing')
		await controller.setPaused({ paused: false, revision: 'revision:1' })
		expect(state.status).toBe('running')
		// Returning to dry run still requires the paused operator, like every other policy change.
		await expect(setExecution({ execute: false, revision: 'revision:2' })).rejects.toThrow('changing execution policy')
		await controller.setPaused({ paused: true, revision: 'revision:2' })
		await setExecution({ execute: false, revision: 'revision:3' })
		expect(configuration.settings.runtime.execute).toBeFalse()
		expect(state.activities[0]?.message).toBe('Dry-run mode enabled')
	})

	test('requires CAS-shaped resume and signer updates', () => {
		expect(pausedCandidate(settings(), { paused: true, revision: 'one' }).settings.paused).toBeTrue()
		expect(() => pausedCandidate(settings(), { paused: false })).toThrow('missing revision')
		const key = `0x${'11'.repeat(32)}` as Hex
		const signed = signerCandidateSettings(settings(), { privateKey: key, remember: false, revision: 'one' })
		expect(signed.settings.privateKey).toBe(key)
		expect(signed.rememberSigner).toBeFalse()
	})

	test('clears a live signer as one paused dry-run update', () => {
		const key = `0x${'11'.repeat(32)}` as Hex
		const configured = settings()
		const live = {
			...configured,
			paused: false,
			privateKey: key,
			runtime: { ...configured.runtime, execute: true },
		}
		const cleared = signerCandidateSettings(live, {
			privateKey: null,
			remember: false,
			revision: 'one',
		})
		expect(cleared.settings.privateKey).toBeUndefined()
		expect(cleared.settings.paused).toBeTrue()
		expect(cleared.settings.runtime.execute).toBeFalse()
	})

	test('never persists memory-only live credentials or an unrestartable live mode', () => {
		const key = `0x${'11'.repeat(32)}` as Hex
		const current = signerCandidateSettings(settings(), { privateKey: key, remember: false, revision: 'one' }).settings
		const live = { ...current, paused: false, runtime: { ...current.runtime, execute: true } }
		const persisted = restartSafeSettings(live, false)
		expect(persisted.privateKey).toBeUndefined()
		expect(persisted.paused).toBeTrue()
		expect(persisted.runtime.execute).toBeFalse()
	})

	test('durably latches a busy pause request until an explicit resume', async () => {
		const current = configuredSettings(false, true)
		const state = initialRuntimeState(false, undefined, current.network.chainId, initialDurableState(current.network.chainId, false))
		const gate = createSignerOperationGate()
		expect(gate.acquire('scan')).toBeTrue()
		let persistedSafetyPause = false
		const { controller } = noopController(current, state, {
			gate,
			saveState: async (_path, candidate) => {
				persistedSafetyPause = candidate.safetyPaused
			},
		})

		await controller.setPaused({ paused: true, revision: 'revision' })

		expect(persistedSafetyPause).toBeTrue()
		expect(state).toMatchObject({
			paused: true,
			safetyPaused: true,
			status: 'paused',
		})
		expect(current.paused).toBeFalse()
		gate.release('scan')
	})

	test('retains the exact recovery signer while a signed intent is pending', () => {
		const sender = '0x0000000000000000000000000000000000000001'
		expect(() => assertSignerCompatibleWithPending(sender, sender)).not.toThrow()
		expect(() => assertSignerCompatibleWithPending(sender, undefined)).toThrow('cannot be cleared or replaced')
		expect(() => assertSignerCompatibleWithPending(sender, '0x0000000000000000000000000000000000000002')).toThrow('cannot be cleared or replaced')
	})

	test('keeps a durable state file scoped to one signer across memory-only restarts', () => {
		const recorded = '0x0000000000000000000000000000000000000001'
		expect(() => assertSignerCompatibleWithDurableScope(recorded, undefined)).not.toThrow()
		expect(() => assertSignerCompatibleWithDurableScope(recorded, recorded)).not.toThrow()
		expect(() => assertSignerCompatibleWithDurableScope(recorded, '0x0000000000000000000000000000000000000002')).toThrow('distinct state file')
	})
})
