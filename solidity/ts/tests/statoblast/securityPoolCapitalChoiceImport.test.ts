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
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, { rep: 252n * E, commitment: 200n * E, batch: 0n, targetCommitment: 0n, reductionOrder: 0n }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 252n * E] }))
		expect(await capacity()).toBe(0n)
		await finish()
		expect(await capacity()).toBe(100n * E)
	})

	test('imported choices preserve personal collateral, reduction batches without ETH funding', async () => {
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, { rep: 126n * E, commitment: 100n * E, batch: 0n, targetCommitment: 0n, reductionOrder: 0n }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [owner.account.address, { rep: 158n * E, commitment: 100n * E, batch: 1n, targetCommitment: 0n, reductionOrder: 0n }, 15_000n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 100n * E, batch: 0n })
		expect(await position(2n)).toMatchObject({ rep: 158n * E, commitment: 100n * E, batch: 1n })
		expect((await account(owner.account.address)).targetHealthFactorBps).toBe(15_000n)
		await expect(finish()).rejects.toThrow('Fork principal unfunded')
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 284n * E] }))
		await finish()
		await expect(finish()).rejects.toThrow('Commitment imports are sealed')
	})

	test('choice import requires authenticated authority without an ETH payment', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, batch: 0n, targetCommitment: 0n, reductionOrder: 0n }
		await expect(buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] })).rejects.toThrow('Only fork authority')
		expect((await account(buyer.account.address)).positionId).toBe(0n)
	})
	test('#1326 importing in reverse order preserves FIFO and lets a later owner claim with earlier capacity reserved', async () => {
		for (const [holder, reductionOrder] of [
			[buyer.account.address, 20n],
			[owner.account.address, 10n],
		] as const)
			await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [holder, { rep: 126n * E, commitment: 100n * E, batch: 1n, targetCommitment: 60n * E, reductionOrder }, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, 252n * E] }))
		await finish()
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [120n * E] }))
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'reductionOrder', args: [1n] })).toBe(20n)
		expect(await owner.readContract({ abi: indexArtifact.abi, address: index, functionName: 'previewReduction', args: [1n, E, 120n * E] })).toMatchObject({ status: 5n, queuedAheadCommitment: 40n * E })
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [1n] }))
		expect(await position(1n)).toMatchObject({ commitment: 60n * E, batch: 0n })
		expect(await position(2n)).toMatchObject({ commitment: 100n * E, targetCommitment: 60n * E, batch: 1n })
	})

	test('a child price accepted during import covers the imported position once the child opens', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, batch: 0n, targetCommitment: 0n, reductionOrder: 0n }
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, imported.rep] }))
		const now = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [2n * E, Number(now + 100_000n)] }))
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'conservativePrice' })).toBe(2n * E)
		await getAnvilWindowEthereum().advanceTime(3601n)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [0n] }))
		// 126 REP back 60 of the 100 commitment at two REP per unit and a 1.05 multiplier.
		expect([...(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'totals' }))]).toEqual([126n * E, 100n * E, 60n * E])
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'remainingActiveCapacity' })).toBe(60n * E)
	})
	test('an expired preparation price does not block activation and starts the first grace period for fees', async () => {
		const now = (await owner.getBlock()).timestamp
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPrice', args: [2n * E, Number(now + 20n)] }))
		await getAnvilWindowEthereum().advanceTime(21n)
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'finishImport', args: [0n] }))
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'isPriceValid' })).toBe(false)
		const activatedAt = (await owner.getBlock()).timestamp
		expect(await owner.readContract({ abi: artifact.abi, address: ledger, functionName: 'feesEarnedUntil' })).toBe(activatedAt + 31n * 86_400n)
	})
	test('a fork import preserves a partial reduction stop and keeps all collateral behind the residual', async () => {
		const imported = { rep: 126n * E, commitment: 100n * E, batch: 1n, targetCommitment: 60n * E, reductionOrder: 0n }
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importChoice', args: [buyer.account.address, imported, 12_000n] }))
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'mint', args: [ledger, imported.rep] }))
		await finish()
		expect(await position(1n)).toMatchObject({ commitment: 100n * E, targetCommitment: 60n * E, batch: 1n })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [60n * E] }))
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: artifact.abi, address: ledger, functionName: 'tryExecuteReduction', args: [1n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 60n * E, targetCommitment: 0n, batch: 0n, releasedRep: 0n })
		await writeContractAndWait(owner, () => owner.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setDemandForPurchase', args: [0n] }))
		expect(await position(1n)).toMatchObject({ rep: 126n * E, commitment: 60n * E, batch: 0n })
		expect((await account(buyer.account.address)).targetHealthFactorBps).toBe(12_000n)
	})
})
