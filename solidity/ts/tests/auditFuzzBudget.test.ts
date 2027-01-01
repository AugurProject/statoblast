import { afterEach, expect, test } from 'bun:test'
import { auditFuzzSeed, auditFuzzSeeds, fuzzBudget, fuzzDefault, fuzzFailures, fuzzScenarios, positiveFuzzInteger, seededBelow, seedReplay } from './auditFuzzBudget'
import { createFractionStream, createRandom, createXorshiftRandom } from './auditFuzzRandom'
import { shrinkTrace } from './auditFuzzShrink'

const names = ['AUDIT_FUZZ_SEEDS', 'AUDIT_FUZZ_SEED_START', 'AUDIT_FUZZ_STEPS', 'AUDIT_FUZZ_SEED', 'AUDIT_FUZZ_SECONDS', 'AUDIT_FUZZ_ROUNDS', 'CI', 'ZOLTAR_FULL_FUZZ'] as const
const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
afterEach(() => {
	for (const name of names) {
		const value = original[name]
		if (value === undefined) delete process.env[name]
		else process.env[name] = value
	}
})

test('#1513: empty and invalid required corpora fail instead of passing without scenarios', () => {
	for (const value of ['0', '-1', 'NaN', '1.5', '9007199254740992', '']) {
		process.env['AUDIT_FUZZ_STEPS'] = value
		expect(() => positiveFuzzInteger('AUDIT_FUZZ_STEPS', 70)).toThrow('positive safe integer')
		process.env['AUDIT_FUZZ_SEEDS'] = value
		expect(() => auditFuzzSeeds([1, 8])).toThrow('AUDIT_FUZZ_SEEDS must be a positive safe integer')
		process.env['AUDIT_FUZZ_SEEDS'] = '2'
		process.env['AUDIT_FUZZ_SEED_START'] = value
		expect(() => auditFuzzSeeds([1, 8])).toThrow('AUDIT_FUZZ_SEED_START must be a positive safe integer')
		delete process.env['AUDIT_FUZZ_SEED_START']
		process.env['AUDIT_FUZZ_SEED'] = value
		expect(() => auditFuzzSeed()).toThrow('AUDIT_FUZZ_SEED must be a positive safe integer')
		process.env['AUDIT_FUZZ_SECONDS'] = value
		expect(() => fuzzBudget({ seconds: 3 })).toThrow('AUDIT_FUZZ_SECONDS must be a positive safe integer')
		// A valid value for one limit does not excuse an invalid one for the other.
		process.env['AUDIT_FUZZ_SECONDS'] = '3'
		process.env['AUDIT_FUZZ_ROUNDS'] = value
		expect(() => fuzzBudget({ seconds: 3 })).toThrow('AUDIT_FUZZ_ROUNDS must be a positive safe integer')
		delete process.env['AUDIT_FUZZ_ROUNDS']
	}
})

test('#1513: extending the corpus preserves pinned regressions and exact replay is explicit', () => {
	process.env['AUDIT_FUZZ_SEEDS'] = '3'
	process.env['AUDIT_FUZZ_SEED_START'] = '37'
	expect(auditFuzzSeeds([1, 8, 37])).toEqual([1, 8, 37, 38, 39])
	process.env['AUDIT_FUZZ_SEEDS'] = '1'
	expect(auditFuzzSeeds([1, 8, 37])).toEqual([37])
})

test('CI and full runs keep every default seed while local runs take the quick amount', () => {
	delete process.env['CI']
	delete process.env['ZOLTAR_FULL_FUZZ']
	expect(fuzzDefault('full', 'quick')).toBe('quick')
	process.env['ZOLTAR_FULL_FUZZ'] = '1'
	expect(fuzzDefault('full', 'quick')).toBe('full')
	delete process.env['ZOLTAR_FULL_FUZZ']
	process.env['CI'] = 'true'
	expect(fuzzDefault('full', 'quick')).toBe('full')
})

test('seeded choices replay across changing bounds and reach both wallets', () => {
	const draw = seededBelow(31)
	const replay = seededBelow(31)
	const wallets = new Set<bigint>()
	for (const limit of [2n, 2n, 1n, 7n, 2n, 2n, 3n * 10n ** 18n]) {
		const choice = draw(limit)
		expect(choice).toBe(replay(limit))
		expect(choice).toBeGreaterThanOrEqual(0n)
		expect(choice).toBeLessThan(limit)
		if (limit === 2n) wallets.add(choice)
	}
	expect(wallets.size).toBe(2)
	expect(() => draw(0n)).toThrow('positive')
})

test('a budget runs at least one scenario, and requested seconds or rounds replace the default', () => {
	delete process.env['AUDIT_FUZZ_SECONDS']
	delete process.env['AUDIT_FUZZ_ROUNDS']
	const allowed = (mayRun: (completed: number) => boolean) => [0, 1, 2, 3].filter(mayRun)
	expect(allowed(fuzzBudget({ rounds: 2 }).start())).toEqual([0, 1])
	// A scale of zero is an expired deadline.
	expect(allowed(fuzzBudget({ seconds: 60 }).start(0))).toEqual([0])
	process.env['AUDIT_FUZZ_ROUNDS'] = '3'
	expect(allowed(fuzzBudget({ seconds: 60 }).start(0))).toEqual([0, 1, 2])
	process.env['AUDIT_FUZZ_SECONDS'] = '60'
	expect(allowed(fuzzBudget({ rounds: 1 }).start())).toEqual([0, 1, 2, 3])
	expect(allowed(fuzzBudget({ rounds: 1 }).start(0))).toEqual([0])
})

test('failures carry their replay command, and the seed loop stops at its limit', async () => {
	const visited: number[] = []
	const failures = await fuzzFailures('auditExampleFuzz', [{ seed: 1 }, { seed: 51108, steps: 170 }, { seed: 7 }, { seed: 9 }], 2, async seed => {
		visited.push(seed)
		if (seed === 7) throw new Error('thrown')
		return seed === 1 ? undefined : 'returned'
	})
	expect(visited).toEqual([1, 51108, 7])
	expect(failures).toEqual(['seed 51108: returned\nReplay: AUDIT_FUZZ_SEEDS=1 AUDIT_FUZZ_SEED_START=51108 AUDIT_FUZZ_STEPS=170 bun ./tooling/testing/bun-test.mts solidity/ts/tests/auditExampleFuzz.test.ts', `seed 7: thrown\n${seedReplay('auditExampleFuzz', 7)}`])
	const scenarios = fuzzScenarios(
		round => `Replay: ${round}`,
		completed => completed < 5,
		async round => {
			if (round === 3) throw new Error('broken')
		},
	)
	await expect(scenarios).rejects.toThrow('broken\nReplay: 3')
})

test('shrinking keeps only the operations a failure needs and respects its limit', async () => {
	const trace = Array.from({ length: 20 }, (_, index) => index)
	const needsBoth = async (candidate: number[]) => (candidate.includes(3) && candidate.includes(17) ? candidate : undefined)
	expect(await shrinkTrace(trace, needsBoth, () => true)).toEqual([3, 17])
	expect(await shrinkTrace(trace, needsBoth, attempts => attempts < 0)).toEqual(trace)
})

test('pinned seeds keep producing the random values their regressions were found with', () => {
	const fractions = createFractionStream(20261113)
	const first = [fractions.below(1e6), fractions.below(1e6), fractions.below(1e6)]
	expect(first).toEqual([796187, 286908, 611048])
	fractions.restart()
	expect([fractions.below(1e6), fractions.below(1e6), fractions.below(1e6)]).toEqual(first)
	const random = createRandom(5153)
	expect([random.next(), random.next(), random.next()]).toEqual([3686428730, 4071855583, 942697525])
	const threeWords = createXorshiftRandom(51108)
	expect(threeWords.int(1_000_000)).toBe(173973)
	expect(threeWords.big(1n << 190n)).toBe(1030387204753061867925372977989010909825323922267090683265n)
	expect(threeWords.pick(['a', 'b', 'c', 'd'])).toBe('d')
	const twoWords = createXorshiftRandom(1, 2)
	expect(twoWords.int(1_000_000)).toBe(25454)
	expect(twoWords.big(1n << 120n)).toBe(1247078143264911784940672223981088441n)
	expect(twoWords.big(1n << 120n)).toBe(886953252252937198239428363918362476n)
})
