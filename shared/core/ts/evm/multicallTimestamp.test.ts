import { expect, test } from 'bun:test'
import { createPublicClient, custom, encodeAbiParameters } from '@zoltar/core-shared/evm/ethereum'
import { createProvider } from '../../tests/ethereumFixtures'

test('multicall sends an optional timestamp override without replacing the snapshot block', async () => {
	const seen: unknown[] = []
	const client = createPublicClient({
		transport: custom(
			createProvider(({ params }) => {
				seen.push(params)
				return encodeAbiParameters([{ type: 'bytes[]' }], [[]])
			}, []),
		),
	})
	const call = { allowFailure: false, blockNumber: 42n, contracts: [], multicallAddress: '0x00000000000000000000000000000000000000DD' } as const
	await client.multicall(call)
	await client.multicall({ ...call, timestampOverride: 100n })
	expect(seen).toEqual([
		[expect.anything(), '0x2a'],
		[expect.anything(), '0x2a', {}, { time: '0x64' }],
	])
})
