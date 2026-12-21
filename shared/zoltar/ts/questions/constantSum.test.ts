import { expect, test } from 'bun:test'
import { decodeAnswer, encodeAnswer, maxAnswer } from './constantSum.js'

test('all small outcome weight distributions cover a dense answer interval exactly once', () => {
	let checked = 0
	for (let count = 2; count <= 7; count++) {
		for (let ticks = 1n; ticks <= 10n; ticks++) {
			const seen = new Set<bigint>()
			function visit(prefix: bigint[], remaining: bigint) {
				if (prefix.length < count) {
					for (let next = 0n; next <= remaining; next++) visit([...prefix, next], remaining - next)
					return
				}
				const vector = [...prefix, remaining]
				const answer = encodeAnswer(ticks, vector)
				expect(answer).toBeGreaterThan(0n)
				expect(seen.has(answer)).toBeFalse()
				expect(decodeAnswer(ticks, count, answer)).toEqual(vector)
				seen.add(answer)
				checked++
			}
			visit([0n], ticks)
			expect(BigInt(seen.size)).toBe(maxAnswer(ticks, count))
			expect(encodeAnswer(ticks, [ticks, ...Array<bigint>(count).fill(0n)])).toBe(0n)
		}
	}
	expect(checked).toBe(31806)
})
