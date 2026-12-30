import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
import { repositoryRoot } from '../repo/root.mts'

const workflowDirectory = join(repositoryRoot, '.github', 'workflows')
// Workflow updates waiting to be moved into `.github/workflows` by someone allowed to change it; checked in place of the live file.
const pendingWorkflowDirectory = join(repositoryRoot, 'workflow')
const actionDirectory = join(repositoryRoot, '.github', 'actions')

export const workflowDefinitionPath = (name: string) => {
	const pendingPath = join(pendingWorkflowDirectory, name)
	return existsSync(pendingPath) ? pendingPath : join(workflowDirectory, name)
}
export const actionDefinitionPath = (name: string) => join(actionDirectory, name, 'action.yml')
export const workflowNames = async () => (await readdir(workflowDirectory)).filter(name => /\.ya?ml$/u.test(name))
export const workflowAndActionPaths = async () => [...(await workflowNames()).map(workflowDefinitionPath), ...(await readdir(actionDirectory)).map(actionDefinitionPath)]

export const requireRecord = (value: unknown, label: string) => {
	if (!isPlainRecord(value)) throw new Error(`${label} must be a YAML mapping`)
	return value
}
export const readWorkflow = async (workflowPath: string) => requireRecord(Bun.YAML.parse(await readFile(workflowPath, 'utf8')), workflowPath)
export const workflowJobs = (workflow: Record<string, unknown>) => requireRecord(workflow['jobs'], 'workflow jobs')
export const workflowSteps = (job: unknown) => {
	const steps = requireRecord(job, 'workflow job')['steps']
	if (!Array.isArray(steps)) throw new Error('workflow job steps must be a sequence')
	return steps.map((step, index) => requireRecord(step, `workflow step ${index.toString()}`))
}
export const usesAction = (step: Record<string, unknown>, action: string) => typeof step['uses'] === 'string' && step['uses'].startsWith(`${action}@`)

/** Returns the shell source of the named step, so a test can execute it. */
export function stepCommand(job: unknown, name: string) {
	const command = workflowSteps(job).find(step => step['name'] === name)?.['run']
	if (typeof command !== 'string') throw new Error(`Workflow step has no command: ${name}`)
	return command
}
