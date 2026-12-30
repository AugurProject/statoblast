import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { repositoryRoot } from '../repo/root.mts'
import { applyExactMutation } from './mutation-support.mts'
import { getXmlAttribute, scanXmlTags, validateJunitDocument } from './test-timings.mts'

/** One contract change that a named test must reject. `from` must occur exactly once in `file`. */
export type ContractMutation = {
	readonly file: string
	readonly from: string
	readonly name: string
	readonly test: string
	readonly testName: string
	readonly to: string
}

export const CONTRACT_MUTATIONS_PATH = 'solidity/ts/tests/contractMutations.json'
/**
 * Packages whose contracts can be mutated, with their compile script. The arbitrager comes first because its tests also
 * load Solidity artifacts, which must not yet hold a mutation.
 */
const MUTATED_PROJECTS = [
	{ compileScript: './scripts/compile-contracts.mts', path: 'bots/open-oracle-arbitrager' },
	{ compileScript: './js/compile.js', path: 'solidity' },
] as const
type MutatedProject = (typeof MUTATED_PROJECTS)[number]
const MUTATION_FIELDS = ['file', 'from', 'name', 'test', 'testName', 'to'] as const

export function parseContractMutations(value: unknown): ContractMutation[] {
	if (!Array.isArray(value) || value.length === 0) throw new Error('Contract mutations must be a non-empty array')
	const mutations = value.map((entry: unknown, index) => {
		const field = (name: (typeof MUTATION_FIELDS)[number]) => {
			const text = isPlainRecord(entry) ? entry[name] : undefined
			if (typeof text !== 'string' || (text === '' && name !== 'to')) throw new Error(`Contract mutation ${index.toString()} needs a ${name}`)
			return text
		}
		const file = field('file')
		if (!MUTATED_PROJECTS.some(project => file.startsWith(`${project.path}/`))) throw new Error(`Contract mutation ${index.toString()} is outside the packages that can be compiled`)
		return { file, from: field('from'), name: field('name'), test: field('test'), testName: field('testName'), to: field('to') }
	})
	if (new Set(mutations.map(mutation => mutation.name)).size !== mutations.length) throw new Error('Contract mutation names must be unique')
	return mutations
}

/** Reports whether the named test ran and passed, in every case when a table repeats its title. A timeout or a test that did not run is an error, never a killed mutant. */
export function readNamedTestResult(junitXml: string, testName: string): 'passed' | 'failed' {
	validateJunitDocument(junitXml)
	let current: 'passed' | 'failed' | 'skipped' | undefined
	const results: ('passed' | 'failed' | 'skipped')[] = []
	const finish = () => {
		if (current !== undefined) results.push(current)
		current = undefined
	}
	for (const tag of scanXmlTags(junitXml)) {
		if (/^<testcase\b/.test(tag)) {
			current = getXmlAttribute(tag, 'name') === testName ? 'passed' : undefined
			if (tag.endsWith('/>')) finish()
		} else if (/^<\/testcase\s*>$/.test(tag)) finish()
		else if (current !== undefined && /^<skipped\b/.test(tag)) current = 'skipped'
		else if (current !== undefined && /^<(failure|error)\b/.test(tag)) {
			if (getXmlAttribute(tag, 'type') === 'TimeoutError') throw new Error(`Test timed out: ${testName}`)
			current = 'failed'
		}
	}
	const executed = results.filter(result => result !== 'skipped')
	if (executed.length === 0) throw new Error(`No test named "${testName}" ran`)
	return executed.includes('failed') ? 'failed' : 'passed'
}

async function linkEntries(source: string, target: string, except: readonly string[]) {
	await mkdir(target)
	for (const entry of await readdir(source)) {
		if (!except.includes(entry)) await symlink(join(source, entry), join(target, entry))
	}
}

/** Copies the mutated packages so mutants never touch the checkout, and links everything else. */
async function createMutationWorkspace() {
	const workspace = join(await mkdtemp(join(tmpdir(), 'zoltar-contract-mutations-')), 'repository')
	await linkEntries(repositoryRoot, workspace, ['.git', 'bots', 'solidity'])
	await linkEntries(join(repositoryRoot, 'bots'), join(workspace, 'bots'), ['open-oracle-arbitrager'])
	for (const project of MUTATED_PROJECTS) {
		const source = join(repositoryRoot, project.path)
		const target = join(workspace, project.path)
		await cp(source, target, { filter: path => path !== join(source, 'node_modules') && path !== join(source, 'coverage'), recursive: true })
		await symlink(join(source, 'node_modules'), join(target, 'node_modules'))
	}
	return workspace
}

async function run(command: string[], cwd: string) {
	const child = Bun.spawn(command, { cwd, stderr: 'pipe', stdout: 'pipe' })
	const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
	return { exitCode, output: `${stdout}${stderr}` }
}

async function compile(workspace: string, project: MutatedProject) {
	const result = await run([process.execPath, project.compileScript], join(workspace, project.path))
	if (result.exitCode !== 0) throw new Error(`Contract compilation failed\n${result.output}`)
}

async function runNamedTest(workspace: string, mutation: ContractMutation) {
	const junitPath = join(workspace, 'result.xml')
	await rm(junitPath, { force: true })
	const pattern = mutation.testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const result = await run([process.execPath, 'test', '--preload', './bun-test-setup.ts', '--timeout', '300000', '--reporter=junit', `--reporter-outfile=${junitPath}`, '--test-name-pattern', pattern, `./${mutation.test}`], workspace)
	try {
		return { outcome: readNamedTestResult(await readFile(junitPath, 'utf8'), mutation.testName), output: result.output }
	} catch (error) {
		throw new Error(`${mutation.name}: ${error instanceof Error ? error.message : String(error)}\n${result.output}`, { cause: error })
	}
}

async function main() {
	const mutations = parseContractMutations(JSON.parse(await readFile(join(repositoryRoot, CONTRACT_MUTATIONS_PATH), 'utf8')))
	const workspace = await createMutationWorkspace()
	const survivors: string[] = []
	try {
		for (const mutation of mutations) {
			const control = await runNamedTest(workspace, mutation)
			if (control.outcome !== 'passed') throw new Error(`Test fails without the mutation ${mutation.name}\n${control.output}`)
		}
		for (const project of MUTATED_PROJECTS) {
			for (const mutation of mutations.filter(entry => entry.file.startsWith(`${project.path}/`))) {
				const contractPath = join(workspace, mutation.file)
				const source = await readFile(contractPath, 'utf8')
				await writeFile(contractPath, applyExactMutation(source, mutation))
				await compile(workspace, project)
				const { outcome } = await runNamedTest(workspace, mutation)
				console.log(`${outcome === 'failed' ? 'KILLED' : 'SURVIVED'}: ${mutation.name}`)
				if (outcome === 'passed') survivors.push(mutation.name)
				await writeFile(contractPath, source)
			}
		}
	} finally {
		await rm(dirname(workspace), { recursive: true, force: true })
	}
	if (survivors.length > 0) throw new Error(`No test noticed ${survivors.length.toString()} contract change${survivors.length === 1 ? '' : 's'}: ${survivors.join('; ')}`)
	console.log(`All ${mutations.length.toString()} contract changes were caught`)
}

if (import.meta.main) await main()
