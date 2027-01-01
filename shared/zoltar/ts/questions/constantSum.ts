// Two endpoints and Invalid occupy T + 2 distinct answer codes.
export const MAX_TICKS = (1n << 256n) - 2n
export const SCALAR_LABELS = ['Lower', 'Upper'] as const

/** C(n,k) with the same uint256 capacity bound as ConstantSumOutcomes. */
function choose(n: bigint, k: bigint) {
	if (k > n) return 0n
	const size = k < n - k ? k : n - k
	let result = 1n
	for (let i = 1n; i <= size; i++) {
		result = (result * (n - size + i)) / i
		if (result >= 1n << 256n) throw new Error('Too many possible answers. Reduce the tick count or remove outcomes.')
	}
	return result
}

export function maxAnswer(ticks: bigint, count: number) {
	if (ticks < 1n || ticks > MAX_TICKS) throw new Error('Tick count must be positive and leave room for Invalid.')
	if (!Number.isSafeInteger(count) || count < 2) throw new Error('At least two outcomes are required.')
	const bars = BigInt(count - 1)
	return choose(ticks + bars, bars)
}

/** Index zero is Invalid. Ordinary weights follow the question's canonical label order. */
export function encodeAnswer(ticks: bigint, weights: readonly bigint[]) {
	const count = weights.length - 1
	maxAnswer(ticks, count)
	if (weights.some(value => value < 0n) || weights.reduce((sum, value) => sum + value, 0n) !== ticks) throw new Error('Weights must be non-negative and sum to the tick count.')
	if (weights[0] === ticks) return 0n
	if (weights[0] !== 0n) throw new Error('Invalid must receive all ticks or none.')
	let answer = 1n
	let suffix = 0n
	for (const [index, weight] of weights.slice(2).reverse().entries()) {
		suffix += weight
		answer += choose(suffix + BigInt(index), BigInt(index + 1))
	}
	return answer
}

export function decodeAnswer(ticks: bigint, count: number, answer: bigint) {
	if (answer < 0n || answer > maxAnswer(ticks, count)) throw new Error('Malformed answer')
	const weights = Array<bigint>(count + 1).fill(0n)
	if (answer === 0n) {
		weights[0] = ticks
		return weights
	}
	let rank = answer - 1n
	let remaining = ticks
	for (let i = count - 1; i > 0; i--) {
		let low = 0n
		let high = remaining
		const bars = BigInt(i)
		while (low < high) {
			const mid = (low + high + 1n) / 2n
			if (choose(mid + bars - 1n, bars) <= rank) low = mid
			else high = mid - 1n
		}
		weights[count - i] = remaining - low
		rank -= choose(low + bars - 1n, bars)
		remaining = low
	}
	weights[count] = remaining
	return weights
}

export function formatDistribution(labels: readonly string[], ticks: bigint, answer: bigint) {
	if (answer === 0n) return 'Invalid'
	const weights = decodeAnswer(ticks, labels.length, answer)
	return labels.map((label, index) => `${label}: ${weights[index + 1]}`).join(', ')
}
