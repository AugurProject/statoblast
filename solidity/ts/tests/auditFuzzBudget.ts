/**
 * One set of environment variables controls every audit fuzz file:
 *
 * - Files that run a list of seeds: `AUDIT_FUZZ_SEEDS` (how many extra) and `AUDIT_FUZZ_SEED_START` (the first one). The
 *   pinned regression seeds always run too, except that `AUDIT_FUZZ_SEEDS=1` with a start replays exactly that seed.
 * - Files that draw one stream until their budget ends: `AUDIT_FUZZ_SEED` and `AUDIT_FUZZ_SECONDS`, or `AUDIT_FUZZ_ROUNDS`
 *   for an exact number of scenarios. Seconds win when both are set.
 *
 * Empty, zero and otherwise invalid values fail. Every failure prints a command that replays it.
 */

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

export const shrinkingEnabled = () => process.env['AUDIT_FUZZ_SHRINK'] !== '0'

/** First state of the stream in files that spend a budget instead of running a seed list. */
export const auditFuzzSeed = () => positiveFuzzInteger('AUDIT_FUZZ_SEED', 20261113)

type Budget = { seconds: number } | { rounds: number }
/** `start` returns whether another scenario may run after `completed` of them. The first one always runs. */
export function fuzzBudget(defaultBudget: Budget) {
	const chosen = (name: string) => (process.env[name] === undefined ? undefined : positiveFuzzInteger(name, 1))
	const seconds = chosen('AUDIT_FUZZ_SECONDS')
	const rounds = chosen('AUDIT_FUZZ_ROUNDS')
	const budget = (): Budget => {
		if (seconds !== undefined) return { seconds }
		return rounds === undefined ? defaultBudget : { rounds }
	}
	const limit = budget()
	return {
		start: (secondsScale = 1) => {
			if ('rounds' in limit) return (completed: number) => completed < limit.rounds
			const deadline = performance.now() + limit.seconds * secondsScale * 1000
			return (completed: number) => completed === 0 || performance.now() < deadline
		},
	}
}

/** A command that repeats one failure. `file` is the test file's name without its extension. */
export function fuzzReplay(file: string, environment: Record<string, number | undefined>) {
	const settings = Object.entries(environment).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`]))
	return `Replay: ${settings.join(' ')} bun ./tooling/testing/bun-test.mts solidity/ts/tests/${file}.test.ts`
}
export const seedReplay = (file: string, seed: number, steps?: number) => fuzzReplay(file, { AUDIT_FUZZ_SEEDS: 1, AUDIT_FUZZ_SEED_START: seed, AUDIT_FUZZ_STEPS: steps })

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Adds the replay command, read at the time of the failure, to whatever `run` throws. */
export async function withReplay(replay: () => string, run: () => Promise<void>) {
	try {
		await run()
	} catch (error) {
		throw new Error(`${messageOf(error)}\n${replay()}`, { cause: error })
	}
}

/** Runs scenarios 1, 2, ... of one random stream while the budget lasts. */
export async function fuzzScenarios(replay: (scenario: number) => string, mayRun: (completed: number) => boolean, run: (scenario: number) => Promise<void>) {
	for (let scenario = 1; mayRun(scenario - 1); scenario++)
		await withReplay(
			() => replay(scenario),
			() => run(scenario),
		)
}

/** Runs the seeds in order and stops after `limit` failures. `run` returns or throws the failure of one seed. */
export async function fuzzFailures(file: string, runs: readonly { seed: number; steps?: number }[], limit: number, run: (seed: number, steps: number | undefined) => Promise<string | undefined>) {
	const failures: string[] = []
	for (const { seed, steps } of runs) {
		const failure = await run(seed, steps).catch(messageOf)
		if (failure === undefined) continue
		const report = `seed ${seed}: ${failure}\n${seedReplay(file, seed, steps)}`
		console.log(report)
		failures.push(report)
		if (failures.length >= limit) break
	}
	return failures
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
