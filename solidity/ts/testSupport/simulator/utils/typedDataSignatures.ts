import { isHex, type Hex } from '@zoltar/core-shared/evm/ethereum'

type SplitSignature = { r: Hex; s: Hex; v: number }

export const PERMIT_TYPES = {
	Permit: [
		{ name: 'owner', type: 'address' },
		{ name: 'spender', type: 'address' },
		{ name: 'value', type: 'uint256' },
		{ name: 'nonce', type: 'uint256' },
		{ name: 'deadline', type: 'uint256' },
	],
} as const

export function splitSignature(signature: string): SplitSignature {
	if (!isHex(signature) || signature.length !== 132) throw new Error('Expected a 65-byte signature')
	return {
		r: `0x${signature.slice(2, 66)}`,
		s: `0x${signature.slice(66, 130)}`,
		v: Number.parseInt(signature.slice(130, 132), 16),
	}
}
