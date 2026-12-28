/** Longest error text a bot keeps in memory or on disk for later display. */
const RECORDED_ERROR_LENGTH = 1_500

/** Stands in for the removed end of a shortened error. */
export const SHORTENED_ERROR_MARK = '…'

/** Whether `boundedErrorText` removed the end of this text, so its removed part can no longer be inspected. */
export function isShortenedErrorText(text: string) {
	return text.endsWith(SHORTENED_ERROR_MARK)
}

/** Whether the last quotation mark of a text may open a quotation. When unsure the answer is yes, which only costs harmless text. */
function mayStayOpen(text: string, index: number) {
	if (!/[A-Za-z0-9]/.test(text.charAt(index - 1))) return true
	const rest = text.slice(index + 1)
	const closes = /^(?:$|[\s,;:)\]}>]|\.(?![.\\/]))/.test(rest)
	const isFirstApostrophe = text.indexOf("'") === index && /^(?:s|t|d|m|re|ve|ll)\b/i.test(rest)
	return !closes && !isFirstApostrophe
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
	const lastQuotation = /["'][^"'\r\n]*$/.exec(wholeWords)
	const kept = (lastQuotation !== null && mayStayOpen(wholeWords, lastQuotation.index) ? wholeWords.slice(0, lastQuotation.index + 1) : wholeWords).trimEnd()
	return kept === '' ? SHORTENED_ERROR_MARK : `${kept} ${SHORTENED_ERROR_MARK}`
}
