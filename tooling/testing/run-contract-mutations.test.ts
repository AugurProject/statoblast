import { describe, expect, test } from 'bun:test'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { repositoryRoot } from '../repo/root.mts'
import { applyExactMutation } from './mutation-support.mts'
import { CONTRACT_MUTATIONS_PATH, parseContractMutations, readNamedTestResult } from './run-contract-mutations.mts'

const mutation = { file: 'solidity/contracts/A.sol', from: 'a < b', name: 'comparison', test: 'solidity/ts/tests/a.test.ts', testName: 'rejects b', to: 'a <= b' }

function junit(...cases: string[]) {
	return `<testsuites tests="${cases.length.toString()}" failures="0" errors="0"><testsuite name="suite">${cases.join('')}</testsuite></testsuites>`
}

describe('contract mutations', () => {
	test('every contract mutation still matches its source and names an existing test file', async () => {
		const mutations = parseContractMutations(JSON.parse(await readFile(join(repositoryRoot, CONTRACT_MUTATIONS_PATH), 'utf8')))
		for (const entry of mutations) {
			const source = await readFile(join(repositoryRoot, entry.file), 'utf8')
			expect(applyExactMutation(source, entry), entry.name).not.toBe(source)
			await access(join(repositoryRoot, entry.test))
		}
	})

	test('rejects incomplete and repeated definitions', () => {
		expect(parseContractMutations([{ ...mutation, to: '' }])).toEqual([{ ...mutation, to: '' }])
		expect(() => parseContractMutations([])).toThrow('non-empty array')
		expect(() => parseContractMutations([{ ...mutation, from: '' }])).toThrow('Contract mutation 0 needs a from')
		expect(() => parseContractMutations([{ ...mutation, file: 'tooling/A.sol' }])).toThrow('outside the packages')
		expect(() => parseContractMutations([mutation, mutation])).toThrow('names must be unique')
	})

	test('reads the result of the named test only', () => {
		const other = '<testcase name="other"><failure type="AssertionError"/></testcase>'
		expect(readNamedTestResult(junit('<testcase name="rejects b"/>', other), 'rejects b')).toBe('passed')
		expect(readNamedTestResult(junit('<testcase name="rejects b"><failure type="AssertionError"/></testcase>'), 'rejects b')).toBe('failed')
		expect(readNamedTestResult(junit('<testcase name="rejects b"><failure type="AssertionError"/></testcase>', '<testcase name="rejects b"/>'), 'rejects b')).toBe('failed')
	})

	test('a test that timed out, was skipped or did not run never counts as a caught mutation', () => {
		expect(() => readNamedTestResult(junit('<testcase name="rejects b"><failure type="TimeoutError"/></testcase>'), 'rejects b')).toThrow('timed out')
		expect(() => readNamedTestResult(junit('<testcase name="rejects b"><skipped/></testcase>'), 'rejects b')).toThrow('No test named "rejects b" ran')
		expect(() => readNamedTestResult(junit('<testcase name="other"/>'), 'rejects b')).toThrow('No test named "rejects b" ran')
	})
})
