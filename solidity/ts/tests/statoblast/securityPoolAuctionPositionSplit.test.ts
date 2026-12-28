import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeDeployData, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { addressCloneBindings } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { boundCloneInitCode } from '../../testSupport/boundClones'
import { deployContract } from '../../testSupport/deployContract'
import { test_statoblast_CommitmentIndexHarness_CommitmentTreeValidator as validatorArtifact, test_statoblast_CommitmentIndexHarness_InspectableCommitmentIndex as artifact } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'

const owner = (id: number) => addressString(BigInt(id) + 0x1000n)

describe('Statoblast: auction position materialization preserves liquidation history', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let outsider: WriteClient
	let address: Address
	const account = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'accountOf', args: [id] })
	// The terms read demand from the ledger, which an ordinary account cannot answer. Return zero demand for this read only.
	const started = async (id: bigint) => {
		const setCode = (code: string) => getAnvilWindowEthereum().request({ method: 'anvil_setCode', params: [client.account.address, code] })
		await setCode('0x60206000f3')
		try {
			return BigInt((await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] }))[8])
		} finally {
			await setCode('0x')
		}
	}
	const startedAll = async (ids: readonly bigint[]) => {
		const starts: bigint[] = []
		for (const id of ids) starts.push(await started(id))
		return starts
	}
	const totals = async () => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'totals' }))]
	const validate = () => client.simulateContract({ abi: validatorArtifact.abi, address, functionName: 'validate' })
	const create = async (rep: bigint, commitment: bigint, price: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'create', args: [owner(1), rep, commitment, price] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const split = async (id: bigint, rep: bigint, commitment: bigint, receiver = owner(2)) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'moveRepairAuctionShare', args: [id, receiver, 0n, rep, commitment, 0n] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const observe = (price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'recordObservation', args: [price, price, 0n, zeroAddress, 0n] }))
	const credit = (eth: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'creditProportionalFees', args: [eth] }))
	const claim = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'claim', args: [id] }))
	const request = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'requestReduction', args: [id, 0n] }))

	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		outsider = createWriteClient(ethereum, TEST_ADDRESSES[1])
		const implementation = await deployContract(client, encodeDeployData({ abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` }))
		// The index binds its underwriter ledger as one ABI word; the test account plays the ledger.
		address = await deployContract(client, boundCloneInitCode(implementation, addressCloneBindings(client.account.address)))
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'initialize', args: [10_500n, 1n] }))
		await setBaselineSnapshot()
	})

	test('delayed partial and full materialization retain the first adverse observation', async () => {
		const source = await create(1_000n, 100n, 10n)
		await observe(10n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(11n)
		const distress = await started(source)
		expect(distress).toBeGreaterThan(0n)
		await getAnvilWindowEthereum().advanceTime(3_600n)
		await observe(12n)
		const first = await split(source, 250n, 25n)
		expect(await started(source)).toBe(distress)
		expect(await started(first)).toBe(distress)
		expect(await account(source)).toMatchObject({ rep: 750n, commitment: 75n, maxHealthyPrice: 10n })
		expect(await account(first)).toMatchObject({ owner: owner(2), rep: 250n, commitment: 25n, maxHealthyPrice: 10n })
		const last = await split(source, 750n, 75n)
		expect(await account(source)).toMatchObject({ rep: 0n, commitment: 0n, maxHealthyPrice: 10n })
		expect(await started(source)).toBe(0n)
		expect(await started(last)).toBe(distress)
		expect(await totals()).toEqual([1_000n, 100n])
		await validate()
	})

	test('a newly created auction position and its materialized owners begin distress only on their first new observation', async () => {
		await observe(20n)
		const source = await create(100n, 10n, 10n)
		await getAnvilWindowEthereum().advanceTime(100n)
		const receiver = await split(source, 50n, 5n)
		expect(await started(source)).toBe(0n)
		expect(await started(receiver)).toBe(0n)
		await observe(20n)
		const distress = (await client.getBlock()).timestamp
		expect(await started(source)).toBe(distress)
		expect(await started(receiver)).toBe(distress)
	})

	test('splits inherit the start of a short source and end the history of a recovered one', async () => {
		const low = await create(1_000n, 100n, 10n)
		const source = await create(1_000n, 100n, 20n)
		const high = await create(1_000n, 100n, 30n)
		await observe(0n)
		await observe(21n)
		await getAnvilWindowEthereum().advanceTime(100n)
		// Nobody can take over while the price has recovered.
		await observe(10n)
		await observe(21n)
		const distress = await started(source)
		const receiver = await split(source, 250n, 25n)
		expect(await startedAll([low, source, receiver, high])).toEqual([distress, distress, distress, 0n])
		await observe(0n)
		const later = await split(receiver, 100n, 10n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(31n)
		// The recoveries alone resolved nothing, so untouched positions keep their first start.
		// Splitting the fully backed receiver resolved it, and the new part starts with it.
		const first = (await client.getBlock()).timestamp
		expect(await startedAll([low, source, receiver, high, later])).toEqual([distress, distress, first, first, first])
		expect(await totals()).toEqual([3_000n, 300n])
		await validate()
	})

	test('raising the health price ends a liquidation only at full backing', async () => {
		const source = await create(100n, 10n, 10n)
		const replace = (price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'updatePosition', args: [source, 120n, 10n, price] }))
		await observe(11n)
		const distress = await started(source)
		expect(distress).toBeGreaterThan(0n)
		await observe(13n)
		await replace(12n)
		expect(await started(source)).toBe(distress)
		await replace(13n)
		expect(await started(source)).toBe(0n)
		await observe(14n)
		expect(await started(source)).toBe((await client.getBlock()).timestamp)
		await validate()
	})

	test('a split inherits the boundary left by a controller-certified recovery', async () => {
		const source = await create(100n, 10n, 10n)
		await observe(11n)
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'updatePosition', args: [source, 120n, 10n, 12n] }))
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(13n)
		const distress = await started(source)
		expect(distress).toBe((await client.getBlock()).timestamp)
		await getAnvilWindowEthereum().advanceTime(100n)
		const receiver = await split(source, 60n, 5n)
		expect(await started(source)).toBe(distress)
		expect(await started(receiver)).toBe(distress)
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
		expect([...claimable.result]).toEqual([175n, 0n])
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
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'beginImports' }))
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 0n, 0n] }))
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Commitment imports are open')
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'sealImports', args: [0n, 0n] }))
		await expect(writeContractAndWait(outsider, () => outsider.writeContract({ abi: artifact.abi, address, functionName: 'moveRepairAuctionShare', args: [1n, owner(2), 0n, 50n, 5n, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(split(99n, 50n, 5n)).rejects.toThrow('Unknown commitment position')
		await expect(split(1n, 0n, 5n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 50n, 0n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 101n, 10n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 100n, 11n)).rejects.toThrow('Invalid auction commitment split')
		await expect(split(1n, 50n, 5n, zeroAddress)).rejects.toThrow('Invalid commitment position')
		await request(1n)
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Auction position is not active')
		await writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'tryExecuteReduction', args: [0n, 0n, 0n, 0n] }))
		await expect(split(1n, 50n, 5n)).rejects.toThrow('Auction position is not active')
		const source = await create(100n, 10n, 10n)
		await split(source, 100n, 10n)
		await expect(split(source, 1n, 1n)).rejects.toThrow('Auction position is not active')
	})

	test('ordinary takeover split still grants the receiver fresh history', async () => {
		const source = await create(100n, 10n, 10n)
		await observe(0n)
		await observe(11n)
		const distress = await started(source)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(client, () =>
			client.writeContract({
				abi: artifact.abi,
				address,
				functionName: 'takeOver',
				args: [{ sourceId: source, receiverId: 0n, receiver: owner(2), epoch: 2n, cut: 0n, commitment: 5n, sourceDebitAttoRep: 50n, sourceMaxPrice: 10n, receiverPrincipalAttoRep: 50n, receiverMaxPrice: 10n, payoutAttoRep: 0n, reporterFeeAttoRep: 0n }],
			}),
		)
		const receiver = await client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
		expect(await started(source)).toBe(distress)
		expect(await started(receiver)).toBe(0n)
		await observe(11n)
		expect(await started(receiver)).toBe((await client.getBlock()).timestamp)
		expect(await started(source)).toBe(distress)
		await validate()
	})
})
