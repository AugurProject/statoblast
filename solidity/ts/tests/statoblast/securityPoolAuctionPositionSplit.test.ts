import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { commitmentIndexCloneBindings } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { boundCloneInitCode } from '../../testSupport/boundClones'
import { deployContract } from '../../testSupport/deployContract'
import { test_statoblast_CommitmentIndexHarness_InspectableCommitmentIndex as artifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

const owner = (id: number) => addressString(BigInt(id) + 0x1000n)

describe('Statoblast: auction position materialization', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let outsider: WriteClient
	let address: Address
	const account = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'accountOf', args: [id] })
	const totals = async () => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'totals' }))]
	const validate = () => client.readContract({ abi: artifact.abi, address, functionName: 'validate', args: [0n] })
	const create = async (rep: bigint, commitment: bigint, price: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'create', args: [owner(1), rep, commitment, price] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const split = async (id: bigint, rep: bigint, commitment: bigint, receiver = owner(2)) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'moveRepairAuctionShare', args: [id, receiver, 0n, rep, commitment, 0n] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const credit = (eth: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'creditFees', args: [eth, 100n, 10n] }))
	const claim = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'claim', args: [id] }))
	const request = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'requestReduction', args: [id, 0n, 1n] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		outsider = createWriteClient(ethereum, TEST_ADDRESSES[1])
		const implementation = await deployContract(client, encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }))
		// The index binds its underwriter ledger and security multiplier; the test account plays the ledger.
		address = await deployContract(client, boundCloneInitCode(implementation, commitmentIndexCloneBindings({ underwriterLedger: client.account.address, securityMultiplierBps: 10_500n })))
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'initialize' }))
		await setBaselineSnapshot()
	})

	test('old fees remain claimable on an emptied source while new owners earn only future fees', async () => {
		const source = await create(1_000n, 100n, 10n)
		await credit(100n)
		const first = await split(source, 250n, 25n)
		expect(await account(source)).toMatchObject({ feesRawCollateral: 100n })
		expect(await account(first)).toMatchObject({ feesRawCollateral: 0n })
		await credit(100n)
		const last = await split(source, 750n, 75n)
		expect(await account(source)).toMatchObject({ rep: 0n, commitment: 0n, feesRawCollateral: 175n })
		expect(await account(last)).toMatchObject({ feesRawCollateral: 0n })
		await credit(100n)
		expect(await account(first)).toMatchObject({ feesRawCollateral: 50n })
		expect(await account(last)).toMatchObject({ feesRawCollateral: 75n })
		const claimable = await client.simulateContract({ abi: artifact.abi, address, functionName: 'claim', args: [source], account: client.account.address })
		expect([...claimable.result]).toEqual([0n, 175n, (await account(source)).commitment])
		await claim(source)
		expect(await account(source)).toMatchObject({ feesRawCollateral: 0n })
		expect(await totals()).toEqual([1_000n, 100n])
		await validate()
	})

	test('exact proportionality accepts overflowing intermediate products and rejects rounded shares', async () => {
		const rep = 2n ** 200n
		const commitment = 2n ** 180n
		const source = await create(rep, commitment, 123n)
		const receiver = await split(source, rep / 2n, commitment / 2n)
		expect(await account(receiver)).toMatchObject({ rep: rep / 2n, commitment: commitment / 2n, maxHealthyPrice: 123n })
		expect(await totals()).toEqual([rep, commitment])
		const indivisible = await create(10n, 6n, 9n)
		await expect(split(indivisible, 3n, 2n)).rejects.toThrow('Auction split must be proportional')
		await expect(split(indivisible, 4n, 2n)).rejects.toThrow('Auction split must be proportional')
		await expect(split(indivisible, 9n, 6n)).rejects.toThrow('Auction split must be proportional')
		expect(await account(indivisible)).toMatchObject({ rep: 10n, commitment: 6n })
		await validate()
	})

	test('authorization, nonzero amounts, active membership and sealed imports are required', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'initBatches', args: [1n, 2n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 0n, 0n, 0n] }))
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Commitment imports are open')
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'sealImports' }))
		await expect(writeContractAndWait(outsider, () => outsider.writeContract({ abi: artifact.abi, address, functionName: 'moveRepairAuctionShare', args: [1n, owner(2), 0n, 50n, 5n, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(split(99n, 50n, 5n)).rejects.toThrow('Unknown commitment position')
		await expect(split(1n, 0n, 5n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 50n, 0n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 101n, 10n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 100n, 11n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 50n, 5n, zeroAddress)).rejects.toThrow('Invalid commitment position')
		await request(1n)
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Auction position is not active')
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'tryExecuteReduction', args: [0n, 0n, 0n] }))
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Auction position is not active')
		const source = await create(100n, 10n, 10n)
		await split(source, 100n, 10n)
		await expect(split(source, 1n, 1n)).rejects.toThrow('Auction position is not active')
	})
})
