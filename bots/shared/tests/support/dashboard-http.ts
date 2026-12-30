import { isPlainRecord } from '@zoltar/core-shared/validation/guards'

// A cold `bun run.ts` child can take seconds to serve its dashboard on a loaded CI runner.
const dashboardReadyTimeoutMilliseconds = 40_000

type JsonRequestOptions = { headers?: Record<string, string>; method?: 'POST' | 'PUT' | undefined }

/** Sends one same-origin JSON request and nothing else, so a test can count the reads it causes. */
export async function sendJson(dashboard: string | URL, path: string, body: unknown, { headers, method = 'PUT' }: JsonRequestOptions = {}) {
	const url = new URL(path, dashboard)
	const encoded = JSON.stringify(body)
	if (encoded === undefined) throw new Error('Test request body must be JSON serializable')
	return await fetch(url, { body: encoded, headers: { 'content-type': 'application/json', origin: url.origin, ...headers }, method })
}

/** Sends a same-origin JSON mutation that carries the current operator revision, as the liquidator and arbitrager dashboards require. */
export async function putJson(dashboard: string | URL, path: string, body: unknown, { headers, method }: JsonRequestOptions = {}) {
	const revision = (await fetch(new URL('/api/state', dashboard))).headers.get('x-operator-revision') ?? ''
	return await sendJson(dashboard, path, body, { headers: { 'x-operator-revision': revision, ...headers }, method })
}

/** Reads a nested object out of a parsed response, naming the key when the response does not hold one. */
export function objectField(value: unknown, key: string) {
	const field = isPlainRecord(value) ? value[key] : undefined
	if (!isPlainRecord(field)) throw new Error(`Expected an object at ${key}`)
	return field
}

/** Stops the child if it still runs and describes how it ended, including its stderr. */
async function dashboardFailure(child: Bun.Subprocess, path: string, reason: string) {
	if (child.exitCode === null && child.signalCode === null) child.kill()
	const exitCode = await child.exited
	const stderr = child.stderr instanceof ReadableStream ? await new Response(child.stderr).text() : ''
	return new Error(`Bot ${reason} while waiting for ${path} (exit code ${exitCode.toString()}): ${stderr}`)
}

/** Polls a dashboard endpoint until it answers. Pass the child right after spawning it, so a crash fails fast with its stderr. */
export async function waitForJson(origin: string, path: string, child?: Bun.Subprocess) {
	const deadline = Date.now() + dashboardReadyTimeoutMilliseconds
	while (Date.now() < deadline) {
		if (child !== undefined && (child.exitCode !== null || child.signalCode !== null)) throw await dashboardFailure(child, path, 'exited')
		let body: unknown
		try {
			const response = await fetch(`${origin}${path}`)
			if (response.ok) body = await response.json()
		} catch (error) {
			// The server may still be starting.
			void error
		}
		if (isPlainRecord(body)) return body
		if (body !== undefined) throw new Error(`Expected a JSON object at ${path}`)
		await Bun.sleep(20)
	}
	if (child !== undefined) throw await dashboardFailure(child, path, `did not become ready within ${dashboardReadyTimeoutMilliseconds.toString()} ms`)
	throw new Error(`Dashboard did not become ready within ${dashboardReadyTimeoutMilliseconds.toString()} ms at ${path}`)
}
