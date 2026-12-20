import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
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
	const healthy = async () => (await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'totals' }))[2]
	const earnedEth = async (client: WriteClient, id: bigint) => (await account(client)).feesRawCollateral + (await position(id)).feesRawCollateral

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
		await price((3n * E) / 5n)
		await setBaselineSnapshot()
	})

	test('previously free deposited REP protects the owner without a separate allocation', async () => {
		await deposit(alice, 158n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await healthy()).toBe(100n * E)
		expect(await position(id)).toMatchObject({ rep: 158n * E, commitment: 100n * E })
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
	})

	test('a covering report ends liquidation and lets the owner deposit any amount again', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBeGreaterThan(0n)
		await expect(deposit(alice, 52n * E)).rejects.toThrow('Liquidation active')
		expect(await position(id)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
		expect(await healthy()).toBe((200n * E) / 3n)
		await price(E)
		expect(await healthy()).toBe(100n * E)
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
		await deposit(alice, 1n)
		expect(await position(id)).toMatchObject({ commitment: 100n * E, rep: 105n * E + 1n })
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([105n * E + 1n, 100n * E, 1n])
	})

	test('withdrawals stop at the owner collateral floor including a one-attoREP boundary', async () => {
		await deposit(alice, 158n * E)
		const id = await authorize(alice, 100n * E)
		await demand(50n * E)
		await price((3n * E) / 2n)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([158n * E, 100n * E, E / 2n])
		await withdraw(alice, E / 2n)
		expect((await position(id)).rep).toBe((315n * E) / 2n)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([(315n * E) / 2n, 100n * E, 0n])
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
		expect(await healthy()).toBe(100n * E)
	})

	test('partial reduction retains all principal as backing for the remaining owner commitment', async () => {
		await deposit(alice, 210n * E)
		const id = await authorize(alice, 100n * E)
		await demand(40n * E)
		await authorize(alice, 75n * E)
		expect(await position(id)).toMatchObject({ rep: 210n * E, commitment: 75n * E, releasedRep: 0n })
		await price(2n * E)
		expect(await healthy()).toBe(75n * E)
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

	test('fees accrue on supported commitment and return to full weight immediately on price recovery', async () => {
		await deposit(alice, 105n * E)
		await deposit(bob, 210n * E)
		const a = await authorize(alice, 100n * E)
		const b = await authorize(bob, 100n * E)
		await demand(200n * E)
		await price((3n * E) / 2n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86400n * E }))
		const fundedAt = (await alice.getBlock()).timestamp
		await getAnvilWindowEthereum().advanceTime(100n)
		await expect(deposit(alice, 52n * E)).rejects.toThrow('Liquidation active')
		await price(E)
		const restoredAt = (await alice.getBlock()).timestamp
		const priorAlice = await earnedEth(alice, a)
		const priorBob = await earnedEth(bob, b)
		// Alice backs two thirds of her commitment. Bob backs all of his.
		const elapsedFees = (restoredAt - fundedAt) * E
		const supported = (200n * E) / 3n
		const earned = (elapsedFees * (supported + 100n * E)) / (200n * E)
		expect(priorAlice).toBe((earned * supported) / (supported + 100n * E))
		expect(priorAlice + priorBob).toBe(earned)
		expect(priorBob).toBe(((restoredAt - fundedAt) * E) / 2n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'checkpoint' }))
		const laterAlice = (await earnedEth(alice, a)) - priorAlice
		const laterBob = (await earnedEth(bob, b)) - priorBob
		expect(laterAlice).toBe(laterBob)
		expect(laterBob).toBeGreaterThanOrEqual(50n * E)
		await deposit(alice, 53n * E)
		const resumedAlice = await earnedEth(alice, a)
		const resumedBob = await earnedEth(bob, b)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'checkpoint' }))
		expect((await earnedEth(alice, a)) - resumedAlice).toBeGreaterThanOrEqual(50n * E)
		expect((await earnedEth(alice, a)) - resumedAlice).toBe((await earnedEth(bob, b)) - resumedBob)
	})

	test('a partial repair transfers a proportional pledged takeover reward without changing custody', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 200n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(1800n)
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 200n * E)))
		const source = await position(id)
		const receiver = await position((await account(keeper)).positionId)
		expect(receiver.rep).toBeGreaterThan(200n * E)
		expect(source.commitment).toBe(50n * E)
		expect(source.rep).toBeLessThan(105n * E)
		expect((await account(alice)).freeAttoRep).toBe(0n)
		expect(source.rep + receiver.rep).toBe(305n * E)
	})

	test('deposits credit only their caller, so a one-attoREP donation cannot grief exact takeover collateral consent', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 200n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(3601n)
		expect((await account(keeper)).freeAttoRep).toBe(200n * E)
		expect((await account(keeper)).positionId).toBe(0n)
		await expect(writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 200n * E - 1n)))).rejects.toThrow('Receiver consent exceeded')
		await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, id, 50n * E, 0n, 200n * E)))
		expect((await account(keeper)).freeAttoRep).toBe(0n)
		expect((await position((await account(keeper)).positionId)).commitment).toBe(50n * E)
	})

	test('an improved but still adverse price lets the owner restore at the new exact floor', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await price((3n * E) / 2n)
		expect(await healthy()).toBe((200n * E) / 3n)
		await expect(deposit(alice, 52n * E)).rejects.toThrow('Liquidation active')
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe((200n * E) / 3n)
		await price((5n * E) / 4n)
		const shortfall = (105n * E) / 4n
		await expect(deposit(alice, shortfall - 1n)).rejects.toThrow('Liquidation active')
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(80n * E)
		await deposit(alice, shortfall)
		expect((await position(id)).rep).toBe(105n * E + shortfall)
		expect(await healthy()).toBe(100n * E)
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
	})

	test('an existing receiver with a queued reduction cannot assume active obligations or leave its batch', async () => {
		await deposit(alice, 105n * E)
		await deposit(keeper, 210n * E)
		const source = await authorize(alice, 100n * E)
		const receiver = await authorize(keeper, 100n * E)
		await demand(200n * E)
		await exitCommitment(keeper)
		await price(2n * E)
		await getAnvilWindowEthereum().advanceTime(3601n)
		const takeover = async () => writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, ledger, source, 50n * E, 0n, 0n)))
		await expect(takeover()).rejects.toThrow('Receiver reduction differs')
		expect((await position(receiver)).commitment).toBe(100n * E)
		await expect(writeContractAndWait(keeper, () => keeper.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'setCommitment', args: [100n * E] }))).rejects.toThrow('Reduction pending')
		await deposit(keeper, 105n * E)
		await expect(takeover()).rejects.toThrow('Receiver reduction differs')
		expect((await position(receiver)).batch).not.toBe(0n)
	})

	test('earnings remain claimable income and cannot conceal an undercollateralized commitment', async () => {
		await deposit(alice, 105n * E)
		const id = await authorize(alice, 100n * E)
		await demand(100n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundFees', value: 86400n * E }))
		await getAnvilWindowEthereum().advanceTime(200n)
		await price(2n * E)
		expect((await position(id)).feesRawCollateral).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(50n * E)
		expect([...(await readOwnerCollateral(alice, ledger, alice.account.address))]).toEqual([105n * E, 100n * E, 0n])
		const before = await collateralBalance(alice, harness, alice.account.address)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'claimEarnings', args: [alice.account.address] }))
		const after = await collateralBalance(alice, harness, alice.account.address)
		expect(after - before).toBeGreaterThanOrEqual(200n * E)
		expect((await position(id)).rep).toBe(105n * E)
		expect(await healthy()).toBe(50n * E)
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBeGreaterThan(0n)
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

	test('a chosen health buffer constrains withdrawals without moving the liquidation floor', async () => {
		await deposit(alice, 147n * E)
		await writeContractAndWait(alice, () => alice.writeContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'setHealthTarget', args: [12_000n] }))
		const id = await authorize(alice, 100n * E)
		await price(E)
		await demand(60n * E)
		await withdraw(alice, 21n * E)
		expect(await position(id)).toMatchObject({ rep: 126n * E, commitment: 100n * E })
		expect((await account(alice)).targetHealthFactorBps).toBe(12_000n)
		await expect(withdraw(alice, 1n)).rejects.toThrow('Owner collateral too low')
		await price((11n * E) / 10n)
		expect(await alice.readContract({ abi: ledgerArtifact.abi, address: ledger, functionName: 'liquidationStarted', args: [id] })).toBe(0n)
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
