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
	const preview = async (id: bigint, price: bigint, demand: bigint) => (await client.simulateContract({ abi: harnessArtifact.abi, address: harness, functionName: 'previewReductionAt', args: [id, price, demand] })).result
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
	test('the status does not depend on earlier requests', async () => {
		await create(100n, 10n, 20n)
		const first = await create(60n, 6n, 20n)
		const second = await create(50n, 5n, 20n)
		await request(first, 0n)
		await request(second, 1n)
		// Twenty-one are backed. Seven are spare, which covers either request but not both.
		expect(await preview(first, 10n, 14n)).toEqual({ status: 3n, healthyCommitment: 21n, spareCommitment: 7n, commitmentReduction: 6n, releasedRep: 60n })
		expect(await preview(second, 10n, 14n)).toEqual({ status: 3n, healthyCommitment: 21n, spareCommitment: 7n, commitmentReduction: 4n, releasedRep: 0n })
		await tryExecuteReduction(second, 10n, 14n)
		expect(await account(second)).toMatchObject({ queued: false, rep: 50n, commitment: 1n })
		expect((await preview(second, 10n, 14n)).status).toBe(0n)
		expect(await preview(first, 10n, 14n)).toMatchObject({ status: 2n, spareCommitment: 3n })
		await tryExecuteReduction(first, 10n, 14n)
		expect((await account(first)).commitment).toBe(6n)
	})

	test('reports debt and full-reduction shortfalls separately without changing state', async () => {
		const id = await create(80n, 8n, 20n)
		await create(90n, 9n, 30n)
		await request(id, 3n)
		expect(await preview(id, 10n, 18n)).toMatchObject({ status: 1n, commitmentReduction: 5n, releasedRep: 0n })
		expect(await preview(id, 10n, 13n)).toMatchObject({ status: 2n, spareCommitment: 4n })
		expect(await preview(id, 10n, 12n)).toMatchObject({ status: 3n, spareCommitment: 5n })
		await tryExecuteReduction(id, 10n, 13n)
		expect((await account(id)).commitment).toBe(8n)
		await tryExecuteReduction(id, 10n, 12n)
		expect((await account(id)).commitment).toBe(3n)
	})

	test('an unhealthy request needs no healthy spare of its own', async () => {
		const unhealthy = await create(50n, 5n, 5n)
		await create(70n, 7n, 20n)
		await request(unhealthy, 0n)
		expect(await preview(unhealthy, 10n, 8n)).toMatchObject({ status: 1n, commitmentReduction: 5n, releasedRep: 50n })
		expect(await preview(unhealthy, 10n, 7n)).toMatchObject({ status: 3n, spareCommitment: 0n })
		await tryExecuteReduction(unhealthy, 10n, 7n)
		expect(await account(unhealthy)).toMatchObject({ rep: 0n, commitment: 0n })
		expect(await preview(unhealthy, 10n, 7n)).toMatchObject({ status: 0n, commitmentReduction: 0n, releasedRep: 0n })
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

	test('an imported reduction preserves its target through sealing', async () => {
		const target = { abi: harnessArtifact.abi, address: harness }
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'importPosition', args: [addressString(1n), 90n, 9n, 30n, 5n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'importPosition', args: [addressString(2n), 80n, 8n, 40n, 3n] }))
		expect(await preview(2n, 10n, 12n)).toMatchObject({ status: 3n, commitmentReduction: 5n })
		await writeContractAndWait(client, () => client.writeContract({ ...target, functionName: 'sealImports' }))
		expect((await preview(2n, 10n, 12n)).status).toBe(3n)
		await tryExecuteReduction(2n, 10n, 12n)
		expect((await account(2n)).commitment).toBe(3n)
		expect(await account(1n)).toMatchObject({ queued: true, commitment: 9n, targetCommitment: 5n })
	})
})
