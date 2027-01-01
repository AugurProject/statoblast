import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger as claimLedgerArtifact,
	test_statoblast_SecurityPoolSettlementHarness_SecurityPoolSettlementHarness as artifact,
	test_statoblast_CollateralTestToken_CollateralTestToken as collateralArtifact,
	test_statoblast_SettlementSecurityPoolStub_SettlementSecurityPoolStub as poolStubArtifact,
} from '../../types/contractArtifact'
import { deploySettlement, deployClaimLedger } from '../../testSupport/boundClones'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

describe('Statoblast: central settlement ERC20 custody', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	let claimLedger: Address
	let collateral: Address
	const collateralBalance = (account: Address) => client.readContract({ abi: collateralArtifact.abi, address: collateral, functionName: 'balanceOf', args: [account] })
	const target = () => ({ abi: artifact.abi, address })
	let nativePool: Address
	// The canonical underwriter ledgers the security pool stub names for universes 0 and 1.
	const originCapital = 0xca0n
	const childCapital = 0xca1n
	const feeRecipient = addressString(0xfeedn)
	// Settlement accepts every question ledger the factory records for this pool, without a registration of its own.
	const createLedger = async (universe: bigint, question: bigint) => {
		const stub = { abi: poolStubArtifact.abi, address: client.account.address }
		await writeContractAndWait(client, () => client.writeContract({ ...stub, functionName: 'createQuestionLedger', args: [universe, question] }))
		return await client.readContract({ ...stub, functionName: 'questionLedgerOf', args: [universe, question] })
	}
	// Purchases fund custody before minting; this client is the security pool authority.
	const fund = (cash: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: collateralArtifact.abi, address: collateral, functionName: 'transfer', args: [address, cash] }))
	const mint = async (pool: Address, cash: bigint, timestamp = 0) => {
		await fund(cash)
		return await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [pool, cash, timestamp] }))
	}
	const redeem = (pool: Address, shares: bigint, timestamp = 0) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'redeem', args: [pool, addressString(TEST_ADDRESSES[1]), shares, timestamp] }))
	// An unrelated account cannot invoke authenticated accounting.
	const asService = () => createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1])
	const serviceCheckpoint = (universe: bigint, timestamp: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointUniverse', args: [universe, timestamp] }))
	const asCapital = (capital = originCapital) => createWriteClient(getAnvilWindowEthereum(), capital)
	const payCapitalFees = (amount: bigint, universe = 0n, capital = originCapital) => writeContractAndWait(asCapital(capital), () => asCapital(capital).writeContract({ ...target(), functionName: 'payCapitalFees', args: [universe, feeRecipient, amount] }))
	const owedCapitalFees = async (universe = 0n) => (await client.readContract({ ...target(), functionName: 'universes', args: [universe] })).owedCapitalFees
	const checkpoint = (universe: bigint, timestamp: number) => writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointUniverse', args: [universe, timestamp] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		await ethereum.advanceTime(1_000_000n)
		const deployer = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const deploy = async (data: Hex) => {
			const deployed = await deployer.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ data }) })
			if (deployed.contractAddress === undefined) throw new Error('Test contract deployment missing')
			return deployed.contractAddress
		}
		collateral = await deploy(encodeDeployData({ abi: collateralArtifact.abi, bytecode: `0x${collateralArtifact.evm.bytecode.object}`, args: [18] }))
		// This client plays the security pool through its stub, which names each universe's underwriter ledger.
		const poolStub = await deploy(encodeDeployData({ abi: poolStubArtifact.abi, bytecode: `0x${poolStubArtifact.evm.bytecode.object}` }))
		for (const [universe, capital] of [
			[0n, originCapital],
			[1n, childCapital],
		] as const)
			await writeContractAndWait(deployer, () => deployer.writeContract({ abi: poolStubArtifact.abi, address: poolStub, functionName: 'setUnderwriterLedger', args: [universe, addressString(capital)] }))
		for (const account of [poolStub, addressString(originCapital), addressString(childCapital)]) {
			await ethereum.impersonateAccount(account)
			await ethereum.setBalance(account, 10n ** 20n)
		}
		client = createWriteClient(ethereum, BigInt(poolStub))
		for (const recipient of [client.account.address, addressString(TEST_ADDRESSES[1])]) await writeContractAndWait(client, () => client.writeContract({ abi: collateralArtifact.abi, address: collateral, functionName: 'mint', args: [recipient, 10n ** 24n] }))

		address = await deploySettlement(client, client.account.address, collateral)
		await writeContractAndWait(client, () => client.writeContract({ abi: collateralArtifact.abi, address: collateral, functionName: 'approve', args: [address, 2n ** 256n - 1n] }))
		claimLedger = await deployClaimLedger(client, address, 1n, 1)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'initialize', args: [claimLedger, 0n, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'setFeesEnabled', args: [0n, true, 0] }))
		nativePool = await createLedger(0n, 1n)
		await setBaselineSnapshot()
	})

	test('earned fees are accounted once and redemptions pay the exact actual cash', async () => {
		await mint(nativePool, 100n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [nativePool, 2n * 1_000_000_000n, 10, 0] }))
		await serviceCheckpoint(0n, 5)
		expect(await owedCapitalFees()).toBe(10n)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [1n] })).slice(0, 3)).toEqual([90n, 90n, 0n])
		const before = await collateralBalance(addressString(TEST_ADDRESSES[1]))
		await redeem(nativePool, 50n, 5)
		expect(await collateralBalance(addressString(TEST_ADDRESSES[1]))).toBe(before + 45n)
		await serviceCheckpoint(0n, 10)
		expect(await owedCapitalFees()).toBe(15n)
		await redeem(nativePool, 50n, 10)
		expect(await collateralBalance(address)).toBe(15n)
		await payCapitalFees(15n)
		expect(await collateralBalance(address)).toBe(0n)
		expect(await collateralBalance(feeRecipient)).toBe(15n)
	})

	test('an unrelated caller cannot collect earned fees', async () => {
		await mint(nativePool, 100n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [nativePool, 2n * 1_000_000_000n, 10, 0] }))
		await expect(client.writeContract({ ...target(), functionName: 'sealUniverse', args: [0n, 5] })).rejects.toThrow('Uncollected settlement fees')
		await expect(asService().writeContract({ ...target(), functionName: 'checkpointUniverse', args: [0n, 5] })).rejects.toThrow('Only security pool')
		expect(await collateralBalance(address)).toBe(100n)
	})

	test('only authenticated accounting collects fees and only the universe underwriter ledger pays them out, never above what is owed', async () => {
		const service = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[1])
		await expect(writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'initialize', args: [claimLedger, 0n, 0] }))).rejects.toThrow('Settlement ledger initialized')
		await expect(writeContractAndWait(service, () => service.writeContract({ ...target(), functionName: 'initialize', args: [claimLedger, 0n, 0] }))).rejects.toThrow('Only security pool')
		await writeContractAndWait(service, () => service.writeContract({ abi: collateralArtifact.abi, address: collateral, functionName: 'transfer', args: [address, 100n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'mint', args: [nativePool, 100n, 0] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [nativePool, 2n * 1_000_000_000n, 10, 0] }))
		const rootBefore = await collateralBalance(client.account.address)
		const serviceBefore = await collateralBalance(service.account.address)
		const hash = await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointUniverse', args: [0n, 5] }))
		const receipt = await client.waitForTransactionReceipt({ hash })
		expect(receipt.status).toBe('success')
		expect(await collateralBalance(service.account.address)).toBe(serviceBefore)
		expect(await owedCapitalFees()).toBe(10n)
		// The security pool, services and another universe's underwriter ledger cannot pay them out.
		for (const caller of [client, service]) await expect(writeContractAndWait(caller, () => caller.writeContract({ ...target(), functionName: 'payCapitalFees', args: [0n, feeRecipient, 1n] }))).rejects.toThrow('Only universe underwriter ledger')
		await expect(payCapitalFees(1n, 0n, childCapital)).rejects.toThrow('Only universe underwriter ledger')
		// Custody holds 100, but only the 10 owed can leave.
		await expect(payCapitalFees(11n)).rejects.toThrow('arithmetic underflow or overflow')
		await payCapitalFees(4n)
		expect(await collateralBalance(feeRecipient)).toBe(4n)
		expect(await owedCapitalFees()).toBe(6n)
		await expect(payCapitalFees(7n)).rejects.toThrow('arithmetic underflow or overflow')
		await payCapitalFees(6n)
		expect(await collateralBalance(feeRecipient)).toBe(10n)
		expect(await owedCapitalFees()).toBe(0n)
		await expect(payCapitalFees(1n)).rejects.toThrow('arithmetic underflow or overflow')
		expect(await collateralBalance(service.account.address)).toBe(serviceBefore)
		expect(await collateralBalance(client.account.address)).toBe(rootBefore)
		await expect(service.writeContract({ ...target(), functionName: 'checkpointUniverse', args: [0n, 10] })).rejects.toThrow('Only security pool')
		expect(await collateralBalance(address)).toBe(90n)
	})

	test('fork source cash, final parent claims and child funding cannot spend each other', async () => {
		const otherPool = await createLedger(0n, 2n)
		const finalPool = await createLedger(0n, 3n)
		await mint(nativePool, 200n)
		await mint(otherPool, 300n)
		await mint(finalPool, 100n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'scheduleFinality', args: [finalPool, 99, 0, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealUniverse', args: [0n, 100] }))
		expect((await client.readContract({ ...target(), functionName: 'universes', args: [0n] })).availableForkCollateral).toBe(500n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'createChildUniverse', args: [{ sourceUniverseId: 0n, childUniverseId: 1n, collateralFromParent: 200n, collateralFromAuction: 0n, auction: zeroAddress, nativeFeeStart: 100, fixedQuestionId: 0n, finalAfter: 0 }] }))
		const childPool = await createLedger(1n, 1n)
		const otherChildPool = await createLedger(1n, 2n)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).rawCash).toBe(200n)
		await expect(
			writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'createChildUniverse', args: [{ sourceUniverseId: 0n, childUniverseId: 2n, collateralFromParent: 301n, collateralFromAuction: 0n, auction: zeroAddress, nativeFeeStart: 100, fixedQuestionId: 0n, finalAfter: 0 }] })),
		).rejects.toThrow('Fork settlement cash insufficient')
		await redeem(childPool, 200n, 100)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).rawCash).toBe(120n)
		expect(await collateralBalance(address)).toBe(520n)
		await redeem(finalPool, 100n, 100)
		const finalChildPool = await createLedger(1n, 3n)
		expect(await client.readContract({ ...target(), functionName: 'snapshotQuestion', args: [finalChildPool] })).toMatchObject({ outcomeSupplyAttoShares: 0n, questionCash: 0n })
		expect(await collateralBalance(address)).toBe(420n)
		await redeem(otherChildPool, 300n, 100)
		// The 300 no child received stay locked in the sealed source.
		expect((await client.readContract({ ...target(), functionName: 'universes', args: [0n] })).availableForkCollateral).toBe(300n)
		expect(await collateralBalance(address)).toBe(300n)
	})

	test('the inherited fork question stays pending until its own checkpoint after the child response window', async () => {
		await mint(nativePool, 100n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealUniverse', args: [0n, 100] }))
		const deadline = 100 + 3 * 24 * 60 * 60
		// The child creation also fixes the fork question's inherited deadline.
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'createChildUniverse', args: [{ sourceUniverseId: 0n, childUniverseId: 1n, collateralFromParent: 100n, collateralFromAuction: 0n, auction: zeroAddress, nativeFeeStart: 100, fixedQuestionId: 1n, finalAfter: deadline }] }))
		await checkpoint(1n, deadline)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).slice(0, 2)).toEqual([100n, 100n])
		await checkpoint(1n, deadline + 1)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).slice(0, 2)).toEqual([100n, 100n])
		const childPool = await createLedger(1n, 1n)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'checkpointQuestion', args: [childPool, deadline + 1] }))
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).slice(0, 2)).toEqual([0n, 0n])
		expect(await client.readContract({ ...target(), functionName: 'snapshotQuestion', args: [childPool] })).toMatchObject({ questionCash: 100n, outcomeSupplyAttoShares: 100n })
		await redeem(childPool, 100n, deadline + 1)
		expect(await collateralBalance(address)).toBe(0n)
	})

	test('forced ETH cannot create virtual claims and direct native callers cannot bypass the security pool', async () => {
		// The factory records no pool for this address, and no settlement state exists for that universe.
		await expect(client.readContract({ ...target(), functionName: 'quoteMint', args: [client.account.address, 10n] })).rejects.toThrow('Unknown settlement question')
		const unknownUniverse = await createLedger(9n, 1n)
		await expect(client.readContract({ ...target(), functionName: 'quoteMint', args: [unknownUniverse, 10n] })).rejects.toThrow('Unknown settlement universe')
		await getAnvilWindowEthereum().setBalance(address, 1_000n)
		expect(await client.readContract({ ...target(), functionName: 'quoteMint', args: [nativePool, 10n] })).toBe(10n)
		await mint(nativePool, 10n)
		await redeem(nativePool, 10n)
		expect(await client.getBalance({ address })).toBe(1_000n)
		expect(await collateralBalance(address)).toBe(0n)
		const outsider = createWriteClient(getAnvilWindowEthereum(), TEST_ADDRESSES[6])
		await expect(writeContractAndWait(outsider, () => outsider.writeContract({ ...target(), functionName: 'mint', args: [nativePool, 100n, 0] }))).rejects.toThrow('Only security pool')
	})

	test('a zero-collateral branch redeems its inherited claims for no collateral and never pays REP', async () => {
		const shares = 10n ** 18n
		await mint(nativePool, shares)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'replaceFeeStream', args: [nativePool, (shares - 1n) * 1_000_000_000n, 1, 0] }))
		// Capital checkpoints, collecting every fee, before the fork seals the collateral state.
		await serviceCheckpoint(0n, 1)
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'sealUniverse', args: [0n, 1] }))
		await writeContractAndWait(client, () => client.writeContract({ ...target(), functionName: 'createChildUniverse', args: [{ sourceUniverseId: 0n, childUniverseId: 1n, collateralFromParent: 0n, collateralFromAuction: 0n, auction: zeroAddress, nativeFeeStart: 1, fixedQuestionId: 0n, finalAfter: 0 }] }))
		const childPool = await createLedger(1n, 1n)
		expect((await client.readContract({ abi: claimLedgerArtifact.abi, address: claimLedger, functionName: 'totals', args: [2n] })).rawCash).toBe(0n)
		expect(await client.readContract({ ...target(), functionName: 'snapshotQuestion', args: [childPool] })).toMatchObject({ outcomeSupplyAttoShares: shares, questionCash: 0n })
		const recipientBefore = await collateralBalance(addressString(TEST_ADDRESSES[1]))
		await redeem(childPool, shares / 2n, 1)
		await redeem(childPool, shares / 2n, 1)
		expect(await collateralBalance(addressString(TEST_ADDRESSES[1]))).toBe(recipientBefore)
		expect(await client.readContract({ ...target(), functionName: 'snapshotQuestion', args: [childPool] })).toMatchObject({ outcomeSupplyAttoShares: 0n, questionCash: 0n })
		// Fees collected before the fork stay owed to the frozen source universe's ledger.
		expect(await owedCapitalFees(1n)).toBe(0n)
		await payCapitalFees(await owedCapitalFees())
		// Only the unit the empty branch did not receive is left, and it stays locked.
		expect(await collateralBalance(address)).toBe(1n)
	})
})
