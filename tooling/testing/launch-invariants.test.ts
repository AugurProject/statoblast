import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { gasMeasurements, inventory, verifiedCounts } from './launch-invariants.mts'

test('each launch property owns executable suites and each file runs once', () => {
	const files = inventory.flatMap(group => group.files)
	expect(inventory).toHaveLength(8)
	expect(new Set(files).size).toBe(files.length)
	for (const { property, files } of inventory) {
		expect(files.length, property).toBeGreaterThan(0)
		for (const file of files) expect(existsSync(file), file).toBeTrue()
	}
})

test('child REP issuance credits the suite that checks exact migrated amounts', () => {
	const issuance = inventory.find(group => group.property.startsWith('Child REP issuance'))
	expect(issuance?.files).toEqual(['solidity/ts/tests/zoltar.test.ts'])
})

test('claims evidence includes the shared capacity check and collateral accounting', () => {
	const claims = inventory.find(group => group.property.startsWith('Outstanding claims'))
	expect(claims?.files.toSorted()).toEqual(['solidity/ts/tests/protocolAccountingFlows.test.ts', 'solidity/ts/tests/statoblastInvariant.test.ts'])
})

test('trading evidence requires integration with real shares and settlement', () => {
	const trading = inventory.find(group => group.property.startsWith('Trading conserves assets'))
	expect(trading?.files).toContain('solidity/ts/tests/trading/realCore.integration.test.ts')
})

test('counts individual cases across nested suites without double counting parent totals', () => {
	const xml = '<testsuites tests="2"><testsuite tests="2"><testsuite><testcase file="./pool.test.ts"/><testcase file="pool.test.ts"/></testsuite></testsuite></testsuites>'
	expect(verifiedCounts(xml, ['pool.test.ts']).get('pool.test.ts')).toBe(2)
	expect(() => verifiedCounts(xml, ['pool.test.ts', 'fork.test.ts'])).toThrow('fork.test.ts')
	expect(() => verifiedCounts(xml, ['fork.test.ts'])).toThrow('Unexpected')
})

test('incomplete, failed or skipped results cannot produce a passing release report', () => {
	const check = (xml: string) => verifiedCounts(xml, ['pool.test.ts'])
	expect(() => check('<testsuites>')).toThrow('Malformed')
	expect(() => check('<testsuites tests="2"><testcase file="pool.test.ts"/></testsuites>')).toThrow('Inconsistent JUnit total')
	for (const problem of ['failure', 'error', 'skipped']) {
		expect(() => check(`<testsuites><testcase file="pool.test.ts"><${problem}/></testcase></testsuites>`)).toThrow('Unsuccessful')
	}
	expect(() => check('<testsuites skipped="1"><testcase file="pool.test.ts"/></testsuites>')).toThrow('skipped')
})

test('gas evidence requires distinct successful operations within the transaction limit', () => {
	expect(gasMeasurements('log line\ngas:Trigger native fork=12345\r\ngas:eth-entry=16777216', 2)).toEqual({ 'Trigger native fork': 12345, 'eth-entry': 16_777_216 })
	expect(() => gasMeasurements('gas:mint=1000', 2)).toThrow('Expected at least')
	for (const invalid of ['gas:mint=0', 'gas:mint=16777217', 'gas:mint=unknown', 'gas:mint=100\ngas:mint=200']) {
		expect(() => gasMeasurements(invalid, 1)).toThrow('Invalid or duplicate')
	}
})
