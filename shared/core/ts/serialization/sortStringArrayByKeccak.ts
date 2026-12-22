import { keccak256, stringToHex } from '../evm/ethereum.js'

/** Question labels use lowercase ASCII bytes for ordering, preserving the original spelling in the ID. */
export function sortStringArrayByKeccak(inputStrings: readonly string[]) {
	return inputStrings
		.map(label => ({ label, hash: keccak256(stringToHex(label.toLowerCase())) }))
		.sort((a, b) => {
			if (a.hash === b.hash) return 0
			return a.hash > b.hash ? -1 : 1
		})
		.map(entry => entry.label)
}
