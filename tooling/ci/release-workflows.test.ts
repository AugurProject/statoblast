import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readWorkflow, requireRecord, stepCommand, workflowDefinitionPath, workflowJobs, workflowSteps } from './workflow-definitions.ts'

const ciWorkflowPath = workflowDefinitionPath('ci.yml')
const ipfsDeployWorkflowPath = workflowDefinitionPath('ipfs-deploy.yml')
const versionDeployWorkflowPath = workflowDefinitionPath('version-deploy.yml')

test('releases and manual publication run the complete CI gate first', async () => {
	// Without this trigger a release fails only when its tag is pushed.
	expect(requireRecord((await readWorkflow(ciWorkflowPath))['on'], 'CI triggers')).toHaveProperty('workflow_call')
	const release = workflowJobs(await readWorkflow(versionDeployWorkflowPath))
	expect(requireRecord(release['deploy'], 'release deployment')['needs']).toBe('tests')
	expect(requireRecord(release['tests'], 'release tests')['uses']).toBe('./.github/workflows/ci.yml')
	const publish = workflowJobs(await readWorkflow(ipfsDeployWorkflowPath))
	expect(requireRecord(publish['validate-manual'], 'manual validation')['uses']).toBe('./.github/workflows/ci.yml')
	expect(requireRecord(publish['publish'], 'publication')['needs']).toBe('validate-manual')
})

test('IPFS publication pins CI and manual dispatch revisions even if the branch advances during validation', async () => {
	const jobs = workflowJobs(await readWorkflow(ipfsDeployWorkflowPath))
	const steps = workflowSteps(jobs['publish'])
	const checkout = steps.find(step => typeof step['uses'] === 'string' && step['uses'].startsWith('actions/checkout@'))
	// A manual dispatch records github.sha; github.ref can advance while its validation runs.
	expect(requireRecord(checkout?.['with'], 'IPFS checkout inputs')['ref']).toBe('${{ github.event.workflow_run.head_sha || github.sha }}')
	const setup = steps.find(step => step['uses'] === './.github/actions/setup-bun')
	expect(setup).toBeDefined()
	expect(setup?.['with']).toBeUndefined()
})

test('only the version workflow publishes on tags', async () => {
	const pushTrigger = async (workflowPath: string) => requireRecord((await readWorkflow(workflowPath))['on'], 'workflow triggers')['push']
	expect(await pushTrigger(versionDeployWorkflowPath)).toHaveProperty('tags')
	const ipfsPush = await pushTrigger(ipfsDeployWorkflowPath)
	if (ipfsPush !== undefined) expect(ipfsPush).not.toHaveProperty('tags')
})

test('latest promotion serializes publishers and rejects stale commits', async () => {
	const jobs = workflowJobs(await readWorkflow(ipfsDeployWorkflowPath))
	const promotion = requireRecord(jobs['promote'], 'latest promotion')
	expect(requireRecord(promotion['concurrency'], 'promotion concurrency')).toEqual({ group: 'ipfs-latest', 'cancel-in-progress': false, queue: 'max' })
	expect(promotion['needs']).toBe('publish')
	const command = stepCommand(promotion, 'Promote current main revision')
	for (const current of ['candidate', 'newer']) {
		const result = spawnSync(
			'bash',
			[
				'-e',
				'-c',
				`gh() { echo "$CURRENT_MAIN"; }
docker() { echo "PROMOTED $*"; }
${command}`,
			],
			{
				env: { CURRENT_MAIN: current, CANDIDATE_SHA: 'candidate', IMAGE_NAME: 'ghcr.io/example/app', GITHUB_REPOSITORY: 'example/app' },
				encoding: 'utf8',
			},
		)
		expect(result.status).toBe(0)
		expect(result.stdout.includes('PROMOTED')).toBe(current === 'candidate')
		if (current === 'candidate') expect(result.stdout).toContain('ghcr.io/example/app:sha-candidate')
	}
})

test('public delivery verification gates release publication', async () => {
	const steps = workflowSteps(workflowJobs(await readWorkflow(versionDeployWorkflowPath))['deploy'])
	const verify = steps.findIndex(step => step['name'] === 'Verify public IPFS delivery')
	expect(verify).toBeGreaterThan(steps.findIndex(step => step['name'] === 'Push versioned publisher image'))
	expect(verify).toBeLessThan(steps.findIndex(step => step['name'] === 'Create or update GitHub release'))
	expect(steps[verify]?.['run']).toContain('bash tooling/ui/verify-ipfs-release.sh')
})

test('only the verified tag can promote itself when it is the highest published version under a shared lock', async () => {
	const jobs = workflowJobs(await readWorkflow(versionDeployWorkflowPath))
	expect(stepCommand(jobs['deploy'], 'Create or update GitHub release')).toContain('--latest=false')
	const promotion = requireRecord(jobs['promote-release'], 'release promotion')
	expect(promotion['needs']).toBe('deploy')
	expect(requireRecord(promotion['concurrency'], 'release promotion concurrency')).toEqual({ group: 'version-release-latest', 'cancel-in-progress': false, queue: 'max' })
	const command = stepCommand(promotion, 'Promote highest published version')
	for (const triggeringTag of ['v9', 'v10', 'v11']) {
		const result = spawnSync(
			'bash',
			[
				'-e',
				'-o',
				'pipefail',
				'-c',
				`gh() {
 if [[ "$1" == "api" ]]; then printf '%s\n' v9 v11 v10 nightly; else echo "PROMOTED $*"; fi
}
${command}`,
			],
			{ env: { GITHUB_REPOSITORY: 'example/app', GITHUB_REF_NAME: triggeringTag }, encoding: 'utf8' },
		)
		expect(result.status).toBe(0)
		if (triggeringTag === 'v11') expect(result.stdout).toContain('release edit v11 --repo example/app --latest')
		else expect(result.stdout).not.toContain('release edit')
	}
	const unavailable = spawnSync(
		'bash',
		[
			'-e',
			'-o',
			'pipefail',
			'-c',
			`gh() { if [[ "$1" == "api" ]]; then return 1; else echo 'PROMOTED'; fi; }
${command}`,
		],
		{ env: { GITHUB_REPOSITORY: 'example/app' }, encoding: 'utf8' },
	)
	expect(unavailable.status).not.toBe(0)
	expect(unavailable.stdout).not.toContain('PROMOTED')
})

test('release notes advertise every app, and a rerun refreshes them but keeps operator notes', async () => {
	const jobs = workflowJobs(await readWorkflow(versionDeployWorkflowPath))
	const command = stepCommand(jobs['deploy'], 'Create or update GitHub release')
	const replay = (existingBody: string | undefined, cid: string) => {
		const result = spawnSync(
			'bash',
			[
				'-e',
				'-o',
				'pipefail',
				'-c',
				`
 workdir=$(mktemp -d)
 trap 'rm -rf "$workdir"' EXIT
 cd "$workdir"
 gh() {
     case "$1 $2" in
         'api --method') echo 'Generated changelog' ;;
         'release view')
             [ -n "\${EXISTING_BODY+set}" ] || return 1
             if [ "$4" = '--json' ]; then printf '%s' "$EXISTING_BODY"; fi ;;
         'release edit'|'release create') cat "$7" ;;
         *) return 1 ;;
     esac
 }
 ${command}
 `,
			],
			{
				encoding: 'utf8',
				env: {
					...(existingBody === undefined ? {} : { EXISTING_BODY: existingBody }),
					GITHUB_REF_NAME: 'v12',
					GITHUB_REPOSITORY: 'example/repo',
					OPENORACLE_IPFS_CID: `${cid}d`,
					PATH: process.env['PATH'] ?? '',
					STATOBLAST_IPFS_CID: `${cid}b`,
					TRADING_IPFS_CID: `${cid}c`,
					ZOLTAR_IPFS_CID: `${cid}a`,
				},
			},
		)
		expect(result.stderr).toBe('')
		expect(result.status).toBe(0)
		return result.stdout
	}
	const created = replay(undefined, 'bafyfirst')
	for (const cid of ['bafyfirsta', 'bafyfirstb', 'bafyfirstc', 'bafyfirstd']) expect(created).toContain(`ipfs://${cid}/`)
	expect(created).toContain('Generated changelog')
	const operatorNote = '`?simulate=1` is a browser-local sandbox.'
	const edited = `${created.trimEnd()}\r\n\r\n${operatorNote}\r\n`
	const rerun = replay(edited, 'bafysecond')
	expect(rerun).toContain(operatorNote)
	expect(rerun).toContain('ipfs://bafyseconda/')
	expect(rerun).not.toContain('bafyfirst')
	expect(rerun.match(/## IPFS applications/g)).toHaveLength(1)
	const unmarked = replay(operatorNote, 'bafythird')
	expect(unmarked).toContain(operatorNote)
	expect(unmarked).toContain('ipfs://bafythirda/')
})

test('release reads and validates each app CID from the publisher image', async () => {
	const jobs = workflowJobs(await readWorkflow(versionDeployWorkflowPath))
	const command = stepCommand(jobs['deploy'], 'Read content identifiers')
	const result = spawnSync(
		'bash',
		[
			'-e',
			'-c',
			`
 docker() {
     case "$*" in
         *ipfs_hash_zoltar.txt*) echo bafyabc ;;
         *ipfs_hash_statoblast.txt*) echo bafydef ;;
         *ipfs_hash_trading.txt*) echo bafyghi ;;
         *ipfs_hash_openoracle.txt*) echo bafyjkl ;;
         *) return 1 ;;
     esac
 }
 GITHUB_ENV=$(mktemp)
 trap 'rm -f "$GITHUB_ENV"' EXIT
 ${command}
 cat "$GITHUB_ENV"
 `,
		],
		{ env: { PUBLISHER_IMAGE: 'test-image', GITHUB_ENV: '/dev/stdout' }, encoding: 'utf8' },
	)
	expect(result.status).toBe(0)
	expect(result.stdout).toBe('ZOLTAR_IPFS_CID=bafyabc\nSTATOBLAST_IPFS_CID=bafydef\nTRADING_IPFS_CID=bafyghi\nOPENORACLE_IPFS_CID=bafyjkl\n')
	const invalid = spawnSync('bash', ['-e', '-c', `docker() { echo invalid; }\n${command}`], { env: { PUBLISHER_IMAGE: 'test-image', GITHUB_ENV: '/dev/stdout' }, encoding: 'utf8' })
	expect(invalid.status).not.toBe(0)
	expect(invalid.stdout).toBe('')
})
