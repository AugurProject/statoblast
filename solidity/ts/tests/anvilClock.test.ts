import { describe, expect, test } from 'bun:test'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'

// Anvil adds the host time that passed since the last block to `evm_increaseTime`, which made exact-second tests depend on machine speed.
describe('Anvil test clock', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	const latestTimestamp = async () => {
		const block = await getAnvilWindowEthereum().request({ method: 'eth_getBlockByNumber', params: ['latest', false] })
		if (typeof block !== 'object' || block === null || !('timestamp' in block) || typeof block.timestamp !== 'string') throw new Error('Latest block has no timestamp')
		return BigInt(block.timestamp)
	}

	test('advanceTime moves the chain by exactly the requested seconds however long the host paused', async () => {
		const ethereum = getAnvilWindowEthereum()
		await ethereum.setTime(1_000_000n)
		await Bun.sleep(1_100)
		await ethereum.advanceTime(3_599n)
		expect(await latestTimestamp()).toBe(1_003_599n)
		expect(await ethereum.getTime()).toBe(1_003_599n)
	})
})
