import { describe, expect, test } from 'bun:test'
import { RpcError, type Address } from '@zoltar/core-shared/evm/ethereum'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { sizeInheritedClaimBatch } from '@zoltar/ui-statoblast-shared/protocol/inheritedClaimBatch.js'
import { escalationDepositId } from '@zoltar/ui-statoblast-shared/protocol/reportingDepositSearch.js'

const account = '0x00000000000000000000000000000000000000c1' satisfies Address
const game = '0x00000000000000000000000000000000000000b1' satisfies Address
const originGame: Address = '0x00000000000000000000000000000000000000f1'
const cap = 16_777_216n
const claims = Array.from({ length: 54 }, (_, index) => escalationDepositId(originGame, 'yes', BigInt(index)))

async function size(estimate: (count: number) => bigint, items = claims) {
	const requested: number[] = []
	const client = testDouble<Pick<ReadClient, 'estimateContractGas'>>({
		estimateContractGas: async (request: { account: Address; address: Address; args: readonly [readonly bigint[]] }) => {
			expect(request).toMatchObject({ account, address: game, args: [items.slice(0, request.args[0].length)] })
			requested.push(request.args[0].length)
			return estimate(request.args[0].length)
		},
	})
	const result = await sizeInheritedClaimBatch(client, game, account, items).then(
		batch => ({ batch, error: undefined }),
		(error: unknown) => ({ batch: undefined, error }),
	)
	return { ...result, requested }
}

function refuse(message: string, code = -32_000): never {
	throw new RpcError(message, { code })
}

describe('inherited claim batch size', () => {
	test('uses one estimate when the largest allowed batch fits', async () => {
		const { batch, requested } = await size(count => BigInt(count) * 350_000n)
		expect(batch).toEqual({ count: 40, gas: 16_000_000n })
		expect(requested).toEqual([40])
		expect((await size(count => BigInt(count) * 350_000n, claims.slice(0, 3))).batch?.count).toBe(3)
	})

	// Per-claim gas from the batches measured in #2032.
	test.each([
		['3 questions, depth 10', 35n],
		['62 questions, depth 2', 19n],
		['62 questions, depth 10', 18n],
		['252 questions, depth 2', 15n],
	])('keeps headroom under the transaction cap with %s', async (_name, measuredMaximum) => {
		const perClaim = cap / measuredMaximum
		const { batch, requested } = await size(count => BigInt(count) * perClaim)
		if (batch?.gas === undefined) throw new Error('Expected an estimated batch')
		expect(BigInt(batch.count)).toBeLessThan(measuredMaximum)
		expect(batch.count).toBeGreaterThanOrEqual(13)
		expect(batch.gas).toBeGreaterThan(BigInt(batch.count) * perClaim)
		expect(batch.gas).toBeLessThanOrEqual(cap)
		expect(BigInt(batch.count + 1) * perClaim).toBeGreaterThan((cap * 7n) / 8n)
		expect(requested.length).toBeLessThanOrEqual(7)
	})

	test.each(['gas required exceeds allowance (16777216)', 'out of gas', 'execution reverted'])('shrinks the batch when the node answers "%s"', async message => {
		const { batch, requested } = await size(count => (count > 17 ? refuse(message) : 800_000n * BigInt(count)))
		expect(batch?.count).toBe(17)
		expect(requested.length).toBeLessThanOrEqual(7)
	})

	test('reports the contract error when a single claim cannot run', async () => {
		const { error, requested } = await size(() => refuse('execution reverted: Deposit settled', 3))
		expect(error).toMatchObject({ message: 'execution reverted: Deposit settled' })
		expect(requested).toEqual([40, 20, 10, 5, 2, 1])
	})

	test('falls back to a small batch without a gas limit when the RPC cannot estimate', async () => {
		const unavailable = await size(() => refuse('Service unavailable'))
		expect(unavailable.batch).toEqual({ count: 8 })
		expect(unavailable.requested).toEqual([40])
		expect((await size(() => refuse('Service unavailable'), claims.slice(0, 5))).batch).toEqual({ count: 5 })
	})

	test('keeps what it has learned when the RPC stops answering', async () => {
		const known = await size(count => {
			if (count === 40) return cap
			return count === 20 ? 10_000_000n : refuse('Service unavailable')
		})
		expect(known.batch?.count).toBe(20)
		const onlyFailures = await size(count => (count > 2 ? cap : refuse('Service unavailable')))
		expect(onlyFailures.batch).toEqual({ count: 4 })
	})
})
