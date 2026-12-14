import type { Address } from '../ethereum.ts'

export type EndpointCheck = {
	authenticatedAddress?: Address | undefined
	chainId: number | undefined
	checkedAt: string
	error: string | undefined
	failureDisposition?: 'connectivity-degraded' | 'safety-paused' | undefined
	kind: 'private-relay' | 'public-rpc' | 'read-rpc'
	status: 'failed' | 'healthy'
	target: string
}

export class EndpointCheckFailure extends Error {
	readonly checks: readonly EndpointCheck[]

	constructor(message: string, checks: readonly EndpointCheck[]) {
		super(message)
		this.name = 'EndpointCheckFailure'
		this.checks = checks
	}
}

function checkFailure(checks: readonly EndpointCheck[], failed: readonly EndpointCheck[], failureLabel: string) {
	return new EndpointCheckFailure(failed.map(check => (check.error?.includes(check.target) ? check.error : `${check.target}: ${check.error ?? failureLabel}`)).join('; '), checks)
}

export function requireHealthyEndpoints(checks: EndpointCheck[]) {
	const failed = checks.filter(check => check.status === 'failed')
	if (failed.length !== 0) throw checkFailure(checks, failed, 'endpoint check failed')
	return checks
}

/** Submission can tolerate transport losses only if enough independent origins remain healthy. */
export function checkedSubmissionThreshold<T extends readonly EndpointCheck[]>(checks: T, requiredHealthyOriginCount: number, failureLabel: string) {
	const failed = checks.filter(check => check.status === 'failed')
	const safetyFailure = failed.some(check => check.failureDisposition !== 'connectivity-degraded')
	const healthyOriginCount = new Set(checks.filter(check => check.status === 'healthy').map(check => check.target)).size
	if (safetyFailure || healthyOriginCount < requiredHealthyOriginCount) throw checkFailure(checks, failed, failureLabel)
	return checks
}

function withConnectivityChecks(existing: readonly EndpointCheck[], connectivityChecks: readonly EndpointCheck[]) {
	return [...connectivityChecks, ...existing.filter(check => check.kind === 'private-relay')]
}

function withSubmissionChecks(existing: readonly EndpointCheck[], submissionChecks: readonly EndpointCheck[]) {
	return [...existing.filter(check => check.kind !== 'private-relay'), ...submissionChecks]
}

type EndpointState = { endpointChecks: EndpointCheck[] }
type RunChecks = () => Promise<readonly EndpointCheck[]>

async function updateEndpointChecks(state: EndpointState, check: RunChecks, merge: typeof withConnectivityChecks) {
	let checks: readonly EndpointCheck[]
	try {
		checks = await check()
	} catch (error) {
		if (error instanceof EndpointCheckFailure) state.endpointChecks = merge(state.endpointChecks, error.checks)
		throw error
	}
	// The other endpoint group can finish while this check is running.
	state.endpointChecks = merge(state.endpointChecks, checks)
}

export function updateConnectivityEndpointChecks(state: EndpointState, check: RunChecks) {
	return updateEndpointChecks(state, check, withConnectivityChecks)
}

export function updateSubmissionEndpointChecks(state: EndpointState, check: RunChecks) {
	return updateEndpointChecks(state, check, withSubmissionChecks)
}
