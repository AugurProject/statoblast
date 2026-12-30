import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { describe, expect, test } from 'bun:test'
import { createQuestionLedgerDeploymentIndex, mapWithConcurrency, refreshQuestionLedgerDeploymentIndex, registryBlockAnchorIsCanonical } from '../../protocol/live.js'

describe('question ledger discovery', () => {
	test('validates a registry anchor at the current tip without requesting historical blocks', async () => {
		const anchor = { blockNumber: 12n, blockHash: `0x${'12'.repeat(32)}` } as const
		let historicalReads = 0
		expect(
			await registryBlockAnchorIsCanonical(
				anchor,
				async () => anchor,
				async () => {
					historicalReads += 1
					return anchor
				},
			),
		).toBe(true)
		expect(historicalReads).toBe(0)
	})

	test('accepts an older registry anchor when the deterministic simulator cannot read historical blocks', async () => {
		const anchor = { blockNumber: 12n, blockHash: `0x${'12'.repeat(32)}` } as const
		expect(await registryBlockAnchorIsCanonical(anchor, async () => ({ blockNumber: 13n, blockHash: `0x${'13'.repeat(32)}` }))).toBe(true)
	})

	test('caches only the current registry snapshot and rebuilds on a new head', async () => {
		const index = createQuestionLedgerDeploymentIndex<string, { blockHash: `0x${string}`; blockNumber: bigint }>()
		let latest = { blockHash: `0x${'11'.repeat(32)}` as const, blockNumber: 100n }
		const reads: bigint[] = []
		const loadSnapshot = async (anchor: typeof latest) => {
			reads.push(anchor.blockNumber)
			return [anchor.blockNumber.toString()]
		}
		const refresh = () =>
			refreshQuestionLedgerDeploymentIndex(
				index,
				'chain:factory:universe-7',
				async () => latest,
				async () => true,
				loadSnapshot,
			)
		expect(await refresh()).toEqual(['100'])
		expect(await refresh()).toEqual(['100'])
		latest = { ...latest, blockNumber: 105n }
		expect(await refresh()).toEqual(['105'])
		expect(reads).toEqual([100n, 105n])
	})

	test('does not retain orphan registry entries when the discovery anchor is replaced', async () => {
		const index = createQuestionLedgerDeploymentIndex<string, { blockHash: `0x${string}`; blockNumber: bigint }>()
		const orphanAnchor = { blockHash: `0x${'11'.repeat(32)}` as const, blockNumber: 100n }
		const canonicalAnchor = { blockHash: `0x${'22'.repeat(32)}` as const, blockNumber: 100n }
		let latest = orphanAnchor
		let canonicalHash = canonicalAnchor.blockHash
		await expect(
			refreshQuestionLedgerDeploymentIndex(
				index,
				'chain:factory:universe-7',
				async () => latest,
				async anchor => anchor.blockHash === canonicalHash,
				async () => ['orphan'],
			),
		).rejects.toThrow('registry changed during discovery')
		expect(index.deployments).toEqual([])
		expect(index.anchor).toBeUndefined()

		latest = canonicalAnchor
		canonicalHash = canonicalAnchor.blockHash
		expect(
			await refreshQuestionLedgerDeploymentIndex(
				index,
				'chain:factory:universe-7',
				async () => latest,
				async anchor => anchor.blockHash === canonicalHash,
				async () => ['canonical'],
			),
		).toEqual(['canonical'])
		expect(index.deployments).toEqual(['canonical'])
		expect(index.anchor).toEqual(canonicalAnchor)
	})

	test('rebuilds a replaced cached head without retaining orphan entries', async () => {
		const index = createQuestionLedgerDeploymentIndex<string, { blockHash: `0x${string}`; blockNumber: bigint }>()
		let anchor = { blockHash: `0x${'11'.repeat(32)}` as const, blockNumber: 100n }
		await refreshQuestionLedgerDeploymentIndex(
			index,
			'key',
			async () => anchor,
			async () => true,
			async () => ['orphan'],
		)
		anchor = { ...anchor, blockHash: `0x${'22'.repeat(32)}` }
		expect(
			await refreshQuestionLedgerDeploymentIndex(
				index,
				'key',
				async () => anchor,
				async () => true,
				async () => ['canonical'],
			),
		).toEqual(['canonical'])
	})

	test('bounds asynchronous portfolio work while preserving registry order', async () => {
		let active = 0
		let maximumActive = 0
		const results = await mapWithConcurrency([0, 1, 2, 3, 4], 2, async value => {
			active += 1
			maximumActive = Math.max(maximumActive, active)
			await Bun.sleep((5 - value) * 2)
			active -= 1
			return value * 10
		})
		expect(maximumActive).toBe(2)
		expect(results).toEqual([0, 10, 20, 30, 40])
	})

	test('publishes fixed positions with gaps when reads finish out of order', async () => {
		const first = createDeferred<number>()
		const second = createDeferred<number>()
		const third = createDeferred<number>()
		const progress: (number | undefined)[][] = []
		const pending = mapWithConcurrency(
			[first, second, third],
			3,
			async value => await value.promise,
			rows => progress.push(rows),
		)
		second.resolve(20)
		await Bun.sleep(0)
		expect(progress).toEqual([[undefined, 20, undefined]])
		first.resolve(10)
		await Bun.sleep(0)
		expect(progress).toEqual([
			[undefined, 20, undefined],
			[10, 20, undefined],
		])
		third.resolve(30)
		expect(await pending).toEqual([10, 20, 30])
		expect(progress).toEqual([
			[undefined, 20, undefined],
			[10, 20, undefined],
			[10, 20, 30],
		])
	})

	test('counts undefined mapper results as completed progress', async () => {
		const progress: (number | undefined)[][] = []
		expect(
			await mapWithConcurrency(
				[0, 1],
				1,
				async value => (value === 0 ? undefined : value),
				rows => progress.push(rows),
			),
		).toEqual([undefined, 1])
		expect(progress).toEqual([
			[undefined, undefined],
			[undefined, 1],
		])
	})
})
