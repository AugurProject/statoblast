import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGit } from '../repo/git.mts'
import { revisionSources } from './audit-diff.mts'
import { compareSnapshots, renderReport } from './audit-report.mts'
import { compileSnapshot } from './audit-snapshot.mts'

const prefix = '// SPDX-License-Identifier: Unlicense\npragma solidity 0.8.39;\n'
const compile = (body: string) => compileSnapshot(new Map([['C.sol', prefix + body]]))

test('moving an implementation preserves compiled behavior and identifies the visibility and base changes', () => {
	const helper = 'function twice(uint x) internal pure returns (uint) { return x * 2; }'
	const entry = 'function run(uint x) external pure returns (uint) { return twice(x); }'
	const before = compile(`abstract contract Parent { ${helper} } contract C is Parent { ${entry} }`)
	const after = compile(`// café → UTF-8\ncontract C { ${entry} ${helper.replace('internal', 'private')} }`)
	const diff = compareSnapshots(before, after)
	expect(diff.removed).toEqual(['C.sol:Parent'])
	expect(diff.changes.map(change => change.changed)).toEqual([['bases']])
	expect(diff.identicalBodies).toBe(2)
	expect(diff.declarations).toContain('Moved C.sol:Parent.twice(uint256) → C.sol:C')
	expect(diff.declarations).toContain('Visibility C.sol:Parent.twice(uint256) internal → private')
	const report = renderReport({ ...diff, base: 'a', head: 'b', compilers: { main: 'main', openOracle: 'oracle' } })
	expect(report).toContain('Runtime bytecode  unchanged')
	expect(report).toContain('Parent → none')
})

test('distinguishes overloads, changed modifiers, indexed events, ABI and nested storage', () => {
	const source = `contract C {
		struct Pair { uint128 first; uint128 second; }
		mapping(uint => Pair) pairs;
		event Updated(uint indexed value);
		modifier check(uint x) { require(x > 1); _; }
		function f(uint x) external pure check(x) returns (uint) { return x + 1; }
		function f(bool x) external pure returns (bool) { return x; }
	}`
	const updated = source.replace('uint128 second', 'uint64 second').replace('indexed ', '').replace('x > 1', 'x > 2').replace('x + 1', 'x + 2').replace('function f(bool', 'function g(bool')
	const diff = compareSnapshots(compile(source), compile(updated))
	expect(diff.changes[0]?.changed).toEqual(['abi', 'events', 'storage', 'creation', 'runtime'])
	expect(diff.declarations).toEqual(['Added C.sol:C.g(bool)', 'Body changed C.sol:C.f(uint256)', 'Body changed C.sol:C.modifier check(uint256)', 'Removed C.sol:C.f(bool)'])
})

test('compiler IDs and unrelated declarations do not change storage or immutable ranges', () => {
	const source = 'contract C { struct Node { mapping(uint => Node) children; uint value; } Node root; uint public immutable n = 7; }'
	const diff = compareSnapshots(compile(source), compile('interface I { function read() external; } ' + source))
	expect(diff.added).toEqual(['C.sol:I'])
	expect(diff.changes).toEqual([])
	expect(diff.declarations).toEqual(['Added C.sol:I.read()'])
})

test('detects changed modifier arguments with an unchanged body and bytecode length', () => {
	const source = 'contract C { modifier guard(uint x) { require(msg.value == x); _; } function run() external payable guard(1) {} }'
	const diff = compareSnapshots(compile(source), compile(source.replace('guard(1)', 'guard(2)')))
	expect(diff.identicalBodies).toBe(2)
	expect(diff.declarations).toEqual(['Declaration changed C.sol:C.run()'])
	const change = diff.changes[0]
	expect(change?.changed).toContain('runtime')
	expect(change?.runtimeBytes.before).toBe(change?.runtimeBytes.after)
})

test('does not pair ambiguous moves or hide compiler failures', () => {
	const helper = 'function f() internal pure returns (uint) { return 1; }'
	const diff = compareSnapshots(compile(`contract A { ${helper} } contract B { ${helper} }`), compile(`contract C { ${helper} }`))
	expect(diff.declarations).toEqual(['Added C.sol:C.f()', 'Removed C.sol:A.f()', 'Removed C.sol:B.f()'])
	expect(() => compile('contract Invalid {')).toThrow('compilation error')
})

test('reads exact Git blobs with spaces and UTF-8 without touching dirty sources', () => {
	const cwd = mkdtempSync(join(tmpdir(), 'audit-diff-'))
	try {
		const git = (...args: string[]) => runGit(args, { cwd })
		git('init', '-q')
		const dir = join(cwd, 'solidity/contracts')
		mkdirSync(dir, { recursive: true })
		const file = join(dir, 'A B.sol')
		writeFileSync(file, '// λ\r\ncontract A {}\r\n')
		writeFileSync(join(dir, 'B.sol'), 'contract B {}')
		git('add', '.')
		git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
		writeFileSync(file, 'changed')
		const status = git('status', '--short')
		const snapshot = revisionSources('HEAD', cwd)
		expect(snapshot.sources.get('contracts/A B.sol')).toBe('// λ\ncontract A {}\n')
		expect(snapshot.sources.get('contracts/B.sol')).toBe('contract B {}')
		expect(git('status', '--short')).toBe(status)
		expect(() => revisionSources('missing', cwd)).toThrow('Needed a single revision')
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
})

test('CLI emits parseable JSON for two revisions and returns an error on a broken revision', () => {
	const cwd = mkdtempSync(join(tmpdir(), 'audit-cli-'))
	try {
		const git = (...args: string[]) => runGit(args, { cwd })
		git('init', '-q')
		const dir = join(cwd, 'solidity/contracts')
		mkdirSync(dir, { recursive: true })
		const commit = (body: string) => {
			writeFileSync(join(dir, 'C.sol'), prefix + body)
			git('add', '.')
			git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture')
		}
		const run = () =>
			Bun.spawnSync([process.execPath, join(import.meta.dir, 'audit-diff.mts'), '--base', 'HEAD~1', '--head', 'HEAD', '--json'], {
				env: { ...process.env, GIT_DIR: join(cwd, '.git'), GIT_WORK_TREE: cwd },
				stdout: 'pipe',
				stderr: 'pipe',
			})
		commit('contract C { uint public constant X = 1; }')
		commit('contract C { uint public constant X = 2; }')
		const result = run()
		expect(result.exitCode).toBe(0)
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ matched: 1, changes: [{ contract: 'contracts/C.sol:C', changed: ['creation', 'runtime'] }] })
		commit('contract Broken {')
		const broken = run()
		expect(broken.exitCode).toBe(1)
		expect(broken.stderr.toString()).toContain('compilation error')
		expect(broken.stdout.toString()).toBe('')
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
})
