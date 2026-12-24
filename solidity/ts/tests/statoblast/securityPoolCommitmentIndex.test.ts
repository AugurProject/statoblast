import { beforeAll, describe, expect, test } from 'bun:test'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as artifact, test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact, test_statoblast_CommitmentIndexHarness_InspectableCommitmentIndex as inspectable } from '../../types/contractArtifact'
import { useIsolatedAnvilNode } from '../../testSupport/simulator/useIsolatedAnvilNode'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { addressString } from '../../testSupport/simulator/utils/bigint'
import { setupTestAccounts } from '../../testSupport/simulator/utils/utilities'
import { deployCommitmentIndexHarness } from './securityPoolCommitmentIndexHarness'

const owner = (id: number) => addressString(BigInt(id) + 0x1000n)

describe('Statoblast: exact shared commitment and reduction index', () => {
	const { getAnvilWindowEthereum, setBaselineSnapshot } = useIsolatedAnvilNode()
	let client: WriteClient
	let address: Address
	let harness: Address
	const account = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'accountOf', args: [id] })
	const eligible = (price: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitment', args: [price] })
	const totals = async () => [...(await client.readContract({ abi: artifact.abi, address, functionName: 'totals' }))]
	const validate = () => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'validateAll' })
	const create = async (rep: bigint, commitment: bigint, price: bigint, holder = owner(1)) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'create', args: [holder, rep, commitment, price] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	const replace = (id: bigint, rep: bigint, commitment: bigint, price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'updatePosition', args: [id, rep, commitment, price] }))
	const request = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'request', args: [id] }))
	const requestPartial = (id: bigint, targetCommitment: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestPartial', args: [id, targetCommitment] }))
	const observe = (price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservation', args: [price] }))
	const liquidationStarted = async (id: bigint) => BigInt(await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationStarted', args: [id] }))
	const credit = (eth: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'credit', args: [eth] }))
	// Simulate each owner's independent claim in this accounting-only harness.
	// The custody-ledger tests separately enforce real owner authorization.
	// Exits are checked after REP loses the 20% safety buffer. Tests here name the coverage price an exit is checked at.
	const acceptedPrice = (coveragePrice: bigint) => (coveragePrice * 4n) / 5n
	const tryExecuteReduction = async (price: bigint, demand: bigint) => {
		const count = await client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
		const pending = []
		for (let id = 1n; id <= count; id++) {
			const position = await account(id)
			if (position.batch !== 0n && position.commitment !== 0n) pending.push({ id, order: await client.readContract({ abi: artifact.abi, address, functionName: 'reductionOrder', args: [id] }) })
		}
		pending.sort((a, b) => {
			if (a.order < b.order) return -1
			return a.order > b.order ? 1 : 0
		})
		let hash
		for (const entry of pending) {
			const preview = await client.readContract({ abi: artifact.abi, address, functionName: 'previewReduction', args: [entry.id, acceptedPrice(price), demand] })
			if (preview.status === 5n) hash = await tryExecutePositionReduction(entry.id, price, demand)
		}
		if (hash !== undefined) return hash
		const first = pending[0]
		return first === undefined ? writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecuteReduction', args: [price, demand] })) : tryExecutePositionReduction(first.id, price, demand)
	}
	const tryExecutePositionReduction = (id: bigint, price: bigint, demand: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecutePositionReduction', args: [id, acceptedPrice(price), demand] }))
	const claim = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'claim', args: [id] }))
	const split = async (id: bigint, rep: bigint, commitment: bigint, oldPrice: bigint, newPrice: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToNewPosition', args: [id, owner(2), rep, commitment, oldPrice, newPrice, 0n] }))
		return client.readContract({ abi: artifact.abi, address, functionName: 'lastPositionId' })
	}
	beforeAll(async () => {
		const ethereum = getAnvilWindowEthereum()
		await setupTestAccounts(ethereum)
		client = createWriteClient(ethereum, TEST_ADDRESSES[0])
		const deployment = await deployCommitmentIndexHarness(client)
		harness = deployment.harness
		address = deployment.index
		await setBaselineSnapshot()
	})

	test('exact boundary prices, identical thresholds and full-width keys select only healthy commitments', async () => {
		const maximum = 2n ** 256n - 1n
		await create(5n, 5n, 0n)
		await create(11n, 11n, 10n)
		await create(17n, 17n, 10n)
		await create(23n, 23n, maximum)
		expect(await totals()).toEqual([56n, 56n])
		expect(await eligible(0n)).toBe(56n)
		expect(await eligible(1n)).toBe(51n)
		expect(await eligible(10n)).toBe(51n)
		expect(await eligible(11n)).toBe(23n)
		expect(await eligible(maximum)).toBe(23n)
		await replace(2n, 11n, 11n, maximum)
		await replace(3n, 0n, 0n, 0n)
		expect(await eligible(10n)).toBe(34n)
		expect(await eligible(maximum)).toBe(34n)
		expect(await totals()).toEqual([39n, 39n])
	})

	test('non-dividing fees round down on the left both before and after the tree is touched', async () => {
		const left = await create(10n, 1n, 10n)
		const right = await create(20n, 2n, 20n)
		await credit(5n)
		const fees = async () => [(await account(left)).feesRawCollateral, (await account(right)).feesRawCollateral]
		expect(await fees()).toEqual([1n, 4n])
		await replace(left, 10n, 1n, 10n)
		expect(await fees()).toEqual([1n, 4n])
	})

	test.each([2n, 3n, 4n])('a new receiver inherits a residual target of %s against minimum 3', async residual => {
		const source = await create(100n, 10n, 20n)
		await requestPartial(source, 3n + residual)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToNewPosition', args: [source, owner(2), 70n, 7n, 20n, 20n, 3n] }))
		expect((await account(2n)).targetCommitment).toBe(residual < 3n ? 0n : residual)
	})

	test('an existing receiver keeps a combined reduction target at the economic minimum', async () => {
		const source = await create(100n, 10n, 20n)
		const receiver = await create(100n, 10n, 20n, owner(2))
		await requestPartial(source, 6n)
		await request(receiver)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [source, receiver, 70n, 7n, 20n, 20n, 3n] }))
		expect((await account(receiver)).targetCommitment).toBe(3n)
	})

	test('historical underwriting fees never enter new positions or move to takeover receivers', async () => {
		await create(100n, 10n, 20n)
		await create(200n, 20n, 10n)
		await credit(90n)
		await create(400n, 40n, 20n)
		await credit(210n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 60n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 120n })
		expect(await account(3n)).toMatchObject({ feesRawCollateral: 120n })
		const receiver = await split(1n, 50n, 5n, 20n, 20n)
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 60n })
		expect(await account(receiver)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 0n })
		await credit(140n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 70n })
		expect(await account(receiver)).toMatchObject({ feesRawCollateral: 10n })
		await claim(1n)
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 0n })
		await claim(1n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [1n] })).toBe(70n)
	})

	test('owner claims retain deferred fees and release only fully reserved healthy reductions, retains deferred fees and releases only healthy spare capacity', async () => {
		await create(100n, 10n, 30n)
		await create(200n, 20n, 20n)
		await create(300n, 30n, 5n)
		for (const id of [1n, 2n, 3n]) await request(id)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [10n] })).toBe(0n)
		expect(await eligible(10n)).toBe(30n)
		await credit(120n)
		await tryExecuteReduction(10n, 25n)
		expect(await totals()).toEqual([600n, 60n])
		expect(await eligible(10n)).toBe(30n)
		expect(await account(1n)).toMatchObject({ rep: 100n, commitment: 10n, releasedRep: 0n, feesRawCollateral: 20n })
		await validate()
		await tryExecuteReduction(10n, 26n)
		expect(await totals()).toEqual([600n, 60n])
		await tryExecuteReduction(10n, 0n)
		expect(await totals()).toEqual([0n, 0n])
		let rep = 0n
		let eth = 0n
		for (const id of [3n, 1n, 2n]) {
			const before = await account(id)
			expect(before.commitment).toBe(0n)
			rep += before.releasedRep
			eth += before.feesRawCollateral
			await claim(id)
			expect(await account(id)).toMatchObject({ releasedRep: 0n, feesRawCollateral: 0n })
		}
		expect([rep, eth]).toEqual([600n, 120n])
	})

	test('partial owner reduction retains all collateral until its remaining commitment is closed', async () => {
		const id = await create(99n, 9n, 11n)
		await requestPartial(id, 5n)
		await credit(9n)
		await tryExecuteReduction(11n, 5n)
		expect(await account(id)).toMatchObject({ rep: 99n, commitment: 5n, releasedRep: 0n, feesRawCollateral: 9n })
		expect(await totals()).toEqual([99n, 5n])
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releasedRep' })).toBe(0n)
		// The ledger rekeys just this boundary owner after its commitment falls.
		await replace(id, 99n, 5n, 19n)
		expect(await eligible(19n)).toBe(5n)
		expect(await eligible(20n)).toBe(0n)
		await credit(10n)
		await claim(id)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidRep', args: [id] })).toBe(0n)
		await request(id)
		await tryExecuteReduction(19n, 0n)
		expect(await account(id)).toMatchObject({ rep: 0n, commitment: 0n, releasedRep: 99n })
		await claim(id)
		await claim(id)
		expect(await totals()).toEqual([0n, 0n])
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidRep', args: [id] })).toBe(99n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [id] })).toBe(19n)
		await validate()
	})

	test('a partially backed reduction charges only the support lost below the target', async () => {
		const unit = 10n ** 18n
		const id = await create(105n, 100n, unit)
		await requestPartial(id, 40n)
		// At twice the initial price, 50 of 100 units remain backed. The
		// requested reduction removes 60 nominal units and 10 backed units.
		const preview = (demand: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'previewReduction', args: [id, acceptedPrice(2n * unit), demand] })
		expect(await preview(41n)).toMatchObject({ status: 4n, healthyCommitment: 50n, spareCommitment: 9n, commitmentReduction: 60n })
		expect(await preview(40n)).toMatchObject({ status: 5n, healthyCommitment: 50n, spareCommitment: 10n, commitmentReduction: 60n })
		expect(await account(id)).toMatchObject({ commitment: 100n, targetCommitment: 40n })
	})

	test('targeted reduction stops at the requested commitment and restores its retained backing to active capacity', async () => {
		const id = await create(100n, 10n, 20n)
		await credit(10n)
		await requestPartial(id, 6n)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(6n)
		await tryExecuteReduction(20n, 8n)
		expect(await account(id)).toMatchObject({ rep: 100n, commitment: 10n, feesRawCollateral: 10n })
		expect((await account(id)).batch).not.toBe(0n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ rep: 100n, commitment: 6n, batch: 0n, releasedRep: 0n })
		await tryExecuteReduction(20n, 0n)
		expect(await totals()).toEqual([100n, 6n])
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(6n)
		await credit(6n)
		expect(await account(id)).toMatchObject({ feesRawCollateral: 16n })
		await validate()
	})

	test.each([true, false])('only the batch retaining commitment contributes its healthy targets (older=%s)', async older => {
		const healthy = await create(100n, 10n, 20n)
		const empty = await create(0n, 10n, 0n)
		const partial = () => requestPartial(healthy, 6n)
		const full = () => request(empty)
		await (older ? partial() : full())
		await tryExecutePositionReduction(older ? healthy : empty, 10n, 20n)
		await (older ? full() : partial())
		expect((await account(healthy)).batch).not.toBe((await account(empty)).batch)
		// Nominal requests exceed backing. Only the six retained units less
		// the one-unit rounding allowance for the unsupported exit are available.
		expect(await eligible(10n)).toBe(10n)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [10n] })).toBe(5n)
		await validate()
	})

	test('individual claims preserve fees and residual commitments across older and newer batches', async () => {
		await create(100n, 10n, 100n)
		await create(200n, 20n, 80n)
		await create(300n, 30n, 60n)
		await create(400n, 40n, 5n)
		await request(1n)
		await requestPartial(2n, 12n)
		await requestPartial(3n, 10n)
		await request(4n)
		await credit(100n)
		await tryExecutePositionReduction(1n, 10n, 0n)
		await tryExecutePositionReduction(2n, 10n, 0n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 100n, feesRawCollateral: 10n })
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 12n, rep: 200n, feesRawCollateral: 20n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, rep: 300n })
		expect(await account(4n)).toMatchObject({ commitment: 40n, rep: 400n })
		await validate()
		await create(100n, 10n, 1_000n)
		await request(5n)
		const newerBatch = (await account(5n)).batch
		expect(newerBatch).not.toBe((await account(3n)).batch)
		await tryExecutePositionReduction(3n, 10n, 0n)
		expect(await account(3n)).toMatchObject({ batch: 0n, commitment: 10n, rep: 300n, feesRawCollateral: 30n })
		expect(await account(5n)).toMatchObject({ batch: newerBatch, commitment: 10n })
		await validate()
		await tryExecutePositionReduction(4n, 10n, 0n)
		await tryExecutePositionReduction(5n, 10n, 0n)
		expect(await account(4n)).toMatchObject({ commitment: 0n, releasedRep: 400n, feesRawCollateral: 40n })
		expect(await account(5n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await totals()).toEqual([500n, 22n])
		await credit(22n)
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 32n })
		expect(await account(3n)).toMatchObject({ feesRawCollateral: 40n })
		await validate()
	})

	test('an unhealthy partial frontier can reduce without consuming any healthy backing', async () => {
		await create(100n, 10n, 20n)
		await create(100n, 10n, 5n)
		await requestPartial(2n, 4n)
		await tryExecuteReduction(10n, 10n)
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 4n, rep: 100n, releasedRep: 0n })
		expect(await eligible(10n)).toBe(10n)
		expect(await totals()).toEqual([200n, 14n])
		await validate()
	})

	test('partial request validation never leaves a reduction frontier on active backing', async () => {
		const id = await create(100n, 10n, 20n)
		await expect(requestPartial(id, 10n)).rejects.toThrow('Reduction must lower commitment')
		await expect(requestPartial(id, 11n)).rejects.toThrow('Reduction must lower commitment')
		await requestPartial(id, 6n)
		expect(await account(id)).toMatchObject({ targetCommitment: 6n })
		await expect(requestPartial(id, 4n)).rejects.toThrow('Position is not active')
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		expect(await totals()).toEqual([100n, 6n])
		await requestPartial(id, 4n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 4n, targetCommitment: 0n })
		await validate()
	})

	test('partial requests enforce the configured minimum on both reduction and residual while allowing complete dust exits', async () => {
		const first = await create(100n, 10n, 20n)
		const requestWithMinimum = (id: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requestWithMinimum', args: [id, remaining, 2n] }))
		await expect(requestWithMinimum(first, 9n)).rejects.toThrow('Reduction below economic minimum')
		await expect(requestWithMinimum(first, 1n)).rejects.toThrow('Reduction below economic minimum')
		await requestWithMinimum(first, 2n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(first)).toMatchObject({ batch: 0n, commitment: 2n, targetCommitment: 0n })
		const dust = await create(10n, 1n, 20n)
		await requestWithMinimum(dust, 0n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(dust)).toMatchObject({ commitment: 0n, releasedRep: 10n })
		await validate()
	})

	test('forced commitment reductions reactivate a partial position only after its residual goal is reached', async () => {
		const id = await create(100n, 10n, 20n)
		await requestPartial(id, 6n)
		await tryExecuteReduction(20n, 10n)
		const batch = (await account(id)).batch
		await replace(id, 100n, 8n, 25n)
		expect(await account(id)).toMatchObject({ batch, commitment: 8n, targetCommitment: 6n })
		await replace(id, 100n, 5n, 40n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 5n, targetCommitment: 0n })
		await tryExecuteReduction(20n, 0n)
		expect(await totals()).toEqual([100n, 5n])
		await validate()
	})

	test('takeover merges transfer queued exits first and conserve both residual goals and old fees', async () => {
		await create(100n, 10n, 20n)
		await create(100n, 10n, 20n, owner(2))
		await credit(200n)
		await requestPartial(1n, 6n)
		await requestPartial(2n, 7n)
		await tryExecuteReduction(20n, 20n)
		const batch = (await account(1n)).batch
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [1n, 2n, 50n, 5n, 20n, 20n, 0n] }))
		expect(await account(1n)).toMatchObject({ batch: 0n, rep: 50n, commitment: 5n, targetCommitment: 0n, feesRawCollateral: 100n })
		expect(await account(2n)).toMatchObject({ batch, rep: 150n, commitment: 15n, targetCommitment: 8n, feesRawCollateral: 100n })
		expect(await totals()).toEqual([200n, 20n])
		await tryExecuteReduction(20n, 0n)
		expect(await account(2n)).toMatchObject({ batch: 0n, rep: 150n, commitment: 8n, targetCommitment: 0n })
		expect(await totals()).toEqual([200n, 13n])
		await credit(13n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 105n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 108n })
		await validate()
	})

	test('takeover splits preserve inherited residual dust and the source batch without enlarging its exit request', async () => {
		const source = await create(100n, 10n, 20n)
		await credit(100n)
		await requestPartial(source, 6n)
		await tryExecuteReduction(20n, 10n)
		const batch = (await account(source)).batch
		const fullExit = await split(source, 20n, 2n, 20n, 20n)
		expect(await account(source)).toMatchObject({ batch, commitment: 8n, targetCommitment: 6n })
		expect(await account(fullExit)).toMatchObject({ batch, commitment: 2n, targetCommitment: 0n })
		const partialExit = await split(source, 30n, 3n, 20n, 20n)
		expect(await account(source)).toMatchObject({ batch: 0n, commitment: 5n, targetCommitment: 0n, feesRawCollateral: 100n })
		expect(await account(partialExit)).toMatchObject({ batch, commitment: 3n, targetCommitment: 1n, feesRawCollateral: 0n })
		await tryExecutePositionReduction(partialExit, 20n, 0n)
		expect(await account(partialExit)).toMatchObject({ batch: 0n, commitment: 1n, targetCommitment: 0n })
		expect(await account(fullExit)).toMatchObject({ batch, commitment: 2n })
		await tryExecutePositionReduction(fullExit, 20n, 0n)
		expect(await account(fullExit)).toMatchObject({ commitment: 0n, releasedRep: 20n })
		expect(await totals()).toEqual([80n, 6n])
		await validate()
	})

	test.each([64n, 512n])('servicing %s partial requests changes one boundary with bounded gas', async count => {
		for (let i = 0n; i < count; i += 8n) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createPartial', args: [8n, 100n, 20n, 10n, 10n] }))
		await credit(count * 20n)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [10n] })).toBe(count * 10n)
		const hash = await tryExecutePositionReduction(count, 10n, 0n)
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		expect(gas).toBeLessThan(1_500_000n)
		expect(await totals()).toEqual([count * 100n, count * 20n - 10n])
		expect(await account(count)).toMatchObject({ batch: 0n, commitment: 10n, rep: 100n, targetCommitment: 0n, feesRawCollateral: 20n })
		expect(await account(count - 1n)).toMatchObject({ commitment: 20n, targetCommitment: 10n, feesRawCollateral: 20n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [10n] })).toBe(count * 10n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releasedRep' })).toBe(0n)
		await validate()
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ partialOwners: count, partialServiceGas: gas })
	})

	test.each([64n, 512n])('a targeted exit completes without processing %s earlier partial requests when their reductions remain reserved', async count => {
		for (let i = 0n; i < count; i += 8n) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createPartial', args: [8n, 100n, 20n, 10n, 10n] }))
		await tryExecuteReduction(10n, count * 20n)
		const target = await create(100n, 20n, 20n)
		await request(target)
		await credit((count + 1n) * 20n)
		const hash = await tryExecutePositionReduction(target, 10n, count * 10n)
		expect(await account(target)).toMatchObject({ commitment: 0n, releasedRep: 100n, feesRawCollateral: 20n })
		expect(await account(count)).toMatchObject({ commitment: 20n, targetCommitment: 10n })
		expect(await totals()).toEqual([count * 100n, count * 20n])
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		expect(gas).toBeLessThan(750_000n)
		await claim(target)
		await claim(target)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidRep', args: [target] })).toBe(100n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [target] })).toBe(20n)
		await validate()
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ targetedPartialPredecessors: count, targetedServiceGas: gas })
	})

	test('targeted execution reserves earlier same-batch exits and completes a residual goal only in full', async () => {
		await create(50n, 5n, 30n)
		await create(100n, 10n, 20n)
		await create(50n, 5n, 10n)
		await request(1n)
		await requestPartial(2n, 6n)
		await request(3n)
		await credit(20n)
		await tryExecutePositionReduction(2n, 5n, 12n)
		expect(await account(2n)).toMatchObject({ commitment: 10n, targetCommitment: 6n })
		await tryExecutePositionReduction(2n, 5n, 11n)
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 6n, rep: 100n, targetCommitment: 0n, feesRawCollateral: 10n })
		expect(await account(1n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await totals()).toEqual([200n, 16n])
		await tryExecuteReduction(5n, 11n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
		await validate()
	})

	test('repeated targeted calls cannot gain priority by partially reducing and rekeying a later request', async () => {
		await create(20n, 10n, 2_000n)
		await create(19n, 10n, 1_900n)
		await requestPartial(1n, 2n)
		await request(2n)
		for (let attempt = 0; attempt < 3; attempt++) {
			await tryExecutePositionReduction(2n, 1_000n, 8n)
			expect(await account(1n)).toMatchObject({ commitment: 10n, targetCommitment: 2n })
			expect(await account(2n)).toMatchObject({ commitment: 10n, maxHealthyPrice: 1_900n })
		}
		await tryExecuteReduction(1_000n, 8n)
		expect(await account(1n)).toMatchObject({ batch: 0n, commitment: 2n, targetCommitment: 0n })
		await tryExecutePositionReduction(2n, 1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecuteReduction(1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecutePositionReduction(2n, 1_000n, 2n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 19n })
		expect(await totals()).toEqual([20n, 2n])
		await validate()
	})

	test('an unhealthy targeted residual finishes only when earlier healthy reductions remain fully reserved', async () => {
		await create(50n, 5n, 30n)
		await create(100n, 10n, 20n)
		await create(100n, 10n, 5n)
		await request(2n)
		await requestPartial(3n, 4n)
		await tryExecutePositionReduction(3n, 10n, 7n)
		expect(await account(3n)).toMatchObject({ commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(3n, 10n, 5n)
		expect(await account(3n)).toMatchObject({ batch: 0n, commitment: 4n, rep: 100n, targetCommitment: 0n, releasedRep: 0n })
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		expect(await eligible(10n)).toBe(15n)
		await tryExecuteReduction(10n, 5n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await totals()).toEqual([150n, 9n])
		await validate()
	})

	test('targeted execution leaves active positions and underfunded demand untouched', async () => {
		const id = await create(100n, 10n, 20n)
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 10n, rep: 100n, targetCommitment: 0n, releasedRep: 0n })
		await requestPartial(id, 6n)
		await tryExecutePositionReduction(id, 20n, 11n)
		expect(await account(id)).toMatchObject({ commitment: 10n, targetCommitment: 6n })
		await tryExecutePositionReduction(id, 20n, 6n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		await validate()
	})

	test('queued backing cannot absorb rounding left over from active positions with zero support', async () => {
		const price = 10n ** 18n
		await create(11n, 10n, price)
		for (let i = 0; i < 3; i++) await create(1n, 10n, 0n)
		const exiting = await create(6n, 10n, price / 2n)
		await request(exiting)
		// 10 fully backed + 5 queued - 3 pooled rounding units. Exiting costs 5.
		expect(await eligible(price)).toBe(12n)
		const limit = await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [price] })
		expect(limit).toBe(7n)
		await tryExecutePositionReduction(exiting, price, limit)
		expect((await account(exiting)).commitment).toBe(0n)
	})

	test('new-demand capacity includes healthy retained commitments from both batches without borrowing their queued reductions', async () => {
		await create(50n, 5n, 15n)
		await create(100n, 10n, 10n)
		await create(200n, 20n, 20n)
		await create(300n, 30n, 30n)
		await requestPartial(2n, 3n)
		await requestPartial(3n, 7n)
		await request(4n)
		await tryExecuteReduction(0n, 65n)
		await create(400n, 40n, 40n)
		await requestPartial(5n, 11n)
		expect((await account(5n)).batch).not.toBe((await account(2n)).batch)
		for (const [price, expected] of [
			[0n, 26n],
			[11n, 22n],
			[16n, 17n],
			[21n, 9n],
			[41n, 0n],
		]) {
			if (price === undefined || expected === undefined) throw new Error('Missing retained-capacity expectation')
			expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe(expected)
		}
		expect(await totals()).toEqual([1_050n, 105n])
		expect(await eligible(0n)).toBe(105n)
		await validate()
	})

	test('zero backing earns no new fees without losing earlier deferred fees and all covered income reaches backed owners', async () => {
		await credit(2n)
		await create(100n, 2n, 20n)
		await create(100n, 1n, 5n)
		await credit(3n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 2n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 1n })
		await observe(10n)
		expect(await eligible(10n)).toBe(2n)
		await credit(12n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 14n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 1n })
		await observe(30n)
		expect(await eligible(30n)).toBe(0n)
		await credit(6n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 14n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 1n })
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' })).toBe(8n)
	})

	test('queued commitments earn until exit to the extent backed', async () => {
		await create(100n, 10n, 20n)
		await requestPartial(1n, 4n)
		await tryExecuteReduction(10n, 10n)
		await create(100n, 20n, 5n)
		await request(2n)
		await create(100n, 30n, 15n)
		await observe(10n)
		expect((await account(1n)).batch).toBe(1n)
		expect((await account(2n)).batch).toBe(2n)
		expect((await account(3n)).batch).toBe(0n)
		expect(await eligible(10n)).toBe(40n)
		await credit(120n)
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 30n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 0n })
		expect(await account(3n)).toMatchObject({ feesRawCollateral: 90n })
		await tryExecutePositionReduction(1n, 10n, 0n)
		await tryExecutePositionReduction(2n, 10n, 0n)
		// The zero-backed position can exit in full once earlier reductions
		// have cleared. Only the remaining 34 units earn the next credit.
		await credit(34n)
		expect(await account(1n)).toMatchObject({ commitment: 4n, feesRawCollateral: 34n })
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 100n, feesRawCollateral: 0n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, feesRawCollateral: 120n })
	})

	test('recycled capital cannot refill the closed batch or jump its residual commitment', async () => {
		await create(100n, 10n, 30n)
		await create(100n, 10n, 20n)
		await request(1n)
		await request(2n)
		await tryExecuteReduction(10n, 15n)
		const originalBatch = (await account(1n)).batch
		await expect(replace(1n, 100n, 11n, 30n)).rejects.toThrow('Closed reduction commitment cannot increase')
		await create(500n, 5n, 100n)
		await request(3n)
		expect((await account(3n)).batch).not.toBe(originalBatch)
		await tryExecuteReduction(10n, 15n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
		const receiver = await split(2n, 50n, 5n, 20n, 90n)
		expect((await account(receiver)).batch).toBe(originalBatch)
		await create(500n, 5n, 100n)
		await tryExecuteReduction(10n, 15n)
		expect(await account(receiver)).toMatchObject({ commitment: 5n })
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
	})

	test('old closed claims survive many later batches and repeated near-total reductions', async () => {
		const amount = 10n ** 30n
		await create(amount, amount, 100n)
		await request(1n)
		await credit(101n)
		await tryExecuteReduction(100n, 0n)
		for (let i = 0; i < 12; i++) {
			const id = await create(amount, amount, 100n)
			if (i === 0) await requestPartial(id, 1n)
			else await request(id)
			await tryExecuteReduction(100n, 1n)
		}
		expect(await totals()).toEqual([amount, 1n])
		expect(await account(1n)).toMatchObject({ rep: 0n, commitment: 0n, releasedRep: amount, feesRawCollateral: 101n })
		const hash = await claim(1n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(500_000n)
	})

	test('#1326 a top-up reprioritizes full exits within the same batch', async () => {
		await create(100n, 10n, 10n)
		await create(200n, 10n, 20n, owner(2))
		await create(300n, 10n, 30n, owner(3))
		await request(1n)
		await request(2n)
		expect((await account(1n)).batch).toBe((await account(2n)).batch)
		await replace(1n, 400n, 10n, 40n)
		await tryExecuteReduction(1n, 20n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 400n })
		expect(await account(2n)).toMatchObject({ commitment: 10n, rep: 200n })
		await validate()
	})

	test('#1255 active takeover receivers accept a queued source without inheriting its reduction', async () => {
		await create(100n, 10n, 20n)
		await create(200n, 20n, 20n, owner(2))
		await request(1n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [1n, 2n, 50n, 5n, 20n, 20n, 0n] }))
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n })
		expect(await account(2n)).toMatchObject({ rep: 250n, commitment: 25n, batch: 0n, targetCommitment: 0n })
		expect(await totals()).toEqual([300n, 30n])
	})

	test('a queued transfer moves only the excess target and requeues the receiver behind intervening requests', async () => {
		const source = await create(1_000n, 100n, 20n)
		const receiver = await create(500n, 50n, 20n, owner(2))
		const waiting = await create(100n, 10n, 20n, owner(3))
		await requestPartial(source, 70n)
		await requestPartial(receiver, 20n)
		await request(waiting)
		const preview = (id: bigint) => client.readContract({ abi: artifact.abi, address, functionName: 'previewReduction', args: [id, acceptedPrice(20n), 0n] })
		expect((await preview(waiting)).queuedAheadCommitment).toBe(60n)

		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [source, receiver, 600n, 60n, 20n, 20n, 0n] }))

		// The source keeps all 40 remaining. Its other 30 retained units follow the transfer.
		expect(await account(source)).toMatchObject({ batch: 0n, commitment: 40n })
		expect(await account(receiver)).toMatchObject({ commitment: 110n, targetCommitment: 50n })
		expect((await preview(waiting)).queuedAheadCommitment).toBe(0n)
		expect(await preview(receiver)).toMatchObject({ commitmentReduction: 60n, queuedAheadCommitment: 10n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(90n)
	})

	test('existing takeover recipients retain batch and each original fee entitlement', async () => {
		await create(100n, 10n, 20n)
		await create(200n, 20n, 20n, owner(2))
		await request(1n)
		await request(2n)
		await tryExecuteReduction(20n, 30n)
		await credit(300n)
		const batch = (await account(1n)).batch
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [1n, 2n, 50n, 5n, 20n, 20n, 0n] }))
		expect(await totals()).toEqual([300n, 30n])
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 100n, batch })
		expect(await account(2n)).toMatchObject({ rep: 250n, commitment: 25n, feesRawCollateral: 200n, batch })
		await create(100n, 10n, 20n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [1n, 3n, 50n, 5n, 20n, 20n, 0n] }))
		expect(await account(3n)).toMatchObject({ rep: 150n, commitment: 15n, batch: 0n, targetCommitment: 0n, feesRawCollateral: 0n })
		// Active commitment may never gain priority by entering a closed receiver batch.
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [3n, 2n, 50n, 5n, 20n, 20n, 0n] }))).rejects.toThrow('Commitment batches differ')
	})

	test('fee budget conservation survives point changes, rekeys and reduction with one-base-unit rounding', async () => {
		for (let i = 1; i <= 12; i++) await create(BigInt(i * 10), BigInt(i), BigInt(i))
		let fundedEth = 0n
		for (let step = 0; step < 25; step++) {
			const eth = BigInt((step % 5) + 1)
			await credit(eth)
			fundedEth += eth
			if (step % 3 === 0) await claim(BigInt((step % 12) + 1))
			if (step === 10) await replace(1n, 10n, 1n, 20n)
			if (step === 15) await request(5n)
			if (step === 19) await tryExecuteReduction(1n, 70n)
		}
		let accountedEth = 0n
		for (let i = 1; i <= 12; i++) {
			const id = BigInt(i)
			const state = await account(id)
			accountedEth += state.feesRawCollateral + (await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [id] }))
		}
		expect(accountedEth).toBe(fundedEth)
	})

	test('equal-health positions retain exact claims with bounded individual reduction gas', async () => {
		for (let i = 0; i < 8; i++) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createIdentical', args: [8n, 3n, 2n, 10n, true] }))
		expect(await eligible(10n)).toBe(128n)
		await credit(127n)
		const hash = await tryExecuteReduction(10n, 0n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(1_500_000n)
		let rep = 0n
		let eth = 0n
		for (let id = 1n; id <= 64n; id++) {
			const state = await account(id)
			rep += state.releasedRep
			eth += state.feesRawCollateral
		}
		expect([rep, eth]).toEqual([192n, 127n])
	})

	test('mixed full-width rekeys and exact fee funding agree with a naive live ledger', async () => {
		type Entry = { id: bigint; rep: bigint; commitment: bigint; price: bigint; createdAfter: number }
		const entries: Entry[] = []
		const observations: { price: bigint; timestamp: bigint }[] = []
		// The first report of the current uninterrupted run above the threshold.
		const expectedStart = (entry: Entry) => {
			let started = 0n
			for (const report of observations.slice(entry.createdAfter)) {
				if (report.price <= entry.price) started = 0n
				else if (started === 0n) started = report.timestamp
			}
			return started
		}
		let seed = 19n
		let fundedEth = 0n
		for (let step = 0; step < 80; step++) {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
			const price = (seed % 101n) << BigInt(step % 192)
			const commitment = (seed % 97n) + 1n
			const rep = commitment * 7n
			if (step < 20 || step % 5 === 0) {
				const id = await create(rep, commitment, price)
				entries.push({ id, rep, commitment, price, createdAfter: observations.length })
			} else {
				const entry = entries[Number(seed % BigInt(entries.length))]
				if (entry === undefined) throw new Error('Missing commitment model entry')
				await replace(entry.id, rep, commitment, price)
				Object.assign(entry, { rep, commitment, price })
			}
			const cutoff = step % 2 === 0 ? price : 0n
			expect(await eligible(cutoff)).toBe(entries.reduce((sum, entry) => sum + (entry.price >= cutoff ? entry.commitment : 0n), 0n))
			expect(await totals()).toEqual([entries.reduce((sum, entry) => sum + entry.rep, 0n), entries.reduce((sum, entry) => sum + entry.commitment, 0n)])
			await validate()
			for (const entry of entries) expect(await liquidationStarted(entry.id)).toBe(expectedStart(entry))
			if (step % 3 === 0) {
				await getAnvilWindowEthereum().advanceTime(1n)
				await observe(cutoff)
				observations.push({ price: cutoff, timestamp: (await client.getBlock()).timestamp })
			}
			if (step % 7 === 0) {
				const eth = (seed % 101n) + 1n
				await credit(eth)
				fundedEth += eth
			}
		}
		let actualEth = 0n
		for (const entry of entries) {
			const state = await account(entry.id)
			expect(await liquidationStarted(entry.id)).toBe(expectedStart(entry))
			expect(state).toMatchObject({ rep: entry.rep, commitment: entry.commitment, maxHealthyPrice: entry.price })
			actualEth += state.feesRawCollateral
		}
		expect(actualEth + (await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' }))).toBe(fundedEth)
	})

	test('adversarial full-width health prefixes have bounded point and fee gas', async () => {
		for (let i = 0; i < 256; i += 16) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 16n, false] }))
		const creditHash = await credit(256n)
		const creditGas = (await client.waitForTransactionReceipt({ hash: creditHash })).gasUsed
		expect(creditGas).toBeLessThan(750_000n)
		const secondCreditHash = await credit(255n)
		const secondCreditGas = (await client.waitForTransactionReceipt({ hash: secondCreditHash })).gasUsed
		expect(secondCreditGas).toBeLessThan(750_000n)
		const claimHash = await claim(1n)
		const claimGas = (await client.waitForTransactionReceipt({ hash: claimHash })).gasUsed
		expect(claimGas).toBeLessThan(750_000n)
		const replaceHash = await replace(1n, 10n, 1n, 0n)
		expect((await client.waitForTransactionReceipt({ hash: replaceHash })).gasUsed).toBeLessThan(1_000_000n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ creditGas, secondCreditGas, claimGas })
	})

	test('768 adversarial full-width keys fit a composed three-registry checkpoint and owner settlement', async () => {
		for (let group = 0; group < 3; group++) {
			for (let i = 0; i < 256; i += 8) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 8n, group < 2] }))
			if (group === 0) await tryExecuteReduction(0n, 256n)
		}
		expect(await eligible(2n)).toBe(765n)
		await credit(768n)
		await observe(1n)
		const hash = await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'creditAndClaim', args: [765n, [1n, 257n, 513n]] }))
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		expect(gas).toBeLessThan(2_000_000n)
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ composedThreeRegistryGas: gas })
	})

	test('successive FIFO owner claims preserve balanced health trees and all detached entitlements', async () => {
		for (let i = 0; i < 128; i += 8) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'createSparse', args: [BigInt(i), 8n, true] }))
		await credit(129n)
		let remaining = 128n
		for (const amount of [1n, 2n, 31n, 17n, 48n, 28n]) {
			remaining -= amount
			await tryExecuteReduction(0n, remaining)
			await validate()
			expect(await totals()).toEqual([remaining * 10n, remaining])
		}
		let feesEth = 0n
		let releasedRep = 0n
		for (let id = 1n; id <= 128n; id++) {
			const state = await account(id)
			await claim(id)
			feesEth += state.feesRawCollateral
			releasedRep += state.releasedRep
			expect(state.commitment).toBe(id === 128n ? 1n : 0n)
		}
		expect([feesEth, releasedRep]).toEqual([129n, 1270n])
	})

	test('liquidation starts survive batch moves, splitting, merging and detached reduction claims', async () => {
		await create(100n, 10n, 20n)
		await create(100n, 10n, 10n)
		await create(100n, 10n, 30n)
		await observe(0n)
		await observe(20n)
		const first = (await client.getBlock()).timestamp
		expect(await Promise.all([1n, 2n, 3n].map(liquidationStarted))).toEqual([0n, first, 0n])
		await getAnvilWindowEthereum().advanceTime(100n)
		await request(1n)
		await request(2n)
		await tryExecuteReduction(0n, 30n)
		await request(3n)
		await observe(25n)
		const second = (await client.getBlock()).timestamp
		const receiver = await split(2n, 50n, 5n, 10n, 10n)
		expect(await liquidationStarted(receiver)).toBe(0n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [1n, receiver, 50n, 5n, 20n, 10n, 0n] }))
		expect(await Promise.all([1n, 2n, 3n, receiver].map(liquidationStarted))).toEqual([second, first, 0n, 0n])
		await credit(90n)
		await tryExecuteReduction(0n, 0n)
		await create(100n, 10n, 30n)
		for (const [id, expected] of [
			[1n, second],
			[2n, first],
			[3n, 0n],
			[receiver, 0n],
		]) {
			if (id === undefined || expected === undefined) throw new Error('Missing start expectation')
			expect(await liquidationStarted(id)).toBe(expected)
			await claim(id)
			expect(await liquidationStarted(id)).toBe(expected)
		}
		expect(await liquidationStarted(5n)).toBe(0n)
		await observe(0n)
		expect(await Promise.all([1n, 2n, 3n, receiver, 5n].map(liquidationStarted))).toEqual([0n, 0n, 0n, 0n, 0n])
		await validate()
	})

	test('same-block observations start only the positions below the higher price', async () => {
		await create(10n, 1n, 10n)
		await create(10n, 1n, 20n)
		await create(10n, 1n, 30n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservationTwice', args: [0n, 20n] }))
		const start = (await client.getBlock()).timestamp
		expect(await Promise.all([1n, 2n, 3n].map(liquidationStarted))).toEqual([start, 0n, 0n])
		await replace(1n, 10n, 1n, 40n)
		await create(10n, 1n, 25n)
		expect(await Promise.all([1n, 2n, 3n, 4n].map(liquidationStarted))).toEqual([0n, 0n, 0n, 0n])
		await validate()
	})

	test('an adverse oracle observation starts liquidation without a keeper transaction', async () => {
		const id = await create(100n, 10n, 10n)
		await observe(10n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(11n)
		const adverseTime = (await client.getBlock()).timestamp
		expect(await liquidationStarted(id)).toBe(adverseTime)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(12n)
		expect(await liquidationStarted(id)).toBe(adverseTime)
		await observe(10n)
		expect(await liquidationStarted(id)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(11n)
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
		expect(await liquidationStarted(id)).toBeGreaterThan(adverseTime)
	})

	test('same-block recovery and relapse start a new adverse epoch', async () => {
		const id = await create(100n, 10n, 10n)
		await observe(11n)
		const previous = await liquidationStarted(id)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservationTwice', args: [10n, 11n] }))
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
		expect(await liquidationStarted(id)).toBeGreaterThan(previous)
	})

	test('new positions do not inherit old distress and healthy mutations reset only their own clock', async () => {
		const first = await create(100n, 10n, 10n)
		await observe(11n)
		const oldStart = await liquidationStarted(first)
		const second = await create(120n, 10n, 12n)
		expect(await liquidationStarted(second)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(13n)
		const later = (await client.getBlock()).timestamp
		expect(await liquidationStarted(first)).toBe(oldStart)
		expect(await liquidationStarted(second)).toBe(later)
		// Repeated adverse reports keep the existing clock until a repair or price recovery.
		await observe(15n)
		expect(await liquidationStarted(first)).toBe(oldStart)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recover', args: [first, 160n, 10n, 16n] }))
		expect(await liquidationStarted(first)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(17n)
		expect(await liquidationStarted(first)).toBe((await client.getBlock()).timestamp)
		expect(await liquidationStarted(second)).toBe(later)
	})

	test('owner reductions agree with the bounded cut model on either side of a shortage', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		await observe(2n * unit)
		// The production entry point must use the current repair price during
		// distress, even though the supplied owner price would cover everything.
		for (const demand of [0n, 50n * unit, 50n * unit + 1n, 100n * unit]) {
			for (const target of [0n, 25n * unit, 75n * unit]) {
				const actual = await client.simulateContract({ abi: artifact.abi, address, functionName: 'removeUnbackedCommitment', args: [id, unit, demand, target], account: harness })
				const bounded = await client.simulateContract({ abi: inspectable.abi, address, functionName: 'testRemoval', args: [id, unit, 10_500n, 1n, demand, target, target === 0n, 100n * unit], account: harness })
				const expected = demand > 50n * unit ? 0n : 100n * unit - (target > 50n * unit ? target : 50n * unit)
				expect(actual.result).toBe(expected)
				expect([...bounded.result]).toEqual([actual.result, 0n])
			}
		}
	})

	test('the repair snapshot agrees with public terms across recovery and relapse', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		const snapshot = () => client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id] })
		await observe(2n * unit)
		const source = await snapshot()
		expect(source).toMatchObject({ epoch: 1n, rep: 105n * unit, commitment: 100n * unit, supported: 50n * unit, spare: 50n * unit })
		expect([...(await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] }))]).toEqual([2n * unit, source.price, source.spare, source.elapsed, source.paidAttoRep, source.reporter, source.reporterBudgetAttoRep, source.repairDepositsAttoRep])
		await observe(unit)
		expect((await snapshot()).epoch).toBe(0n)
		await observe(4n * unit)
		expect(await snapshot()).toMatchObject({ epoch: 3n, supported: 25n * unit, spare: 75n * unit, paidAttoRep: 0n })
	})

	test('partial removal of unbacked commitment preserves distress until enough unused commitment is removed', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		await observe(unit)
		await observe(2n * unit)
		const started = await liquidationStarted(id)
		const removeUnbacked = (demand: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'removeUnbackedCommitment', args: [id, 2n * unit, 10_500n, 10n * unit, demand, 0n, false] }))
		await removeUnbacked(75n * unit)
		expect((await account(id)).commitment).toBe(75n * unit)
		expect(await liquidationStarted(id)).toBe(started)
		await removeUnbacked(50n * unit)
		expect((await account(id)).commitment).toBe(50n * unit)
		expect(await liquidationStarted(id)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(3n * unit)
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
	})

	test('a removal never cuts below its target or past the deficit, and lifts a sub-minimum partial rest to the minimum', async () => {
		const unit = 10n ** 18n
		const removeUnbacked = (id: bigint, target: bigint, demand = 0n) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'removeUnbackedCommitment', args: [id, 2n * unit, 10_500n, 10n * unit, demand, target, false] }))
		// At this price 105 REP backs 50 ETH, a 50 ETH deficit.
		const bounded = await create(105n * unit, 100n * unit, unit)
		await removeUnbacked(bounded, 70n * unit)
		expect((await account(bounded)).commitment).toBe(70n * unit)
		// A 5 ETH rest is below the 10 ETH minimum; even ample spare stops the cut where the rest is the minimum.
		const lifted = await create(105n * unit, 100n * unit, unit)
		await removeUnbacked(lifted, 45n * unit)
		expect((await account(lifted)).commitment).toBe(55n * unit)
		// Spare of 52 ETH, just above the deficit, gives the same result.
		const limited = await create(105n * unit, 100n * unit, unit)
		await removeUnbacked(limited, 45n * unit, 215n * unit - 52n * unit)
		expect((await account(limited)).commitment).toBe(55n * unit)
		const exit = await create(105n * unit, 100n * unit, unit)
		await removeUnbacked(exit, 0n)
		expect((await account(exit)).commitment).toBe(50n * unit)
		await expect(removeUnbacked(exit, 50n * unit)).rejects.toThrow('Position is not live')
	})

	test('removing unbacked commitment clears a position with no REP backing entirely and frees no REP', async () => {
		const unit = 10n ** 18n
		const unbacked = await create(0n, 40n * unit, unit)
		const backed = await create(105n * unit, 100n * unit, unit)
		const args = [unbacked, 2n * unit, 10_500n, 10n * unit, 0n, 0n, false] as const
		const quote = async (maximumCut: bigint) => (await client.simulateContract({ abi: inspectable.abi, address, functionName: 'testRemoval', args: [...args, maximumCut], account: harness })).result
		expect([...(await quote(12n * unit))]).toEqual([12n * unit, 0n])
		expect([...(await quote(40n * unit))]).toEqual([40n * unit, 0n])
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'removeUnbackedCommitment', args }))
		expect(await account(unbacked)).toMatchObject({ rep: 0n, commitment: 0n })
		expect(await account(backed)).toMatchObject({ rep: 105n * unit, commitment: 100n * unit })
		expect(await totals()).toEqual([105n * unit, 100n * unit])
		await validate()
	})

	test('batch moves and partial takeovers retain source distress and block queued release', async () => {
		const source = await create(100n, 10n, 10n)
		await observe(11n)
		const started = await liquidationStarted(source)
		const receiver = await split(source, 50n, 5n, 10n, 12n)
		expect(await liquidationStarted(source)).toBe(started)
		expect(await liquidationStarted(receiver)).toBe(0n)
		await request(source)
		expect(await liquidationStarted(source)).toBe(started)
		await tryExecuteReduction(0n, 5n)
		expect(await liquidationStarted(source)).toBe(started)
		await claim(source)
		expect(await liquidationStarted(source)).toBe(started)
	})

	test('imported positions start distress at their first adverse child oracle observation', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 1n, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(2), 100n, 10n, 10n, 0n, 0n] }))
		expect(await liquidationStarted(1n)).toBe(0n)
		expect(await liquidationStarted(2n)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await observe(11n)
		const started = (await client.getBlock()).timestamp
		expect(await liquidationStarted(1n)).toBe(started)
		expect(await liquidationStarted(2n)).toBe(started)
	})

	test('only the owning underwriter ledger can mutate or collect the index', async () => {
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'underwriterLedger' })).toBe(harness)
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'create', args: [owner(1), 10n, 10n, 10n] }))).rejects.toThrow('Only underwriter ledger')
		await create(10n, 10n, 10n)
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'claim', args: [1n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'recordObservation', args: [0n, 0n, 0n, zeroAddress, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'replaceOwnerPosition', args: [1n, 10n, 10n, 10n, 10n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'tryExecuteReduction', args: [10n, 0n, 1n, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'creditProportionalFees', args: [1n, 0n, 0n] }))).rejects.toThrow('Only underwriter ledger')
	})

	test('fork imports preserve batches and cannot refill a sealed child reduction group', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		for (const batch of [0n, 1n, 2n]) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, batch, 0n] }))
		expect(await totals()).toEqual([300n, 30n])
		expect((await account(2n)).batch).toBe(1n)
		await expect(create(100n, 10n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(tryExecuteReduction(20n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(credit(10n)).rejects.toThrow('Commitment imports are open')
		await expect(observe(20n)).rejects.toThrow('Commitment imports are open')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, 3n, 0n] }))).rejects.toThrow('Unknown imported batch')
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, 1n, 0n] }))).rejects.toThrow('Commitment imports are sealed')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))).rejects.toThrow('Commitment imports already initialized')
		await expect(replace(2n, 200n, 20n, 20n)).rejects.toThrow('Closed reduction commitment cannot increase')
		await tryExecuteReduction(20n, 20n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, releasedRep: 100n })
		expect(await account(3n)).toMatchObject({ commitment: 10n })
		await validate()
	})

	test('fork imports retain partial residual goals and current-before-next service without accepting active reduction intent', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		const importPartial = (batch: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPartial', args: [owner(Number(batch)), 100n, 10n, 20n, batch, remaining, 0n] }))
		await expect(importPartial(0n, 6n)).rejects.toThrow('Invalid imported reduction target')
		await expect(importPartial(1n, 10n)).rejects.toThrow('Invalid imported reduction target')
		await importPartial(1n, 6n)
		await importPartial(2n, 4n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		expect(await account(1n)).toMatchObject({ batch: 1n, commitment: 10n, targetCommitment: 6n })
		expect(await account(2n)).toMatchObject({ batch: 2n, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(1n, 20n, 0n)
		expect(await account(1n)).toMatchObject({ batch: 0n, commitment: 6n, targetCommitment: 0n })
		expect(await account(2n)).toMatchObject({ batch: 2n, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(2n, 20n, 0n)
		expect(await account(2n)).toMatchObject({ batch: 0n, commitment: 4n, targetCommitment: 0n })
		expect(await totals()).toEqual([200n, 10n])
		await validate()
	})

	test('an imported active position can transfer commitment without transferring old fees', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'initBatches', args: [1n, 2n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 0n, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await credit(50n)
		const receiver = await split(1n, 50n, 5n, 10n, 20n)
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 50n })
		expect(await account(receiver)).toMatchObject({ batch: 0n, rep: 50n, commitment: 5n, feesRawCollateral: 0n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(5n)
		await request(receiver)
		await tryExecuteReduction(10n, 5n)
		expect(await account(receiver)).toMatchObject({ commitment: 0n, releasedRep: 50n })
		expect(await account(1n)).toMatchObject({ commitment: 5n, releasedRep: 0n })
		await request(1n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, releasedRep: 50n, feesRawCollateral: 50n })
		await validate()
	})
	test('the last healthy price is the inverse of rounded required backing at each owner target', async () => {
		const maximumPrice = (rep: bigint, commitment: bigint, multiplier: bigint) => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'maximumHealthyPrice', args: [rep, commitment, multiplier] })
		for (const multiplier of [10000n, 10001n, 13750n, 17500n]) {
			for (const commitment of [1n, 10n ** 18n + 1n]) {
				for (const rep of [7n, 10n ** 18n + 11n]) {
					for (const target of [10000n, 10001n, 21357n]) {
						const last = await maximumPrice((rep * 10000n) / target, commitment, multiplier)
						for (const price of [last, last + 1n]) {
							if (price === 0n) continue
							const needed = await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requiredRep', args: [commitment, price, multiplier, target] })
							expect(needed <= rep).toBe(price <= last)
						}
					}
				}
			}
		}
	})
	test('I-HEALTHY-PRICE inverse price overflows above the last representable boundary', async () => {
		const maxWord = (1n << 256n) - 1n
		const scale = 10n ** 18n
		const lastQuotient = maxWord / scale
		for (const factor of [1n, 2n]) {
			const multiplier = factor * 10000n
			const backing = factor * (lastQuotient + 1n)
			const maximumPrice = (rep: bigint) => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'maximumHealthyPrice', args: [rep, 1n, multiplier] })
			expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requiredRep', args: [1n, maxWord, multiplier, 10000n] })).toBe(backing)
			expect(await maximumPrice(backing - 1n)).toBe(lastQuotient * scale)
			await expect(maximumPrice(backing)).rejects.toThrow(/overflow|0x11/i)
		}
	})
	test('an unrepresentable healthy-price boundary reverts while the forward quote succeeds', async () => {
		const wordMax = (1n << 256n) - 1n
		const scale = 10n ** 18n
		const quotient = wordMax / scale
		const maximumPrice = (rep: bigint) => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'maximumHealthyPrice', args: [rep, 1n, 10000n] })
		const required = (price: bigint) => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requiredRep', args: [1n, price, 10000n, 10000n] })
		expect(await required(wordMax)).toBe(quotient + 1n)
		expect(await maximumPrice(quotient)).toBe(quotient * scale)
		expect(await required(quotient * scale)).toBe(quotient)
		expect(await required(quotient * scale + 1n)).toBe(quotient + 1n)
		await expect(maximumPrice(quotient + 1n)).rejects.toThrow('overflow')
		// An exactly representable maximum has no uint256 successor to quote.
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'maximumHealthyPrice', args: [wordMax, scale, 10000n] })).toBe(wordMax)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'requiredRep', args: [scale, wordMax, 10000n, 10000n] })).toBe(wordMax)
	})
	test('rep-grid alignment preserves the healthy price across identical winning lots', async () => {
		for (const [multiplier, grid] of [
			[10001n, 10001n],
			[13750n, 11n],
			[17500n, 7n],
			[25000n, 5n],
		] as const) {
			for (const commitment of [17n, 10n ** 18n + 1n]) {
				const price = (lots: bigint) => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'maximumHealthyPrice', args: [13n * grid * lots, commitment * lots, multiplier] })
				const single = await price(1n)
				for (const lots of [2n, 7n, 101n]) expect(await price(lots)).toBe(single)
			}
		}
	})
})
