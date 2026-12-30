import { expect, test } from 'bun:test'
import { commitCanonicalRead, commitSparseCanonicalBatch, confirmCanonicalBlock, safeIndexerFailure } from '../../src/indexer-runtime.ts'

test('refuses to commit a block that changed during RPC collection', async () => {
	const indexedHash = `0x${'1'.repeat(64)}` as const
	const replacementHash = `0x${'2'.repeat(64)}` as const
	await expect(confirmCanonicalBlock(100n, indexedHash, async () => replacementHash)).rejects.toThrow('Block 100 changed while it was being indexed')
	expect(safeIndexerFailure(await confirmCanonicalBlock(100n, indexedHash, async () => replacementHash).catch(error => error))).toBe('The remote canonical chain changed while indexing; retrying')
	await expect(confirmCanonicalBlock(100n, indexedHash, async () => indexedHash)).resolves.toBeUndefined()
})

test('does not commit a sparse batch when its prior checkpoint changed', async () => {
	const checkpointHash = `0x${'1'.repeat(64)}` as const
	const replacementHash = `0x${'2'.repeat(64)}` as const
	const endHash = `0x${'3'.repeat(64)}` as const
	let checkpointReads = 0
	const visible: number[] = []
	await expect(
		commitSparseCanonicalBatch(
			[
				{ number: 100n, hash: checkpointHash },
				{ number: 200n, hash: endHash },
			],
			async blockNumber => {
				if (blockNumber !== 100n) return endHash
				checkpointReads += 1
				return checkpointReads === 1 ? checkpointHash : replacementHash
			},
			async validateBeforeCommit => {
				const staged = [150, 200]
				try {
					await validateBeforeCommit()
					visible.push(...staged)
				} catch (error) {
					staged.length = 0
					throw error
				}
			},
		),
	).rejects.toThrow('Block 100 changed while it was being indexed')
	expect(visible).toEqual([])
})

test('does not commit balance evidence when the anchor changes after the read', async () => {
	const indexedHash = `0x${'1'.repeat(64)}` as const
	const replacementHash = `0x${'2'.repeat(64)}` as const
	let committed = false
	await expect(
		commitCanonicalRead(
			100n,
			indexedHash,
			async () => ['balance evidence'],
			async () => replacementHash,
			async () => {
				committed = true
			},
		),
	).rejects.toThrow('Block 100 changed while it was being indexed')
	expect(committed).toBe(false)
})
