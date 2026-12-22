import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as artifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
} from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployUnderwriterLedgerHarness, fundCapitalOwners } from './securityPoolCapitalTestComponents'

const E = 10n ** 18n

describe('Statoblast: owner-set capital commitment', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let alice: WriteClient
	let bob: WriteClient
	let carol: WriteClient
	let ledger: Address
	let index: Address
	let harness: Address
	const account = (client: WriteClient) => alice.readContract({ abi: artifact.abi, address: ledger, functionName: 'ownerAccount', args: [client.account.address] })
	const position = (id: bigint) => alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
	const currentBatch = () => alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'currentBatch' })
	const price = async (amount: bigint, duration = 100_000) => {
		const now = (await alice.getBlock()).timestamp
		return writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [amount, Number(now) + duration] }))
	}
	const demand = (amount: bigint) => writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [amount] }))
	const deposit = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'deposit', args: [amount] }))
	const setCommitment = (client: WriteClient, commitment: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitment', args: [commitment] }))
	const commit = async (client: WriteClient, rep: bigint, commitment: bigint) => {
		await deposit(client, rep)
		await setCommitment(client, commitment)
		const owner = await account(client)
		if (owner.positionId === 0n) throw new Error('Committed position missing')
		return owner.positionId
	}

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		alice = createWriteClient(ethereum, TEST_ADDRESSES[0])
		bob = createWriteClient(ethereum, TEST_ADDRESSES[1])
		carol = createWriteClient(ethereum, TEST_ADDRESSES[2])
		const deployment = await deployUnderwriterLedgerHarness(alice)
		harness = deployment.harness
		ledger = deployment.ledger
		index = deployment.index
		await fundCapitalOwners(alice, deployment, [alice, bob, carol], 10_000n * E)
		await price(E)
		await setBaselineSnapshot()
	})

	test('only the owner can shrink its commitment: the ledger has no third-party removal of unbacked commitment', async () => {
		const names = new Set<string>(artifact.abi.flatMap(item => (item.type === 'function' ? [item.name] : [])))
		for (const removed of ['removeUnbackedCommitment', 'removeUnbackedCommitmentFromAuctionBid', 'authorize', 'authorizeWithReport', 'requestReduction', 'cancelReduction']) expect(names.has(removed)).toBe(false)
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		// Another account's call only ever addresses its own, here empty, position.
		await expect(setCommitment(carol, 0n)).rejects.toThrow('Commitment below minimum')
		expect((await position(id)).commitment).toBe(100n * E)
	})

	test('a stale price queues the whole reduction without removing anything', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E, 100)
		await getAnvilWindowEthereum().advanceTime(101n)
		await setCommitment(alice, 20n * E)
		const account = await position(id)
		expect(account.commitment).toBe(100n * E)
		expect(account.targetCommitment).toBe(20n * E)
		expect(account.batch).not.toBe(0n)
	})

	test('a pending request is locked: repeating it keeps its place and any other value reverts', async () => {
		const id = await commit(alice, 210n * E, 100n * E)
		await demand(100n * E)
		await setCommitment(alice, 50n * E)
		// The owner can recheck the request without changing its place or processing others.
		await writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		const promoted = await currentBatch()
		expect((await position(id)).batch).toBe(promoted)
		await setCommitment(alice, 50n * E)
		expect((await position(id)).batch).toBe(promoted)
		for (const other of [0n, 40n * E, 60n * E, 100n * E, 120n * E]) await expect(setCommitment(alice, other)).rejects.toThrow('Reduction pending')
		await expect(writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitmentWithReport', args: [1n, 120n * E] }))).rejects.toThrow('Reduction pending')
		expect(await position(id)).toMatchObject({ batch: promoted, commitment: 100n * E, targetCommitment: 50n * E })
	})

	test('lowering never requires the saved health target', async () => {
		const id = await commit(alice, 105n * E, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		// No spare exists, so nothing is removed and the whole exit waits without any health check.
		await setCommitment(alice, 0n)
		expect((await position(id)).batch).not.toBe(0n)
		expect((await position(id)).commitment).toBe(100n * E)
	})

	test('a funded report prices growth only', async () => {
		await commit(alice, 210n * E, 100n * E)
		await expect(writeContractAndWait(alice, () => alice.writeContract({ abi: artifact.abi, address: ledger, functionName: 'setCommitmentWithReport', args: [1n, 50n * E] }))).rejects.toThrow('Reports price growth only')
	})
})
