import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as artifact, test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployCommitmentIndexHarness } from './securityPoolCommitmentIndexHarness'

describe('Statoblast: targeted reduction preview', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	let harness: Address
	const preview = (id: bigint, price: bigint, demand: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'previewReduction', args: [id, price, demand] })
	const account = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'accountOf', args: [id] })
	const create = async (rep: bigint, commitment: bigint, price: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'create', args: [addressString(rep + commitment + price), rep, commitment, price] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const request = (id: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestPartial', args: [id, remaining] }))
	const tryExecuteReduction = (id: bigint, price: bigint, demand: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecutePositionReduction', args: [id, price, demand] }))
	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const deployment = await deployCommitmentIndexHarness(client)
		harness = deployment.harness
		address = deployment.index
		await setBaselineSnapshot()
	})
	test('#1326 request order survives a later provider gaining more backing', async () => {
		const first = await create(50n, 5n, 20n)
		const second = await create(60n, 6n, 30n)
		await request(first, 0n)
		await request(second, 0n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'updatePosition', args: [second, 600n, 6n, 300n] }))
		expect(await preview(first, 10n, 6n)).toMatchObject({ status: 5n, queuedAheadCommitment: 0n })
		expect(await preview(second, 10n, 6n)).toMatchObject({ queuedAheadCommitment: 5n })
		await tryExecuteReduction(second, 10n, 6n)
		expect((await account(second)).commitment).toBe(6n)
		await tryExecuteReduction(first, 10n, 6n)
		expect((await account(first)).commitment).toBe(0n)
	})

	test('normalizes the first pending batch without counting active roots as earlier requests', async () => {
		await create(100n, 10n, 20n)
		const id = await create(60n, 6n, 20n)
		await request(id, 2n)
		expect(await preview(id, 10n, 12n)).toEqual({ status: 5n, effectiveCurrentBatch: 1n, coveredCommitment: 16n, spareCommitment: 4n, queuedAheadCommitment: 0n, commitmentReduction: 4n, coverageReduction: 4n, releasedRep: 0n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'currentBatch' })).toBe(0n)
		await tryExecuteReduction(id, 10n, 12n)
		expect(await account(id)).toMatchObject({ batch: 0n, rep: 60n, commitment: 2n })
		expect((await preview(id, 10n, 12n)).status).toBe(0n)
	})

	test('reports debt, priority and full-reduction shortfalls separately without changing state', async () => {
		const later = await create(80n, 8n, 20n)
		const earlier = await create(90n, 9n, 30n)
		await request(earlier, 5n)
		await request(later, 3n)
		expect(await preview(later, 10n, 18n)).toMatchObject({ status: 2n, commitmentReduction: 5n, releasedRep: 0n })
		expect(await preview(later, 10n, 15n)).toMatchObject({ status: 3n, spareCommitment: 2n, queuedAheadCommitment: 4n })
		expect(await preview(later, 10n, 12n)).toMatchObject({ status: 4n, spareCommitment: 5n, queuedAheadCommitment: 4n })
		expect(await preview(later, 10n, 8n)).toMatchObject({ status: 5n, spareCommitment: 9n, queuedAheadCommitment: 4n })
		await tryExecuteReduction(later, 10n, 12n)
		expect((await account(later)).commitment).toBe(8n)
		await tryExecuteReduction(later, 10n, 8n)
		expect((await account(later)).commitment).toBe(3n)
	})

	test('a partly covered target needs spare only for the covered commitment it takes away', async () => {
		const unit = 10n ** 18n
		// At ten REP per unit and a 1.05 multiplier the first position covers 3 of 5, the second all 7.
		const partly = await create((315n * unit) / 10n, 5n * unit, 6n * unit)
		const full = await create((735n * unit) / 10n, 7n * unit, 10n * unit)
		const price = 10n * unit
		await request(full, 4n * unit)
		await request(partly, 0n)
		expect(await preview(partly, price, 10n * unit + 1n)).toMatchObject({ status: 2n, coveredCommitment: 10n * unit })
		expect(await preview(partly, price, 8n * unit)).toMatchObject({ status: 3n, queuedAheadCommitment: 3n * unit, commitmentReduction: 5n * unit, coverageReduction: 3n * unit, releasedRep: (315n * unit) / 10n })
		expect(await preview(partly, price, 5n * unit)).toMatchObject({ status: 4n })
		expect(await preview(partly, price, 4n * unit)).toMatchObject({ status: 5n, spareCommitment: 6n * unit })
		await tryExecuteReduction(partly, price, 4n * unit)
		expect((await account(partly)).releasedRep).toBe((315n * unit) / 10n)
		expect(await preview(partly, price, 4n * unit)).toMatchObject({ status: 0n, commitmentReduction: 0n, releasedRep: 0n })
	})

	test('recognizes individually completed requests and unknown or active positions without a mutating claim', async () => {
		const first = await create(50n, 5n, 20n)
		const second = await create(60n, 6n, 20n)
		expect((await preview(first, 10n, 0n)).status).toBe(0n)
		expect((await preview(999n, 10n, 0n)).status).toBe(0n)
		await request(first, 0n)
		await request(second, 0n)
		await tryExecuteReduction(first, 10n, 0n)
		await tryExecuteReduction(second, 10n, 0n)
		for (const id of [first, second]) expect(await preview(id, 10n, 0n)).toMatchObject({ status: 0n, commitmentReduction: 0n, releasedRep: 0n })
	})

	test('reserves closed-batch reductions before newer requests and promotes an emptied batch in the view', async () => {
		const older = await create(90n, 9n, 30n)
		await request(older, 5n)
		await tryExecuteReduction(older, 10n, 9n)
		const newer = await create(80n, 8n, 40n)
		await request(newer, 3n)
		expect(await preview(newer, 10n, 12n)).toMatchObject({ status: 4n, effectiveCurrentBatch: 1n, queuedAheadCommitment: 4n })
		await tryExecuteReduction(older, 10n, 0n)
		expect((await account(older)).commitment).toBe(5n)
		expect(await preview(newer, 10n, 8n)).toMatchObject({ status: 5n, effectiveCurrentBatch: 2n, queuedAheadCommitment: 0n })
		await tryExecuteReduction(newer, 10n, 8n)
		expect((await account(newer)).commitment).toBe(3n)
	})

	test('fresh reductions follow the highest imported order even when the last import came earlier', async () => {
		const target = { abi: harnessArtifact.abi, address: harness }
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'initBatches', args: [7n, 8n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'importPartial', args: [addressString(1n), 90n, 9n, 30n, 8n, 5n, 41n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'importPartial', args: [addressString(2n), 80n, 8n, 40n, 7n, 3n, 12n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'sealImports' }))
		const fresh = await create(100n, 10n, 20n)
		await request(fresh, 0n)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'reductionOrder', args: [fresh] })).toBe(42n)
		expect((await preview(fresh, 10n, 17n)).queuedAheadCommitment).toBe(9n)
		await tryExecuteReduction(fresh, 10n, 17n)
		expect((await account(fresh)).commitment).toBe(10n)
	})

	test('marks imported reduction unavailable until sealed while preserving its target and batch priority', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [7n, 8n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPartial', args: [addressString(1n), 90n, 9n, 30n, 7n, 5n, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPartial', args: [addressString(2n), 80n, 8n, 40n, 8n, 3n, 0n] }))
		expect(await preview(2n, 10n, 8n)).toMatchObject({ status: 1n, effectiveCurrentBatch: 7n, queuedAheadCommitment: 4n, commitmentReduction: 5n })
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		expect((await preview(2n, 10n, 8n)).status).toBe(5n)
		await tryExecuteReduction(2n, 10n, 8n)
		expect((await account(2n)).commitment).toBe(3n)
	})
})
