import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as url from 'node:url'
import { repositoryRoot as projectRoot } from '../repo/root.mts'
import { walkFiles } from '../repo/walk.mts'

const scriptDirectory = path.dirname(url.fileURLToPath(import.meta.url))
const contractsRoot = path.join(projectRoot, 'solidity', 'contracts')

function projectPath(filePath: string): string {
	return path.relative(projectRoot, filePath).replaceAll('\\', '/')
}

// Keep imported compatibility contracts and upstream token implementations intact.
export async function collectSolidityFiles(): Promise<string[]> {
	const upstream = /^(?:vendor\/|statoblast\/openOracle\/|ERC20\.sol$|statoblast\/(?:tokens\/ERC1155|Multicall3|WETH9)\.sol$)/
	return await walkFiles(contractsRoot, { include: file => file.endsWith('.sol') && !upstream.test(path.relative(contractsRoot, file).replaceAll('\\', '/')) })
}

function formatSoliditySources(files: string[]): string[] {
	if (files.length === 0) return []
	// The Solidity plugin requires Node worker APIs that Bun does not implement.
	// One Node process formats the whole batch and reuses the loaded plugin.
	const output = execFileSync('node', [path.join(scriptDirectory, 'prettier-solidity-batch.mjs')], {
		cwd: projectRoot,
		input: JSON.stringify(files.map(filePath => path.resolve(filePath))),
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
	const formatted: unknown = JSON.parse(output)
	if (!Array.isArray(formatted) || formatted.length !== files.length) throw new Error('Prettier returned an incomplete Solidity batch')
	return formatted.map(source => {
		if (typeof source !== 'string') throw new Error('Prettier returned a non-string Solidity source')
		return source
	})
}

export async function checkSolidityFiles(files: string[]): Promise<string[]> {
	const formatted = formatSoliditySources(files)
	const changedFiles: string[] = []
	for (const [index, filePath] of files.entries()) {
		const source = await fs.readFile(filePath, 'utf8')
		if (source !== formatted[index]) changedFiles.push(projectPath(filePath))
	}
	return changedFiles.toSorted()
}

export async function writeSolidityFiles(files: string[]): Promise<string[]> {
	const formatted = formatSoliditySources(files)
	const changedFiles: string[] = []
	for (const [index, filePath] of files.entries()) {
		const source = await fs.readFile(filePath, 'utf8')
		const canonicalSource = formatted[index]
		if (canonicalSource === undefined) throw new Error(`Missing formatted source for ${filePath}`)
		if (canonicalSource !== source) {
			await fs.writeFile(filePath, canonicalSource)
			changedFiles.push(projectPath(filePath))
		}
	}
	return changedFiles.toSorted()
}

async function main(): Promise<void> {
	const mode = process.argv[2]
	if (mode !== '--check' && mode !== '--write') throw new Error('Usage: bun tooling/contracts/format-solidity.mts --check|--write')
	const files = await collectSolidityFiles()
	const changedFiles = mode === '--write' ? await writeSolidityFiles(files) : await checkSolidityFiles(files)
	if (mode === '--write') {
		console.log(`Formatted ${changedFiles.length.toString()} Solidity file(s).`)
		return
	}
	if (changedFiles.length === 0) {
		console.log(`Checked ${files.length.toString()} Solidity file(s); Prettier formatting is canonical.`)
		return
	}
	console.error('Solidity formatting differs in:')
	for (const filePath of changedFiles) console.error(`- ${filePath}`)
	console.error('Run `bun run format:solidity` to fix these files.')
	process.exitCode = 1
}

if (import.meta.main) await main()
