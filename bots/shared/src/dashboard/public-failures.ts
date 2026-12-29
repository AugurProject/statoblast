import { isSignerLockConflictMessage } from '../execution/signer-lock-conflict.ts'
import { boundedErrorText, SHORTENED_ERROR_MARK } from '../infrastructure/bounded-error-text.ts'
export { isSignerLockConflictMessage } from '../execution/signer-lock-conflict.ts'

/** Operator-facing failure messages that redact URLs, secrets, and filesystem paths from raw errors. */
const GENERIC_PUBLIC_FAILURE = 'The operation returned an unexpected error. Automatic retry remains active; check protected bot logs for details.'

/**
 * Redaction time grows with the square of the text length, and an RPC endpoint or relay chooses that text. The dashboard
 * runs in the bot process, so longer text is cut to this length before any pattern reads it.
 */
const MAXIMUM_REDACTION_LENGTH = 400
/** Room for a full 500-entry log with two texts per entry, every tracked relay failure, and current endpoint errors. */
const MAXIMUM_CACHED_FAILURES = 4_096

/** Expects text already shortened to `MAXIMUM_REDACTION_LENGTH`. */
function publicFailureDetail(error: string, translateChainTerm = true) {
	const trimmed = error.trim()
	if (trimmed === '' || trimmed === SHORTENED_ERROR_MARK) return undefined
	const urlMatches = [...trimmed.matchAll(/(?![A-Za-z]:[\\/])\b[A-Za-z][A-Za-z0-9+.-]*:\S+/g)]
	let sanitized = trimmed
	for (const match of urlMatches.reverse()) {
		if (match.index === undefined) return undefined
		let replacement = '[redacted URL]'
		try {
			const url = new URL(match[0])
			if (url.protocol === 'http:' || url.protocol === 'https:') replacement = url.origin
		} catch (urlError) {
			void urlError
		}
		sanitized = `${sanitized.slice(0, match.index)}${replacement}${sanitized.slice(match.index + match[0].length)}`
	}
	sanitized = sanitized
		// A quoted secret whose closing quotation mark is missing extends to the end of the text.
		.replace(/(["']?(?:api(?:[_ -]?key)|auth(?:orization)?|bearer|credentials?|password|secret|token)["']?\s*[=:]\s*)"(?:\\.|[^"\\\r\n])*(?:"|\\?$)/gi, '$1"[redacted]"')
		.replace(/(["']?(?:api(?:[_ -]?key)|auth(?:orization)?|bearer|credentials?|password|secret|token)["']?\s*[=:]\s*)'(?:\\.|[^'\\\r\n])*(?:'|\\?$)/gi, "$1'[redacted]'")
		.replace(/(auth(?:orization)?\s*[=:]\s*)(?:(?:basic|bearer)\s+)?\S+/gi, '$1[redacted]')
		.replace(/(bearer\s+)\S+/gi, '$1[redacted]')
		.replace(/((?:api(?:[_ -]?key)|auth(?:orization)?|credentials?|password|secret|token)\s*[=:]\s*)\S+/gi, '$1[redacted]')
		.replace(/(["'])(?:[A-Za-z]:[\\/]|~?\/|\.\.?\/|\\\\)[^"'\r\n]*\1/g, '$1[protected path]$1')
		.replace(/(["'])(?![A-Za-z]+:\/\/)(?=[^"'\r\n]*[\\/])[^"'\r\n]*\1/gi, '$1[protected path]$1')
		.replace(/file:\/\/\S+/gi, '[protected path]')
		.replace(/(\b(?:file|path)\s*[=:]\s*)(?![A-Za-z]+:\/\/)(?=\S*[\\/])\S+/gi, '$1[protected path]')
		.replace(/(^|[\s'"([=])(?![A-Za-z]+:\/\/)(?=[^\s'")\]]*[\\/])[^\s'")\]]+/gi, '$1[protected path]')
		.replace(/(^|[\s'"([=])(?:[A-Za-z]:[\\/]|~?\/|\.\.?\/|\\\\)[^\s'")\]]+/g, '$1[protected path]')
		.replace(/(^|\s)(?!\S*[A-Za-z][A-Za-z0-9+.-]*:\/\/)(?=\S*[\\/])\S+/g, '$1[protected path]')
	if (translateChainTerm) sanitized = sanitized.replace(/canonical chain/gi, match => (match.startsWith('C') ? 'Blockchain history' : 'blockchain history'))
	const detail = sanitized.replace(/[.!?]+$/, '')
	const maximumLength = 320
	if (detail.length <= maximumLength) return detail
	const prefix = detail.slice(0, maximumLength - 1)
	const wordBoundary = prefix.lastIndexOf(' ')
	return `${(wordBoundary >= maximumLength * 0.75 ? prefix.slice(0, wordBoundary) : prefix).trimEnd()}…`
}

function attemptedOperationFailure(attempt: string, detail: string | undefined, recovery: string) {
	return `The bot tried to ${attempt}, but it failed${detail === undefined ? '' : `: ${detail}`}${detail?.endsWith('…') === true ? '' : '.'} ${recovery}`
}

function publicFailureCategory(error: string) {
	const normalized = (publicFailureDetail(error.replace(/https?:\/\/\S+/gi, '[url]'), false) ?? '').toLowerCase()
	if (/\b(?:risk|limits?|policy)\b/.test(normalized)) return { attempt: 'apply the active risk and execution limits', operatorRecovery: 'Review the active risk settings and protected bot logs.', pollRecovery: 'Automatic retry remains active. Review the active risk settings and protected bot logs.' }
	if (/\b(?:transactions?|receipts?|relays?)\b/.test(normalized)) return { attempt: 'submit or confirm a transaction', operatorRecovery: 'Review transaction activity while automatic retry remains active.', pollRecovery: 'Automatic retry remains active. Review transaction activity.' }
	if (/\b(?:markets?|prices?|quotes?)\b/.test(normalized)) return { attempt: 'collect and validate market prices', operatorRecovery: 'Automatic retry remains active.', pollRecovery: 'Automatic retry remains active.' }
	if (/\b(?:durable|history|persist(?:ed|ence|ent|ing)?)\b/.test(normalized)) return { attempt: 'save or reload durable operator state', operatorRecovery: 'Review recovery state before resuming execution.', pollRecovery: 'Automatic retry remains active. Review recovery state before resuming execution.' }
	if (/\b(?:rpc|chain|block(?:chain)?)\b/.test(normalized)) return { attempt: 'read blockchain data through an RPC endpoint', operatorRecovery: 'Automatic retry remains active.', pollRecovery: 'Automatic retry remains active.' }
	if (/\bstates?\b/.test(normalized)) return { attempt: 'save or reload durable operator state', operatorRecovery: 'Review recovery state before resuming execution.', pollRecovery: 'Automatic retry remains active. Review recovery state before resuming execution.' }
	return undefined
}

type DescribedFailure = { category: ReturnType<typeof publicFailureCategory>; detail: string | undefined }

const describedFailures = new Map<string, DescribedFailure>()

/** The dashboard asks for the same log entries every few seconds, so each distinct text is cleaned once and remembered. */
function describeFailure(error: string): DescribedFailure {
	const text = boundedErrorText(error, MAXIMUM_REDACTION_LENGTH)
	const known = describedFailures.get(text)
	if (known !== undefined) return known
	const described = { category: publicFailureCategory(text), detail: publicFailureDetail(text) }
	const oldest = describedFailures.keys().next()
	if (describedFailures.size >= MAXIMUM_CACHED_FAILURES && oldest.done !== true) describedFailures.delete(oldest.value)
	describedFailures.set(text, described)
	return described
}

export function publicOperatorFailure(error: string, fallback = GENERIC_PUBLIC_FAILURE) {
	if (isSignerLockConflictMessage(error)) return error
	const { category, detail } = describeFailure(error)
	return category === undefined ? fallback : attemptedOperationFailure(category.attempt, detail, category.operatorRecovery)
}

export function publicPollFailure(error: string, attempt?: string) {
	if (isSignerLockConflictMessage(error)) return error
	const { category, detail } = describeFailure(error)
	if (attempt !== undefined) return attemptedOperationFailure(attempt, detail, 'Automatic retry remains active.')
	return category === undefined ? attemptedOperationFailure('complete the latest polling cycle', detail, 'Automatic retry remains active.') : attemptedOperationFailure(category.attempt, detail, category.pollRecovery)
}
