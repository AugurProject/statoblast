import { execFileSync } from 'node:child_process'
import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { checkSolidityFiles, collectSolidityFiles, writeSolidityFiles } from './format-solidity.mts'

describe('Solidity formatter', () => {
	test('formats project contracts and harnesses while preserving upstream sources', async () => {
		const root = join(import.meta.dir, '../../solidity/contracts')
		const files = (await collectSolidityFiles()).map(file => relative(root, file).replaceAll('\\', '/'))
		expect(files).toContain('Zoltar.sol')
		expect(files).toContain('trading/test/TradingProtocolMocks.sol')
		for (const file of ['ERC20.sol', 'statoblast/tokens/ERC1155.sol', 'statoblast/Multicall3.sol', 'statoblast/WETH9.sol']) expect(files).not.toContain(file)
		expect(files.some(file => file.startsWith('vendor/') || file.startsWith('statoblast/openOracle/'))).toBe(false)
	})
	test('keeps long protocol declarations and calls compact', () => {
		const file = join(import.meta.dir, '../../solidity/contracts/trading/Example.sol')
		const names = ['positionId', 'receiverId', 'amountAttoRep', 'commitment', 'remainingMaxPrice', 'receiverMaxPrice', 'minimumCommitment', 'targetHealthFactorBps', 'maximumPrincipalAttoRep', 'minimumRewardAttoRep']
		const signature = `function split(${names.map(name => 'uint256 ' + name).join(', ')}) external`
		const call = `_split(${names.join(', ')});`
		const formatted = execFileSync('node', [join(import.meta.dir, '../../node_modules/prettier/bin/prettier.cjs'), '--stdin-filepath', file], { input: `contract Example { ${signature} { ${call} } }`, encoding: 'utf8' })
		expect(formatted).toContain(signature)
		expect(formatted).toContain(call)
	})
	test('respects the default width outside the protocol and preserves argument comments', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'solidity-wrap-'))
		try {
			const file = join(directory, 'Example.sol')
			const names = ['initialPrincipalAttoRep', 'remainingCommitment', 'minimumRewardAttoRep', 'maximumPrincipalAttoRep', 'maximumCommitment']
			const params = names.map(name => 'uint256 ' + name).join(', ')
			await writeFile(
				file,
				`contract Example {
 event Updated(${params});
 function update(${params}) external {
 emit Updated(${names.join(', // amount\n')});
 }
 }`,
			)
			await writeSolidityFiles([file])
			const formatted = await readFile(file, 'utf8')
			for (const prefix of ['event Updated(', 'function update(', 'emit Updated(']) expect(formatted).toContain(prefix + '\n')
			expect(formatted).toContain('// amount')
			expect(await checkSolidityFiles([file])).toEqual([])
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})
	test('check detects Prettier differences and write fixes them', async () => {
		const temporaryDirectory = await mkdtemp(join(tmpdir(), 'zoltar-solidity-format-'))
		const filePath = join(temporaryDirectory, 'Example.sol')
		try {
			await writeFile(
				filePath,
				`contract Example {
function untouched() external {
uint256 value=1;
}
}
`,
			)
			expect(await checkSolidityFiles([filePath])).toHaveLength(1)
			expect(await writeSolidityFiles([filePath])).toHaveLength(1)
			expect(await readFile(filePath, 'utf8')).toContain('uint256 value = 1;')
			expect(await checkSolidityFiles([filePath])).toEqual([])
		} finally {
			await rm(temporaryDirectory, { force: true, recursive: true })
		}
	})
	test('preserves CLI ignore behavior for check and write', async () => {
		const directory = await mkdtemp(join(import.meta.dir, '../../node_modules/formatter-test-'))
		const file = join(directory, 'Ignored.sol')
		const source = 'contract Example { uint256 value=1; }'
		try {
			await writeFile(file, source)
			const expected = execFileSync('node', [join(import.meta.dir, '../../node_modules/prettier/bin/prettier.cjs'), '--config', join(import.meta.dir, '../../.prettierrc.json'), '--stdin-filepath', file], { input: source, encoding: 'utf8' })
			expect(expected).toBe(source)
			expect(await checkSolidityFiles([file])).toEqual([])
			expect(await writeSolidityFiles([file])).toEqual([])
			expect(await readFile(file, 'utf8')).toBe(source)
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})
	test('batch formatting preserves CLI output, is idempotent, and does not write on check', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'zoltar-solidity-batch-'))
		try {
			const files = [join(directory, 'First.sol'), join(directory, 'Second.sol')]
			const source = 'contract Example { function update(uint256 x, address y) external { emit Changed(x,y); } event Changed(uint256 x,address y); }'
			for (const file of files) await writeFile(file, source)
			const expected = files.map(file => execFileSync('node', [join(import.meta.dir, '../../node_modules/prettier/bin/prettier.cjs'), '--config', join(import.meta.dir, '../../.prettierrc.json'), '--stdin-filepath', file], { input: source, encoding: 'utf8' }))
			expect(await checkSolidityFiles(files)).toHaveLength(2)
			for (const file of files) expect(await readFile(file, 'utf8')).toBe(source)
			expect(await writeSolidityFiles(files)).toHaveLength(2)
			expect(await Promise.all(files.map(file => readFile(file, 'utf8')))).toEqual(expected)
			expect(await writeSolidityFiles(files)).toEqual([])
			expect(await checkSolidityFiles(files)).toEqual([])
			expect(await checkSolidityFiles([])).toEqual([])
			expect(await writeSolidityFiles([])).toEqual([])
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	})
})
