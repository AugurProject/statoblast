import { encodeAbiParameters, keccak256 } from '@zoltar/core-shared/evm/ethereum'

/** Statoblast shares exist only for Invalid, Yes and No. None is a ledger sentinel. */
export function shareOutcome(value: number | bigint) {
	if (value === 0 || value === 0n) return 0
	if (value === 1 || value === 1n) return 1
	if (value === 2 || value === 2n) return 2
	throw new Error('Invalid share outcome')
}

/** Matches TokenId.getTokenId. ERC-1155 IDs are opaque and scoped to a share contract. */
export function getShareId(universeId: bigint, outcome: number | bigint) {
	return BigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint8' }], [universeId, shareOutcome(outcome)])))
}
