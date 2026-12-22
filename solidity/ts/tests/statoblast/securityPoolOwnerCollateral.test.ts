import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { beforeAll, describe, expect, test } from 'bun:test'
import type { Address } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as ledgerArtifact,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as indexArtifact,
	test_statoblast_UnderwriterLedgerHarness_UnderwriterLedgerHarness as harnessArtifact,
} from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployUnderwriterLedgerHarness, fundCapitalOwners } from './securityPoolCapitalTestComponents'
import { collateralBalance } from './burnEvidence'

const E = 10n ** 18n

describe('Statoblast: owner-wide deposited collateral', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let alice: WriteClient
	let bob: WriteClient
	let keeper: WriteClient
	let ledger: Address
	let index: Address
	let harness: Address
	const account = (client: WriteClient) => alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'ownerAccount', args: [client.account.address] })
	const position = (id: bigint) => alice.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
	const deposit = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'deposit', args: [amount] }))
	const withdraw = (client: WriteClient, amount: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'withdrawPrincipal', args: [amount, client.account.address] }))
	const price = async (amount: bigint, duration = 100_000) => {
		const now = (await alice.getBlock()).timestamp
		return writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [amount, Number(now) + duration] }))
	}
	const demand = (amount: bigint) => writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [amount] }))
	const authorize = async (client: WriteClient, commitment: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'setCommitment', args: [commitment] }))
		const owner = await account(client)
		if (owner.positionId === 0n) throw new Error('Authorized owner position missing')
		return owner.positionId
	}
	const exitCommitment = (client: WriteClient) => writeContractAndWait(client, () => client.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'setCommitment', args: [0n] }))
	const covered = async () => (await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'totals' }))[2]

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		alice = createWriteClient(ethereum, TEST_ADDRESSES[0])
		bob = createWriteClient(ethereum, TEST_ADDRESSES[1])
		keeper = createWriteClient(ethereum, TEST_ADDRESSES[2])
		const deployment = await deployUnderwriterLedgerHarness(alice)
		harness = deployment.harness
		ledger = deployment.ledger
		index = deployment.index
		await fundCapitalOwners(alice, deployment, [alice, bob, keeper], 10_000n * E)
		await price(E)
		await setBaselineSnapshot()
	})

	test('previously free deposited REP protects the owner without a separate allocation', async () => {
		await deposit(alice, 158n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await covered()).toBe(100n * E)
		expect(await position(id)).toMatchObject({ rep: 158n * E, commitment: 100n * E })
	})

	test('withdrawals stop at the owner collateral floor including a one-attoREP boundary', async () => {
		await deposit(alice, 158n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([158n * E, 100n * E, E / 2n])
		await withdraw(alice, E / 2n)
		expect((await position(id)).rep).toBe((315n * E) / 2n)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([(315n * E) / 2n, 100n * E, 0n])
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
		expect(await covered()).toBe(100n * E)
	})

	test('partial reduction retains all principal as backing for the remaining owner commitment', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(75n * E)
		await authorize(alice, 75n * E)
		expect(await position(id)).toMatchObject({ rep: 210n * E, commitment: 75n * E, releasedRep: 0n })
		await price(2n * E)
		expect(await covered()).toBe(75n * E)
		await withdraw(alice, (105n * E) / 2n)
		expect((await position(id)).rep).toBe((315n * E) / 2n)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
	})

	test('an owner cannot add commitment while a reduction is pending', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await exitCommitment(alice)
		expect((await position(id)).batch).not.toBe(0n)
		// A pending exit is locked until it executes, so a raise cannot replace it.
		await expect(authorize(alice, 150n * E)).rejects.toThrow('Reduction pending')
		expect(await position(id)).toMatchObject({ rep: 210n * E, commitment: 100n * E, targetCommitment: 0n })
	})

	test('earnings remain claimable income and cannot back a commitment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86400n * E }))
		await getAnvilWindowEthereum().advanceTime(200n)
		await price(2n * E)
		expect((await position(id)).feesRawCollateral).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		// REP covers half of the commitment, whatever the owner has earned.
		expect(await covered()).toBe(50n * E)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([105n * E, 100n * E, 0n])
		const before = await collateralBalance(alice, harness, alice.account.address)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'claimEarnings', args: [alice.account.address] }))
		const after = await collateralBalance(alice, harness, alice.account.address)
		expect(after - before).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		// REP covers half of the commitment, whatever the owner has earned.
		expect(await covered()).toBe(50n * E)
	})

	test('withdrawing live collateral requires a fresh price while uncommitted owners can exit', async () => {
		await deposit(alice, 200n * E)
		await deposit(bob, 77n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(E, 5)
		await getAnvilWindowEthereum().advanceTime(6n)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([200n * E, 100n * E, 0n])
		expect([...(await readOwnerCollateral(alice, ledger, bob.account.address))]).toEqual([77n * E, 0n, 77n * E])
		await expect(withdraw(alice, 1n)).rejects.toThrow('Capital price stale')
		await withdraw(bob, 77n * E)
		expect((await account(bob)).freeAttoRep).toBe(0n)
		expect((await position(id)).rep).toBe(200n * E)
	})

	test('fully released principal remains withdrawable after the oracle expires', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await exitCommitment(alice)
		await demand(0n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [id] }))
		expect(await position(id)).toMatchObject({ commitment: 0n, releasedRep: 105n * E })
		await price(E, 5)
		await getAnvilWindowEthereum().advanceTime(6n)
		await withdraw(alice, 105n * E)
		expect((await account(alice)).freeAttoRep).toBe(0n)
		expect((await account(alice)).positionId).toBe(0n)
	})

	test('a chosen health buffer constrains withdrawals without changing the commitment', async () => {
		await deposit(alice, 147n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'setHealthTarget', args: [12_000n] }))
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await withdraw(alice, 21n * E)
		expect(await position(id)).toMatchObject({ rep: 126n * E, commitment: 100n * E })
		expect((await account(alice)).targetHealthFactorBps).toBe(12_000n)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
		await price((11n * E) / 10n)
	})

	test('fork snapshots include all committed owner principal while zero-commitment cash stays withdrawable', async () => {
		await deposit(alice, 105n * E)
		await authorize(alice, 100n * E)
		await deposit(alice, 53n * E)
		await deposit(bob, 77n * E)
		const forkTime = (await alice.getBlock()).timestamp
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setFork', args: [forkTime] }))
		// The harness plays the fork coordinator, which keeps the backing the ledger froze.
		expect(await alice.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'frozenBackingAttoRep' })).toBe(158n * E)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([158n * E, 100n * E, 0n])
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'exportChoice', args: [alice.account.address] }))
		await expect(withdraw(alice, 1n)).rejects.toThrow('Capital universe inactive')
		await withdraw(bob, 77n * E)
		expect((await account(bob)).freeAttoRep).toBe(0n)
	})
})
