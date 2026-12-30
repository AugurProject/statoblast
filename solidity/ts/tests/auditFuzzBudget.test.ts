import { afterEach, expect, test } from 'bun:test'
import { auditFuzzSeeds, fuzzDefault, positiveFuzzInteger, seededBelow } from './auditFuzzBudget'

const names = ['AUDIT_FUZZ_SEEDS', 'AUDIT_FUZZ_SEED_START', 'AUDIT_FUZZ_STEPS', 'CI', 'ZOLTAR_FULL_FUZZ'] as const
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
		expect(() => auditFuzzSeeds([1, 8])).toThrow('positive safe integer')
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
