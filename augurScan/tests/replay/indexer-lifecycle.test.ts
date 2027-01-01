import { describe, expect, spyOn, test } from 'bun:test'
import { getEventListeners } from 'node:events'
import { assertIndexerLeaseObservation, assertIndexerLeaseReleaseObservation, DatabaseConsistencyError } from '../../src/database.ts'
import { indexerProgressDetails, indexerWaitingMessage, indexingCompletion, ownershipFailureLogMessage, retryDelayMs, runIndexerOwnershipLifecycle, runNetworkLifecycle, runOwnedNetworkLifecycle, waitForIndexerDelay, withVerifiedProvider } from '../../src/indexer-runtime.ts'

test('keeps private runtime plumbing out of the public indexer facade', async () => {
	const indexerFacade = await import('../../src/indexer.ts')
	const privateRuntimeNames = ['databaseFailureMessage', 'jsonEvidence', 'labelsFrom', 'leaseFailureNames', 'requireLogPosition', 'requireReceiptPosition', 'rpcQueueSaturatedMessage', 'rpcQueueSaturationFrom']
	expect(privateRuntimeNames.filter(name => name in indexerFacade)).toEqual([])
})

test('backs off exponentially with bounded jitter and a five-minute ceiling', () => {
	expect(retryDelayMs(1, 12_000, () => 0.5)).toBe(12_000)
	expect(retryDelayMs(4, 12_000, () => 0.5)).toBe(96_000)
	expect(retryDelayMs(20, 12_000, () => 0.5)).toBe(300_000)
	expect(retryDelayMs(20, 12_000, () => 1)).toBe(300_000)
	expect(retryDelayMs(1, 12_000, () => 0)).toBe(9_600)
	expect(retryDelayMs(1, 12_000, () => 1)).toBe(14_400)
})

test('reports bounded backfill progress and live block completion clearly', () => {
	expect(indexingCompletion(100n, 549n, 999n)).toEqual({ completedBlocks: 450n, percentage: '50.00', remainingBlocks: 450n, totalBlocks: 900n })
	expect(indexingCompletion(100n, 1_005n, 1_000n)).toEqual({ completedBlocks: 901n, percentage: '100.00', remainingBlocks: 0n, totalBlocks: 901n })
	expect(indexingCompletion(100n, 99n, 100n)).toEqual({ completedBlocks: 0n, percentage: '0.00', remainingBlocks: 1n, totalBlocks: 1n })
	expect(indexingCompletion(100n, 99n, 99n)).toEqual({ completedBlocks: 0n, percentage: '100.00', remainingBlocks: 0n, totalBlocks: 0n })
	expect(indexerWaitingMessage('mainnet', 100n, 99n)).toBe('[mainnet] indexer state: live; observed head #99; 100.00% complete; caught up; waiting for configured start block #100')
	expect(indexingCompletion(0n, 99_998n, 99_999n).percentage).toBe('99.99')
	expect(indexerProgressDetails(100n, 119n, 1_000n, 0n, 10)).toEqual({ fromBlock: 100n, blocksScanned: 20n, progress: '11.99%', etaSeconds: 89 })
	expect(indexerProgressDetails(100n, 119n, 1_000n, 0n).etaSeconds).toBe('unknown')
	expect(indexerProgressDetails(1_000n, 1_000n, 1_000n, 0n)).toEqual({ fromBlock: 1_000n, blocksScanned: 1n, progress: '100.00%', etaSeconds: 0 })
})

test('removes completed delay listeners from the shared shutdown signal', async () => {
	const controller = new AbortController()
	for (let index = 0; index < 20; index++) await waitForIndexerDelay(0, controller.signal)
	expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
})

test('does not record a failure when shutdown arrives during recovery', async () => {
	const controller = new AbortController()
	let finishRecovery: (() => void) | undefined
	const recovery = new Promise<void>(resolve => {
		finishRecovery = resolve
	})
	let failures = 0
	const running = runNetworkLifecycle({
		failure: async () => {
			failures++
		},
		intervalMs: 1,
		poll: async () => {
			throw new Error('poll failed')
		},
		recover: async () => {
			await recovery
			return false
		},
		signal: controller.signal,
		verify: async () => {},
	})
	await Bun.sleep(0)
	controller.abort()
	finishRecovery?.()
	await running
	expect(failures).toBe(0)
})

test('never runs an indexing operation against a mismatched fallback provider', async () => {
	const operations: string[] = []
	const providers = [
		{ name: 'correct-but-offline', getChainId: async () => 1, read: async () => Promise.reject(new Error('offline')) },
		{ name: 'wrong-chain', getChainId: async () => 11155111, read: async () => 'wrong data' },
	]
	await expect(
		withVerifiedProvider(providers, 1, async provider => {
			operations.push(provider.name)
			return await provider.read()
		}),
	).rejects.toThrow('RPC chain mismatch')
	expect(operations).toEqual(['correct-but-offline'])
})

test('fails over an entire operation to another verified provider', async () => {
	const providers = [
		{ name: 'primary', getChainId: async () => 1, read: async () => Promise.reject(new Error('offline')) },
		{ name: 'fallback', getChainId: async () => 1, read: async () => 'canonical data' },
	]
	expect(await withVerifiedProvider(providers, 1, provider => provider.read())).toBe('canonical data')
})

test('caches only successful provider chain verification', async () => {
	let chainIdReads = 0
	let verificationAvailable = false
	const provider = {
		getChainId: async () => {
			chainIdReads++
			if (!verificationAvailable) throw new Error('verification unavailable')
			return 1
		},
		read: async () => 'canonical data',
	}
	const verifiedProviders = new WeakSet<typeof provider>()
	await expect(
		withVerifiedProvider(
			[provider],
			1,
			candidate => candidate.read(),
			() => false,
			() => {},
			verifiedProviders,
		),
	).rejects.toThrow('verification unavailable')
	verificationAvailable = true
	expect(
		await withVerifiedProvider(
			[provider],
			1,
			candidate => candidate.read(),
			() => false,
			() => {},
			verifiedProviders,
		),
	).toBe('canonical data')
	expect(
		await withVerifiedProvider(
			[provider],
			1,
			candidate => candidate.read(),
			() => false,
			() => {},
			verifiedProviders,
		),
	).toBe('canonical data')
	expect(chainIdReads).toBe(2)
})

test('reports and retries failed startup deployment reconciliation before polling', async () => {
	const controller = new AbortController()
	const failures: string[] = []
	const reasons: string[] = []
	let reconciliationAttempts = 0
	let polls = 0

	await runOwnedNetworkLifecycle({
		reconcile: async () => {
			reconciliationAttempts++
			if (reconciliationAttempts === 1) throw new Error('temporary deployment lookup timeout\n\u001b[31mwith secret=provider-key-sentinel\u001b[0m')
		},
		poll: async () => {
			polls++
			controller.abort()
			return true
		},
		failure: async (message, _nextRetryAt, reason) => {
			failures.push(message)
			reasons.push(reason)
		},
		runWithProvider: async operation => await operation(),
		intervalMs: 1,
		signal: controller.signal,
		random: () => 0.5,
	})

	expect(reconciliationAttempts).toBe(2)
	expect(polls).toBe(1)
	expect(failures).toEqual(['RPC request failed; retrying'])
	expect(reasons).toEqual(['Error: temporary deployment lookup timeout with secret=provider-key-sentinel'])
})

test('preserves actionable reconciliation consistency failures without polling', async () => {
	const controller = new AbortController()
	let polls = 0
	let failures = 0
	const error = new DatabaseConsistencyError('unsafe internal ancestor detail', {
		code: 'manifest-backfill-ancestor-missing',
		ancestor: 49n,
	})

	await expect(
		runOwnedNetworkLifecycle({
			reconcile: async () => {
				throw error
			},
			poll: async () => {
				polls++
				return true
			},
			failure: async () => {
				failures++
			},
			runWithProvider: async operation => await operation(),
			intervalMs: 1,
			signal: controller.signal,
		}),
	).rejects.toBe(error)
	expect(polls).toBe(0)
	expect(failures).toBe(0)
	const log = ownershipFailureLogMessage('sepolia', 'owned-run', error, 1, 10)
	expect(log).toContain('Manifest backfill cannot find canonical block 49; rebuild the augurScan database from the configured start block')
	expect(log).not.toContain('unsafe internal ancestor detail')
})

test('keeps retrying an RPC outage until the network recovers', async () => {
	const controller = new AbortController()
	let attempts = 0
	const failures: string[] = []

	await runNetworkLifecycle({
		verify: async () => {},
		poll: async () => {
			attempts++
			if (attempts < 4) throw new Error('RPC offline')
			controller.abort()
			return true
		},
		failure: async message => {
			failures.push(message)
		},
		intervalMs: 1,
		signal: controller.signal,
		random: () => 0.5,
	})

	expect(attempts).toBe(4)
	expect(failures).toEqual(['RPC request failed; retrying', 'RPC request failed; retrying', 'RPC request failed; retrying'])
})

test('attributes a network failure-recording error to the ownership recording stage', async () => {
	const controller = new AbortController()
	const events: unknown[] = []
	let recordings = 0
	const logged = spyOn(console, 'error').mockImplementation(() => {})
	try {
		await runIndexerOwnershipLifecycle({
			networkId: 'mainnet',
			acquire: async () => ({ backendPid: 42, assertHeld: async () => {}, release: async () => {} }),
			seed: async () => {},
			runOwned: async () => {
				await runNetworkLifecycle({
					verify: async () => {},
					poll: async () => {
						throw new Error('RPC unavailable')
					},
					failure: async () => {
						throw new Error('first record failed')
					},
					intervalMs: 10,
					signal: controller.signal,
				})
			},
			failure: async () => {
				recordings++
				controller.abort()
			},
			standby: () => {},
			intervalMs: 10,
			onEvent: event => events.push(event),
			random: () => 0.5,
			signal: controller.signal,
		})

		expect(recordings).toBe(1)
		expect(events).toContainEqual({ type: 'failure', stage: 'record-failure', consecutiveFailures: 1, retryDelayMs: 10, backendPid: 42 })
		expect(logged).toHaveBeenCalledWith('[mainnet] indexer ownership failed; stage: record-failure; consecutive failures: 1; retry delay: 10ms; backend PID: 42; reason: IndexerOwnershipStageError caused by Error')
	} finally {
		logged.mockRestore()
	}
})

type TestLease = { readonly backendPid?: number; readonly assertHeld: () => Promise<void>; readonly release: () => Promise<void> }

const leaseWith = (overrides: Partial<TestLease> = {}): TestLease => ({ backendPid: 42, assertHeld: async () => {}, release: async () => {}, ...overrides })

/** Runs the ownership loop until its owned run has completed `stopAfterRuns` times, and returns everything it reported. */
async function runOwnership({
	networkId = 'mainnet',
	acquire = async () => leaseWith(),
	seed = async () => {},
	runOwned = async () => {},
	stopAfterRuns = 1,
	rejectEvent,
	intervalMs = 10,
	useRealWait = false,
}: {
	readonly networkId?: string
	readonly acquire?: (attempt: number) => Promise<TestLease | undefined>
	readonly seed?: (attempt: number) => Promise<void>
	readonly runOwned?: () => Promise<void>
	readonly stopAfterRuns?: number
	/** Saving diagnostics fails for the first event of this type. */
	readonly rejectEvent?: string
	readonly intervalMs?: number
	readonly useRealWait?: boolean
}) {
	const controller = new AbortController()
	const delays: number[] = []
	const events: unknown[] = []
	const failures: Array<{ readonly message: string; readonly owned: boolean }> = []
	let acquisitions = 0
	let seeds = 0
	let ownedRuns = 0
	let rejected = false
	const errorLog = spyOn(console, 'error').mockImplementation(() => {})
	const infoLog = spyOn(console, 'info').mockImplementation(() => {})
	try {
		await runIndexerOwnershipLifecycle<TestLease>({
			networkId,
			acquire: () => acquire(++acquisitions),
			seed: () => seed(++seeds),
			runOwned: async () => {
				ownedRuns++
				if (ownedRuns === stopAfterRuns) controller.abort()
				await runOwned()
			},
			failure: async (message, lease) => {
				failures.push({ message, owned: lease !== undefined })
			},
			standby: () => {},
			intervalMs,
			onEvent: event => {
				if (event.type === rejectEvent && !rejected) {
					rejected = true
					throw new Error('diagnostics unavailable')
				}
				events.push(event)
			},
			random: () => 0.5,
			...(useRealWait
				? {}
				: {
						wait: async (delay: number) => {
							delays.push(delay)
						},
					}),
			signal: controller.signal,
		})
		return { acquisitions, seeds, ownedRuns, delays, events, failures, errors: errorLog.mock.calls.map(([message]) => String(message)), infos: infoLog.mock.calls.map(([message]) => String(message)) }
	} finally {
		errorLog.mockRestore()
		infoLog.mockRestore()
	}
}

describe('indexer ownership', () => {
	test('retries lock acquisition and seeding before running as owner', async () => {
		const run = await runOwnership({
			acquire: async attempt => {
				if (attempt === 1) throw new Error('database starting')
				return leaseWith()
			},
			seed: async attempt => {
				if (attempt === 1) throw new Error('database recovering')
			},
			intervalMs: 1,
			useRealWait: true,
		})
		expect(run).toMatchObject({ acquisitions: 3, seeds: 2, ownedRuns: 1 })
		expect(run.failures).toEqual([
			{ message: 'Database request failed; retrying', owned: false },
			{ message: 'Database request failed; retrying', owned: true },
		])
	})

	test('logs an actionable configured-boundary failure during ownership seeding', async () => {
		const error = new DatabaseConsistencyError('Cannot change the configured start block from 100 to 200 while checkpoint 125 exists; rebuild the augurScan database from the new start block', { code: 'start-block-mismatch', configuredStartBlock: 200n, storedStartBlock: 100n, indexedBlock: 125n })
		const run = await runOwnership({
			networkId: 'sepolia',
			// A lease from a connection that reports no backend PID.
			acquire: async () => ({ assertHeld: async () => {}, release: async () => {} }),
			seed: async attempt => {
				if (attempt === 1) throw error
			},
			intervalMs: 1,
		})
		expect(run.errors).toEqual([`[sepolia] indexer ownership failed; stage: seed; consecutive failures: 1; retry delay: 1ms; backend PID: unavailable; reason: DatabaseConsistencyError: ${error.message}`])
	})

	describe('keeps indexing when diagnostics cannot be saved', () => {
		const diagnosticsFailure = (event: string, backendPid: number | 'unavailable') => `[mainnet] indexer ownership diagnostics failed; event: ${event}; backend PID: ${backendPid.toString()}; reason: Error`

		test('for an acquisition: the owned run continues', async () => {
			let releases = 0
			const lease = leaseWith({
				release: async () => {
					releases++
				},
			})
			const run = await runOwnership({ rejectEvent: 'acquired', acquire: async () => lease })
			expect(run).toMatchObject({ acquisitions: 1, ownedRuns: 1, errors: [diagnosticsFailure('acquired', 42)] })
			expect(releases).toBe(1)
		})

		test('for a failure: the failure is still recorded and acquisition retried', async () => {
			const run = await runOwnership({
				rejectEvent: 'failure',
				acquire: async attempt => {
					if (attempt === 1) throw new Error('database starting')
					return leaseWith()
				},
			})
			expect(run).toMatchObject({ acquisitions: 2, ownedRuns: 1 })
			expect(run.failures).toHaveLength(1)
			expect(run.errors).toContain(diagnosticsFailure('failure', 'unavailable'))
		})

		test('for a release: ownership is acquired again', async () => {
			const run = await runOwnership({ rejectEvent: 'released', stopAfterRuns: 2 })
			expect(run).toMatchObject({ acquisitions: 2, ownedRuns: 2, errors: [diagnosticsFailure('released', 42)] })
		})

		test('for a failed release: ownership is acquired again', async () => {
			const run = await runOwnership({
				rejectEvent: 'release-failed',
				stopAfterRuns: 2,
				acquire: async attempt =>
					leaseWith({
						release: async () => {
							if (attempt === 1) throw new Error('release unavailable')
						},
					}),
			})
			expect(run).toMatchObject({ acquisitions: 2, ownedRuns: 2 })
			expect(run.errors).toContain(diagnosticsFailure('release-failed', 42))
		})
	})

	test('reports sanitized ownership stages and backs off rapid failures', async () => {
		const run = await runOwnership({
			acquire: async attempt => {
				if (attempt === 1) throw Object.assign(new Error('postgres://user:secret@database/augurscan'), { code: 'ECONNRESET' })
				return leaseWith({
					assertHeld: async () => {
						if (attempt === 2) throw new Error('lease missing')
					},
				})
			},
		})
		expect(run.delays).toEqual([10, 20])
		expect(run.events).toEqual([
			{ type: 'failure', stage: 'acquire', consecutiveFailures: 1, retryDelayMs: 10 },
			{ type: 'failure', stage: 'verify', consecutiveFailures: 2, retryDelayMs: 20, backendPid: 42 },
			{ type: 'released', backendPid: 42 },
			{ type: 'acquired', backendPid: 42, recoveredAfterFailures: 2, acquiredAfterStandby: false },
			{ type: 'released', backendPid: 42 },
		])
		expect(run.errors).toEqual(['[mainnet] indexer ownership failed; stage: acquire; consecutive failures: 1; retry delay: 10ms; backend PID: unavailable; reason: Error; code ECONNRESET', '[mainnet] indexer ownership failed; stage: verify; consecutive failures: 2; retry delay: 20ms; backend PID: 42; reason: Error'])
	})

	test('backs off repeated immediate owned-run failures across reacquisition', async () => {
		const run = await runOwnership({
			// The fourth run stops the loop, after the delay that followed the third failure.
			stopAfterRuns: 4,
			runOwned: async () => {
				throw new Error('immediate owned failure')
			},
		})
		expect(run.ownedRuns).toBe(4)
		expect(run.delays).toEqual([10, 20, 40])
		expect(run.errors).toEqual([
			'[mainnet] indexer ownership failed; stage: owned-run; consecutive failures: 1; retry delay: 10ms; backend PID: 42; reason: Error',
			'[mainnet] indexer ownership failed; stage: owned-run; consecutive failures: 2; retry delay: 20ms; backend PID: 42; reason: Error',
			'[mainnet] indexer ownership failed; stage: owned-run; consecutive failures: 3; retry delay: 40ms; backend PID: 42; reason: Error',
		])
	})

	test('reports acquisition after standby without treating standby as a failure', async () => {
		const run = await runOwnership({ networkId: 'sepolia', acquire: async attempt => (attempt === 1 ? undefined : leaseWith({ backendPid: 52 })) })
		expect(run.events).toEqual([{ type: 'standby' }, { type: 'acquired', backendPid: 52, recoveredAfterFailures: 0, acquiredAfterStandby: true }, { type: 'released', backendPid: 52 }])
		expect(run.infos).toEqual(['[sepolia] indexer ownership reacquired; backend PID: 52; source: standby; previous consecutive failures: 0'])
	})

	test('reports a lease release failure through ownership diagnostics', async () => {
		const run = await runOwnership({
			acquire: async () =>
				leaseWith({
					release: async () => {
						throw Object.assign(new Error('connection secret'), { code: 'ERR_POSTGRES_CONNECTION_CLOSED' })
					},
				}),
		})
		expect(run.events).toEqual([
			{ type: 'acquired', backendPid: 42, recoveredAfterFailures: 0, acquiredAfterStandby: false },
			{ type: 'failure', stage: 'release', consecutiveFailures: 1, retryDelayMs: 10, backendPid: 42 },
			{ type: 'release-failed', backendPid: 42 },
		])
		expect(run.errors).toEqual(['[mainnet] indexer ownership failed; stage: release; consecutive failures: 1; retry delay: 10ms; backend PID: 42; reason: Error; code ERR_POSTGRES_CONNECTION_CLOSED'])
	})
})

test('rejects an indexer lease that moves to another PostgreSQL backend', () => {
	expect(() => assertIndexerLeaseObservation(41, 41, true)).not.toThrow()
	expect(() => assertIndexerLeaseObservation(41, 42, true)).toThrow('Indexer lease moved from PostgreSQL backend 41 to 42; use a direct connection or a session-mode pooler')
	expect(() => assertIndexerLeaseObservation(41, 41, false)).toThrow(DatabaseConsistencyError)
	expect(() => assertIndexerLeaseObservation(41, 41, false)).toThrow('Indexer lease is no longer held by PostgreSQL backend 41')
})

test('rejects an indexer lease release on another backend or without an unlocked lock', () => {
	expect(() => assertIndexerLeaseReleaseObservation(41, 41, true)).not.toThrow()
	expect(() => assertIndexerLeaseReleaseObservation(41, 42, false)).toThrow('Indexer lease moved from PostgreSQL backend 41 to 42')
	expect(() => assertIndexerLeaseReleaseObservation(41, 41, false)).toThrow('Indexer lease unlock failed on PostgreSQL backend 41; lock ownership may already be lost')
})
