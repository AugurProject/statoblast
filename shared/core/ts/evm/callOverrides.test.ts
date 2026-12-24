import { expect, test } from 'bun:test'
import { createWalletClient, custom } from '@zoltar/core-shared/evm/ethereum'

const TARGET = '0x00000000000000000000000000000000000000DD'

test('a wallet call sends its balance and timestamp overrides in their own parameters', async () => {
	const seen: unknown[] = []
	const transport = custom({
		request: async ({ params }) => {
			seen.push(params)
			return '0x'
		},
	})
	const wallet = createWalletClient({ account: '0x00000000000000000000000000000000000000AA', transport })
	const sender = wallet.account.address
	await wallet.call({ to: TARGET })
	await wallet.call({ to: TARGET, timestampOverride: 100n })
	await wallet.call({ to: TARGET, balanceOverride: 1000n, timestampOverride: 100n })
	expect(seen).toEqual([
		[{ from: sender, to: TARGET }, 'latest'],
		[{ from: sender, to: TARGET }, 'latest', {}, { time: '0x64' }],
		[{ from: sender, to: TARGET }, 'latest', { [sender]: { balance: '0x3e8' } }, { time: '0x64' }],
	])
})
