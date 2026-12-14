import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGit } from '../repo/git.mts'
import { getXmlAttribute, scanXmlTags, validateJunitDocument } from './test-timings.mts'

// One executable inventory for both the launch gate and the release report.
export const inventory = [
	{
		property: 'Child REP issuance matches migrated balances within each universe supply cap',
		suites: ['zoltar', 'auditForkMigrationTwoGenerations', 'statoblast/securityPoolForkCoordinator'],
	},
	{
		property: 'Outstanding claims match collateral and consume shared underwriting capacity once',
		suites: ['statoblastInvariant', 'statoblast/securityPoolCommitmentStateful', 'protocolAccountingFlows'],
	},
	{
		property: 'Redemption quotes match execution through fee accrual, expiry and fork pauses',
		suites: ['statoblast/securityPoolSettlementBook', 'statoblast/securityPoolSettlementSnapshot'],
	},
	{
		property: 'Replayed question checkpoints match on-chain balances and time without duplicate refresh events',
		suites: ['eventReplay/eventReplay'],
	},
	{
		property: 'Valid claim orders preserve payouts, burns and the remaining reserve',
		suites: ['statoblast/ordinarySettlementRecovery', 'auditE2EContinuationMixedClaims', 'statoblast/securityPoolBasketRecovery'],
	},
	{
		property: 'Partial and failed repair sales account for sold lots, refunds and unsold REP',
		suites: ['statoblast/securityPoolCollateralRepairAuction', 'statoblast/securityPoolEthOnlyAuction'],
	},
	{
		property: 'Ordinary and forked escalation claims cannot exceed escrow or replay principal',
		suites: ['statoblast/escalationMigration', 'escalationGame/localAccounting', 'audit4EscalationPayoutConservation'],
	},
	{
		property: 'Trading conserves assets, holds no Invalid shares in the pair and rounds quotes in the required direction',
		suites: ['trading/pairRouter.integration', 'trading/solidityMath', 'trading/tradingArithmetic'],
	},
].map(({ property, suites }) => ({ property, files: suites.map(name => `solidity/ts/tests/${name}.test.ts`) }))

export function verifiedCounts(xml: string, files: readonly string[]) {
	validateJunitDocument(xml)
	const counts = new Map(files.map(file => [file, 0]))
	let declaredTotal: string | undefined
	let executed = 0
	for (const tag of scanXmlTags(xml)) {
		if (/^<testsuites\b/.test(tag)) declaredTotal = getXmlAttribute(tag, 'tests')
		if (/^<(skipped|failure|error)\b/.test(tag)) throw new Error('Unsuccessful or skipped launch test')
		if (/^<testsuites?\b/.test(tag)) {
			for (const key of ['failures', 'errors', 'skipped']) {
				if ((getXmlAttribute(tag, key) ?? '0') !== '0') throw new Error(`Launch suite reported ${key}`)
			}
		}
		if (!/^<testcase\b/.test(tag)) continue
		const file = getXmlAttribute(tag, 'file')?.replaceAll('\\', '/').replace(/^\.\//, '')
		if (file === undefined || !counts.has(file)) throw new Error(`Unexpected launch test file: ${file}`)
		counts.set(file, (counts.get(file) ?? 0) + 1)
		executed += 1
	}
	for (const [file, count] of counts) if (count === 0) throw new Error(`No launch tests ran for ${file}`)
	if (declaredTotal !== String(executed)) throw new Error(`Inconsistent JUnit total: expected ${declaredTotal}, counted ${executed}`)
	return counts
}

export function gasMeasurements(output: string, minimum: number) {
	const rows = new Map<string, number>()
	for (const line of output.split(/\r?\n/)) {
		if (!line.startsWith('gas:')) continue
		const [, operation, raw] = /^gas:([^=]+)=(\d+)$/.exec(line) ?? []
		const gas = Number(raw)
		if (!operation || rows.has(operation) || !Number.isSafeInteger(gas) || gas <= 0 || gas > 16_777_216) throw new Error(`Invalid or duplicate gas measurement: ${line}`)
		rows.set(operation, gas)
	}
	if (rows.size < minimum) throw new Error(`Expected at least ${minimum} gas measurements, received ${rows.size}`)
	return Object.fromEntries(rows)
}

async function run(args: string[], env = process.env) {
	const child = Bun.spawn([process.execPath, ...args], { env, stdout: 'pipe', stderr: 'inherit' })
	const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
	if (code !== 0) {
		console.error(output)
		throw new Error(`bun ${args.join(' ')} exited with ${code}`)
	}
	return output
}

async function launch(report: boolean) {
	await run(['run', 'ensure-contract-artifacts'])
	await run(['run', 'tsc:solidity'])
	const directory = await mkdtemp(join(tmpdir(), 'launch-invariants-'))
	try {
		const junit = join(directory, 'results.xml')
		const files = inventory.flatMap(group => group.files)
		const env: NodeJS.ProcessEnv = { ...process.env, TRADING_REPORT_GAS: '1' }
		delete env['ZOLTAR_TEST_COVERAGE_DIRECTORY']
		// A developer's single-seed replay must never replace the release corpus.
		if (report) for (const key of ['AUDIT_FUZZ_SEEDS', 'AUDIT_FUZZ_SEED_START', 'CAPITAL_MODEL_SEED']) delete env[key]
		const trading = await run(['./tooling/testing/bun-test.mts', '--reporter=junit', `--reporter-outfile=${junit}`, ...files], env)
		const counts = verifiedCounts(await readFile(junit, 'utf8'), files)
		if (!report) return
		const { checkContractSafety, loadContractArtifact } = await import('../contracts/contract-safety.ts')
		const { contractSafetyPolicy } = await import('../contracts/contract-safety-policy.ts')
		const { sizes, errors } = checkContractSafety(loadContractArtifact('solidity/artifacts/Contracts.json'))
		if (errors.length || !sizes.length) throw new Error(errors.join('\n') || 'No deployable contracts found')
		const lifecycle = await run(['./solidity/ts/gas-costs.ts', '--report-gas'], { ...process.env, GAS_COST_ANVIL_RPC: '' })
		const { runtimeLimitBytes, initcodeLimitBytes, exactLayoutPairs } = contractSafetyPolicy
		console.log(
			JSON.stringify(
				{
					version: 1,
					revision: runGit(['rev-parse', 'HEAD']),
					dirty: runGit(['status', '--porcelain']) !== '',
					testsPassed: [...counts.values()].reduce((total, count) => total + count, 0),
					bun: Bun.version,
					invariants: inventory.map(({ property, files }) => ({ property, passedByFile: Object.fromEntries(files.map(file => [file, counts.get(file)])) })),
					gasUsed: { lifecycle: gasMeasurements(lifecycle, 15), trading: gasMeasurements(trading, 5) },
					bytecode: {
						runtimeLimitBytes,
						initcodeLimitBytes,
						layoutsChecked: exactLayoutPairs.length,
						sizes: sizes.map(size => ({ ...size, runtimeHeadroomBytes: runtimeLimitBytes - size.runtimeBytes, initcodeHeadroomBytes: initcodeLimitBytes - size.initcodeBytes })),
					},
				},
				undefined,
				2,
			),
		)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

if (import.meta.main) await launch(process.argv.includes('--report'))
