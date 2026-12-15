import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { getMainCompilerVersion, loadContractSources, loadOpenOracleCompiler, normalizeSoliditySourceLineEndings } from '../../solidity/ts/compile.ts'
import { runGit } from '../repo/git.mts'
import { repositoryRoot } from '../repo/root.mts'
import { compileSnapshot } from './audit-snapshot.mts'
import { compareSnapshots, renderReport } from './audit-report.mts'

const usage = 'bun run audit:diff [--base origin/main] [--head <revision>] [--json]\nCompares Solidity sources at the exact base revision with the working tree or a specified commit using the current compiler profiles.'

export function revisionSources(ref: string, cwd = repositoryRoot) {
	const revision = runGit(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], { cwd })
	const entries = runGit(['ls-tree', '-r', '-z', revision, '--', 'solidity/contracts/'], { cwd })
		.split('\0')
		.filter(entry => entry.endsWith('.sol'))
		.map(entry => {
			const tab = entry.indexOf('\t')
			const [mode, kind, oid] = entry.slice(0, tab).split(' ')
			if (tab < 0 || !oid || kind !== 'blob' || mode === '120000') throw new Error(`Expected a Solidity file at ${entry}`)
			return { oid, path: entry.slice(tab + 1 + 'solidity/'.length) }
		})
	if (!entries.length) throw new Error(`No Solidity contracts found at ${ref}`)
	// Read immutable blob IDs in one batch, without checking out or executing anything from the revision.
	const blobs = execFileSync('git', ['cat-file', '--batch'], { cwd, input: entries.map(entry => entry.oid + '\n').join(''), maxBuffer: 64 * 1024 * 1024 })
	const sources = new Map<string, string>()
	let offset = 0
	for (const { oid, path } of entries) {
		const start = blobs.indexOf(10, offset) + 1
		const [id, type, size] = blobs.toString('utf8', offset, start - 1).split(' ')
		const end = start + Number(size)
		if (id !== oid || type !== 'blob' || blobs[end] !== 10) throw new Error(`Invalid git blob for ${path}`)
		sources.set(path, normalizeSoliditySourceLineEndings(blobs.toString('utf8', start, end)))
		offset = end + 1
	}
	return { revision, sources }
}

async function main() {
	const { values } = parseArgs({
		options: {
			base: { type: 'string', default: 'origin/main' },
			head: { type: 'string' },
			json: { type: 'boolean' },
			help: { type: 'boolean', short: 'h' },
		},
	})
	if (values.help) return console.log(usage)
	const base = revisionSources(values.base)
	const head = values.head === undefined ? { revision: 'working tree', sources: await loadContractSources() } : revisionSources(values.head)
	if (!head.sources.size) throw new Error('No working tree Solidity contracts found')
	const compilers = { main: getMainCompilerVersion(), openOracle: loadOpenOracleCompiler().version() }
	console.error(`Compiling ${base.revision}…`)
	const before = compileSnapshot(base.sources)
	const identical = base.sources.size === head.sources.size && [...base.sources].every(([path, text]) => head.sources.get(path) === text)
	if (!identical) console.error(`Compiling ${head.revision}…`)
	const after = identical ? before : compileSnapshot(head.sources)
	const report = { base: base.revision, head: head.revision, compilers, ...compareSnapshots(before, after) }
	console.log(values.json ? JSON.stringify(report, undefined, 2) : renderReport(report))
}

if (import.meta.main) {
	try {
		await main()
	} catch (error) {
		console.error(String(error))
		process.exitCode = 1
	}
}
