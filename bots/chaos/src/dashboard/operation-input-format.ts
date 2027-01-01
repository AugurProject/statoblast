/** Convert without floating point so even single base units remain exact. */
export function displayOperationInput(kind: string, value: string, decimals = 18) {
	if (value === '') return ''
	if (kind === 'amount' && /^\d+$/.test(value)) {
		if (decimals === 0) return value
		const padded = value.padStart(decimals + 1, '0')
		const fraction = padded.slice(-decimals).replace(/0+$/, '')
		return `${padded.slice(0, -decimals)}${fraction === '' ? '' : `.${fraction}`}`
	}
	if (kind === 'list') {
		const labels: unknown = JSON.parse(value)
		if (Array.isArray(labels) && labels.every(label => typeof label === 'string')) return labels.join('\n')
	}
	return value
}

export function serializeOperationInput(kind: string, value: string, decimals = 18) {
	if (kind === 'amount') {
		const [whole, fraction = ''] = value.split('.')
		if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(value) || fraction.length > decimals || value.length > 335) throw new Error(`Enter an amount with at most ${decimals} decimal places`)
		return BigInt(`${whole}${fraction.padEnd(decimals, '0')}`).toString()
	}
	if (kind === 'list') return JSON.stringify(value.split('\n'))
	return value
}
