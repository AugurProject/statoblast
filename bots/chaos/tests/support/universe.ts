import { encodeAbiParameters, keccak256 } from '@zoltar/bot-shared/ethereum'

// Mirrors the Zoltar child-universe identity derivation so fixtures can name fork children deterministically.
export function deriveChildUniverseId(universeId: bigint, outcomeIndex: bigint) {
	return BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [universeId, outcomeIndex])))
}
