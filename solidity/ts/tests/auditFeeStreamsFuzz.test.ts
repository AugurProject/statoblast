import { auditFuzzSeeds } from './auditFuzzBudget'
import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, encodeFunctionData, type Address } from '@zoltar/core-shared/evm/ethereum'
import { test_statoblast_CapitalFeeStreamsHarness_CapitalFeeStreamsHarness as streamsHarnessArtifact, statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams as streamsArtifact } from '../types/contractArtifact'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'

// Seeded fuzz of the two vesting schedules on their own harness, against the exact linear amount of every stream.
// Long run: AUDIT_FUZZ_SEEDS=<n> AUDIT_FUZZ_SEED_START=1

const max = (a: bigint, b: bigint) => (a > b ? a : b)

type Random = { next: () => number; int: (bound: number) => number; chance: (probability: number) => boolean; pick: <T>(values: readonly T[]) => T }
const createRandom = (seed: number): Random => {
	let state = (seed * 0x9e3779b1 + 0x7f4a7c15) >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let value = state
		value = Math.imul(value ^ (value >>> 15), value | 1)
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
		return (value ^ (value >>> 14)) >>> 0
	}
	const int = (bound: number) => next() % bound
	return {
		next,
		int,
		chance: probability => next() / 4294967296 < probability,
		pick: values => {
			const value = values[int(values.length)]
			if (value === undefined) throw new Error('Empty random choice')
			return value
		},
	}
}
const stringify = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item))

describe('audit fuzz: fee streams against a naive reference model', () => {
	const node = useIsolatedAnvilNode()
	let admin: WriteClient | undefined
	const streamHarnesses: { address: Address; streams: Address; duration: bigint; deployedAt: bigint }[] = []
	let baseline = ''
	const client = () => {
		if (admin === undefined) throw new Error('Fuzz client missing')
		return admin
	}
	const latest = async () => (await client().getBlock()).timestamp
	const transact = async (call: { from: Address; to: Address; data: `0x${string}` }, next: bigint) => {
		const ethereum = node.getAnvilWindowEthereum()
		await ethereum.request({ method: 'evm_setNextBlockTimestamp', params: [`0x${next.toString(16)}`] })
		const transaction = { from: call.from, to: call.to, data: call.data, value: '0x0', gas: '0x1000000', gasPrice: '0x0' }
		const hash = await ethereum.requestRaw({ method: 'eth_sendTransaction', params: [transaction] })
		for (let attempt = 0; attempt < 20_000; attempt++) {
			const receipt = await ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] })
			if (typeof receipt === 'object' && receipt !== null && 'status' in receipt) {
				if (receipt.status === '0x1') return
				await ethereum.request({ method: 'eth_call', params: [transaction, 'latest'] })
				throw new Error('Transaction reverted without a replayable reason')
			}
			await new Promise(resolve => setTimeout(resolve, 0))
		}
		throw new Error('Transaction receipt missing')
	}
	const deployContract = async (data: `0x${string}`) => {
		const receipt = await client().waitForTransactionReceipt({ hash: await client().sendTransaction({ data }) })
		if (receipt.contractAddress === undefined || receipt.contractAddress === null) throw new Error('Fuzz deployment failed')
		return receipt.contractAddress
	}
	const reset = async () => {
		const ethereum = node.getAnvilWindowEthereum()
		if (baseline !== '') await ethereum.anvilRevert(baseline)
		baseline = await ethereum.anvilSnapshot()
	}

	beforeAll(async () => {
		const ethereum = node.getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		admin = createWriteClient(ethereum, TEST_ADDRESSES[0])
		for (const duration of [1n, 2n, 7n, 100n, 3_600n, 86_400n]) {
			const address = await deployContract(encodeDeployData({ abi: streamsHarnessArtifact.abi, bytecode: `0x${streamsHarnessArtifact.evm.bytecode.object}`, args: [Number(duration), Number(duration)] }))
			streamHarnesses.push({ address, streams: await client().readContract({ abi: streamsHarnessArtifact.abi, address, functionName: 'streams' }), duration, deployedAt: await latest() })
		}
		await node.setBaselineSnapshot()
	})

	test('random funding and release schedules pay each stream exactly its linear amount', async () => {
		baseline = ''
		const from = client().account.address
		const seeds = auditFuzzSeeds([1, 2, 3, 6, 19, 37, 54])
		for (const seed of seeds) {
			await reset()
			const random = createRandom(seed)
			const target = random.pick(streamHarnesses)
			const abi = streamsHarnessArtifact.abi
			const streams: { start: bigint; eth: bigint }[] = []
			const integral = (at: bigint) => {
				let eth = 0n
				for (const stream of streams) {
					if (at >= stream.start + target.duration) {
						eth += stream.eth * target.duration
						continue
					}
					const elapsed = at > stream.start ? at - stream.start : 0n
					eth += stream.eth * elapsed
				}
				return eth / target.duration
			}
			let releasedThrough = target.deployedAt
			const amount = () => (random.chance(0.1) ? 0n : BigInt(1 + random.int(1_000_000)) * 10n ** BigInt(random.int(20)) + BigInt(random.int(100_000)))
			const trace: string[] = []
			for (let step = 0; step < 120; step++) {
				const now = (await latest()) + 1n
				const roll = random.int(100)
				let expected: string | undefined
				let data: `0x${string}`
				if (roll < 25) {
					const jump = random.pick([1n, 2n, target.duration - 1n, target.duration, target.duration + 1n, BigInt(1 + random.int(Number(target.duration) * 3))])
					await node.getAnvilWindowEthereum().setTime(now - 1n + max(1n, jump))
					trace.push(`time +${max(1n, jump)}`)
					continue
				}
				if (roll < 55) {
					const eth = amount()
					if (eth === 0n) expected = 'Empty fee stream'
					else streams.push({ start: now, eth })
					if (expected === undefined) releasedThrough = now
					data = encodeFunctionData({ abi, functionName: 'add', args: [eth] })
					trace.push(`add ${eth} at ${now}`)
				} else if (roll < 70) {
					const values = [amount(), amount()] as const
					if (values[0] === 0n || values[1] === 0n) expected = 'Empty fee stream'
					else {
						streams.push({ start: now, eth: values[0] }, { start: now, eth: values[1] })
						releasedThrough = now
					}
					data = encodeFunctionData({ abi, functionName: 'addTwice', args: [...values] })
					trace.push(`addTwice ${values.join(' ')} at ${now}`)
				} else if (roll < 75) {
					const eth = amount() + 1n
					if (releasedThrough !== now) expected = 'Checkpoint fees before funding'
					else streams.push({ start: now, eth })
					data = encodeFunctionData({ abi, functionName: 'addWithoutCheckpoint', args: [eth] })
					trace.push(`addWithoutCheckpoint ${eth} at ${now}`)
				} else {
					// Split one wall-clock interval at an arbitrary earlier boundary, as the ledger does at a price expiry.
					const until = random.pick([now, now, releasedThrough, releasedThrough + (BigInt(random.next()) * (now - releasedThrough)) / 4294967296n, now + 1n, releasedThrough === 0n ? 0n : releasedThrough - 1n])
					if (until > now) expected = 'Future fee checkpoint'
					else if (until < releasedThrough) expected = 'Fee time moved backwards'
					else releasedThrough = until
					data = encodeFunctionData({ abi, functionName: 'release', args: [Number(until)] })
					trace.push(`release ${until} at ${now}`)
				}
				let actual: string | undefined
				try {
					await transact({ from, to: target.address, data }, now)
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error)
					actual = ['Empty fee stream', 'Checkpoint fees before funding', 'Future fee checkpoint', 'Fee time moved backwards'].find(reason => message.includes(reason)) ?? `UNKNOWN: ${message.slice(0, 160)}`
				}
				const context = `seed ${seed} duration ${target.duration}\n${trace.join('\n')}`
				expect(`${actual}\n${context}`).toBe(`${expected}\n${context}`)
				const releasedRawCollateral = integral(releasedThrough)
				const fundedEth = streams.reduce((sum, stream) => sum + stream.eth, 0n)
				const future = releasedThrough + BigInt(random.int(Number(target.duration) * 2 + 2))
				const futureEth = integral(future)
				const [paidEth, outstandingRawCollateral, through, quote] = await Promise.all([
					client().readContract({ abi, address: target.address, functionName: 'releasedRawCollateral' }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'outstandingRawCollateral', args: [0] }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'releasedThrough' }),
					client().readContract({ abi: streamsArtifact.abi, address: target.streams, functionName: 'preview', args: [Number(future)] }),
				])
				expect(`${stringify({ paidEth, outstandingRawCollateral, through: BigInt(through), quote })}\n${context}`).toBe(`${stringify({ paidEth: releasedRawCollateral, outstandingRawCollateral: fundedEth - releasedRawCollateral, through: releasedThrough, quote: futureEth - releasedRawCollateral })}\n${context}`)
			}
		}
	})
})
