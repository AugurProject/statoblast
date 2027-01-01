import type { DiscoveryIssue } from '../../src/operations/types.ts'
import { formatDiscoveryWarnings } from '../../src/monitoring/discovery-coverage.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { discoverEcosystemSnapshot } from '../../src/monitoring/discovery.ts'
import { DISCOVERY_RPC_CONCURRENCY, DISCOVERY_RPC_QUEUE_LIMIT, drainConcurrent, limitDiscoveryConcurrency, mapWithConcurrency, type ChaosReadClient } from '../../src/monitoring/discovery-client.ts'
import { discoverShareInventory } from '../../src/monitoring/discovery-share-inventory.ts'
import { IMMUTABLE_TOPOLOGY_CACHE_SCHEMA_VERSION, IMMUTABLE_TOPOLOGY_MAXIMUM_QUESTION_LABEL_UTF8_BYTES, type CanonicalImmutableTopologyCache } from '../../src/monitoring/topology-schema.ts'
import { loadImmutableTopologyCacheWithinLimits, saveImmutableTopologyCache } from '../../src/monitoring/topology-cache.ts'
import { address, hash, snapshotFixture } from '../operations/fixture.ts'
import { releaseDiscoveryFixtures, temporaryStatePath, topologyIdentity, fakeClient } from '../support/discovery-client.ts'

afterEach(releaseDiscoveryFixtures)

describe('discovery limits and topology checkpoints', () => {
	test('bounds provider concurrency under maximum-limit fan-out', async () => {
		let active = 0
		let peak = 0
		const invoked = new Set<PropertyKey>()
		const client = new Proxy({} as ChaosReadClient, {
			get(_target, property) {
				if (!new Set<PropertyKey>(['getBlockNumber', 'getChainId', 'getLogs', 'request']).has(property)) throw new Error(`Unexpected client method ${String(property)}`)
				return async () => {
					invoked.add(property)
					active += 1
					peak = Math.max(peak, active)
					await new Promise(resolve => setTimeout(resolve, 1))
					active -= 1
					return 31337
				}
			},
		})
		const limited = limitDiscoveryConcurrency(client)
		const settled = await Promise.allSettled(
			Array.from({ length: DISCOVERY_RPC_CONCURRENCY + DISCOVERY_RPC_QUEUE_LIMIT + 1 }, (_, index) => {
				if (index % 4 === 0) return limited.getBlockNumber()
				if (index % 4 === 1) return limited.getChainId()
				if (index % 4 === 2) return limited.getLogs({})
				const request = Reflect.get(limited, 'request')
				if (typeof request !== 'function') throw new Error('Limited test client lost its request method')
				return Promise.resolve(request.call(limited, { method: 'eth_chainId' }))
			}),
		)
		expect(peak).toBe(DISCOVERY_RPC_CONCURRENCY)
		expect(invoked).toEqual(new Set(['getBlockNumber', 'getChainId', 'getLogs', 'request']))
		expect(settled.filter(result => result.status === 'rejected')).toHaveLength(1)
		expect(settled.find(result => result.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: `Discovery RPC queue exceeded its ${DISCOVERY_RPC_QUEUE_LIMIT.toString()}-request safety limit` }) })
	})

	test('drains in-flight bounded workers and stops assigning work before rejecting', async () => {
		let release: (() => void) | undefined
		const gate = new Promise<void>(resolve => {
			release = resolve
		})
		const started: number[] = []
		let observedFailure: Error | undefined
		const completion = mapWithConcurrency(
			Array.from({ length: 30 }, (_, index) => index),
			DISCOVERY_RPC_CONCURRENCY,
			async (_value, index) => {
				started.push(index)
				if (index === 0) throw new Error('first worker failed')
				await gate
				return index
			},
		).then(
			() => undefined,
			error => {
				if (error instanceof Error) observedFailure = error
			},
		)
		await new Promise(resolve => setTimeout(resolve, 0))
		try {
			expect(observedFailure).toBeUndefined()
			expect(started).toEqual(Array.from({ length: DISCOVERY_RPC_CONCURRENCY }, (_, index) => index))
		} finally {
			release?.()
			await completion
		}
		expect(observedFailure?.message).toBe('first worker failed')
		expect(started).toEqual(Array.from({ length: DISCOVERY_RPC_CONCURRENCY }, (_, index) => index))
		expect(await mapWithConcurrency([1, 2, 3], DISCOVERY_RPC_CONCURRENCY, async value => value * 2)).toEqual([2, 4, 6])
		let undefinedRejectionObserved = false
		let undefinedRejectionStarts = 0
		try {
			await mapWithConcurrency([1, 2, 3], 1, async () => {
				undefinedRejectionStarts += 1
				throw undefined
			})
		} catch (error) {
			undefinedRejectionObserved = true
			expect(error).toBeUndefined()
		}
		expect(undefinedRejectionObserved).toBeTrue()
		expect(undefinedRejectionStarts).toBe(1)
	})

	test('drains all already-started RPC work before surfacing a concurrent failure', async () => {
		let release: (() => void) | undefined
		const gate = new Promise<void>(resolve => {
			release = resolve
		})
		let rejected = false
		const completion = drainConcurrent([Promise.reject(new Error('anchored read failed')), gate]).catch(error => {
			rejected = true
			throw error
		})
		await new Promise(resolve => setTimeout(resolve, 0))
		expect(rejected).toBeFalse()
		release?.()
		await expect(completion).rejects.toThrow('anchored read failed')
	})

	test('rejects an aggregate pool-by-universe fan-out before issuing RPC requests', async () => {
		const fake = fakeClient(10n)
		await expect(
			discoverEcosystemSnapshot({
				anchorBlockNumber: 10n,
				client: fake.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				limits: { maxPools: 101, maxQuestions: 1, maxUniverses: 100 },
				wallet: address(1),
			}),
		).rejects.toThrow('maxPools × maxUniverses exceeds the 10000-item discovery safety envelope')
		expect(fake.requested()).toBeUndefined()
		expect(fake.contractReads).toEqual([])
	})

	test('preflights categorical share-migration fan-out at the aggregate boundary', async () => {
		const fixture = snapshotFixture()
		const pool = fixture.pools[0]
		const universe = fixture.universes[0]
		const question = fixture.questions[0]
		if (pool === undefined || universe === undefined || question === undefined) throw new Error('Share-inventory fixture is incomplete')
		const reads: string[] = []
		const client = new Proxy({} as ChaosReadClient, {
			get(_target, property) {
				if (property !== 'readContract') throw new Error(`Unexpected client method ${String(property)}`)
				return async (parameters: { functionName: string }) => {
					reads.push(parameters.functionName)
					if (parameters.functionName === 'balanceOf') return 0n
					if (parameters.functionName === 'isApprovedForAll') return false
					if (parameters.functionName === 'getChildUniverseId') return 1n
					throw new Error(`Unexpected share-inventory read ${parameters.functionName}`)
				}
			},
		})
		const context = { anchorBlockNumber: 10n, client, deployments: fixture.deployments, wallet: fixture.wallet.address }
		const forkedUniverse = { ...universe, forkQuestionId: question.id, forkTime: '1' }
		const withinQuestion = { ...question, kind: 'categorical' as const, outcomeLabels: Array.from({ length: 2_498 }, (_, index) => `Outcome ${index.toString()}`) }
		const warnings: DiscoveryIssue[] = []
		expect(await discoverShareInventory(context, [pool], fixture.pairs, [forkedUniverse], [withinQuestion], 10n, warnings)).toHaveLength(1)
		expect(formatDiscoveryWarnings(warnings)).toEqual([])
		expect(reads.filter(name => name === 'getChildUniverseId')).toHaveLength(2_499)

		reads.length = 0
		const overflowQuestion = { ...withinQuestion, outcomeLabels: [...withinQuestion.outcomeLabels, 'Overflow'] }
		expect(await discoverShareInventory(context, [pool], fixture.pairs, [forkedUniverse], [overflowQuestion], 10n, warnings)).toEqual([])
		expect(formatDiscoveryWarnings(warnings)).toEqual(['Share-inventory discovery truncated because planned approval and migration fan-out is at least 10002 entries, exceeding the configured 10000-entry aggregate limit'])
		expect(reads).toEqual([])
	})

	test('preflights reused pair operators without allocating quadratic approval state', async () => {
		const fixture = snapshotFixture()
		const templatePool = fixture.pools[0]
		const templatePair = fixture.pairs[0]
		const templateUniverse = fixture.universes[0]
		if (templatePool === undefined || templatePair === undefined || templateUniverse === undefined) throw new Error('Share-inventory fixture is incomplete')
		const pools = Array.from({ length: 100 }, (_, index) => ({ ...templatePool, address: address(1_000 + index), coordinator: address(2_000 + index), universeId: index.toString() }))
		const pairs = pools.map((pool, index) => ({ ...templatePair, address: address(3_000 + index), pool: pool.address, universeId: pool.universeId }))
		const universes = pools.map((pool, index) => ({ ...templateUniverse, id: pool.universeId, repToken: address(4_000 + index) }))
		let reads = 0
		const client = new Proxy({} as ChaosReadClient, {
			get() {
				return async () => {
					reads += 1
					throw new Error('Share-inventory RPC must not start after an oversized preflight')
				}
			},
		})
		const warnings: DiscoveryIssue[] = []
		expect(await discoverShareInventory({ anchorBlockNumber: 10n, client, deployments: fixture.deployments, wallet: fixture.wallet.address }, pools, pairs, universes, fixture.questions, 10n, warnings)).toEqual([])
		expect(formatDiscoveryWarnings(warnings)).toEqual(['Share-inventory discovery truncated because planned approval and migration fan-out is at least 10100 entries, exceeding the configured 10000-entry aggregate limit'])
		expect(reads).toBe(0)
	})

	test('treats topology limits as strict resident totals and fails closed when registries exceed them', async () => {
		const fake = fakeClient(10n, hash(1), {
			childOutcomesByUniverse: { '0': [1n, 2n, 3n] },
			questionIds: [101n, 102n, 103n],
		})
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 2, maxQuestions: 2, maxUniverses: 2 },
			wallet: address(1),
		})
		expect(snapshot.questions).toEqual([])
		expect(snapshot.universes.map(universe => universe.id)).toEqual(['0', '1'])
		expect(snapshot.discoveryIssues).toContainEqual({ kind: 'universe-limit', retained: 2, limit: 2 })
		expect(snapshot.discoveryIssues).toContainEqual({ kind: 'registry', collection: 'questions', label: 'Question', authenticated: '2', canonicalCount: '3', residentLimit: '2' })
		expect(snapshot.warnings).toContain('Question discovery truncated while bounded catch-up authenticated 2 of 3 canonical entries')
		expect(snapshot.warnings.some(warning => warning.startsWith('Universe discovery truncated'))).toBeTrue()
	})

	test('bounds a wide universe fan-out to the resident envelope without building an unbounded queue', async () => {
		const childOutcomes = Array.from({ length: 1_000 }, (_, index) => BigInt(index + 1))
		const fake = fakeClient(10n, hash(1), { childOutcomesByUniverse: { '0': childOutcomes } })
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 3, maxQuestions: 3, maxUniverses: 3 },
			wallet: address(1),
		})
		expect(snapshot.universes.map(universe => universe.id)).toEqual(['0', '1', '2'])
		expect(snapshot.warnings.some(warning => warning.startsWith('Universe discovery truncated at 3 retained universes'))).toBeTrue()
		expect(fake.contractReads.filter(read => read.functionName === 'getDeployedChildUniverses').map(read => read.args)).toEqual([[0n, 0n, 3n]])
	})

	test('advances oversized counted-registry cursors across restarts while retaining no historical topology', async () => {
		const statePath = await temporaryStatePath()
		const questionIds = Array.from({ length: 11 }, (_, index) => BigInt(100 + index))
		const poolDeployments = Array.from({ length: 11 }, (_, index) => ({
			parent: address(0),
			priceFeed: address(1_000 + index),
			questionId: questionIds[index] ?? 0n,
			questionLedger: address(2_000 + index),
			shareToken: address(3_000 + index),
			universeId: 0n,
		}))
		const limits = { maxPools: 3, maxQuestions: 3, maxUniverses: 3 }
		let previousAnchor: bigint | undefined
		for (let cycle = 0; cycle < 4; cycle += 1) {
			const anchor = 10n + BigInt(cycle)
			const historicalBlockHashes = previousAnchor === undefined ? {} : { [previousAnchor.toString()]: hash(Number(previousAnchor)) }
			const fake = fakeClient(anchor, hash(Number(anchor)), { historicalBlockHashes, poolDeployments, questionIds })
			const restored = await loadImmutableTopologyCacheWithinLimits({ identity: topologyIdentity(), limits, statePath })
			let checkpoint: CanonicalImmutableTopologyCache | undefined
			const snapshot = await discoverEcosystemSnapshot({
				anchorBlockNumber: anchor,
				client: fake.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				limits,
				recordTopologyCache: value => {
					checkpoint = value
				},
				...(restored === undefined ? {} : { topologyCache: restored }),
				wallet: address(1),
			})
			if (checkpoint === undefined) throw new Error('Oversized discovery did not record its durable cursor')
			const expectedCursor = Math.min((cycle + 1) * limits.maxQuestions, questionIds.length)
			expect(checkpoint.discoveryCursors.questions).toMatchObject({ canonicalCount: questionIds.length.toString(), nextIndex: expectedCursor.toString(), retentionMode: 'overflow' })
			expect(checkpoint.discoveryCursors.poolDeployments).toMatchObject({ canonicalCount: poolDeployments.length.toString(), nextIndex: expectedCursor.toString(), retentionMode: 'overflow' })
			expect(checkpoint.questions).toEqual([])
			expect(checkpoint.poolDeployments).toEqual([])
			expect(snapshot.questions).toEqual([])
			expect(snapshot.pools).toEqual([])
			expect(fake.contractReads.filter(read => read.functionName === 'getQuestions')).toHaveLength(1)
			expect(fake.contractReads.filter(read => read.functionName === 'questionLedgerDeploymentsRange')).toHaveLength(1)
			expect(fake.contractReads.filter(read => read.functionName === 'questions')).toHaveLength(0)
			expect(fake.contractReads.filter(read => read.functionName === 'questionCreatedTimestamp')).toHaveLength(0)
			expect(fake.contractReads.filter(read => read.functionName === 'getOutcomeLabel')).toHaveLength(0)
			await saveImmutableTopologyCache(statePath, topologyIdentity(), checkpoint, limits)
			previousAnchor = anchor
		}
		const exact = await loadImmutableTopologyCacheWithinLimits({ identity: topologyIdentity(), limits, statePath })
		expect(exact?.discoveryCursors.questions).toMatchObject({ canonicalCount: '11', nextIndex: '11', retentionMode: 'overflow' })
		expect(exact?.discoveryCursors.poolDeployments).toMatchObject({ canonicalCount: '11', nextIndex: '11', retentionMode: 'overflow' })
		expect(exact?.questions).toEqual([])
		expect(exact?.poolDeployments).toEqual([])
	})

	const labelDeployments = { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) }

	test.each([1, DISCOVERY_RPC_CONCURRENCY])('bounds indexed label reads across %i simultaneous questions', async count => {
		const labels = Array.from({ length: count === 1 ? 512 : 12 }, (_, index) => `Outcome ${index.toString()}`)
		const questionIds = Array.from({ length: count }, (_, i) => BigInt(i + 101))
		let active = 0
		let peak = 0
		const fake = fakeClient(10n, hash(1), {
			outcomeLabelsByQuestion: Object.fromEntries(questionIds.map(id => [id, labels])),
			questionIds,
			beforeLabelRead: async () => {
				peak = Math.max(peak, ++active)
				await Bun.sleep(1)
				active--
			},
		})
		const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: labelDeployments, wallet: address(1) })
		expect(peak).toBeLessThanOrEqual(DISCOVERY_RPC_CONCURRENCY)
		expect(snapshot.questions.map(question => question.outcomeLabels)).toEqual(questionIds.map(() => labels))
		for (const id of questionIds) expect(fake.contractReads.filter(read => read.functionName === 'getOutcomeLabel' && read.args?.[0] === id).map(read => read.args?.[1])).toEqual(labels.map((_, index) => BigInt(index + 1)))
	})

	test('rejects an excessive outcome count before requesting any labels', async () => {
		const fake = fakeClient(10n, hash(1), {
			outcomeCount: 1n << 200n,
			questionIds: [101n],
		})
		await expect(discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: labelDeployments, limits: { maxOutcomeLabelsPerQuestion: 512 }, wallet: address(1) })).rejects.toThrow('Question 101 exceeds the configured 512-label discovery limit')
		expect(fake.contractReads.filter(read => read.functionName === 'getOutcomeLabel')).toHaveLength(0)
	})

	test('rejects outcome labels that exceed the configured UTF-8 byte budget', async () => {
		const fake = fakeClient(10n, hash(1), {
			outcomeLabelsByQuestion: { '101': ['é'] },
			questionIds: [101n],
		})
		await expect(discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: labelDeployments, limits: { maxOutcomeLabelUtf8BytesPerQuestion: 1 }, wallet: address(1) })).rejects.toThrow('Question 101 outcome labels exceed the configured 1-byte UTF-8 discovery limit')
	})

	test('discovers and persists an escaped outcome label at the shared UTF-8 byte boundary', async () => {
		const statePath = await temporaryStatePath()
		const boundaryLabel = '\u0000'.repeat(IMMUTABLE_TOPOLOGY_MAXIMUM_QUESTION_LABEL_UTF8_BYTES)
		const fake = fakeClient(10n, hash(10), {
			outcomeLabelsByQuestion: { '101': [boundaryLabel] },
			questionIds: [101n],
		})
		let checkpoint: CanonicalImmutableTopologyCache | undefined
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fake.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			recordTopologyCache: value => {
				checkpoint = value
			},
			wallet: address(1),
		})
		if (checkpoint === undefined) throw new Error('Boundary-label discovery did not produce a topology checkpoint')
		expect(snapshot.questions[0]?.outcomeLabels[0]?.length).toBe(IMMUTABLE_TOPOLOGY_MAXIMUM_QUESTION_LABEL_UTF8_BYTES)
		await saveImmutableTopologyCache(statePath, topologyIdentity(), checkpoint)
		const restored = await loadImmutableTopologyCacheWithinLimits({ identity: topologyIdentity(), limits: { maxPools: 1_000_000, maxQuestions: 1_000_000, maxUniverses: 1_000_000 }, statePath })
		expect(restored?.questions[0]?.outcomeLabels[0]).toBe(boundaryLabel)
		await expect(
			discoverEcosystemSnapshot({
				anchorBlockNumber: 10n,
				client: fake.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				limits: { maxOutcomeLabelUtf8BytesPerQuestion: IMMUTABLE_TOPOLOGY_MAXIMUM_QUESTION_LABEL_UTF8_BYTES + 1 },
				wallet: address(1),
			}),
		).rejects.toThrow('immutable-topology safety envelope')
	})

	test('reuses only checkpoint-authenticated immutable topology and pages from prior collection boundaries', async () => {
		const first = fakeClient(10n, hash(10), {
			childOutcomesByUniverse: { '0': [1n, 2n, 3n] },
			questionIds: [101n, 102n, 103n],
		})
		let checkpoint: CanonicalImmutableTopologyCache | undefined
		let initialChanged: boolean | undefined
		await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: first.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
			recordTopologyCache: (value, changed) => {
				checkpoint = value
				initialChanged = changed
			},
			wallet: address(1),
		})
		if (checkpoint === undefined) throw new Error('Initial immutable topology checkpoint was not recorded')
		expect(initialChanged).toBe(true)

		const next = fakeClient(11n, hash(11), {
			childOutcomesByUniverse: { '0': [1n, 2n, 3n, 4n] },
			historicalBlockHashes: { '10': hash(10) },
			questionIds: [101n, 102n, 103n, 104n],
		})
		let nextCheckpoint: CanonicalImmutableTopologyCache | undefined
		let extendedChanged: boolean | undefined
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 11n,
			client: next.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
			recordTopologyCache: (value, changed) => {
				nextCheckpoint = value
				extendedChanged = changed
			},
			topologyCache: checkpoint,
			wallet: address(1),
		})
		expect(snapshot.questions.map(question => question.id)).toEqual(['101', '102', '103', '104'])
		expect(snapshot.universes.map(universe => universe.id)).toEqual(['0', '1', '2', '3', '4'])
		expect(next.contractReads.filter(read => read.functionName === 'questions')).toHaveLength(1)
		expect(next.contractReads.filter(read => read.functionName === 'questionCreatedTimestamp')).toHaveLength(1)
		expect(next.contractReads.filter(read => read.functionName === 'getOutcomeLabel')).toHaveLength(2)
		expect(next.contractReads.filter(read => read.functionName === 'getQuestions').map(read => read.args)).toEqual([[3n, 1n]])
		expect(next.contractReads.filter(read => read.functionName === 'forkBurnDivisor')).toHaveLength(0)
		expect(next.contractReads.filter(read => read.functionName === 'getDeployedChildUniverses' && read.args?.[0] === 0n).map(read => read.args)).toEqual([[0n, 3n, 7n]])
		expect(nextCheckpoint?.anchor).toEqual({ blockHash: hash(11), blockNumber: '11' })
		expect(extendedChanged).toBe(true)

		if (nextCheckpoint === undefined) throw new Error('Extended immutable topology checkpoint was not recorded')
		const unchanged = fakeClient(12n, hash(13), {
			childOutcomesByUniverse: { '0': [1n, 2n, 3n, 4n] },
			historicalBlockHashes: { '11': hash(11) },
			questionIds: [101n, 102n, 103n, 104n],
		})
		let unchangedCheckpoint: CanonicalImmutableTopologyCache | undefined
		let unchangedChanged: boolean | undefined
		await discoverEcosystemSnapshot({
			anchorBlockNumber: 12n,
			client: unchanged.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
			recordTopologyCache: (value, changed) => {
				unchangedCheckpoint = value
				unchangedChanged = changed
			},
			topologyCache: nextCheckpoint,
			wallet: address(1),
		})
		expect(unchangedChanged).toBe(false)
		expect(unchangedCheckpoint?.anchor).toEqual({ blockHash: hash(13), blockNumber: '12' })
		expect(unchanged.contractReads.filter(read => read.functionName === 'questions')).toHaveLength(0)

		const reorged = fakeClient(11n, hash(12), {
			childOutcomesByUniverse: { '0': [1n, 2n] },
			historicalBlockHashes: { '10': hash(99) },
			questionIds: [101n, 102n],
		})
		let reorgChanged: boolean | undefined
		await discoverEcosystemSnapshot({
			anchorBlockNumber: 11n,
			client: reorged.client,
			deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
			limits: { maxPools: 10, maxQuestions: 10, maxUniverses: 10 },
			recordTopologyCache: (_value, changed) => {
				reorgChanged = changed
			},
			topologyCache: checkpoint,
			wallet: address(1),
		})
		expect(reorged.contractReads.filter(read => read.functionName === 'questions')).toHaveLength(2)
		expect(reorged.contractReads.filter(read => read.functionName === 'getQuestions').map(read => read.args)).toEqual([[0n, 2n]])
		expect(reorgChanged).toBe(true)
	})

	test('rebuilds a noncanonical topology checkpoint and treats an unavailable history probe as an endpoint failure', async () => {
		const base: CanonicalImmutableTopologyCache = {
			anchor: { blockHash: hash(10), blockNumber: '10' },
			discoveryCursors: {
				poolDeployments: { canonicalCount: '0', commitment: hash(0), nextIndex: '0', residentLimit: '100', retentionMode: 'resident' },
				questions: { canonicalCount: '1', commitment: hash(20), nextIndex: '1', residentLimit: '100', retentionMode: 'resident' },
				vaultsByPool: {},
			},
			pairsByPool: {},
			poolDeployments: [],
			questions: [{ createdAt: '1', endTime: '3', id: '101', kind: 'binary', numTicks: '2', outcomeLabels: ['Yes', 'No'], startTime: '2' }],
			schemaVersion: IMMUTABLE_TOPOLOGY_CACHE_SCHEMA_VERSION,
			universeChildren: {},
			vaultsByPool: {},
		}
		const cases = [
			{ anchorBlockNumber: 9n, cache: base, graph: { questionIds: [101n] } },
			{ anchorBlockNumber: 10n, cache: base, graph: { questionIds: [101n] }, hash: hash(11) },
		]
		for (const candidate of cases) {
			const fake = fakeClient(candidate.anchorBlockNumber, candidate.hash ?? hash(Number(candidate.anchorBlockNumber)), candidate.graph)
			let changed: boolean | undefined
			await discoverEcosystemSnapshot({
				anchorBlockNumber: candidate.anchorBlockNumber,
				client: fake.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				recordTopologyCache: (_value, valueChanged) => {
					changed = valueChanged
				},
				topologyCache: candidate.cache,
				wallet: address(1),
			})
			expect(changed).toBe(true)
			expect(fake.contractReads.filter(read => read.functionName === 'questions')).toHaveLength(1)
		}
		const unavailable = fakeClient(11n, hash(11), { historicalBlockErrors: ['10'], questionIds: [101n] })
		await expect(
			discoverEcosystemSnapshot({
				anchorBlockNumber: 11n,
				client: unavailable.client,
				deployments: { openOracle: address(6), questionData: address(3), securityPoolFactory: address(4), questionForker: address(5), tradingFactory: address(8), tradingRouter: address(9), weth: address(7), zoltar: address(2) },
				topologyCache: base,
				wallet: address(1),
			}),
		).rejects.toThrow('Historical block 10 unavailable')
		expect(unavailable.contractReads).toEqual([])
	})
})
