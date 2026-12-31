import { quoteAtCheckpoint } from '../../testSupport/quoteAtCheckpoint'
import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as artifact } from '../../types/contractArtifact'
import { deployClaimLedger } from '../../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { createCollateralStateWithFees, forkChildFromSeededRoot, largestSingleShareCash, seedRootWithFeeDust } from '../statoblast/claimLedgerFees'

// I-SET-ROUND-TRIP: an actor's own complete-set mints and redemptions on one collateral state never return more raw collateral than
// it deposited. Every sequence below runs only the actor's operations after setup, at one fixed collateral state clock (no fee
// accrues) and with no fork seal. Other holders stay static, so any value the actor ends with can only come from
// its own deposits.
const root = 1n
const child = 2n
const hour = 3_600
const actorQuestion = 2n
const expectedMintReverts = ['Insufficient outcome shares', 'Settlement purchase below unit precision', 'Settlement units too large', 'Settlement cash too large', 'Settlement principal too large', 'Principal above precision bound']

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
	}
}

describe('Statoblast: complete-set round trips never return more than deposited (I-SET-ROUND-TRIP)', () => {
	const node = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	const target = () => ({ abi: artifact.abi, address })
	const tryMint = async (collateralStateId: bigint, question: bigint, cash: bigint, timestamp = hour) => {
		const request = { ...target(), functionName: 'mint' as const, args: [collateralStateId, question, cash, timestamp] as const }
		try {
			const { result } = await client.simulateContract(request)
			await writeContractAndWait(client, () => client.writeContract(request))
			return result
		} catch (error) {
			// Too small to mint an attoshare, or past a precision bound: the actor deposits nothing.
			if (error instanceof Error && expectedMintReverts.some(reason => error.message.includes(reason))) return undefined
			throw error
		}
	}
	const redeem = async (collateralStateId: bigint, question: bigint, shares: bigint) => {
		const request = { ...target(), functionName: 'redeem' as const, args: [collateralStateId, question, shares, hour] as const }
		const { result } = await client.simulateContract(request)
		await writeContractAndWait(client, () => client.writeContract(request))
		return result[0]
	}
	const redemptionValue = async (collateralStateId: bigint, questionId: bigint, shares: bigint) => (shares === 0n ? 0n : (await quoteAtCheckpoint(client, address, collateralStateId, questionId, shares)).rawCash)
	const supply = async (collateralStateId: bigint, questionId: bigint) => (await client.readContract({ ...target(), functionName: 'scaledQuestion', args: [collateralStateId, questionId] }))[0].outcomeSupplyAttoShares
	const seedRoot = async () => await seedRootWithFeeDust(client, address, node.getAnvilWindowEthereum(), root, 1n, 1_000_000_000n)
	const forkChild = async () => await forkChildFromSeededRoot(client, address, node.getAnvilWindowEthereum(), root, 1_000_000_000n)
	// Tiny, moderate and large purchases, and (half the time) the issue's just-under-two purchase.
	const mintCash = async (collateralStateId: bigint, choice: number, random: ReturnType<typeof makeRandom>) => {
		if (choice === 0) return BigInt(1 + random.int(5))
		if (choice === 1) return random.big(10n ** 6n) + 1n
		if (choice === 2) return random.big(10n ** 18n) + 1n
		if ((await supply(collateralStateId, actorQuestion)) === 0n) return random.big(10n ** 9n) + 1n
		return await largestSingleShareCash(client, address, collateralStateId, actorQuestion)
	}
	// Random mints and redemptions by one actor. After every step its cash out plus the redemption value of
	// what it still holds stays at or below its cash in; at the end it redeems everything.
	const roundTrips = async (collateralStateId: bigint, seed: number, steps: number) => {
		const random = makeRandom(seed)
		let deposited = 0n
		let withdrawn = 0n
		let held = 0n
		// Expected reverts skip a step, so count what actually ran: a run that collapses to a mint or two proves nothing.
		let mints = 0
		let redemptions = 0
		let singleShareMints = 0
		for (let step = 0; step < steps; step++) {
			if (held === 0n || random.int(5) < 3) {
				const choice = random.int(6)
				const priced = choice >= 3 && (await supply(collateralStateId, actorQuestion)) !== 0n
				const cash = await mintCash(collateralStateId, choice, random)
				const minted = await tryMint(collateralStateId, actorQuestion, cash)
				if (minted === undefined) continue
				deposited += cash
				held += minted
				mints++
				if (priced && minted === 1n) singleShareMints++
			} else {
				const shares = [1n, random.big(held - 1n) + 1n, held][random.int(3)] ?? held
				withdrawn += await redeem(collateralStateId, actorQuestion, shares)
				held -= shares
				redemptions++
			}
			expect(withdrawn + (await redemptionValue(collateralStateId, actorQuestion, held))).toBeLessThanOrEqual(deposited)
		}
		if (held !== 0n) withdrawn += await redeem(collateralStateId, actorQuestion, held)
		expect(mints).toBeGreaterThanOrEqual(5)
		expect(redemptions).toBeGreaterThanOrEqual(3)
		expect(singleShareMints).toBeGreaterThanOrEqual(1)
		expect(withdrawn).toBeLessThanOrEqual(deposited)
	}

	beforeAll(async () => {
		await setupTestAccounts(node.getAnvilWindowEthereum())
		client = createWriteClient(node.getAnvilWindowEthereum(), TEST_ADDRESSES[0])
		address = await deployClaimLedger(client, client.account.address, 1n, 1)
		await createCollateralStateWithFees(client, address, 0)
		await node.setBaselineSnapshot()
	})

	const scenarios: ReadonlyArray<{ readonly name: string; readonly collateralStateId: bigint; readonly seeds: readonly number[]; readonly setup: () => Promise<void> }> = [
		{
			name: 'alone in an empty collateral state',
			collateralStateId: root,
			seeds: [1, 2, 3],
			setup: async () => {
				await node.getAnvilWindowEthereum().advanceTime(BigInt(hour))
			},
		},
		{ name: 'in a fresh question beside a static holder on the one-to-one root collateral state', collateralStateId: root, seeds: [4, 5, 6], setup: seedRoot },
		{ name: 'in a fresh question of a fork child whose cash per unit is off one', collateralStateId: child, seeds: [7, 8, 9], setup: forkChild },
		{
			name: 'beside a static holder of the same question on a fork child',
			collateralStateId: child,
			seeds: [10, 11, 12],
			setup: async () => {
				await forkChild()
				if ((await tryMint(child, actorQuestion, 1_000_000_007n)) === undefined) throw new Error('Static holder mint failed')
			},
		},
	]
	for (const scenario of scenarios) {
		for (const seed of scenario.seeds) {
			test(`${scenario.name} (seed ${seed.toString()})`, async () => {
				await scenario.setup()
				await roundTrips(scenario.collateralStateId, seed, 30)
			})
		}
	}
})
