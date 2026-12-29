import { SHORTENED_ERROR_MARK } from '@zoltar/bot-shared/infrastructure/bounded-error-text'

/** Longest informational text the dashboard shows. It fits the quote failures of about 25 pools. */
export const MAXIMUM_INFORMATION_LENGTH = 4_000

/**
 * Publishes informational text only when all of it is safe. Shortened text is withheld because its removed part was not
 * checked, and longer text because an endpoint error inside it could otherwise block the bot while it is checked.
 */
export function publicInformationalOperationValue(value: string | undefined) {
	if (value === undefined || value.length > MAXIMUM_INFORMATION_LENGTH || value.includes(SHORTENED_ERROR_MARK)) return undefined
	if (/^(?:[A-Za-z]:[\\/]|[/~.]\/)/.test(value) || /(?:api[_-]?key|authorization|bearer|password|secret|token)\s*[=:]\s*\S+/i.test(value)) return undefined
	const urls = /https?:\/\/[^\s,;)]+/gi
	const urlMatches = [...value.matchAll(urls)]
	for (const match of urlMatches) {
		try {
			const url = new URL(match[0])
			if (url.username !== '' || url.password !== '' || (url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '') return undefined
		} catch (error) {
			void error
			return undefined
		}
	}
	if (/[\\/]/.test(value.replace(urls, ''))) return undefined
	return value
}
