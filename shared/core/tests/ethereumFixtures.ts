import type { EIP1193Provider, Hash, Hex } from '@zoltar/core-shared/evm/ethereum'

export const OWNER_ADDRESS = '0x00000000000000000000000000000000000000BB'

export const RECIPIENT_ADDRESS = '0x00000000000000000000000000000000000000CC'

export const RECEIPT_HASH = `0x${'11'.repeat(32)}` satisfies Hash

export const BLOCK_HASH = `0x${'22'.repeat(32)}` satisfies Hash

export const TX_HASH = `0x${'33'.repeat(32)}` satisfies Hash

export function getArrayEntry(value: unknown, index: number, context: string) {
	if (!Array.isArray(value)) throw new Error(`${context} must be an array`)
	return value[index]
}

export function createProvider(handler: (request: { method: string; params: unknown }) => Promise<unknown> | unknown, calls: { method: string; params: unknown }[]): EIP1193Provider {
	return {
		request: async request => {
			calls.push({
				method: request.method,
				params: request.params,
			})
			return await handler({
				method: request.method,
				params: request.params,
			})
		},
	}
}

export const TOKEN_ADDRESS = '0x00000000000000000000000000000000000000AA'

export const TRANSFER_EVENT_ABI = [
	{
		inputs: [
			{ indexed: true, name: 'from', type: 'address' },
			{ indexed: true, name: 'to', type: 'address' },
			{ name: 'value', type: 'uint256' },
		],
		name: 'Transfer',
		type: 'event',
	},
] as const

export const OWNER_CHECK_ABI = [
	{
		inputs: [{ name: 'target', type: 'address' }],
		name: 'ownerCheck',
		outputs: [{ name: 'ok', type: 'uint256' }],
		stateMutability: 'nonpayable',
		type: 'function',
	},
] as const

export function getObjectEntry(value: unknown, key: string, context: string) {
	if (typeof value !== 'object' || value === null) throw new Error(`${context} must be an object`)
	return Reflect.get(value, key)
}

export function createRawLog(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		address: TOKEN_ADDRESS,
		blockHash: BLOCK_HASH,
		blockNumber: '0x1',
		data: '0x',
		logIndex: '0x0',
		removed: false,
		topics: [],
		transactionHash: TX_HASH,
		transactionIndex: '0x0',
		...overrides,
	}
}

/** A mined zero-value transfer from the owner, sent as `TX_HASH`. */
export function createRawReceipt(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		blockHash: BLOCK_HASH,
		blockNumber: '0x1',
		cumulativeGasUsed: '0x5208',
		from: OWNER_ADDRESS,
		gasUsed: '0x5208',
		logs: [],
		status: '0x1',
		to: RECIPIENT_ADDRESS,
		transactionHash: TX_HASH,
		transactionIndex: '0x0',
		...overrides,
	}
}

/** Block 1 without a transaction list; pass `transactions` when the read under test needs one. */
export function createRawBlock(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		hash: BLOCK_HASH,
		number: '0x1',
		parentHash: `0x${'44'.repeat(32)}`,
		timestamp: '0x5',
		...overrides,
	}
}

export const PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' satisfies Hex

export const ACCOUNT_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'

export const MULTICALL_ADDRESS = '0x00000000000000000000000000000000000000DD'

export const BALANCE_OF_ABI = [
	{
		inputs: [{ name: 'owner', type: 'address' }],
		name: 'balanceOf',
		outputs: [{ name: 'balance', type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
] as const

export const SINGLE_OUTPUT_ABI = [
	{
		inputs: [],
		name: 'singleOutput',
		outputs: [{ type: 'uint256' }],
		stateMutability: 'view',
		type: 'function',
	},
] as const

export const TRANSFER_ABI = [
	{
		inputs: [
			{ name: 'to', type: 'address' },
			{ name: 'amount', type: 'uint256' },
		],
		name: 'transfer',
		outputs: [{ name: 'success', type: 'bool' }],
		type: 'function',
	},
] as const

export function getDecodedEntry(value: unknown, index: number, key: string, context: string) {
	if (Array.isArray(value)) return value[index]
	if (typeof value !== 'object' || value === null) throw new Error(`${context} must be an object or array`)
	const namedValue = Reflect.get(value, key)
	if (namedValue !== undefined) return namedValue
	return Reflect.get(value, index.toString())
}
