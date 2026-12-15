import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address, Hex } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolCollateralLedger_SecurityPoolCollateralLedger as artifact } from '../types/contractArtifact'
import { deployCollateralLedger } from '../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { createBookWithFees, createChildBookWithSourceFees } from './statoblast/collateralLedgerFees'

// Property test: SecurityPoolCollateralLedger lifecycles over mint/fee/finality/freeze/redeem and two
// fork levels. Every valid redemption succeeds, and draining leaves no live or frozen cash or units.
// The default run is short. To cover more seeds, for example:
//   RECOVERY_FUZZ_FIRST_SEED=1 RECOVERY_FUZZ_SEEDS=24 bun ./tooling/testing/bun-test.mts --timeout 3000000 solidity/ts/tests/auditSettlementRecoveryFuzz.test.ts

const makeRandom = (seed: number) => {
	let state = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n
	const next = () => {
		state ^= (state << 13n) & 0xffffffffffffffffn
		state ^= state >> 7n
		state ^= (state << 17n) & 0xffffffffffffffffn
		return state & 0xffffffffffffffffn
	}
	return {
		int: (maxExclusive: number) => Number(next() % BigInt(maxExclusive)),
		big: (maxInclusive: bigint) => (maxInclusive <= 0n ? 0n : ((next() << 64n) | next()) % (maxInclusive + 1n)),
		pick: <T>(items: readonly T[]): T => {
			const item = items[Number(next() % BigInt(items.length))]
			if (item === undefined) throw new Error('empty pick')
			return item
		},
	}
}

const QUESTIONS = [1n, 2n, 3n, 4n] as const
const SEEDS = Number(process.env['RECOVERY_FUZZ_SEEDS'] ?? '3')
const FIRST_SEED = Number(process.env['RECOVERY_FUZZ_FIRST_SEED'] ?? '1')

describe('audit: settlement book fork lifecycle property test', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const target = () => ({ abi: artifact.abi, address })
	const send = (request: () => Promise<Hex>) => writeContractAndWait(client, request)

	const deployBook = async () => {
		address = await deployCollateralLedger(client, client.account.address, 1n, 1)
		await createBookWithFees(client, address, 0)
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
	})

	const runSeed = async (seed: number) => {
		const random = makeRandom(seed)
		await deployBook()
		const log: string[] = []
		const note = (text: string) => log.push(text)
		const fail = (text: string): never => {
			throw new Error(`seed ${seed}: ${text}\n${log.slice(-60).join('\n')}`)
		}
		const sealedBooks = new Set<bigint>()

		const now = async (collateralLedgerId: bigint) => Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralLedgerId] }))[3])
		const bookState = async (collateralLedgerId: bigint) => {
			const value = await client.readContract({ ...target(), functionName: 'books', args: [collateralLedgerId] })
			return { cash: value[0], units: value[1] }
		}
		const questionState = async (collateralLedgerId: bigint, questionId: bigint) => {
			const [state, frozenBookId] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [collateralLedgerId, questionId] })
			return { units: state.units, supply: state.outcomeSupplyAttoShares, finalAfter: Number(state.finalAfter), frozenBookId }
		}
		const frozenSource = async (frozenBookId: bigint) => (await client.readContract({ ...target(), functionName: 'frozenBooks', args: [frozenBookId] }))[2]

		const mintAt = (collateralLedgerId: bigint, questionId: bigint, cash: bigint, timestamp: number) => send(() => client.writeContract({ ...target(), functionName: 'mint', args: [collateralLedgerId, questionId, cash, timestamp] }))
		const replaceFeeStream = (collateralLedgerId: bigint, questionId: bigint, rate: bigint, endsAt: number, timestamp: number) => send(() => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [collateralLedgerId, questionId, rate, endsAt, timestamp] }))
		const tryMint = async (collateralLedgerId: bigint) => {
			if (!(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [collateralLedgerId] }))) return
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralLedgerId, questionId)
			if (state.finalAfter !== 0 || state.frozenBookId !== 0n) return
			const cash = random.pick([1n, 7n, 1000n, 10n ** 9n, 10n ** 18n, 3n * 10n ** 20n]) + random.big(1000n)
			note(`mint b${collateralLedgerId} q${questionId} ${cash}`)
			await mintAt(collateralLedgerId, questionId, cash, await now(collateralLedgerId)).catch(error => note(`  mint rejected: ${String(error).slice(0, 120)}`))
		}
		const tryFee = async (collateralLedgerId: bigint) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralLedgerId, questionId)
			if (state.finalAfter !== 0 || state.frozenBookId !== 0n || state.units === 0n) return
			const timestamp = await now(collateralLedgerId)
			const nativeTime = Number(await client.readContract({ ...target(), functionName: 'feeTimestamp', args: [collateralLedgerId] }))
			const seconds = 1 + random.int(5)
			const rate = random.big(state.units / BigInt(seconds)) + 1n
			if (rate >= 1n << 96n) return
			note(`fee b${collateralLedgerId} q${questionId} rate ${rate} for ${seconds}s`)
			await replaceFeeStream(collateralLedgerId, questionId, rate, nativeTime + seconds, timestamp).catch(error => note(`  fee rejected: ${String(error).slice(0, 120)}`))
		}
		const advance = async (collateralLedgerId: bigint, seconds: number) => {
			const timestamp = (await now(collateralLedgerId)) + seconds
			note(`advance b${collateralLedgerId} +${seconds} -> ${timestamp}`)
			await send(() => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [collateralLedgerId, timestamp] })).catch(error => fail(`freezeMatured reverted: ${String(error)}`))
		}
		const trySchedule = async (collateralLedgerId: bigint) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralLedgerId, questionId)
			if (state.frozenBookId !== 0n || state.supply === 0n) return
			const timestamp = await now(collateralLedgerId)
			const finalAfter = random.int(6) === 0 ? 0 : timestamp + random.int(8)
			note(`schedule b${collateralLedgerId} q${questionId} finalAfter ${finalAfter}`)
			await send(() => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [collateralLedgerId, questionId, finalAfter, timestamp, 0n] })).catch(error => fail(`scheduleFinality reverted: ${String(error)}`))
		}
		const redeem = async (collateralLedgerId: bigint, questionId: bigint, shares: bigint) => {
			const before = await questionState(collateralLedgerId, questionId)
			const timestamp = await now(collateralLedgerId)
			note(`redeem b${collateralLedgerId} q${questionId} ${shares}/${before.supply} units ${before.units} frozen ${before.frozenBookId}`)
			await send(() => client.writeContract({ ...target(), functionName: 'redeem', args: [collateralLedgerId, questionId, shares, timestamp] })).catch(error => fail(`REDEEM REVERTED b${collateralLedgerId} q${questionId} ${shares}/${before.supply}: ${String(error)}`))
		}
		const tryRedeem = async (collateralLedgerId: bigint, everything = false) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralLedgerId, questionId)
			if (state.supply === 0n) return
			if (state.frozenBookId === 0n && sealedBooks.has(collateralLedgerId)) return
			if (state.frozenBookId !== 0n && (await frozenSource(state.frozenBookId)) !== collateralLedgerId) return
			const shares = everything || random.int(4) === 0 ? state.supply : random.big(state.supply - 1n) + 1n
			await redeem(collateralLedgerId, questionId, shares)
		}
		const fork = async (sourceBookId: bigint, children: number) => {
			const timestamp = (await now(sourceBookId)) + random.int(3)
			note(`seal b${sourceBookId} at ${timestamp}`)
			await send(() => client.writeContract({ ...target(), functionName: 'sealForFork', args: [sourceBookId, timestamp] })).catch(error => fail(`sealForFork reverted: ${String(error)}`))
			sealedBooks.add(sourceBookId)
			const source = await bookState(sourceBookId)
			const capacity = await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [sourceBookId] })
			const created: bigint[] = []
			for (let index = 0; index < children; index++) {
				const cash = random.pick([0n, capacity, random.big(capacity), capacity / 2n])
				// Former recovery REP draws, still consumed so each seed keeps its operation stream.
				if (source.units !== 0n) random.pick([0n, 0n, 1n, 3n, 10n ** 6n, random.big(10n ** 18n), random.big(10n ** 20n), 0n])
				note(`child of b${sourceBookId}: cash ${cash}/${source.units}`)
				await createChildBookWithSourceFees(client, address, sourceBookId, cash).catch(error => fail(`createChildBook reverted: ${String(error)}`))
				created.push(await client.readContract({ ...target(), functionName: 'lastBookId' }))
			}
			return created
		}
		const operate = async (collateralLedgerId: bigint, steps: number) => {
			for (let step = 0; step < steps; step++) {
				const choice = random.int(10)
				if (choice < 2) await tryMint(collateralLedgerId)
				else if (choice < 4) await tryFee(collateralLedgerId)
				else if (choice < 6) await trySchedule(collateralLedgerId)
				else if (choice < 8) await advance(collateralLedgerId, random.pick([1, 1, 2, 5, 9]))
				else await tryRedeem(collateralLedgerId)
			}
		}
		const drain = async (collateralLedgerId: bigint) => {
			if (!sealedBooks.has(collateralLedgerId)) await advance(collateralLedgerId, 300_000)
			for (const questionId of QUESTIONS) {
				const state = await questionState(collateralLedgerId, questionId)
				if (state.supply === 0n) continue
				if (state.frozenBookId === 0n && sealedBooks.has(collateralLedgerId)) continue
				if (state.frozenBookId !== 0n && (await frozenSource(state.frozenBookId)) !== collateralLedgerId) continue
				if (random.int(2) === 0 && state.supply > 1n) await redeem(collateralLedgerId, questionId, random.big(state.supply - 2n) + 1n)
				const rest = await questionState(collateralLedgerId, questionId)
				await redeem(collateralLedgerId, questionId, rest.supply)
			}
			if (sealedBooks.has(collateralLedgerId)) return
			const end = await bookState(collateralLedgerId)
			if (end.units !== 0n || end.cash !== 0n) fail(`b${collateralLedgerId} not drained: cash ${end.cash} units ${end.units}`)
		}

		for (let index = 0; index < 6; index++) await tryMint(1n)
		await operate(1n, 14)
		const children = await fork(1n, 2)
		const grandchildren: bigint[] = []
		for (const childId of children) {
			await operate(childId, 6)
			if (random.int(2) === 0) await advance(childId, 259_200 + random.int(10))
			await operate(childId, 10)
			if (childId === children[0]) grandchildren.push(...(await fork(childId, 2)))
		}
		for (const collateralLedgerId of grandchildren) {
			await operate(collateralLedgerId, 6)
			if (random.int(2) === 0) await advance(collateralLedgerId, 259_200 + random.int(10))
			await operate(collateralLedgerId, 8)
		}
		for (const collateralLedgerId of [1n, ...children, ...grandchildren]) await drain(collateralLedgerId)
		// Frozen claims: every frozen book is fully paid out.
		const frozenCount = await client.readContract({ ...target(), functionName: 'lastFrozenBookId' })
		for (let id = 1n; id <= frozenCount; id++) {
			const frozen = await client.readContract({ ...target(), functionName: 'frozenBooks', args: [id] })
			if (frozen[1] !== 0n) fail(`frozen book ${id} retains units ${frozen[1]}`)
			if (frozen[0] !== 0n) fail(`frozen book ${id} strands cash ${frozen[0]}`)
		}
	}

	test('random lifecycles never revert a valid redemption or strand frozen cash', async () => {
		await getAnvilWindowEthereum().advanceTime(5_000_000n)
		const independentSeedBlock = await client.getBlockNumber()
		let baseline = await getAnvilWindowEthereum().anvilSnapshot()
		const failures: string[] = []
		for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
			try {
				await getAnvilWindowEthereum().anvilRevert(baseline)
				baseline = await getAnvilWindowEthereum().anvilSnapshot()
				expect(await client.getBlockNumber()).toBe(independentSeedBlock)
				await runSeed(seed)
			} catch (error) {
				failures.push(String(error instanceof Error ? error.message : error))
				if (failures.length >= 3) break
			}
		}
		// Each entry carries the seed and the last operations of its failing lifecycle.
		expect(failures).toEqual([])
	})
})
