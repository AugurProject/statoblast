/// <reference types='bun-types' />

import { describe, expect, test } from 'bun:test'
import { keccak256 } from '@zoltar/core-shared/evm/ethereum'
import { sortStringArrayByKeccak } from '@zoltar/core-shared/serialization/sortStringArrayByKeccak'

void describe('sortStringArrayByKeccak', () => {
	void test('returns strings sorted descending by keccak hash and does not mutate input', () => {
		const values = ['Beta', 'Alpha', 'ZETA', '10']
		const sorted = sortStringArrayByKeccak(values)
		const expected = [...values].sort((first, second) => {
			const firstHash = keccak256(new TextEncoder().encode(first.toLowerCase()))
			const secondHash = keccak256(new TextEncoder().encode(second.toLowerCase()))

			if (firstHash > secondHash) return -1
			if (firstHash < secondHash) return 1
			return 0
		})

		expect(values).toEqual(['Beta', 'Alpha', 'ZETA', '10'])
		expect(sorted).toEqual(['Beta', 'Alpha', 'ZETA', '10'])
		expect(sorted).toEqual(expected)
	})

	void test('keeps duplicates in deterministic positions when hashes are equal', () => {
		const values = ['Alpha', 'alpha', 'ALPHA']
		const sorted = sortStringArrayByKeccak(values)
		expect(sorted).toEqual(values)
	})
})
