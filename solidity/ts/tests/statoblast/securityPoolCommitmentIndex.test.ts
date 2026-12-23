import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as artifact,
	test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact,
	test_statoblast_CommitmentIndexHarness_InspectableCommitmentIndex as inspectableArtifact,
} from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { seededBelow } from '../auditFuzzBudget'
import { deployCommitmentIndexHarness } from './securityPoolCommitmentIndexHarness'

const WAD = 10n ** 18n
// The harness binds this multiplier.
const MULTIPLIER = 10_500n
const owner = (id: number) => addressString(BigInt(id) + 0x1000n)

describe('Statoblast: exact shared commitment and reduction index', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	let harness: Address
	const account = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'accountOf', args: [id] })
	const covered = (price: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'coveredCommitment', args: [price] })
	const totals = async () => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'totals' }))]
	const validate = () => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'validateAll' })
	const create = async (rep: bigint, commitment: bigint, price: bigint, holder = owner(1)) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'create', args: [holder, rep, commitment, price] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const replace = (id: bigint, rep: bigint, commitment: bigint, price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'updatePosition', args: [id, rep, commitment, price] }))
	const request = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'request', args: [id] }))
	const requestPartial = (id: bigint, targetCommitment: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestPartial', args: [id, targetCommitment] }))
	const credit = (eth: bigint, demand = 0n, price = 0n) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'credit', args: [eth, demand, price] }))
	// Simulate each owner's independent claim in this accounting-only harness.
	// The custody-ledger tests separately enforce real owner authorization.
	const tryExecuteReduction = async (price: bigint, demand: bigint) => {
		const count = await client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
		const pending = []
		for (let id = 1n; id <= count; id++) {
			const position = await account(id)
			if (position.batch !== 0n && position.commitment !== 0n) pending.push({ id, order: await client.readContract({ abi: artifact.abi, address, functionName: 'reductionOrder', args: [id] }) })
		}
		pending.sort((a, b) => {
			if (a.order < b.order) return -1
			return a.order > b.order ? 1 : 0
		})
		let hash
		for (const entry of pending) {
			const preview = await client.readContract({ abi: artifact.abi, address, functionName: 'previewReduction', args: [entry.id, price, demand] })
			if (preview.status === 5n) hash = await tryExecutePositionReduction(entry.id, price, demand)
		}
		if (hash !== undefined) return hash
		const first = pending[0]
		return first === undefined ? writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecuteReduction', args: [price, demand] })) : tryExecutePositionReduction(first.id, price, demand)
	}
	const tryExecutePositionReduction = (id: bigint, price: bigint, demand: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecutePositionReduction', args: [id, price, demand] }))
	const claim = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'claim', args: [id] }))
	const saleCoverage = (price: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'coveredCommitmentForNewDemand', args: [price] })
	/** The key the ledger gives a position: the highest price at which its REP backs its whole commitment. */
	const keyOf = (rep: bigint, commitment: bigint) => (((rep * 10_000n) / MULTIPLIER) * WAD) / commitment
	const createBacked = (rep: bigint, commitment: bigint) => create(rep, commitment, keyOf(rep, commitment))
	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const deployment = await deployCommitmentIndexHarness(client)
		harness = deployment.harness
		address = deployment.index
		await setBaselineSnapshot()
	})

	test('a position is covered in full up to its boundary price and in proportion to its REP above it', async () => {
		const maximum = 2n ** 256n - 1n
		await createBacked(105n * WAD, 100n * WAD)
		await createBacked(210n * WAD, 100n * WAD)
		await createBacked(210n * WAD, 100n * WAD)
		// REP without a finite boundary and commitment without REP.
		await create(23n * WAD, 23n * WAD, maximum)
		await create(0n, 7n * WAD, 0n)
		expect(await totals()).toEqual([548n * WAD, 330n * WAD])
		expect(await covered(0n)).toBe(330n * WAD)
		expect(await covered(1n)).toBe(323n * WAD)
		expect(await covered(WAD)).toBe(323n * WAD)
		// Two REP per unit back half of the first position.
		expect(await covered(2n * WAD)).toBe(273n * WAD)
		expect(await covered(4n * WAD)).toBe((25n + 50n + 50n + 23n) * WAD)
		// One unit above a boundary loses at most a rounding unit.
		expect(await covered(WAD + 1n)).toBe(323n * WAD - 100n)
		await replace(2n, 0n, 0n, 0n)
		expect(await covered(4n * WAD)).toBe((25n + 50n + 23n) * WAD)
		expect(await totals()).toEqual([338n * WAD, 230n * WAD])
	})

	test('non-dividing fees round down on the left both before and after the tree is touched', async () => {
		const left = await create(10n, 1n, 10n)
		const right = await create(20n, 2n, 20n)
		await credit(5n)
		const fees = async () => [(await account(left)).feesRawCollateral, (await account(right)).feesRawCollateral]
		expect(await fees()).toEqual([1n, 4n])
		await replace(left, 10n, 1n, 10n)
		expect(await fees()).toEqual([1n, 4n])
	})

	test('owner claims retain deferred fees and release only fully reserved healthy reductions, retains deferred fees and releases only healthy spare capacity', async () => {
		await create(100n, 10n, 30n)
		await create(200n, 20n, 20n)
		await create(300n, 30n, 5n)
		for (const id of [1n, 2n, 3n]) await request(id)
		expect(await saleCoverage(10n)).toBe(0n)
		expect(await covered(10n)).toBe(60n)
		await credit(120n)
		await tryExecuteReduction(10n, 55n)
		expect(await totals()).toEqual([600n, 60n])
		expect(await covered(10n)).toBe(60n)
		expect(await account(1n)).toMatchObject({ rep: 100n, commitment: 10n, releasedRep: 0n, feesRawCollateral: 20n })
		await validate()
		await tryExecuteReduction(10n, 61n)
		expect(await totals()).toEqual([600n, 60n])
		await tryExecuteReduction(10n, 0n)
		expect(await totals()).toEqual([0n, 0n])
		let rep = 0n
		let eth = 0n
		for (const id of [3n, 1n, 2n]) {
			const before = await account(id)
			expect(before.commitment).toBe(0n)
			rep += before.releasedRep
			eth += before.feesRawCollateral
			await claim(id)
			expect(await account(id)).toMatchObject({ releasedRep: 0n, feesRawCollateral: 0n })
		}
		expect([rep, eth]).toEqual([600n, 120n])
	})

	test('partial owner reduction retains all collateral until its remaining commitment is closed', async () => {
		const id = await create(99n, 9n, 11n)
		await requestPartial(id, 5n)
		await credit(9n)
		await tryExecuteReduction(11n, 5n)
		expect(await account(id)).toMatchObject({ rep: 99n, commitment: 5n, releasedRep: 0n, feesRawCollateral: 9n })
		expect(await totals()).toEqual([99n, 5n])
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releasedRep' })).toBe(0n)
		// The retained REP now backs a smaller commitment.
		expect((await account(id)).maxHealthyPrice).toBe(keyOf(99n, 5n))
		await credit(10n)
		await claim(id)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidRep', args: [id] })).toBe(0n)
		await request(id)
		await tryExecuteReduction(19n, 0n)
		expect(await account(id)).toMatchObject({ rep: 0n, commitment: 0n, releasedRep: 99n })
		await claim(id)
		await claim(id)
		expect(await totals()).toEqual([0n, 0n])
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidRep', args: [id] })).toBe(99n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [id] })).toBe(19n)
		await validate()
	})

	test('targeted reduction stops at the requested commitment and restores its retained backing to active capacity', async () => {
		const id = await create(100n, 10n, 20n)
		await credit(10n)
		await requestPartial(id, 6n)
		expect(await saleCoverage(20n)).toBe(6n)
		await tryExecuteReduction(20n, 8n)
		expect(await account(id)).toMatchObject({ rep: 100n, commitment: 10n, feesRawCollateral: 10n })
		expect((await account(id)).batch).not.toBe(0n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ rep: 100n, commitment: 6n, batch: 0n, releasedRep: 0n })
		await tryExecuteReduction(20n, 0n)
		expect(await totals()).toEqual([100n, 6n])
		expect(await saleCoverage(20n)).toBe(6n)
		await credit(6n)
		expect(await account(id)).toMatchObject({ feesRawCollateral: 16n })
		await validate()
	})

	test('individual claims preserve fees and residual commitments across older and newer batches', async () => {
		await create(100n, 10n, 100n)
		await create(200n, 20n, 80n)
		await create(300n, 30n, 60n)
		await create(400n, 40n, 5n)
		await request(1n)
		await requestPartial(2n, 12n)
		await requestPartial(3n, 10n)
		await request(4n)
		await credit(100n)
		await tryExecutePositionReduction(1n, 10n, 0n)
		await tryExecutePositionReduction(2n, 10n, 0n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 100n, feesRawCollateral: 10n })
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 12n, rep: 200n, feesRawCollateral: 20n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, rep: 300n })
		expect(await account(4n)).toMatchObject({ commitment: 40n, rep: 400n })
		await validate()
		await create(100n, 10n, 1_000n)
		await request(5n)
		const newerBatch = (await account(5n)).batch
		expect(newerBatch).not.toBe((await account(3n)).batch)
		await tryExecutePositionReduction(3n, 10n, 0n)
		expect(await account(3n)).toMatchObject({ batch: 0n, commitment: 10n, rep: 300n, feesRawCollateral: 30n })
		expect(await account(5n)).toMatchObject({ batch: newerBatch, commitment: 10n })
		await validate()
		await tryExecutePositionReduction(4n, 10n, 0n)
		await tryExecutePositionReduction(5n, 10n, 0n)
		expect(await account(4n)).toMatchObject({ commitment: 0n, releasedRep: 400n, feesRawCollateral: 40n })
		expect(await account(5n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await totals()).toEqual([500n, 22n])
		await credit(22n)
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 32n })
		expect(await account(3n)).toMatchObject({ feesRawCollateral: 40n })
		await validate()
	})

	test('partial request validation never leaves a reduction frontier on active backing', async () => {
		const id = await create(100n, 10n, 20n)
		await expect(requestPartial(id, 10n)).rejects.toThrow('Reduction must lower commitment')
		await expect(requestPartial(id, 11n)).rejects.toThrow('Reduction must lower commitment')
		await requestPartial(id, 6n)
		expect(await account(id)).toMatchObject({ targetCommitment: 6n })
		await expect(requestPartial(id, 4n)).rejects.toThrow('Position is not active')
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		expect(await totals()).toEqual([100n, 6n])
		await requestPartial(id, 4n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 4n, targetCommitment: 0n })
		await validate()
	})

	test('partial requests enforce the configured minimum on both reduction and residual while allowing complete dust exits', async () => {
		const first = await create(100n, 10n, 20n)
		const requestWithMinimum = (id: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestWithMinimum', args: [id, remaining, 2n] }))
		await expect(requestWithMinimum(first, 9n)).rejects.toThrow('Reduction below economic minimum')
		await expect(requestWithMinimum(first, 1n)).rejects.toThrow('Reduction below economic minimum')
		await requestWithMinimum(first, 2n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(first)).toMatchObject({ batch: 0n, commitment: 2n, targetCommitment: 0n })
		const dust = await create(10n, 1n, 20n)
		await requestWithMinimum(dust, 0n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(dust)).toMatchObject({ commitment: 0n, releasedRep: 10n })
		await validate()
	})

	test('targeted execution reserves earlier same-batch exits and completes a residual goal only in full', async () => {
		await create(50n, 5n, 30n)
		await create(100n, 10n, 20n)
		await create(50n, 5n, 10n)
		await request(1n)
		await requestPartial(2n, 6n)
		await request(3n)
		await credit(20n)
		await tryExecutePositionReduction(2n, 5n, 12n)
		expect(await account(2n)).toMatchObject({ commitment: 10n, targetCommitment: 6n })
		await tryExecutePositionReduction(2n, 5n, 11n)
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 6n, rep: 100n, targetCommitment: 0n, feesRawCollateral: 10n })
		expect(await account(1n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await totals()).toEqual([200n, 16n])
		await tryExecuteReduction(5n, 11n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
		await validate()
	})

	test('repeated targeted calls cannot gain priority by partially reducing and rekeying a later request', async () => {
		await create(20n, 10n, 2_000n)
		await create(19n, 10n, 1_900n)
		await requestPartial(1n, 2n)
		await request(2n)
		for (let attempt = 0; attempt < 3; attempt++) {
			await tryExecutePositionReduction(2n, 1_000n, 8n)
			expect(await account(1n)).toMatchObject({ commitment: 10n, targetCommitment: 2n })
			expect(await account(2n)).toMatchObject({ commitment: 10n, maxHealthyPrice: 1_900n })
		}
		await tryExecuteReduction(1_000n, 8n)
		expect(await account(1n)).toMatchObject({ batch: 0n, commitment: 2n, targetCommitment: 0n })
		await tryExecutePositionReduction(2n, 1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecuteReduction(1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecutePositionReduction(2n, 1_000n, 2n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 19n })
		expect(await totals()).toEqual([20n, 2n])
		await validate()
	})

	test('a partly covered reduction needs spare only for its covered part, behind earlier requests', async () => {
		await createBacked(525n * WAD, 50n * WAD)
		await createBacked(1_050n * WAD, 100n * WAD)
		// At ten REP per unit this backs only 50 of 100.
		await createBacked(525n * WAD, 100n * WAD)
		const price = 10n * WAD
		expect(await covered(price)).toBe(200n * WAD)
		await request(2n)
		await requestPartial(3n, 40n * WAD)
		// The earlier request reserves 100 of the spare and this one needs 10.
		await tryExecutePositionReduction(3n, price, 90n * WAD + 1n)
		expect(await account(3n)).toMatchObject({ commitment: 100n * WAD, targetCommitment: 40n * WAD })
		await tryExecutePositionReduction(3n, price, 90n * WAD)
		expect(await account(3n)).toMatchObject({ batch: 0n, commitment: 40n * WAD, rep: 525n * WAD, targetCommitment: 0n, releasedRep: 0n })
		expect(await covered(price)).toBe(190n * WAD)
		await tryExecuteReduction(price, 90n * WAD)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 1_050n * WAD })
		await validate()
	})

	test('a reduction of only uncovered commitment skips the queue but waits while demand exceeds coverage', async () => {
		await createBacked(1_050n * WAD, 100n * WAD)
		await createBacked(525n * WAD, 100n * WAD)
		const price = 10n * WAD
		await request(1n)
		await requestPartial(2n, 60n * WAD)
		await tryExecutePositionReduction(2n, price, 150n * WAD + 1n)
		expect(await account(2n)).toMatchObject({ commitment: 100n * WAD })
		await tryExecutePositionReduction(2n, price, 150n * WAD)
		expect(await account(2n)).toMatchObject({ commitment: 60n * WAD, batch: 0n })
		expect(await covered(price)).toBe(150n * WAD)
		await validate()
	})

	test('targeted execution leaves active positions and underfunded demand untouched', async () => {
		const id = await create(100n, 10n, 20n)
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 10n, rep: 100n, targetCommitment: 0n, releasedRep: 0n })
		await requestPartial(id, 6n)
		await tryExecutePositionReduction(id, 20n, 11n)
		expect(await account(id)).toMatchObject({ commitment: 10n, targetCommitment: 6n })
		await tryExecutePositionReduction(id, 20n, 6n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		await validate()
	})

	test('new demand counts only what each owner keeps, and at most the covered part', async () => {
		await createBacked(525n * WAD, 50n * WAD)
		await createBacked(1_050n * WAD, 100n * WAD)
		await createBacked(525n * WAD, 100n * WAD)
		const price = 10n * WAD
		expect(await saleCoverage(price)).toBe(200n * WAD)
		await requestPartial(2n, 30n * WAD)
		// Promote the first batch so the next request joins a later one.
		await tryExecuteReduction(0n, 250n * WAD)
		await requestPartial(3n, 80n * WAD)
		expect((await account(3n)).batch).not.toBe((await account(2n)).batch)
		// The partly covered owner is assumed to take its whole reduction of 20 from the covered 50.
		expect(await saleCoverage(price)).toBe((50n + 30n + 30n) * WAD)
		expect(await saleCoverage(0n)).toBe((50n + 30n + 80n) * WAD)
		expect(await covered(price)).toBe(200n * WAD)
		await validate()
	})

	test('fees go to covered commitment, pay up to half more per unit below full coverage, and return the rest', async () => {
		const paid = () => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' })
		await credit(2n)
		expect(await paid()).toBe(2n)
		await createBacked(2_100n * WAD, 100n * WAD)
		await createBacked(525n * WAD, 100n * WAD)
		const price = 10n * WAD
		await credit(3n * WAD, 200n * WAD, WAD)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: (3n * WAD) / 2n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: (3n * WAD) / 2n })
		// Coverage of 150 for a demand of 100 pays everything, by covered commitment.
		await credit(3n * WAD, 100n * WAD, price)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: (7n * WAD) / 2n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: (5n * WAD) / 2n })
		// Half coverage pays 1/2 * 5/4 of the fees.
		await credit(48n * WAD, 300n * WAD, price)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: (7n * WAD) / 2n + 20n * WAD })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: (5n * WAD) / 2n + 10n * WAD })
		expect(await paid()).toBe(18n * WAD + 2n)
		// Both balances of a partly covered position are paid out.
		await claim(2n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [2n] })).toBe((5n * WAD) / 2n + 10n * WAD)
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 0n })
	})

	test('active and both retiring batches earn on full outstanding commitments until exit', async () => {
		await create(100n, 10n, 20n)
		await requestPartial(1n, 4n)
		await tryExecuteReduction(10n, 10n)
		await create(100n, 20n, 5n)
		await request(2n)
		await create(100n, 30n, 15n)
		expect((await account(1n)).batch).toBe(1n)
		expect((await account(2n)).batch).toBe(2n)
		expect((await account(3n)).batch).toBe(0n)
		expect(await covered(10n)).toBe(60n)
		await credit(120n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 20n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 40n })
		expect(await account(3n)).toMatchObject({ feesRawCollateral: 60n })
		await tryExecutePositionReduction(1n, 10n, 0n)
		await tryExecutePositionReduction(2n, 10n, 40n)
		await credit(54n)
		expect(await account(1n)).toMatchObject({ commitment: 4n, feesRawCollateral: 24n })
		expect(await account(2n)).toMatchObject({ commitment: 20n, feesRawCollateral: 60n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, feesRawCollateral: 90n })
	})

	test('recycled capital cannot refill the closed batch or jump its residual commitment', async () => {
		await create(100n, 10n, 30n)
		await create(100n, 10n, 20n)
		await request(1n)
		await request(2n)
		await tryExecuteReduction(10n, 15n)
		const originalBatch = (await account(1n)).batch
		await expect(replace(1n, 100n, 11n, 30n)).rejects.toThrow('Closed reduction commitment cannot increase')
		await create(500n, 5n, 100n)
		await request(3n)
		expect((await account(3n)).batch).not.toBe(originalBatch)
		await tryExecuteReduction(10n, 15n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
		await create(500n, 5n, 100n)
		await tryExecuteReduction(10n, 10n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
	})

	test('old closed claims survive many later batches and repeated near-total reductions', async () => {
		const amount = 10n ** 30n
		await create(amount, amount, 100n)
		await request(1n)
		await credit(101n)
		await tryExecuteReduction(100n, 0n)
		for (let i = 0; i < 12; i++) {
			const id = await create(amount, amount, 100n)
			if (i === 0) await requestPartial(id, 1n)
			else await request(id)
			await tryExecuteReduction(100n, 1n)
		}
		expect(await totals()).toEqual([amount, 1n])
		expect(await account(1n)).toMatchObject({ rep: 0n, commitment: 0n, releasedRep: amount, feesRawCollateral: 101n })
		const hash = await claim(1n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(500_000n)
	})

	test('#1326 a top-up reprioritizes full exits within the same batch', async () => {
		await create(100n, 10n, 10n)
		await create(200n, 10n, 20n, owner(2))
		await create(300n, 10n, 30n, owner(3))
		await request(1n)
		await request(2n)
		expect((await account(1n)).batch).toBe((await account(2n)).batch)
		await replace(1n, 400n, 10n, 40n)
		await tryExecuteReduction(1n, 20n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 400n })
		expect(await account(2n)).toMatchObject({ commitment: 10n, rep: 200n })
		await validate()
	})

	test('fee budget conservation survives point changes, rekeys and reduction with one-base-unit rounding', async () => {
		for (let i = 1; i <= 12; i++) await create(BigInt(i * 10), BigInt(i), BigInt(i))
		let fundedEth = 0n
		for (let step = 0; step < 25; step++) {
			const eth = BigInt((step % 5) + 1)
			await credit(eth)
			fundedEth += eth
			if (step % 3 === 0) await claim(BigInt((step % 12) + 1))
			if (step === 10) await replace(1n, 10n, 1n, 20n)
			if (step === 15) await request(5n)
			if (step === 19) await tryExecuteReduction(1n, 70n)
		}
		let accountedEth = 0n
		for (let i = 1; i <= 12; i++) {
			const id = BigInt(i)
			const state = await account(id)
			accountedEth += state.feesRawCollateral + (await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [id] }))
		}
		expect(accountedEth).toBe(fundedEth)
	})

	test('equal-health positions retain exact claims with bounded individual reduction gas', async () => {
		for (let i = 0; i < 8; i++) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createIdentical', args: [8n, 3n, 2n, 10n, true] }))
		expect(await covered(10n)).toBe(128n)
		await credit(127n)
		const hash = await tryExecuteReduction(10n, 0n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(1_500_000n)
		let rep = 0n
		let eth = 0n
		for (let id = 1n; id <= 64n; id++) {
			const state = await account(id)
			rep += state.releasedRep
			eth += state.feesRawCollateral
		}
		expect([rep, eth]).toEqual([192n, 127n])
	})

	test('large mixed trees agree with a scan of every position on coverage, sale capacity and each fee', async () => {
		type Entry = { id: bigint; rep: bigint; commitment: bigint; target: bigint; queued: boolean; feesScaled: bigint }
		const SCALE = 1n << 128n
		const entries: Entry[] = []
		const below = seededBelow(19)
		let fundedRawCollateral = 0n
		let credits = 0n
		const coveredBy = (entry: Entry, price: bigint) => {
			const backed = (((entry.rep * 10_000n) / MULTIPLIER) * WAD) / price
			return backed < entry.commitment ? backed : entry.commitment
		}
		const near = (actual: bigint, expected: bigint, tolerance: bigint) => expect(actual > expected ? actual - expected : expected - actual).toBeLessThanOrEqual(tolerance)
		for (let step = 0; step < 140; step++) {
			// Every order of magnitude of backing, with repeated keys.
			const commitment = (1n + below(50n)) * WAD
			const rep = below(12n) === 0n ? 0n : (commitment * (1n + below(40n))) / (1n + below(9n)) / 10n ** below(4n)
			if (entries.length < 60 || step % 5 === 0) {
				const id = await createBacked(rep, commitment)
				entries.push({ id, rep, commitment, target: 0n, queued: false, feesScaled: 0n })
			} else {
				const entry = entries[Number(below(BigInt(entries.length)))]
				if (entry === undefined) throw new Error('Missing commitment model entry')
				if (!entry.queued && below(2n) === 0n) {
					const target = entry.commitment > 2n * WAD ? entry.commitment / 2n : 0n
					await requestPartial(entry.id, target)
					Object.assign(entry, { queued: true, target })
				} else {
					await replace(entry.id, rep, entry.commitment, keyOf(rep, entry.commitment))
					entry.rep = rep
				}
			}
			// Promotion splits later requests into another batch.
			if (step % 23 === 0) await tryExecuteReduction(0n, 10n ** 30n)
			const price = ((1n + below(300n)) * WAD) / 60n
			const total = entries.reduce((sum, entry) => sum + coveredBy(entry, price), 0n)
			const actual = await covered(price)
			// One REP unit rounds to at most 60 commitment units at the lowest price here.
			const rounding = 60n * BigInt(entries.length)
			near(actual, total, rounding)
			const kept = entries.reduce((sum, entry) => {
				const supported = coveredBy(entry, price)
				const leaving = entry.queued ? entry.commitment - entry.target : 0n
				return sum + (supported > leaving ? supported - leaving : 0n)
			}, 0n)
			expect((await saleCoverage(price)) <= kept + rounding).toBe(true)
			expect(await totals()).toEqual([entries.reduce((sum, entry) => sum + entry.rep, 0n), entries.reduce((sum, entry) => sum + entry.commitment, 0n)])
			await validate()
			if (step % 3 === 0) {
				const fees = 1n + below(WAD)
				const demand = (actual * (1n + below(30n))) / 10n
				await credit(fees, demand, price)
				fundedRawCollateral += fees
				credits += 1n
				const paidScaled = actual >= demand ? fees * SCALE : (fees * SCALE * actual * (3n * demand - actual)) / (2n * demand * demand)
				if (total !== 0n) for (const entry of entries) entry.feesScaled += (paidScaled * coveredBy(entry, price)) / total
			}
		}
		let actualFees = await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' })
		for (const entry of entries) {
			const state = await account(entry.id)
			expect(state).toMatchObject({ rep: entry.rep, commitment: entry.commitment, targetCommitment: entry.target })
			near(state.feesRawCollateral, entry.feesScaled / SCALE, 40n * credits)
			await claim(entry.id)
			expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [entry.id] })).toBe(state.feesRawCollateral)
			actualFees += state.feesRawCollateral
		}
		expect(actualFees).toBe(fundedRawCollateral)
	})

	test('adversarial full-width health prefixes have bounded point and fee gas', async () => {
		for (let i = 0; i < 256; i += 16) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 16n, false] }))
		const creditHash = await credit(256n)
		const creditGas = (await client.waitForTransactionReceipt({ hash: creditHash })).gasUsed
		expect(creditGas).toBeLessThan(750_000n)
		const secondCreditHash = await credit(255n)
		const secondCreditGas = (await client.waitForTransactionReceipt({ hash: secondCreditHash })).gasUsed
		expect(secondCreditGas).toBeLessThan(750_000n)
		const claimHash = await claim(1n)
		const claimGas = (await client.waitForTransactionReceipt({ hash: claimHash })).gasUsed
		expect(claimGas).toBeLessThan(750_000n)
		const replaceHash = await replace(1n, 10n, 1n, 0n)
		expect((await client.waitForTransactionReceipt({ hash: replaceHash })).gasUsed).toBeLessThan(1_000_000n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ creditGas, secondCreditGas, claimGas })
	})

	test('768 adversarial full-width keys fit a composed three-registry checkpoint and owner settlement', async () => {
		for (let group = 0; group < 3; group++) {
			for (let i = 0; i < 256; i += 8) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 8n, group < 2] }))
			if (group === 0) await tryExecuteReduction(0n, 256n)
		}
		expect(await covered(2n)).toBe(768n)
		await credit(768n)
		const hash = await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditAndClaim', args: [765n, 768n, WAD, [1n, 257n, 513n]] }))
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		expect(gas).toBeLessThan(2_000_000n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ composedThreeRegistryGas: gas })
	})

	test('successive FIFO owner claims preserve balanced health trees and all detached entitlements', async () => {
		for (let i = 0; i < 128; i += 8) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 8n, true] }))
		await credit(129n)
		let remaining = 128n
		for (const amount of [1n, 2n, 31n, 17n, 48n, 28n]) {
			remaining -= amount
			await tryExecuteReduction(0n, remaining)
			await validate()
			expect(await totals()).toEqual([remaining * 10n, remaining])
		}
		let feesEth = 0n
		let releasedRep = 0n
		for (let id = 1n; id <= 128n; id++) {
			const state = await account(id)
			await claim(id)
			feesEth += state.feesRawCollateral
			releasedRep += state.releasedRep
			expect(state.commitment).toBe(id === 128n ? 1n : 0n)
		}
		expect([feesEth, releasedRep]).toEqual([129n, 1270n])
	})

	test('only the owning underwriter ledger can mutate or collect the index', async () => {
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'underwriterLedger' })).toBe(harness)
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'create', args: [owner(1), 10n, 10n, 10n] }))).rejects.toThrow('Only underwriter ledger')
		await create(10n, 10n, 10n)
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'claim', args: [1n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'initialize' }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'tryExecuteReduction', args: [10n, 0n, 1n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'creditFees', args: [1n, 0n, 0n] }))).rejects.toThrow('Only underwriter ledger')
	})

	test('fork imports preserve batches and cannot refill a sealed child reduction group', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		for (const batch of [0n, 1n, 2n]) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, batch, 0n] }))
		expect(await totals()).toEqual([300n, 30n])
		expect((await account(2n)).batch).toBe(1n)
		await expect(create(100n, 10n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(tryExecuteReduction(20n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(credit(10n)).rejects.toThrow('Commitment imports are open')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, 3n, 0n] }))).rejects.toThrow('Unknown imported batch')
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, 1n, 0n] }))).rejects.toThrow('Commitment imports are sealed')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))).rejects.toThrow('Commitment imports already initialized')
		await expect(replace(2n, 200n, 20n, 20n)).rejects.toThrow('Closed reduction commitment cannot increase')
		await tryExecuteReduction(20n, 20n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await account(3n)).toMatchObject({ commitment: 10n })
		await validate()
	})

	test('fork imports retain partial residual goals and current-before-next service without accepting active reduction intent', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		const importPartial = (batch: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPartial', args: [owner(Number(batch)), 100n, 10n, 20n, batch, remaining, 0n] }))
		await expect(importPartial(0n, 6n)).rejects.toThrow('Invalid imported reduction target')
		await expect(importPartial(1n, 10n)).rejects.toThrow('Invalid imported reduction target')
		await importPartial(1n, 6n)
		await importPartial(2n, 4n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		expect(await account(1n)).toMatchObject({ batch: 1n, commitment: 10n, targetCommitment: 6n })
		expect(await account(2n)).toMatchObject({ batch: 2n, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(1n, 20n, 0n)
		expect(await account(1n)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		expect(await account(2n)).toMatchObject({ batch: 2n, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(2n, 20n, 0n)
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 4n, targetCommitment: 0n })
		expect(await totals()).toEqual([200n, 10n])
		await validate()
	})

	test('the last healthy price is the inverse of rounded required backing at each owner target', async () => {
		const maximumPrice = (rep: bigint, commitment: bigint, multiplier: bigint) => client.readContract({ abi: inspectableArtifact.abi, address, functionName: 'maximumHealthyPrice', args: [rep, commitment, multiplier] })
		for (const multiplier of [10000n, 10001n, 13750n, 17500n]) {
			for (const commitment of [1n, 10n ** 18n + 1n]) {
				for (const rep of [7n, 10n ** 18n + 11n]) {
					for (const target of [10000n, 10001n, 21357n]) {
						const last = await maximumPrice((rep * 10000n) / target, commitment, multiplier)
						for (const price of [last, last + 1n]) {
							if (price === 0n) continue
							const needed = await client.readContract({ abi: artifact.abi, address, functionName: 'requiredRep', args: [commitment, price, multiplier, target] })
							expect(needed <= rep).toBe(price <= last)
						}
					}
				}
			}
		}
	})
	test('I-HEALTHY-PRICE inverse price overflows above the last representable boundary', async () => {
		const maxWord = (1n << 256n) - 1n
		const scale = 10n ** 18n
		const lastQuotient = maxWord / scale
		for (const factor of [1n, 2n]) {
			const multiplier = factor * 10000n
			const backing = factor * (lastQuotient + 1n)
			const maximumPrice = (rep: bigint) => client.readContract({ abi: inspectableArtifact.abi, address, functionName: 'maximumHealthyPrice', args: [rep, 1n, multiplier] })
			expect(await client.readContract({ abi: artifact.abi, address, functionName: 'requiredRep', args: [1n, maxWord, multiplier, 10000n] })).toBe(backing)
			expect(await maximumPrice(backing - 1n)).toBe(lastQuotient * scale)
			await expect(maximumPrice(backing)).rejects.toThrow(/overflow|0x11/i)
		}
	})
	test('an unrepresentable healthy-price boundary reverts while the forward quote succeeds', async () => {
		const wordMax = (1n << 256n) - 1n
		const scale = 10n ** 18n
		const quotient = wordMax / scale
		const maximumPrice = (rep: bigint) => client.readContract({ abi: inspectableArtifact.abi, address, functionName: 'maximumHealthyPrice', args: [rep, 1n, 10000n] })
		const required = (price: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'requiredRep', args: [1n, price, 10000n, 10000n] })
		expect(await required(wordMax)).toBe(quotient + 1n)
		expect(await maximumPrice(quotient)).toBe(quotient * scale)
		expect(await required(quotient * scale)).toBe(quotient)
		expect(await required(quotient * scale + 1n)).toBe(quotient + 1n)
		await expect(maximumPrice(quotient + 1n)).rejects.toThrow('overflow')
		// An exactly representable maximum has no uint256 successor to quote.
		expect(await client.readContract({ abi: inspectableArtifact.abi, address, functionName: 'maximumHealthyPrice', args: [wordMax, scale, 10000n] })).toBe(wordMax)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'requiredRep', args: [scale, wordMax, 10000n, 10000n] })).toBe(wordMax)
	})
	test('rep-grid alignment preserves the healthy price across identical winning lots', async () => {
		for (const [multiplier, grid] of [
			[10001n, 10001n],
			[13750n, 11n],
			[17500n, 7n],
			[25000n, 5n],
		] as const) {
			for (const commitment of [17n, 10n ** 18n + 1n]) {
				const price = (lots: bigint) => client.readContract({ abi: inspectableArtifact.abi, address, functionName: 'maximumHealthyPrice', args: [13n * grid * lots, commitment * lots, multiplier] })
				const single = await price(1n)
				for (const lots of [2n, 7n, 101n]) expect(await price(lots)).toBe(single)
			}
		}
	})
})
