export type Random = { next: () => number; int: (bound: number) => number; chance: (probability: number) => boolean; pick: <T>(values: readonly T[]) => T }
export const createRandom = (seed: number): Random => {
	let state = (seed * 0x9e3779b1 + 0x7f4a7c15) >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let value = state
		value = Math.imul(value ^ (value >>> 15), value | 1)
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
		return (value ^ (value >>> 14)) >>> 0
	}
	const int = (bound: number) => next() % bound
	return {
		next,
		int,
		chance: probability => next() / 4294967296 < probability,
		pick: values => {
			const value = values[int(values.length)]
			if (value === undefined) throw new Error('Empty random choice')
			return value
		},
	}
}
/** Log-uniform amount between 10^low and 10^high with random low-order digits. */
export const randomAmount = (random: Random, low: number, high: number) => {
	const exponent = BigInt(low + random.int(high - low + 1))
	return 10n ** exponent * BigInt(1 + random.int(9)) + (random.chance(0.5) ? BigInt(random.int(1_000_000)) : 0n)
}
