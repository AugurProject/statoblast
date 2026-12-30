import { describe, expect, test } from 'bun:test'
import { bigintToSafeNumber, concatHex, encodeAbiParameters, formatEther, formatUnits, getAddress, getCreate2Address, getCreateAddress, hexToBytes, isAddress, isHex, keccak256, parseTransaction, parseUnits, privateKeyToAccount, recoverTransactionAddress, toHex } from '@zoltar/core-shared/evm/ethereum'
import { OWNER_ADDRESS, RECIPIENT_ADDRESS, TOKEN_ADDRESS, PRIVATE_KEY, ACCOUNT_ADDRESS } from '../../tests/ethereumFixtures'

describe('values, units, addresses, and signing', () => {
	test('toHex applies byte sizes consistently to UTF-8 strings and bytes', () => {
		expect(toHex('A', { size: 4 })).toBe(toHex(new TextEncoder().encode('A'), { size: 4 }))
		expect(toHex('é', { size: 3 })).toBe('0x00c3a9')
		expect(toHex('', { size: 0 })).toBe('0x')
		expect(toHex(0n, { size: 0 })).toBe('0x')
		expect(() => toHex('AB', { size: 1 })).toThrow('Value exceeds requested size')
		expect(() => toHex('é', { size: 1 })).toThrow('Value exceeds requested size')
	})

	test('toHex rejects invalid byte sizes for every input kind', () => {
		for (const size of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
			for (const value of [0n, 1, '', 'A', new Uint8Array([]), new Uint8Array([1])]) {
				expect(() => toHex(value, { size })).toThrow('Size must be a nonnegative safe integer')
			}
		}
	})

	test('converts bigint values only inside the safe integer range', () => {
		expect(bigintToSafeNumber(9_007_199_254_740_991n)).toBe(Number.MAX_SAFE_INTEGER)
		expect(() => bigintToSafeNumber(9_007_199_254_740_992n)).toThrow('safe integer range')
	})

	test('signs, parses, and recovers legacy and EIP-1559 transactions', async () => {
		const account = privateKeyToAccount(PRIVATE_KEY)
		expect(account.address).toBe(ACCOUNT_ADDRESS)

		const signedLegacy = await account.signTransaction?.({
			chainId: 1,
			gas: 21_000n,
			gasPrice: 5n,
			nonce: 7n,
			to: TOKEN_ADDRESS,
			value: 9n,
		})
		if (signedLegacy === undefined) throw new Error('legacy signer missing')

		const parsedLegacy = parseTransaction(signedLegacy)
		expect(parsedLegacy.chainId).toBe(1n)
		expect(parsedLegacy.gas).toBe(21_000n)
		expect(parsedLegacy.gasPrice).toBe(5n)
		expect(parsedLegacy.nonce).toBe(7n)
		expect(parsedLegacy.to).toBe(getAddress(TOKEN_ADDRESS))
		expect(parsedLegacy.type).toBe('legacy')
		expect(parsedLegacy.value).toBe(9n)
		expect(await recoverTransactionAddress({ serializedTransaction: signedLegacy })).toBe(ACCOUNT_ADDRESS)

		const signedEip1559 = await account.signTransaction?.({
			chainId: 1,
			data: '0x1234',
			gas: 30_000n,
			maxFeePerGas: 20n,
			maxPriorityFeePerGas: 3n,
			nonce: 8n,
			to: RECIPIENT_ADDRESS,
			value: 12n,
		})
		if (signedEip1559 === undefined) throw new Error('eip1559 signer missing')

		const parsedEip1559 = parseTransaction(signedEip1559)
		expect(parsedEip1559.maxFeePerGas).toBe(20n)
		expect(parsedEip1559.maxPriorityFeePerGas).toBe(3n)
		expect(parsedEip1559.data).toBe('0x1234')
		expect(parsedEip1559.type).toBe('eip1559')
	})

	test('parses and formats decimal units', () => {
		expect(parseUnits('1.2300', 6)).toBe(1_230_000n)
		expect(parseUnits('1.', 18)).toBe(1_000_000_000_000_000_000n)
		expect(parseUnits('0.', 18)).toBe(0n)
		expect(parseUnits('1.0000000000000000000', 18)).toBe(1_000_000_000_000_000_000n)
		expect(() => parseUnits('.', 18)).toThrow('Invalid decimal value')
		expect(() => parseUnits('1.0000000000000000001', 18)).toThrow('Too many decimal places')
		expect(formatUnits(-1_230_000n, 6)).toBe('-1.23')
		expect(formatEther(123_000_000_000_000_000n)).toBe('0.123')
	})

	test('toHex encodes numbers and bytes and rejects values outside the safe range', () => {
		expect(toHex(0)).toBe('0x0')
		expect(toHex(1)).toBe('0x1')
		expect(toHex(1n, { size: 2 })).toBe('0x0001')
		expect(toHex(new Uint8Array([]))).toBe('0x')
		expect(toHex(new Uint8Array([1]))).toBe('0x01')
		expect(() => toHex(-1)).toThrow('safe integer range')
		expect(() => toHex(-1n)).toThrow('safe integer range')
		expect(() => toHex(Number.MAX_SAFE_INTEGER + 1)).toThrow('safe integer range')
	})

	test('signing rejects unsafe chain IDs and mixed fee fields', async () => {
		const account = privateKeyToAccount(PRIVATE_KEY)
		await expect(
			account.signTransaction?.({
				chainId: Number.MAX_SAFE_INTEGER + 1,
				gas: 21_000n,
				gasPrice: 5n,
				nonce: 7n,
				to: TOKEN_ADDRESS,
				value: 9n,
			}),
		).rejects.toThrow('safe integer range')
		await expect(
			account.signTransaction?.({
				chainId: 1,
				gas: 21_000n,
				gasPrice: 5n,
				maxFeePerGas: 20n,
				nonce: 7n,
				to: TOKEN_ADDRESS,
			}),
		).rejects.toThrow('Transaction fee fields must use either gasPrice or EIP-1559 fee caps, not both.')
		await expect(
			account.signTransaction?.({
				chainId: 1,
				gas: 21_000n,
				gasPrice: 5n,
				maxPriorityFeePerGas: 3n,
				nonce: 7n,
				to: TOKEN_ADDRESS,
			}),
		).rejects.toThrow('Transaction fee fields must use either gasPrice or EIP-1559 fee caps, not both.')
	})

	test('accepts odd-length hex by padding it', () => {
		expect(hexToBytes('0x1')).toEqual(new Uint8Array([1]))
		expect(isHex('0x1')).toBe(true)
		expect(isHex('0x1', { strict: true })).toBe(true)
		expect(isHex('ab')).toBe(false)
		expect(isHex('ab', { strict: true })).toBe(false)
		expect(isHex('abc')).toBe(false)
		expect(isHex('0xg')).toBe(false)
		expect(encodeAbiParameters([{ type: 'bytes' }], ['0x1'])).toBe(`0x${'00'.repeat(31)}20${'00'.repeat(31)}01${'10'}${'00'.repeat(31)}`)
		expect(encodeAbiParameters([{ type: 'bytes1' }], ['0x1'])).toBe(`0x10${'00'.repeat(31)}`)
	})

	test('recognizes addresses and concatenates hex', () => {
		expect(isAddress(OWNER_ADDRESS)).toBe(true)
		expect(isAddress(`0X${OWNER_ADDRESS.slice(2)}`)).toBe(false)
		expect(concatHex(['0x12', '0x34', '0xab'])).toBe('0x1234ab')
	})

	test('derives the same CREATE2 address from bytecode and its hash', () => {
		expect(keccak256('0x1')).toBe(keccak256('0x01'))
		expect(
			getCreate2Address({
				bytecode: '0x60006001',
				from: OWNER_ADDRESS,
				salt: toHex(1, { size: 32 }),
			}),
		).toBe(
			getCreate2Address({
				bytecodeHash: keccak256('0x60006001'),
				from: OWNER_ADDRESS,
				salt: toHex(1, { size: 32 }),
			}),
		)
		expect(
			getCreate2Address({
				bytecode: '0x1',
				from: OWNER_ADDRESS,
				salt: toHex(1, { size: 32 }),
			}),
		).toBe(
			getCreate2Address({
				bytecode: '0x01',
				from: OWNER_ADDRESS,
				salt: toHex(1, { size: 32 }),
			}),
		)
	})

	test.each([-1, 0.5, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('unit helpers reject invalid decimal precision %s', decimals => {
		expect(() => parseUnits('1.2', decimals)).toThrow('Decimals must be a nonnegative safe integer')
		expect(() => formatUnits(12n, decimals)).toThrow('Decimals must be a nonnegative safe integer')
	})

	test('unit helpers support zero precision and signed round trips', () => {
		for (const decimals of [0, 2, 18]) {
			for (const value of [0n, 12n, -12n, 123456n]) expect(parseUnits(formatUnits(value, decimals), decimals)).toBe(value)
		}
	})

	test('address derivation rejects malformed deployers and CREATE2 hashes', () => {
		const salt = toHex(0, { size: 32 })
		for (const bytecodeHash of ['0x', '0x01', `0x${'00'.repeat(33)}`] as const) {
			expect(() => getCreate2Address({ from: OWNER_ADDRESS, salt, bytecodeHash })).toThrow('CREATE2 bytecode hash must be 32 bytes')
		}
		expect(() => getCreate2Address({ from: '0x01', salt, bytecode: '0x' })).toThrow('Deployment address must be 20 bytes')
		expect(() => getCreateAddress({ from: '0x01', nonce: 0n })).toThrow('Deployment address must be 20 bytes')
		const mixedCaseDeployer = '0x7A0D94F55792C434D74A40883c6ED8545e406D12'
		expect(getCreate2Address({ from: mixedCaseDeployer, salt, bytecode: '0x' })).toBe(getCreate2Address({ from: '0x7a0d94f55792c434d74a40883c6ed8545e406d12', salt, bytecode: '0x' }))
		expect(getCreateAddress({ from: mixedCaseDeployer, nonce: 0n })).toBe(getCreateAddress({ from: '0x7a0d94f55792c434d74a40883c6ed8545e406d12', nonce: 0n }))
	})
})
