// Pinned regression seeds only keep their meaning while these generators return exactly the same values.
// auditFuzzBudget.test.ts pins the first values of each one.

export type Random = { next: () => number; int: (bound: number) => number; chance: (probability: number) => boolean; pick: <T>(values: readonly T[]) => T }
const mulberry32 = (initialState: number) => {
	let state = initialState >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let value = state
		value = Math.imul(value ^ (value >>> 15), value | 1)
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
		return (value ^ (value >>> 14)) >>> 0
	}
}
export const createRandom = (seed: number): Random => {
	const next = mulberry32(seed * 0x9e3779b1 + 0x7f4a7c15)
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

/** One stream for a whole test file. `restart` rewinds it, so a scenario depends only on the seed and its position. */
export const createFractionStream = (seed: number) => {
	let next = mulberry32(seed % 0xffffffff)
	const random = () => next() / 4294967296
	const below = (limit: number) => Math.floor(random() * limit)
	return {
		random,
		below,
		pick: <T>(values: readonly T[]): T => {
			const value = values[below(values.length)]
			if (value === undefined) throw new Error('Cannot pick from an empty list')
			return value
		},
		restart: (from = seed) => {
			next = mulberry32(from % 0xffffffff)
		},
	}
}

/** `bigWords` is the number of 64-bit words behind each `big` value; changing it changes every later value of a seed. */
export const createXorshiftRandom = (seed: number, bigWords = 3) => {
	let state = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n
	const next = () => {
		state ^= (state << 13n) & 0xffffffffffffffffn
		state ^= state >> 7n
		state ^= (state << 17n) & 0xffffffffffffffffn
		return state & 0xffffffffffffffffn
	}
	const words = () => {
		let value = 0n
		for (let word = 0; word < bigWords; word++) value = (value << 64n) | next()
		return value
	}
	return {
		int: (maxExclusive: number) => Number(next() % BigInt(maxExclusive)),
		big: (maxInclusive: bigint) => (maxInclusive <= 0n ? 0n : words() % (maxInclusive + 1n)),
		pick: <T>(items: readonly T[]): T => {
			const item = items[Number(next() % BigInt(items.length))]
			if (item === undefined) throw new Error('empty pick')
			return item
		},
	}
}
export type XorshiftRandom = ReturnType<typeof createXorshiftRandom>
