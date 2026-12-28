import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address, Hex } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../types/contractArtifact'
import { deployClaimLedger } from '../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../testSupport/simulator/utils/utilities'
import { createCollateralStateWithFees, createChildCollateralStateWithSourceFees } from './statoblast/claimLedgerFees'

// Property test: SecurityPoolClaimLedger lifecycles over mint/fee/finality/freeze/redeem/top-up and three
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

describe('audit: claim ledger fork lifecycle property test', () => {
	const { getAnvilWindowEthereum } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const target = () => ({ abi: artifact.abi, address })
	const send = (request: () => Promise<Hex>) => writeContractAndWait(client, request)

	const deployLedgerWithFees = async () => {
		address = await deployClaimLedger(client, client.account.address, 1n, 1)
		await createCollateralStateWithFees(client, address, 0)
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
	})

	const runSeed = async (seed: number) => {
		const random = makeRandom(seed)
		// Top-ups draw from their own stream, so each seed keeps its other operations.
		const donations = makeRandom(seed ^ 0x2108)
		await deployLedgerWithFees()
		const log: string[] = []
		const note = (text: string) => log.push(text)
		const fail = (text: string): never => {
			throw new Error(`seed ${seed}: ${text}\n${log.slice(-60).join('\n')}`)
		}
		const sealedCollateralStates = new Set<bigint>()
		const expectedCash = new Map<bigint, bigint>([[1n, 0n]])
		const accountFor = (id: bigint, delta: bigint) => expectedCash.set(id, (expectedCash.get(id) ?? 0n) + delta)
		const checkCash = async (id: bigint) => {
			const [cash, , fees] = await client.readContract({ ...target(), functionName: 'totals', args: [id] })
			let accounted = cash + fees
			const count = await client.readContract({ ...target(), functionName: 'lastFrozenStateId' })
			for (let frozen = 1n; frozen <= count; frozen++) {
				const [reserve, , source] = await client.readContract({ ...target(), functionName: 'frozenStates', args: [frozen] })
				if (source === id) accounted += reserve
			}
			if (accounted !== expectedCash.get(id)) fail(`branch ${id}: active, fees and reserves total ${accounted}, expected ${expectedCash.get(id)}`)
		}

		const now = async (collateralStateId: bigint) => Number((await client.readContract({ ...target(), functionName: 'totals', args: [collateralStateId] }))[3])
		const collateralState = async (collateralStateId: bigint) => {
			const value = await client.readContract({ ...target(), functionName: 'collateralStates', args: [collateralStateId] })
			return { cash: value[0], units: value[1] }
		}
		const questionState = async (collateralStateId: bigint, questionId: bigint) => {
			const [state, frozenStateId] = await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [collateralStateId, questionId] })
			return { units: state.units, supply: state.outcomeSupplyAttoShares, finalAfter: Number(state.finalAfter), frozenStateId }
		}
		const frozenSource = async (frozenStateId: bigint) => (await client.readContract({ ...target(), functionName: 'frozenStates', args: [frozenStateId] }))[2]

		const mintAt = (collateralStateId: bigint, questionId: bigint, cash: bigint, timestamp: number) => send(() => client.writeContract({ ...target(), functionName: 'mint', args: [collateralStateId, questionId, cash, timestamp] }))
		const replaceFeeStream = (collateralStateId: bigint, questionId: bigint, rate: bigint, endsAt: number, timestamp: number) => send(() => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [collateralStateId, questionId, rate, endsAt, timestamp] }))
		const tryMint = async (collateralStateId: bigint) => {
			if (!(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [collateralStateId] }))) return
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralStateId, questionId)
			if (state.finalAfter !== 0 || state.frozenStateId !== 0n) return
			const cash = random.pick([1n, 7n, 1000n, 10n ** 9n, 10n ** 18n, 3n * 10n ** 20n]) + random.big(1000n)
			note(`mint b${collateralStateId} q${questionId} ${cash}`)
			await mintAt(collateralStateId, questionId, cash, await now(collateralStateId))
				.then(() => accountFor(collateralStateId, cash))
				.catch(error => note(`  mint rejected: ${String(error).slice(0, 120)}`))
		}
		const tryFee = async (collateralStateId: bigint) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralStateId, questionId)
			if (state.finalAfter !== 0 || state.frozenStateId !== 0n || state.units === 0n) return
			const timestamp = await now(collateralStateId)
			const nativeTime = Number(await client.readContract({ ...target(), functionName: 'feeTimestamp', args: [collateralStateId] }))
			const seconds = 1 + random.int(5)
			const rate = random.big(state.units / BigInt(seconds)) + 1n
			if (rate >= 1n << 96n) return
			note(`fee b${collateralStateId} q${questionId} rate ${rate} for ${seconds}s`)
			await replaceFeeStream(collateralStateId, questionId, rate, nativeTime + seconds, timestamp).catch(error => note(`  fee rejected: ${String(error).slice(0, 120)}`))
		}
		const advance = async (collateralStateId: bigint, seconds: number) => {
			const timestamp = (await now(collateralStateId)) + seconds
			note(`advance b${collateralStateId} +${seconds} -> ${timestamp}`)
			await send(() => client.writeContract({ ...target(), functionName: 'freezeMatured', args: [collateralStateId, timestamp] })).catch(error => fail(`freezeMatured reverted: ${String(error)}`))
		}
		const trySchedule = async (collateralStateId: bigint) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralStateId, questionId)
			if (state.frozenStateId !== 0n || state.supply === 0n) return
			const timestamp = await now(collateralStateId)
			const finalAfter = random.int(6) === 0 ? 0 : timestamp + random.int(8)
			note(`schedule b${collateralStateId} q${questionId} finalAfter ${finalAfter}`)
			await send(() => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [collateralStateId, questionId, finalAfter, timestamp, 0n] })).catch(error => fail(`scheduleFinality reverted: ${String(error)}`))
		}
		const tryTopUp = async (collateralStateId: bigint) => {
			if (donations.int(4) !== 0) return
			const required = await client.readContract({ ...target(), functionName: 'requiredCash', args: [collateralStateId] })
			const before = await collateralState(collateralStateId)
			const request = { ...target(), functionName: 'topUp', args: [collateralStateId] } as const
			if (before.cash >= required) {
				await expect(client.simulateContract(request)).rejects.toThrow('No settlement deficit')
				return
			}
			note(`topUp b${collateralStateId} ${required - before.cash}`)
			await send(() => client.writeContract(request)).catch(error => fail(`topUp reverted: ${String(error)}`))
			accountFor(collateralStateId, required - before.cash)
			const after = await collateralState(collateralStateId)
			if (after.cash !== required || after.units !== before.units) fail(`topUp left cash ${after.cash} of ${required} and units ${after.units} of ${before.units}`)
			if (!(await client.readContract({ ...target(), functionName: 'isCashFunded', args: [collateralStateId] }))) fail('topUp left a deficit')
		}
		const redeem = async (collateralStateId: bigint, questionId: bigint, shares: bigint) => {
			const before = await questionState(collateralStateId, questionId)
			const timestamp = await now(collateralStateId)
			note(`redeem b${collateralStateId} q${questionId} ${shares}/${before.supply} units ${before.units} frozen ${before.frozenStateId}`)
			const request = { ...target(), functionName: 'redeem', args: [collateralStateId, questionId, shares, timestamp] } as const
			const { result } = await client.simulateContract(request)
			accountFor(collateralStateId, -result[0])
			await send(() => client.writeContract(request)).catch(error => fail(`REDEEM REVERTED b${collateralStateId} q${questionId} ${shares}/${before.supply}: ${String(error)}`))
		}
		const tryRedeem = async (collateralStateId: bigint, everything = false) => {
			const questionId = random.pick(QUESTIONS)
			const state = await questionState(collateralStateId, questionId)
			if (state.supply === 0n) return
			if (state.frozenStateId === 0n && sealedCollateralStates.has(collateralStateId)) return
			if (state.frozenStateId !== 0n && (await frozenSource(state.frozenStateId)) !== collateralStateId) return
			const shares = everything || random.int(4) === 0 ? state.supply : random.big(state.supply - 1n) + 1n
			await redeem(collateralStateId, questionId, shares)
		}
		const fork = async (sourceStateId: bigint, children: number) => {
			const timestamp = (await now(sourceStateId)) + random.int(3)
			note(`seal b${sourceStateId} at ${timestamp}`)
			await send(() => client.writeContract({ ...target(), functionName: 'sealForFork', args: [sourceStateId, timestamp] })).catch(error => fail(`sealForFork reverted: ${String(error)}`))
			sealedCollateralStates.add(sourceStateId)
			await checkCash(sourceStateId)
			const source = await collateralState(sourceStateId)
			const capacity = await client.readContract({ ...target(), functionName: 'requiredForkCash', args: [sourceStateId] })
			const created: bigint[] = []
			for (let index = 0; index < children; index++) {
				const cash = random.pick([0n, capacity, capacity, capacity, capacity, random.big(capacity)])
				// Former recovery REP draws, still consumed so each seed keeps its operation stream.
				if (source.units !== 0n) random.pick([0n, 0n, 1n, 3n, 10n ** 6n, random.big(10n ** 18n), random.big(10n ** 20n), 0n])
				note(`child of b${sourceStateId}: cash ${cash}/${source.units}`)
				await createChildCollateralStateWithSourceFees(client, address, sourceStateId, cash).catch(error => fail(`createChildCollateralState reverted: ${String(error)}`))
				const child = await client.readContract({ ...target(), functionName: 'lastCollateralStateId' })
				created.push(child)
				accountFor(child, cash)
				await checkCash(child)
			}
			return created
		}
		const operate = async (collateralStateId: bigint, steps: number) => {
			for (let step = 0; step < steps; step++) {
				const choice = random.int(10)
				if (choice < 2) await tryMint(collateralStateId)
				else if (choice < 4) await tryFee(collateralStateId)
				else if (choice < 6) await trySchedule(collateralStateId)
				else if (choice < 8) await advance(collateralStateId, random.pick([1, 1, 2, 5, 9]))
				else await tryRedeem(collateralStateId)
				await tryTopUp(collateralStateId)
				await checkCash(collateralStateId)
			}
		}
		const drain = async (collateralStateId: bigint) => {
			if (!sealedCollateralStates.has(collateralStateId)) await advance(collateralStateId, 300_000)
			for (const questionId of QUESTIONS) {
				const state = await questionState(collateralStateId, questionId)
				if (state.supply === 0n) continue
				if (state.frozenStateId === 0n && sealedCollateralStates.has(collateralStateId)) continue
				if (state.frozenStateId !== 0n && (await frozenSource(state.frozenStateId)) !== collateralStateId) continue
				if (random.int(2) === 0 && state.supply > 1n) await redeem(collateralStateId, questionId, random.big(state.supply - 2n) + 1n)
				const rest = await questionState(collateralStateId, questionId)
				await redeem(collateralStateId, questionId, rest.supply)
			}
			if (sealedCollateralStates.has(collateralStateId)) return
			const end = await collateralState(collateralStateId)
			if (end.units !== 0n || end.cash !== 0n) fail(`b${collateralStateId} not drained: cash ${end.cash} units ${end.units}`)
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
		for (const collateralStateId of grandchildren) {
			await operate(collateralStateId, 6)
			if (random.int(2) === 0) await advance(collateralStateId, 259_200 + random.int(10))
			await operate(collateralStateId, 8)
		}
		const greatGrandchildren: bigint[] = []
		const first = grandchildren[0]
		if (first !== undefined) {
			greatGrandchildren.push(...(await fork(first, 2)))
			for (const id of greatGrandchildren) await operate(id, 12)
		}
		for (const collateralStateId of [1n, ...children, ...grandchildren, ...greatGrandchildren]) {
			await drain(collateralStateId)
			await checkCash(collateralStateId)
		}
		// Frozen claims: every frozen collateral state is fully paid out.
		const frozenCount = await client.readContract({ ...target(), functionName: 'lastFrozenStateId' })
		for (let id = 1n; id <= frozenCount; id++) {
			const frozen = await client.readContract({ ...target(), functionName: 'frozenStates', args: [id] })
			if (frozen[1] !== 0n) fail(`frozen collateral state ${id} retains units ${frozen[1]}`)
			if (frozen[0] !== 0n) fail(`frozen collateral state ${id} strands cash ${frozen[0]}`)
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
