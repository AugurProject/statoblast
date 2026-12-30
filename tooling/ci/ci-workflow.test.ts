import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { repositoryRoot } from '../repo/root.mts'
import { PRODUCTION_WORKFLOW_SCENARIOS, selectProductionWorkflowScenarios } from '../ui/productionWorkflowScenarios.ts'
import { actionDefinitionPath, readWorkflow, requireRecord, stepCommand, usesAction, workflowAndActionPaths, workflowDefinitionPath, workflowJobs, workflowNames, workflowSteps } from './workflow-definitions.ts'

const ciWorkflowPath = workflowDefinitionPath('ci.yml')
const browserWorkflowPath = workflowDefinitionPath('browser-workflow.yml')
const coverageWorkflowPath = workflowDefinitionPath('coverage.yml')
const testDomainsWorkflowPath = workflowDefinitionPath('test-domains.yml')
const testStabilityWorkflowPath = workflowDefinitionPath('test-stability.yml')
const setupCiActionPath = actionDefinitionPath('setup-ci')
const setupNativeSolcActionPath = actionDefinitionPath('setup-native-solc')
const rootPackagePath = join(repositoryRoot, 'package.json')

const workflowTestPaths = (workflow: Record<string, unknown>) =>
	Object.values(workflowJobs(workflow)).flatMap(job =>
		workflowSteps(job).flatMap(step => {
			const command = step['run']
			if (typeof command !== 'string') return []
			const workingDirectory = step['working-directory']
			if (workingDirectory !== undefined && typeof workingDirectory !== 'string') throw new Error('workflow working-directory must be a string')
			return [...command.matchAll(/(?:^|\s)([A-Za-z0-9_./-]+\.test\.(?:ts|tsx))(?=\s|$)/gu)].map(match => join(workingDirectory ?? '', match[1] ?? '').replaceAll('\\', '/'))
		}),
	)

// Dropping one of these commands leaves CI green, so nothing else would report the lost check.
test.each([
	['ci.yml', 'changes', 'bun run check:source-size'],
	['ci.yml', 'changes', 'bun run test:preflight'],
	['ci.yml', 'checks', 'bun run format:check'],
	['ci.yml', 'checks', 'bun run ci:typecheck:current'],
	['ci.yml', 'checks', 'bun run check:static && bun run check:repository:current'],
	['ci.yml', 'knip', 'bun run knip'],
	['ci.yml', 'browser-smoke', 'bun run test:browser:smoke'],
	['test-domains.yml', 'mutation-smoke', 'bun run test:mutation:smoke'],
])('%s %s runs %s', async (workflow, job, command) => {
	const step = workflowSteps(workflowJobs(await readWorkflow(workflowDefinitionPath(workflow)))[job]).find(step => step['run'] === command)
	expect(step).toBeDefined()
	expect(step).not.toHaveProperty('if')
})

test('required checks cannot hide a failure, and every pull request runs them', async () => {
	for (const workflowPath of [ciWorkflowPath, testDomainsWorkflowPath, browserWorkflowPath]) expect(await readFile(workflowPath, 'utf8')).not.toContain('continue-on-error')
	const triggers = requireRecord((await readWorkflow(ciWorkflowPath))['on'], 'CI triggers')
	// A branch or path filter would leave stacked pull requests unchecked.
	expect(triggers).toHaveProperty('pull_request')
	expect(triggers['pull_request']).toBeNull()
})

test('test domain shards cover the whole suite', async () => {
	const jobs = workflowJobs(await readWorkflow(testDomainsWorkflowPath))
	for (const domain of ['application', 'solidity']) {
		const job = requireRecord(jobs[`${domain}-tests`], `${domain} tests`)
		const shards = requireRecord(requireRecord(job['strategy'], 'strategy')['matrix'], 'matrix')['shard']
		if (!Array.isArray(shards)) throw new Error(`${domain} tests must list their shards`)
		expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index + 1))
		expect(stepCommand(job, `Run balanced ${domain === 'solidity' ? 'Solidity' : domain} shard`)).toContain(`--domain=${domain} --shard="\${{ matrix.shard }}/${shards.length.toString()}"`)
	}
})

test('the required browser smoke includes the production rebuild invariants', async () => {
	const smoke = workflowSteps(workflowJobs(await readWorkflow(ciWorkflowPath))['browser-smoke']).find(step => step['run'] === 'bun run test:browser:smoke')
	// Without this flag those tests skip themselves on a prebuilt artifact.
	expect(requireRecord(smoke?.['env'], 'smoke environment')).toMatchObject({ ZOLTAR_USE_EXISTING_PRODUCTION_BUILD: '1', ZOLTAR_RUN_PRODUCTION_REBUILD_INVARIANTS: '1' })
	const scripts = requireRecord(requireRecord(JSON.parse(await readFile(rootPackagePath, 'utf8')), 'root package')['scripts'], 'root scripts')
	expect(String(scripts['test:browser:smoke']).match(/tooling\/ui\/productionBuild\.test\.ts/g)).toHaveLength(1)
})

test('browser journeys are skipped only when CI selects no core change', async () => {
	const steps = workflowSteps(workflowJobs(await readWorkflow(browserWorkflowPath))['browser-workflow'])
	const scope = steps.find(step => step['id'] === 'scope')
	const ciScope = workflowSteps(workflowJobs(await readWorkflow(ciWorkflowPath))['changes']).find(step => step['id'] === 'scope')
	expect(scope?.['run']).toBeString()
	expect(scope?.['run']).toBe(ciScope?.['run'])
	expect(scope?.['env']).toEqual(ciScope?.['env'])
	const run = steps.find(step => step['run'] === 'bun run test:browser:workflow')
	expect(run?.['if']).toBe("steps.scope.outputs.core == 'true'")
})

test('the browser matrix covers every scenario once across four jobs', async () => {
	const workflow = await readWorkflow(browserWorkflowPath)
	const jobs = workflowJobs(workflow)
	const job = requireRecord(jobs['browser-workflow'], 'browser matrix job')
	const strategy = requireRecord(job['strategy'], 'browser matrix strategy')
	expect(strategy['fail-fast']).toBe(false)
	const groups = requireRecord(strategy['matrix'], 'browser matrix')['include']
	if (!Array.isArray(groups)) throw new Error('Browser matrix must define scenario groups')
	expect(groups).toHaveLength(4)
	const scenarios = groups.flatMap(group => {
		const selection = requireRecord(group, 'browser scenario group')['scenarios']
		if (typeof selection !== 'string' || selection.length === 0) throw new Error('Browser scenario group must select at least one scenario')
		return selectProductionWorkflowScenarios(selection)
	})
	expect(scenarios.sort()).toEqual([...PRODUCTION_WORKFLOW_SCENARIOS].sort())
	const run = workflowSteps(job).find(step => step['run'] === 'bun run test:browser:workflow')
	expect(requireRecord(run?.['env'], 'browser scenario selection')).toMatchObject({ ZOLTAR_BROWSER_WORKFLOW_SCENARIO: '${{ matrix.scenarios }}', ZOLTAR_USE_EXISTING_PRODUCTION_BUILD: '1' })
	expect(job['continue-on-error']).toBeUndefined()
	expect(job['needs']).toBe('prepare')
	expect(job['if']).toBe("always() && !cancelled() && (needs.prepare.result == 'success' || (inputs.prepared && needs.prepare.result == 'skipped'))")
	const prepare = requireRecord(jobs['prepare'], 'standalone browser preparation')
	expect(prepare['if']).toBe('inputs.prepared != true')
	const upload = workflowSteps(prepare).find(step => usesAction(step, 'actions/upload-artifact'))
	expect(requireRecord(upload?.['with'], 'standalone production artifact')).toMatchObject({ name: 'domain-production-ui', path: '${{ steps.projects.outputs.ui_artifact_outputs }}' })
	const scripts = requireRecord(requireRecord(JSON.parse(await readFile(rootPackagePath, 'utf8')), 'root package')['scripts'], 'root scripts')
	expect(scripts['test:browser:workflow']).toContain("--test-name-pattern '^production workflow:'")
})

test('required gates reject failures, cancellations, and unexpected skips for every selected route', async () => {
	const ciJobs = workflowJobs(await readWorkflow(ciWorkflowPath))
	const required = requireRecord(ciJobs['required'], 'required CI gate')
	// A skipped required check counts as passing on GitHub, and a job outside `needs` cannot fail the gate.
	expect(required['if']).toBe('always()')
	expect(required['needs']).toEqual(Object.keys(ciJobs).filter(name => name !== 'required'))
	const gate = workflowSteps(required)[0]
	const command = gate?.['run']
	if (typeof command !== 'string') throw new Error('Missing required CI gate command')
	const gateEnv = requireRecord(gate?.['env'], 'required CI gate environment')
	expect(gateEnv['DOMAIN_TESTS_SELECTED']).toBe("${{ needs.changes.outputs.core == 'true' || needs.changes.outputs.infrastructure == 'true' }}")
	expect(gateEnv['INFRA_CHECKS_SELECTED']).toBe("${{ needs.changes.outputs.infrastructure == 'true' && needs.changes.outputs.core != 'true' }}")
	for (const core of [false, true])
		for (const infrastructure of [false, true]) {
			const env = Object.fromEntries(Object.keys(gateEnv).map(key => [key, key.endsWith('_RESULT') ? 'skipped' : 'false']))
			Object.assign(env, {
				CHANGES_RESULT: 'success',
				CORE_SELECTED: String(core),
				DOCS_SELECTED: String(core),
				INFRA_SELECTED: String(infrastructure),
				BUILD_INPUTS_SELECTED: String(core || infrastructure),
				DOMAIN_TESTS_SELECTED: String(core || infrastructure),
				INFRA_CHECKS_SELECTED: String(infrastructure && !core),
			})
			const selected = ['CHANGES_RESULT', 'CHECKS_RESULT']
			if (core) selected.push('PREPARE_RESULT', 'APPLICATION_TESTS_RESULT', 'DOCS_RESULT', 'BROWSER_SMOKE_RESULT', 'BROWSER_WORKFLOW_RESULT', 'KNIP_RESULT', 'AUDIT_RESULT')
			if (core || infrastructure) selected.push('DOMAIN_TESTS_RESULT', 'BUILD_INPUTS_RESULT')
			if (infrastructure && !core) selected.push('INFRA_RESULT')
			for (const key of selected) env[key] = 'success'
			expect(spawnSync('bash', ['-e', '-c', command], { env }).status).toBe(0)
			if (!core) for (const result of ['success', 'failure', 'cancelled']) expect(spawnSync('bash', ['-e', '-c', command], { env: { ...env, KNIP_RESULT: result } }).status).not.toBe(0)
			for (const key of selected) for (const result of ['failure', 'cancelled', 'skipped']) expect(spawnSync('bash', ['-e', '-c', command], { env: { ...env, [key]: result } }).status).not.toBe(0)
		}
	const domainJobs = workflowJobs(await readWorkflow(testDomainsWorkflowPath))
	const domainGate = requireRecord(domainJobs['required'], 'domain gate')
	expect(domainGate['if']).toBe('always()')
	expect(domainGate['needs']).toEqual(['prepare', 'application-tests', 'solidity-tests', 'timing-history', 'mutation-smoke', 'solidity-trace-smoke', 'arithmetic-proofs'])
	const domainStep = workflowSteps(domainGate)[0]
	expect(requireRecord(domainStep?.['env'], 'domain gate environment')['APPLICATION_SELECTED']).toBe('${{ inputs.application }}')
	const domainCommand = domainStep?.['run']
	if (typeof domainCommand !== 'string') throw new Error('Missing domain gate command')
	for (const application of [false, true])
		for (const solidity of [false, true])
			for (const prepared of [false, true]) {
				const env = {
					APPLICATION_SELECTED: String(application),
					SOLIDITY_SELECTED: String(solidity),
					PREPARED: String(prepared),
					PREPARE_RESULT: application && !prepared ? 'success' : 'skipped',
					APPLICATION_RESULT: application ? 'success' : 'skipped',
					MUTATION_RESULT: application ? 'success' : 'skipped',
					SOLIDITY_RESULT: solidity ? 'success' : 'skipped',
					TRACE_RESULT: solidity ? 'success' : 'skipped',
					PROOFS_RESULT: solidity ? 'success' : 'skipped',
					TIMING_RESULT: 'success',
				}
				const success = spawnSync('bash', ['-e', '-c', domainCommand], { env }).status
				if (!application && !solidity) {
					expect(success).not.toBe(0)
					continue
				}
				expect(success).toBe(0)
				for (const key of ['SOLIDITY_RESULT', 'TRACE_RESULT', 'PROOFS_RESULT', 'TIMING_RESULT', 'PREPARE_RESULT', 'APPLICATION_RESULT', 'MUTATION_RESULT']) {
					for (const result of ['failure', 'cancelled']) expect(spawnSync('bash', ['-e', '-c', domainCommand], { env: { ...env, [key]: result } }).status).not.toBe(0)
				}
				for (const [key, expected] of Object.entries(env).filter(([key]) => key.endsWith('_RESULT'))) expect(spawnSync('bash', ['-e', '-c', domainCommand], { env: { ...env, [key]: expected === 'success' ? 'skipped' : 'success' } }).status).not.toBe(0)
			}
})

test('every balanced shard consumes one immutable timing-history snapshot', async () => {
	const jobs = workflowJobs(await readWorkflow(testDomainsWorkflowPath))
	const input = requireRecord(jobs['timing-history-input'], 'timing history input')
	const inputSteps = workflowSteps(input)
	expect(inputSteps.some(step => usesAction(step, 'actions/cache/restore'))).toBe(true)
	expect(inputSteps.some(step => usesAction(step, 'actions/upload-artifact'))).toBe(true)

	for (const jobName of ['application-tests', 'solidity-tests', 'timing-history']) {
		const job = requireRecord(jobs[jobName], jobName)
		expect(requireRecord(job, jobName)['needs']).toContain('timing-history-input')
		const steps = workflowSteps(job)
		// A shard that restored its own timing history could split the files differently from the others.
		const restoredPaths = steps.filter(step => usesAction(step, 'actions/cache/restore')).map(step => String(requireRecord(step['with'], 'cache restore inputs')['path']))
		expect(restoredPaths.filter(path => path !== 'node_modules/.cache/zoltar-seeded-scenarios')).toEqual([])
		const download = steps.find(step => usesAction(step, 'actions/download-artifact') && String(requireRecord(step['with'], `${jobName} timing input`)['name']).includes('test-timing-history-input'))
		expect(requireRecord(download?.['with'], `${jobName} timing input`)).toMatchObject({ path: '.ci' })
	}
})

test('CI builds deployment runtime dependencies before bundling without reinstalling the workspace', async () => {
	const workflow = await readWorkflow(ciWorkflowPath)
	const prepareSteps = workflowSteps(workflowJobs(workflow)['prepare'])
	const command = String(prepareSteps.find(step => step['name'] === 'Build production UI')?.['run'])
	const lines = command.split('\n').map(line => line.trim())
	const buildIndex = lines.indexOf('bun run ui:build:apps')
	const refreshIndex = lines.indexOf('bun ./tooling/repo/run-project-tasks.mts setup --project-path ui/statoblast')
	const preflightIndex = lines.indexOf('bun run ui:build:prod:current')
	expect(buildIndex).toBeGreaterThanOrEqual(0)
	expect(refreshIndex).toBe(-1)
	expect(preflightIndex).toBeGreaterThan(buildIndex)
})

test('setup profiles install every workspace and reject unsupported configuration', async () => {
	const action = await readWorkflow(setupCiActionPath)
	const validation = stepCommand(action['runs'], 'Validate setup profile')
	for (const profile of ['full', 'contracts', 'root']) expect(spawnSync('bash', ['-e', '-c', validation], { env: { PROFILE: profile, VERIFY_GENERATED: 'false' } }).status).toBe(0)
	for (const profile of ['contracts', 'root', 'unknown']) expect(spawnSync('bash', ['-e', '-c', validation], { env: { PROFILE: profile, VERIFY_GENERATED: 'true' } }).status).not.toBe(0)
	for (const profile of ['full', 'contracts', 'root']) {
		expect(spawnSync('bash', ['-e', '-c', validation], { env: { PROFILE: profile, VERIFY_GENERATED: 'false', BUILD_INPUTS: 'ci-build-inputs' } }).status).toBe(profile === 'root' ? 1 : 0)
		expect(spawnSync('bash', ['-e', '-c', validation], { env: { PROFILE: profile, VERIFY_GENERATED: 'true', BUILD_INPUTS: 'ci-build-inputs' } }).status).not.toBe(0)
	}
	const install = stepCommand(action['runs'], 'Install dependencies')
	const rootInstall = spawnSync('bash', ['-e', '-c', `bun() { printf '%s\\n' "$*"; }\n${install}`], { env: { PROFILE: 'root' }, encoding: 'utf8' })
	expect(rootInstall.status).toBe(0)
	expect(rootInstall.stdout.trim().split('\n')).toEqual(['run projects:setup'])
})

test('setup never uses a stale, unverified, or foreign generated input', async () => {
	const steps = workflowSteps((await readWorkflow(setupCiActionPath))['runs'])
	const step = (name: string) =>
		requireRecord(
			steps.find(candidate => candidate['name'] === name),
			name,
		)
	// Only an exact key may restore final outputs: a restore-keys fallback would serve outputs of other sources as current.
	const outputs = requireRecord(step('Cache generated project outputs')['with'], 'output cache')
	expect(outputs).not.toHaveProperty('restore-keys')
	expect(outputs['key']).toContain('${{ inputs.profile }}')
	expect(outputs['key']).toContain("inputs.profile == 'contracts' && steps.projects.outputs.contract_cache_key || steps.projects.outputs.generated_cache_key")
	expect(outputs['path']).toContain('steps.projects.outputs.full_only_cache_paths')
	// The contract cache may restore an older seed, so anything but an exact hit must regenerate.
	const contracts = requireRecord(step('Cache contract build inputs')['with'], 'contract cache')
	expect(contracts['key']).toBe('${{ runner.os }}-generated-contracts-${{ env.BUN_VERSION }}-${{ steps.projects.outputs.contract_cache_key }}')
	expect(step('Generate and verify generated artifacts')['if']).toContain("inputs.profile == 'full' && steps.contract-cache.outputs.cache-hit != 'true'")
	const verification = step('Verify transferred build inputs')
	expect(verification['if']).toBe("inputs.build-inputs != ''")
	expect(verification['run']).toContain('ensure-contract-artifacts.mts --headless')
	expect(verification['run']).toContain('check-generated-artifacts.mts')
})

test('the native compiler is used only after its checksum is verified', async () => {
	const steps = workflowSteps((await readWorkflow(setupCiActionPath))['runs'])
	const generationIndex = steps.findIndex(step => step['name'] === 'Generate and verify generated artifacts')
	const installation = steps[generationIndex - 1]
	expect(installation?.['uses']).toBe('./.github/actions/setup-native-solc')
	expect(installation?.['if']).toBe(steps[generationIndex]?.['if'])
	const install = workflowSteps((await readWorkflow(setupNativeSolcActionPath))['runs'])[0]
	expect(requireRecord(install?.['env'], 'native compiler env')['SOLC_SHA256']).toMatch(/^[0-9a-f]{64}$/)
	const script = String(install?.['run'])
	const checksum = script.indexOf('sha256sum --check --strict')
	expect(checksum).toBeGreaterThan(-1)
	expect(script.indexOf('ZOLTAR_SOLC_NATIVE_PATH=')).toBeGreaterThan(checksum)
})

test('workflows and composite actions pin every external action to a full commit SHA', async () => {
	const unpinned = []
	for (const definitionPath of await workflowAndActionPaths()) {
		const source = await readFile(definitionPath, 'utf8')
		for (const match of source.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gmu)) {
			const reference = match[1] ?? ''
			if (reference.startsWith('./')) continue
			if (!/^[^@\s]+@[0-9a-f]{40}$/u.test(reference)) unpinned.push(`${definitionPath}: ${reference}`)
		}
	}
	expect(unpinned).toEqual([])
})

test('cache keys reference existing files or intentional globs', async () => {
	// GitHub hashes a missing file to an empty string, which makes the cache key constant.
	for (const definitionPath of await workflowAndActionPaths()) {
		const definition = await readFile(definitionPath, 'utf8')
		for (const match of definition.matchAll(/hashFiles\(([^)]*)\)/g)) {
			for (const quotedPath of match[1]?.matchAll(/'([^']+)'/g) ?? []) {
				const cacheInput = quotedPath[1]
				if (cacheInput === undefined || /[*?[\]]/.test(cacheInput)) continue
				await access(join(repositoryRoot, cacheInput))
			}
		}
	}
})

test('only the coverage baseline and stability workflows run on a schedule', async () => {
	const scheduled = []
	for (const name of await workflowNames()) {
		const triggers = requireRecord((await readWorkflow(workflowDefinitionPath(name)))['on'], `${name} triggers`)
		if ('schedule' in triggers) scheduled.push(name)
	}
	expect(scheduled.sort()).toEqual(['coverage.yml', 'test-stability.yml'])
})

test('manual coverage retains the canonical policy and scheduled coverage publishes separate reports', async () => {
	const workflow = await readWorkflow(coverageWorkflowPath)
	const triggers = requireRecord(workflow['on'], 'coverage triggers')
	expect(Object.keys(triggers)).toEqual(['workflow_dispatch', 'schedule'])
	const ciJobs = workflowJobs(await readWorkflow(ciWorkflowPath))
	expect(ciJobs).not.toHaveProperty('coverage')
	const required = requireRecord(ciJobs['required'], 'required CI gate')
	expect(required['needs']).not.toContain('coverage')
	const gate = workflowSteps(required)[0]
	expect(requireRecord(gate?.['env'], 'required CI gate environment')).not.toHaveProperty('COVERAGE_RESULT')
	expect(gate?.['run']).not.toContain('COVERAGE_RESULT')
	const jobs = workflowJobs(workflow)
	expect(requireRecord(jobs['coverage'], 'policy coverage')['if']).toBe("github.event_name == 'workflow_dispatch'")
	expect(requireRecord(jobs['coverage-baseline'], 'coverage baselines')['if']).toBe("github.event_name == 'schedule'")
	const scheduledPolicy = requireRecord(jobs['coverage-policy'], 'scheduled coverage policy')
	expect(scheduledPolicy['if']).toBe("github.event_name == 'schedule'")
	expect(scheduledPolicy['needs']).toBe('coverage-baseline')
	expect(workflowSteps(scheduledPolicy).flatMap(step => (typeof step['run'] === 'string' && step['run'].startsWith('bun run ') ? [step['run']] : []))).toEqual(['bun run coverage:source-maps', 'bun run coverage:check'])
	const steps = workflowSteps(jobs['coverage'])
	expect(steps.some(step => step['run'] === 'bun run coverage')).toBe(false)
	expect(steps.some(step => step['run'] === 'bun run coverage:full')).toBe(true)
	const publisher = steps.find(step => typeof step['run'] === 'string' && step['run'].includes('coverage/coverage-summary.md'))
	expect(publisher).toBeDefined()
	const upload = steps.find(step => usesAction(step, 'actions/upload-artifact'))
	expect(requireRecord(upload?.['with'], 'coverage upload options')['name']).toBe('coverage-report')
})

test('the weekly fuzz job covers every fuzz suite', async () => {
	const fuzzJob = requireRecord(workflowJobs(await readWorkflow(testStabilityWorkflowPath))['extended-fuzz'], 'extended fuzz job')
	const fuzzMatrix = requireRecord(requireRecord(fuzzJob['strategy'], 'extended fuzz strategy')['matrix'], 'extended fuzz matrix')
	const fuzzFiles = await Array.fromAsync(new Bun.Glob('*Fuzz.test.ts').scan(join(repositoryRoot, 'solidity', 'ts', 'tests')))
	expect(fuzzMatrix['suite']).toEqual(fuzzFiles.map(file => file.replace('.test.ts', '')).sort())
})

test('the stability workflow repeats existing test files without retries', async () => {
	const stabilityWorkflow = await readWorkflow(testStabilityWorkflowPath)
	expect(requireRecord(stabilityWorkflow['on'], 'test-stability triggers')).toHaveProperty('workflow_dispatch')
	const stabilitySteps = Object.values(workflowJobs(stabilityWorkflow)).flatMap(workflowSteps)
	const stabilityTestPaths = workflowTestPaths(stabilityWorkflow).sort()
	expect(stabilityTestPaths).toEqual(['augurScan/tests/api/live.test.ts', 'augurScan/tests/replay/indexer-lifecycle.test.ts', 'tooling/docs/documentation-tools-runtime.test.ts', 'tooling/ui/chromiumPath.test.ts', 'ui/statoblast/ts/tests/features/open-oracle/useRepPrices.test.tsx'].sort())
	await Promise.all(stabilityTestPaths.map(testPath => access(join(repositoryRoot, testPath))))
	expect(stabilitySteps.some(step => typeof step['run'] === 'string' && step['run'].includes('without retries'))).toBe(true)
})
