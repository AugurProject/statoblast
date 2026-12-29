/**
 * Picks the default amount of random testing. CI and release reports run everything; local runs take the quick amount.
 * Set `ZOLTAR_FULL_FUZZ=1` for the full amount locally.
 */
export function fuzzDefault<T>(full: T, quick: T) {
	return process.env['CI'] === 'true' || process.env['ZOLTAR_FULL_FUZZ'] === '1' ? full : quick
}

export function positiveFuzzInteger(name: string, fallback: number) {
	const value = Number(process.env[name] ?? fallback)
	if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive safe integer`)
	return value
}

export function auditFuzzSeeds(defaultSeeds: readonly number[]) {
	if (process.env['AUDIT_FUZZ_SEEDS'] === undefined && process.env['AUDIT_FUZZ_SEED_START'] === undefined) return defaultSeeds
	const count = positiveFuzzInteger('AUDIT_FUZZ_SEEDS', defaultSeeds.length)
	const first = positiveFuzzInteger('AUDIT_FUZZ_SEED_START', 1)
	if (count === 1 && process.env['AUDIT_FUZZ_SEED_START'] !== undefined) return [first]
	if (!Number.isSafeInteger(first + count - 1)) throw new Error('The fuzz seed range exceeds safe integers')
	return [...new Set([...defaultSeeds, ...Array.from({ length: count }, (_, index) => first + index)])]
}

/** Use upper bits so choices between two actors do not just alternate. */
export function seededBelow(initialSeed: number) {
	let state = BigInt(initialSeed)
	return (limit: bigint) => {
		if (limit <= 0n) throw new Error('Random bound must be positive')
		state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n)
		return ((state >> 8n) * limit) >> 56n
	}
}
