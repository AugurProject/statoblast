import './browser-types.ts'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'

export const fetchApi = async (path: string, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<unknown> => {
	const timeout = AbortSignal.timeout(15_000)
	const response = await fetch(path, { signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]) })
	if (response.ok) return await response.json()
	const payload: unknown = await response.json().catch(() => undefined)
	const message = isPlainRecord(payload) && typeof payload['error'] === 'string' ? payload['error'] : `Request failed (${response.status})`
	const error = new Error(message)
	error.status = response.status
	throw error
}
