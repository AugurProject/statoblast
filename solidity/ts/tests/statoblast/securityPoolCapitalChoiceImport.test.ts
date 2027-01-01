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
import { collateralBalance } from './burnEvidence'
import { deployUnderwriterLedgerHarness } from './securityPoolCapitalTestComponents'

const E = 10n ** 18n

describe('Statoblast: funded fork choice imports', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let owner: WriteClient
	let buyer: WriteClient
	let harness: Address
	let ledger: Address
	let index: Address
	const account = (holder: Address) => owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'ownerAccount', args: [holder] })
	const position = (id: bigint) => owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'accountOf', args: [id] })
	const finish = () => writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [100n * E] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		owner = createWriteClient(ethereum, TEST_ADDRESSES[0])
		buyer = createWriteClient(ethereum, TEST_ADDRESSES[1])
		const deployment = await deployUnderwriterLedgerHarness(owner)
		harness = deployment.harness
		ledger = deployment.ledger
		index = deployment.index
		const now = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [E, Number(now + 100_000n)] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImport' }))
		await setBaselineSnapshot()
	})

	test('imported underwriting opens capacity only after import completes', async () => {
		const capacity = () => owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, { rep: 252n * E, commitment: 200n * E, targetCommitment: 0n, reductionOrder: 0n }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 252n * E] }))
		expect(await capacity()).toBe(0n)
		await finish()
		// 252 REP backs 240 of commitment, or 192 with the safety buffer. The import already carries 100 of demand.
		expect(await capacity()).toBe(92n * E)
	})

	test('imported choices preserve personal collateral and queued reductions without ETH funding', async () => {
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, { rep: 126n * E, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 0n }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [owner.account.address, { rep: 158n * E, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 1n }, 15_000n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 100n * E, queued: false })
		expect(await position(2n)).toMatchObject({ rep: 158n * E, commitment: 100n * E, queued: true })
		expect((await account(owner.account.address)).targetHealthFactorBps).toBe(15_000n)
		await expect(finish()).rejects.toThrow('Fork principal unfunded')
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 284n * E] }))
		await finish()
	})

	test('until the import finishes an owner can only claim zero earnings', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 0n }
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, imported.rep] }))
		const before = [await account(buyer.account.address), await position(1n)]
		const target = { abi: artifact.abi, address: ledger } as const
		for (const attempt of [
			() => buyer.simulateContract({ ...target, functionName: 'deposit', args: [1n] }),
			() => buyer.simulateContract({ ...target, functionName: 'withdrawPrincipal', args: [1n, buyer.account.address] }),
			() => buyer.simulateContract({ ...target, functionName: 'setHealthTarget', args: [13_000n] }),
			() => buyer.simulateContract({ ...target, functionName: 'setCommitment', args: [0n] }),
			() => buyer.simulateContract({ ...target, functionName: 'settleFreeCut', args: [1n] }),
			() => buyer.simulateContract({ ...target, functionName: 'tryExecuteReduction', args: [1n] }),
		])
			await expect(attempt()).rejects.toThrow('Capital universe inactive')
		const collateral = () => collateralBalance(owner, harness, buyer.account.address)
		const balance = await collateral()
		await writeContractAndWait(buyer, () => buyer.writeContract({ ...target, functionName: 'claimEarnings', args: [buyer.account.address] }))
		expect(await collateral()).toBe(balance)
		expect([await account(buyer.account.address), await position(1n)]).toEqual(before)
		await finish()
		expect([await account(buyer.account.address), await position(1n)]).toEqual(before)
	})

	test('choice import requires authenticated authority without an ETH payment', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 0n }
		await expect(buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] })).rejects.toThrow('Only fork authority')
		expect((await account(buyer.account.address)).positionId).toBe(0n)
	})
	test('#1326 importing in reverse order preserves FIFO and lets a later owner claim with earlier capacity reserved', async () => {
		for (const [holder, reductionOrder] of [
			[buyer.account.address, 20n],
			[owner.account.address, 10n],
		] as const)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [holder, { rep: 210n * E, commitment: 100n * E, targetCommitment: 60n * E, reductionOrder }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 420n * E] }))
		await finish()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [120n * E] }))
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'reductionOrder', args: [1n] })).toBe(20n)
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'previewReduction', args: [1n, 120n * E] })).toMatchObject({ status: 4n, queuedAheadCommitment: 40n * E })
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [1n] }))
		expect(await position(1n)).toMatchObject({ commitment: 60n * E, queued: false })
		expect(await position(2n)).toMatchObject({ commitment: 100n * E, targetCommitment: 60n * E, queued: true })
	})

	test('sealing the import observes no price, and the first price after it starts the liquidation clock', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 0n }
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, imported.rep] }))
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'latestObservationEpoch' })).toBe(1n)
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [1n] })).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await finish()
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'latestObservationEpoch' })).toBe(1n)
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [1n] })).toBe(0n)
		const until = (await owner.getBlock()).timestamp + 100_000n
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [2n * E, Number(until)] }))
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'latestObservationEpoch' })).toBe(2n)
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'liquidationStarted', args: [1n] })).toBe((await owner.getBlock()).timestamp)
	})
	test('a fork import preserves a partial reduction stop and keeps all collateral behind the residual', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, targetCommitment: 60n * E, reductionOrder: 1n }
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, imported.rep] }))
		await finish()
		expect(await position(1n)).toMatchObject({ commitment: 100n * E, targetCommitment: 60n * E, queued: true })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [60n * E] }))
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [1n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 60n * E, targetCommitment: 0n, queued: false })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [0n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 60n * E, queued: false })
		expect((await account(buyer.account.address)).targetHealthFactorBps).toBe(12_000n)
	})
	test.each([false, true])('fees after activation follow backing once the child has accepted its first price (priced=%s)', async priced => {
		// At a price of 2 the first owner backs half of its commitment and the second backs all of it.
		for (const [holder, rep] of [
			[buyer.account.address, 105n * E],
			[owner.account.address, 210n * E],
		] as const) {
			await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [holder, { rep, commitment: 100n * E, targetCommitment: 0n, reductionOrder: 0n }, 10_000n] }))
			await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, rep] }))
		}
		await finish()
		const until = (await owner.getBlock()).timestamp + 1_000n
		if (priced) await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [2n * E, Number(until)] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'fundResolutionFees', value: E }))
		await getAnvilWindowEthereum().advanceTime(4n * 86_400n)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: artifact.abi, address: ledger, functionName: 'checkpoint' }))
		// A child without a price measures no backing, so all positions share the fees until its first report.
		if (priced) expect((await position(1n)).feesRawCollateral).toBe(0n)
		else expect((await position(1n)).feesRawCollateral).toBeGreaterThan(0n)
		expect((await position(2n)).feesRawCollateral).toBeGreaterThan(0n)
	})
})
