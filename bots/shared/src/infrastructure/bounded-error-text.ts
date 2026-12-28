/** Longest error text a bot keeps in memory or on disk for later display. */
const RECORDED_ERROR_LENGTH = 1_500

/** Stands in for the removed end of a shortened error. */
export const SHORTENED_ERROR_MARK = '…'

/** Whether `boundedErrorText` removed the end of this text, so its removed part can no longer be inspected. */
export function isShortenedErrorText(text: string) {
	return text.endsWith(SHORTENED_ERROR_MARK)
}

/**
 * Shortens untrusted error text to at most `maximumLength` characters. Redaction recognizes secrets by the text around
 * them, so the cut never leaves part of one behind: it removes the last word, which may be incomplete, and everything
 * after a quotation mark that may still be open. That quotation mark stays, so a quotation it closed remains
 * recognizable. The mark is a separate word so it cannot join or complete a kept value.
 */
export function boundedErrorText(text: string, maximumLength = RECORDED_ERROR_LENGTH) {
	if (text.length <= maximumLength) return text
	const wholeWords = /^[\s\S]*\s/.exec(text.slice(0, maximumLength - SHORTENED_ERROR_MARK.length))?.[0] ?? ''
	// A quotation mark directly after a letter or digit closes a quotation or is an apostrophe. Any other one may be open.
	const closedQuotations = wholeWords.replace(/(^|[^A-Za-z0-9])(["'])[^"'\r\n]*$/, '$1$2').trimEnd()
	return closedQuotations === '' ? SHORTENED_ERROR_MARK : `${closedQuotations} ${SHORTENED_ERROR_MARK}`
}
