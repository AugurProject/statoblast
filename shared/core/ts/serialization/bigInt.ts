import { compareBigint } from '../math/bigint.js'

export function sortBigIntsAscending(values: bigint[]) {
	return [...values].sort(compareBigint)
}
