import { beforeAll, describe, expect, test } from 'bun:test'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex as artifact, test_statoblast_CommitmentIndexHarness_CommitmentIndexHarness as harnessArtifact } from '../../types/contractArtifact'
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
	// The index previews at its latest report. The harness previews at any price and restores the recorded one.
	const previewReduction = async (id: bigint, price: bigint, demand: bigint) => (await client.simulateContract({ abi: harnessArtifact.abi, address: harness, functionName: 'previewReductionAt', args: [id, price, demand] })).result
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
	const setPriceError = (error: number) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'setPriceError', args: [error] }))
	const observe = (price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservation', args: [price] }))
	const liquidationStarted = async (id: bigint) => BigInt((await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] })).started)
	const releasedRep = () => client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releasedRep' })
	const settleFreeCut = (id: bigint, target: bigint, demand = 0n) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'settleFreeCut', args: [id, demand, target] }))
	const transfer = (source: bigint, receiver: bigint, rep: bigint, commitment: bigint, oldPrice: bigint, newPrice: bigint) =>
		writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToExistingPosition', args: [source, receiver, rep, commitment, oldPrice, newPrice] }))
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
			if (position.queued && position.commitment !== 0n) pending.push({ id, order: await client.readContract({ abi: artifact.abi, address, functionName: 'reductionOrder', args: [id] }) })
		}
		pending.sort((a, b) => {
			if (a.order < b.order) return -1
			return a.order > b.order ? 1 : 0
		})
		let hash
		for (const entry of pending) {
			const preview = await previewReduction(entry.id, acceptedPrice(price), demand)
			if (preview.status === 5n) hash = await tryExecutePositionReduction(entry.id, price, demand)
		}
		if (hash !== undefined) return hash
		const first = pending[0]
		return first === undefined ? writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecuteReduction', args: [price, demand] })) : tryExecutePositionReduction(first.id, price, demand)
	}
	const tryExecutePositionReduction = (id: bigint, price: bigint, demand: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'tryExecutePositionReduction', args: [id, acceptedPrice(price), demand] }))
	const claim = (id: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'claim', args: [id] }))
	const split = async (id: bigint, rep: bigint, commitment: bigint, oldPrice: bigint, newPrice: bigint) => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'transferToNewPosition', args: [id, owner(2), rep, commitment, oldPrice, newPrice] }))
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

	test('#2119 a shortage starts aging at the first report, even when demand exceeds all commitment', async () => {
		// A fork child can open like this, so no earlier price covers its demand.
		await create(100n, 10n, 10n)
		await create(300n, 30n, 100n)
		const demand = 60n
		const observeShortage = (price: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservationWithDemand', args: [price, demand] }))
		await observeShortage(11n)
		const start = (await client.getBlock()).timestamp
		expect(await liquidationStarted(1n)).toBe(start)
		await getAnvilWindowEthereum().advanceTime(600n)
		// The second report leaves the other position short too.
		await observeShortage(101n)
		const now = (await client.getBlock()).timestamp
		const [exposed, shortage] = [demand - (await eligible(11n)), demand - (await eligible(101n))]
		expect(exposed).toBeLessThan(shortage)
		expect(now - (await liquidationStarted(1n))).toBe(((now - start) * exposed) / shortage)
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
		expect(await account(1n)).toMatchObject({ rep: 100n, commitment: 10n, feesRawCollateral: 20n })
		await validate()
		await tryExecuteReduction(10n, 26n)
		expect(await totals()).toEqual([600n, 60n])
		await tryExecuteReduction(10n, 0n)
		expect(await totals()).toEqual([0n, 0n])
		let eth = 0n
		for (const id of [3n, 1n, 2n]) {
			const before = await account(id)
			expect(before.commitment).toBe(0n)
			expect(before.rep).toBe(0n)
			eth += before.feesRawCollateral
			await claim(id)
			expect(await account(id)).toMatchObject({ rep: 0n, feesRawCollateral: 0n })
		}
		expect([await releasedRep(), eth]).toEqual([600n, 120n])
	})

	test('partial owner reduction retains all collateral until its remaining commitment is closed', async () => {
		const id = await create(99n, 9n, 11n)
		await requestPartial(id, 5n)
		await credit(9n)
		await tryExecuteReduction(11n, 5n)
		expect(await account(id)).toMatchObject({ rep: 99n, commitment: 5n, feesRawCollateral: 9n })
		expect(await totals()).toEqual([99n, 5n])
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'releasedRep' })).toBe(0n)
		// The ledger rekeys just this boundary owner after its commitment falls.
		await replace(id, 99n, 5n, 19n)
		expect(await eligible(19n)).toBe(5n)
		expect(await eligible(20n)).toBe(0n)
		await credit(10n)
		await claim(id)
		expect(await releasedRep()).toBe(0n)
		await request(id)
		await tryExecuteReduction(19n, 0n)
		expect(await account(id)).toMatchObject({ rep: 0n, commitment: 0n })
		await claim(id)
		await claim(id)
		expect(await totals()).toEqual([0n, 0n])
		expect(await releasedRep()).toBe(99n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [id] })).toBe(19n)
		await validate()
	})

	test('a partially backed reduction charges only the support lost below the target', async () => {
		const unit = 10n ** 18n
		const id = await create(105n, 100n, unit)
		await requestPartial(id, 40n)
		// At twice the initial price, 50 of 100 units remain backed. The
		// requested reduction removes 60 nominal units and 10 backed units.
		const preview = (demand: bigint) => previewReduction(id, acceptedPrice(2n * unit), demand)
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
		expect((await account(id)).queued).toBe(true)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ rep: 100n, commitment: 6n, queued: false })
		await tryExecuteReduction(20n, 0n)
		expect(await totals()).toEqual([100n, 6n])
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(6n)
		await credit(6n)
		expect(await account(id)).toMatchObject({ feesRawCollateral: 16n })
		await validate()
	})

	test.each([true, false])('an exit without backing still takes its whole request from the capacity for new demand (older=%s)', async older => {
		const healthy = await create(100n, 10n, 20n)
		const empty = await create(0n, 10n, 0n)
		const partial = () => requestPartial(healthy, 6n)
		const full = () => request(empty)
		await (older ? partial() : full())
		await tryExecutePositionReduction(older ? healthy : empty, 10n, 20n)
		await (older ? full() : partial())
		// Ten units are backed. The requests total fourteen, four from the backed position and ten without backing.
		expect(await eligible(10n)).toBe(10n)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [10n] })).toBe(0n)
		await validate()
	})

	test('individual claims preserve fees and residual commitments across older and newer requests', async () => {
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
		expect(await account(1n)).toMatchObject({ commitment: 0n, rep: 0n, feesRawCollateral: 10n })
		expect(await account(2n)).toMatchObject({ queued: false, commitment: 12n, rep: 200n, feesRawCollateral: 20n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, rep: 300n })
		expect(await account(4n)).toMatchObject({ commitment: 40n, rep: 400n })
		await validate()
		await create(100n, 10n, 1_000n)
		await request(5n)
		await tryExecutePositionReduction(3n, 10n, 0n)
		expect(await account(3n)).toMatchObject({ queued: false, commitment: 10n, rep: 300n, feesRawCollateral: 30n })
		expect(await account(5n)).toMatchObject({ queued: true, commitment: 10n })
		await validate()
		await tryExecutePositionReduction(4n, 10n, 0n)
		await tryExecutePositionReduction(5n, 10n, 0n)
		expect(await account(4n)).toMatchObject({ commitment: 0n, rep: 0n, feesRawCollateral: 40n })
		expect(await account(5n)).toMatchObject({ commitment: 0n, rep: 0n })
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
		expect(await account(2n)).toMatchObject({ queued: false, commitment: 4n, rep: 100n })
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
		expect(await account(id)).toMatchObject({ queued: false, commitment: 6n, targetCommitment: 0n })
		expect(await totals()).toEqual([100n, 6n])
		await requestPartial(id, 4n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(id)).toMatchObject({ queued: false, commitment: 4n, targetCommitment: 0n })
		await validate()
	})

	test('forced commitment reductions reactivate a partial position only after its residual goal is reached', async () => {
		const id = await create(100n, 10n, 20n)
		await requestPartial(id, 6n)
		await tryExecuteReduction(20n, 10n)
		await replace(id, 100n, 8n, 25n)
		expect(await account(id)).toMatchObject({ queued: true, commitment: 8n, targetCommitment: 6n })
		await replace(id, 100n, 5n, 40n)
		expect(await account(id)).toMatchObject({ queued: false, commitment: 5n, targetCommitment: 0n })
		await tryExecuteReduction(20n, 0n)
		expect(await totals()).toEqual([100n, 5n])
		await validate()
	})

	test('a queued source keeps its request through takeovers and receivers stay active', async () => {
		const source = await create(100n, 10n, 20n)
		const receiver = await create(100n, 10n, 20n, owner(2))
		await credit(200n)
		await requestPartial(source, 6n)
		const created = await split(source, 20n, 2n, 20n, 20n)
		expect(await account(source)).toMatchObject({ queued: true, commitment: 8n, targetCommitment: 6n })
		expect(await account(created)).toMatchObject({ queued: false, commitment: 2n, targetCommitment: 0n })
		await transfer(source, receiver, 30n, 3n, 20n, 20n)
		expect(await account(source)).toMatchObject({ queued: false, rep: 50n, commitment: 5n, targetCommitment: 0n, feesRawCollateral: 100n })
		expect(await account(receiver)).toMatchObject({ queued: false, rep: 130n, commitment: 13n, targetCommitment: 0n, feesRawCollateral: 100n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(20n)
		expect(await totals()).toEqual([200n, 20n])
		await credit(20n)
		expect(await account(source)).toMatchObject({ feesRawCollateral: 105n })
		expect(await account(receiver)).toMatchObject({ feesRawCollateral: 113n })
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
		expect(await account(count)).toMatchObject({ queued: false, commitment: 10n, rep: 100n, targetCommitment: 0n, feesRawCollateral: 20n })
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
		expect(await account(target)).toMatchObject({ commitment: 0n, rep: 0n, feesRawCollateral: 20n })
		expect(await account(count)).toMatchObject({ commitment: 20n, targetCommitment: 10n })
		expect(await totals()).toEqual([count * 100n, count * 20n])
		const gas = (await client.waitForTransactionReceipt({ hash })).gasUsed
		// The queue is a tree, so 8 times as many earlier requests add under 200,000 gas.
		expect(gas).toBeLessThan(count === 64n ? 875_000n : 1_050_000n)
		await claim(target)
		await claim(target)
		expect(await releasedRep()).toBe(100n)
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'paidFeesRawCollateral', args: [target] })).toBe(20n)
		await validate()
		if (process.env['COMMITMENT_REPORT_GAS'] === '1') console.log({ targetedPartialPredecessors: count, targetedServiceGas: gas })
	})

	test('targeted execution reserves earlier exits and completes a residual goal only in full', async () => {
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
		expect(await account(2n)).toMatchObject({ queued: false, commitment: 6n, rep: 100n, targetCommitment: 0n, feesRawCollateral: 10n })
		expect(await account(1n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await account(3n)).toMatchObject({ commitment: 5n, rep: 50n })
		expect(await totals()).toEqual([200n, 16n])
		await tryExecuteReduction(5n, 11n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, rep: 0n })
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
		expect(await account(1n)).toMatchObject({ queued: false, commitment: 2n, targetCommitment: 0n })
		await tryExecutePositionReduction(2n, 1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecuteReduction(1_000n, 8n)
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		await tryExecutePositionReduction(2n, 1_000n, 2n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, rep: 0n })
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
		expect(await account(3n)).toMatchObject({ queued: false, commitment: 4n, rep: 100n, targetCommitment: 0n })
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		expect(await eligible(10n)).toBe(15n)
		await tryExecuteReduction(10n, 5n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await totals()).toEqual([150n, 9n])
		await validate()
	})

	test('targeted execution leaves active positions and underfunded demand untouched', async () => {
		const id = await create(100n, 10n, 20n)
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ queued: false, commitment: 10n, rep: 100n, targetCommitment: 0n })
		await requestPartial(id, 6n)
		await tryExecutePositionReduction(id, 20n, 11n)
		expect(await account(id)).toMatchObject({ commitment: 10n, targetCommitment: 6n })
		await tryExecutePositionReduction(id, 20n, 6n)
		expect(await account(id)).toMatchObject({ queued: false, commitment: 6n, targetCommitment: 0n })
		await tryExecutePositionReduction(id, 20n, 0n)
		expect(await account(id)).toMatchObject({ queued: false, commitment: 6n, targetCommitment: 0n })
		await validate()
	})

	test('queued backing cannot absorb rounding left over from active positions with zero support', async () => {
		const price = 10n ** 18n
		await create(11n, 10n, price)
		for (let i = 0; i < 3; i++) await create(1n, 10n, 0n)
		const exiting = await create(6n, 10n, price / 2n)
		await request(exiting)
		// 10 fully backed + 5 queued - 3 pooled rounding units. The exit is counted at its nominal 10.
		expect(await eligible(price)).toBe(12n)
		const limit = await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [price] })
		expect(limit).toBe(2n)
		await tryExecutePositionReduction(exiting, price, limit)
		expect((await account(exiting)).commitment).toBe(0n)
	})

	test('new-demand capacity is healthy backing less every queued reduction', async () => {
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
		for (const [price, expected] of [
			[0n, 26n],
			[11n, 16n],
			[16n, 11n],
			[21n, 0n],
			[41n, 0n],
		]) {
			if (price === undefined || expected === undefined) throw new Error('Missing retained-capacity expectation')
			expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [price] })).toBe(expected)
		}
		expect(await totals()).toEqual([1_050n, 105n])
		expect(await eligible(0n)).toBe(105n)
		await validate()
	})

	test('a position without full backing earns only while nobody else has it, and keeps earlier deferred fees', async () => {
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
		expect(await account(1n)).toMatchObject({ feesRawCollateral: 18n })
		expect(await account(2n)).toMatchObject({ feesRawCollateral: 3n })
		expect(await client.readContract({ abi: harnessArtifact.abi, address: harness, functionName: 'unassignedRawCollateral' })).toBe(2n)
	})

	test('queued commitments earn until exit to the extent backed', async () => {
		await create(100n, 10n, 20n)
		await requestPartial(1n, 4n)
		await tryExecuteReduction(10n, 10n)
		await create(100n, 20n, 5n)
		await request(2n)
		await create(100n, 30n, 15n)
		await observe(10n)
		expect((await account(1n)).queued).toBe(true)
		expect((await account(2n)).queued).toBe(true)
		expect((await account(3n)).queued).toBe(false)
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
		expect(await account(2n)).toMatchObject({ commitment: 0n, rep: 0n, feesRawCollateral: 0n })
		expect(await account(3n)).toMatchObject({ commitment: 30n, feesRawCollateral: 120n })
	})

	test('recycled capital cannot grow a queued request or jump its residual commitment', async () => {
		await create(100n, 10n, 30n)
		await create(100n, 10n, 20n)
		await request(1n)
		await request(2n)
		await tryExecuteReduction(10n, 15n)
		await expect(replace(1n, 100n, 11n, 30n)).rejects.toThrow('Queued commitment cannot increase')
		await create(500n, 5n, 100n)
		await request(3n)
		await tryExecuteReduction(10n, 15n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await account(2n)).toMatchObject({ commitment: 10n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
		// The moved commitment is active, so its request leaves the queue and the residual one keeps its place.
		const receiver = await split(2n, 50n, 5n, 20n, 90n)
		await create(500n, 5n, 100n)
		await tryExecuteReduction(10n, 15n)
		expect(await account(receiver)).toMatchObject({ commitment: 5n, queued: false })
		expect(await account(2n)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await account(3n)).toMatchObject({ commitment: 5n })
	})

	test('old closed claims survive many later requests and repeated near-total reductions', async () => {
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
		expect(await account(1n)).toMatchObject({ rep: 0n, commitment: 0n, feesRawCollateral: 101n })
		const hash = await claim(1n)
		expect((await client.waitForTransactionReceipt({ hash })).gasUsed).toBeLessThan(500_000n)
	})

	test('#1326 a top-up reprioritizes full exits', async () => {
		await create(100n, 10n, 10n)
		await create(200n, 10n, 20n, owner(2))
		await create(300n, 10n, 30n, owner(3))
		await request(1n)
		await request(2n)
		await replace(1n, 400n, 10n, 40n)
		await tryExecuteReduction(1n, 20n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await account(2n)).toMatchObject({ commitment: 10n, rep: 200n })
		await validate()
	})

	test('#1255 active takeover receivers accept a queued source without inheriting its reduction', async () => {
		await create(100n, 10n, 20n)
		await create(200n, 20n, 20n, owner(2))
		await request(1n)
		await transfer(1n, 2n, 50n, 5n, 20n, 20n)
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n })
		expect(await account(2n)).toMatchObject({ rep: 250n, commitment: 25n, queued: false, targetCommitment: 0n })
		expect(await totals()).toEqual([300n, 30n])
	})

	test('a position with a pending reduction cannot receive a takeover', async () => {
		await create(100n, 10n, 20n)
		await create(200n, 20n, 20n, owner(2))
		await request(2n)
		await expect(transfer(1n, 2n, 50n, 5n, 20n, 20n)).rejects.toThrow('Receiver reduction pending')
		await request(1n)
		await expect(transfer(1n, 2n, 50n, 5n, 20n, 20n)).rejects.toThrow('Receiver reduction pending')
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
		let eth = 0n
		for (let id = 1n; id <= 64n; id++) {
			const state = await account(id)
			eth += state.feesRawCollateral
		}
		expect([await releasedRep(), eth]).toEqual([192n, 127n])
	})

	test('mixed full-width rekeys and exact fee funding agree with a naive live ledger', async () => {
		type Entry = { id: bigint; rep: bigint; commitment: bigint; price: bigint; resolvedAfter: number; changedAfter: number; startThreshold: bigint }
		const entries: Entry[] = []
		const observations: { price: bigint; timestamp: bigint }[] = []
		// The first report above the threshold, while the latest one is above the price too. A partial repair keeps the old threshold.
		const latestPrice = () => observations.at(-1)?.price ?? 0n
		// A report that fully backs an unchanged position ends its liquidation.
		const applyRecovery = (entry: Entry) => {
			const recovered = observations.findLastIndex((report, index) => index >= Math.max(entry.resolvedAfter, entry.changedAfter) && report.price <= entry.price) + 1
			if (recovered !== 0) Object.assign(entry, { resolvedAfter: recovered, startThreshold: 0n })
		}
		const expectedStart = (entry: Entry) => {
			applyRecovery(entry)
			const seen = observations.slice(entry.resolvedAfter)
			if (latestPrice() <= entry.price) return 0n
			return seen.find(report => report.price > (entry.startThreshold || entry.price))?.timestamp ?? 0n
		}
		let seed = 19n
		let fundedEth = 0n
		for (let step = 0; step < 80; step++) {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
			const price = (seed % 101n) << BigInt(step % 180)
			const commitment = (seed % 97n) + 1n
			const rep = commitment * 7n
			if (step < 20 || step % 5 === 0) {
				const id = await create(rep, commitment, price)
				entries.push({ id, rep, commitment, price, resolvedAfter: observations.length, changedAfter: 0, startThreshold: 0n })
			} else {
				const entry = entries[Number(seed % BigInt(entries.length))]
				if (entry === undefined) throw new Error('Missing commitment model entry')
				await replace(entry.id, rep, commitment, price)
				applyRecovery(entry)
				if (price >= latestPrice()) Object.assign(entry, { resolvedAfter: observations.length, startThreshold: 0n })
				else if (entry.startThreshold === 0n && price > entry.price && latestPrice() > entry.price) entry.startThreshold = entry.price === 0n ? 1n : entry.price
				Object.assign(entry, { rep, commitment, price, changedAfter: observations.length })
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
		for (let id = 1n; id <= 128n; id++) {
			const state = await account(id)
			await claim(id)
			feesEth += state.feesRawCollateral
			expect(state.commitment).toBe(id === 128n ? 1n : 0n)
		}
		expect([feesEth, await releasedRep()]).toEqual([129n, 1270n])
	})

	test('liquidation starts survive queueing, splitting, merging and claims', async () => {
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
		await transfer(1n, receiver, 50n, 5n, 20n, 10n)
		expect(await Promise.all([1n, 2n, 3n, receiver].map(liquidationStarted))).toEqual([second, first, 0n, 0n])
		await credit(90n)
		await tryExecuteReduction(0n, 30n)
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
		// The recovery ended the liquidation without a transaction, so the next breach starts a new one.
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(11n)
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
	})

	test('a recovery and relapse in one block start a new liquidation', async () => {
		const id = await create(100n, 10n, 10n)
		await observe(11n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recordObservationTwice', args: [10n, 11n] }))
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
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
		// While the pool covers demand, repeated adverse reports keep the existing clock until a repair or price recovery.
		await observe(15n)
		expect(await liquidationStarted(first)).toBe(oldStart)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'recover', args: [first, 160n, 10n, 16n] }))
		expect(await liquidationStarted(first)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(17n)
		expect(await liquidationStarted(first)).toBe((await client.getBlock()).timestamp)
		expect(await liquidationStarted(second)).toBe(later)
	})

	test('a free cut stops at the backed amount or its target and needs the pool to cover demand', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		await observe(2n * unit)
		for (const demand of [0n, 50n * unit, 50n * unit + 1n, 100n * unit]) {
			for (const target of [0n, 25n * unit, 75n * unit, 100n * unit]) {
				const snapshot = await getAnvilWindowEthereum().anvilSnapshot()
				await settleFreeCut(id, target, demand)
				const cut = target > 50n * unit ? target : 50n * unit
				expect(await account(id)).toMatchObject({ rep: 105n * unit, commitment: demand > 50n * unit ? 100n * unit : cut })
				await getAnvilWindowEthereum().anvilRevert(snapshot)
			}
		}
	})

	test('the repair snapshot agrees with public terms across recovery and relapse', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		const snapshot = (named = 0n) => client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id, named] })
		await observe(2n * unit)
		const source = await snapshot()
		expect(source).toMatchObject({ epoch: 1n, rep: 105n * unit, commitment: 100n * unit, supported: 50n * unit, spare: 50n * unit })
		expect([...(await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] }))]).toEqual([2n * unit, source.price, source.spare, source.elapsed, source.paidAttoRep, source.reporter, source.reporterBudgetAttoRep, 1n, await liquidationStarted(id)])
		await observe(unit)
		expect((await snapshot()).epoch).toBe(0n)
		await observe(4n * unit)
		// Report two fully backed the position, so only the new decline is a valid start.
		expect((await snapshot(1n)).epoch).toBe(0n)
		expect(await snapshot(3n)).toMatchObject({ epoch: 3n, supported: 25n * unit, spare: 75n * unit, paidAttoRep: 0n })
		expect((await snapshot(2n)).epoch).toBe(0n)
		// The next report belongs to the shortage that report 3 started.
		await observe(4n * unit)
		expect((await snapshot(4n)).epoch).toBe(0n)
		expect((await snapshot(5n)).epoch).toBe(0n)
		expect((await snapshot(3n)).epoch).toBe(3n)
	})

	test('partial free cuts preserve the start until the position is fully backed', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		await observe(unit)
		await observe(2n * unit)
		const started = await liquidationStarted(id)
		await getAnvilWindowEthereum().advanceTime(100n)
		await settleFreeCut(id, 75n * unit)
		expect((await account(id)).commitment).toBe(75n * unit)
		expect(await liquidationStarted(id)).toBe(started)
		await settleFreeCut(id, 0n)
		expect((await account(id)).commitment).toBe(50n * unit)
		expect(await liquidationStarted(id)).toBe(0n)
		await getAnvilWindowEthereum().advanceTime(100n)
		await observe(3n * unit)
		expect(await liquidationStarted(id)).toBe((await client.getBlock()).timestamp)
	})

	test('repeated partial deposits keep the start, and later reports still verify against it', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		await observe(4n * unit)
		const started = await liquidationStarted(id)
		for (const backing of [2n, 3n]) {
			await getAnvilWindowEthereum().advanceTime(100n)
			await replace(id, backing * 105n * unit, 100n * unit, backing * unit)
			expect(await liquidationStarted(id)).toBe(started)
			await observe(4n * unit)
			expect(await liquidationStarted(id)).toBe(started)
		}
		const named = async (epoch: bigint) => (await client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id, epoch] })).epoch
		expect([await named(1n), await named(2n), await named(3n)]).toEqual([1n, 0n, 0n])
		await replace(id, 420n * unit, 100n * unit, 4n * unit)
		expect(await liquidationStarted(id)).toBe(0n)
	})

	test('a recovery through price alone ends the old start after a partial repair, and only the new decline is a valid start', async () => {
		const unit = 10n ** 18n
		const id = await create(105n * unit, 100n * unit, unit)
		const named = async (epoch: bigint) => (await client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id, epoch] })).epoch
		await observe(4n * unit)
		await observe(4n * unit)
		await replace(id, 210n * unit, 100n * unit, 2n * unit)
		// Above the health price before the repair, but covered by the health price after it.
		await observe((3n * unit) / 2n)
		expect(await named(0n)).toBe(0n)
		await observe(4n * unit)
		// Zero is what a takeover attached to report four names.
		expect([await named(0n), await named(1n), await named(2n), await named(3n), await named(4n)]).toEqual([4n, 0n, 0n, 0n, 4n])
		const started = await liquidationStarted(id)
		await observe(4n * unit)
		expect([await named(0n), await named(1n), await named(4n), await named(5n)]).toEqual([0n, 0n, 4n, 0n])
		// Another partial repair keeps the start of the current shortage, although report three no longer looks covered before it.
		await replace(id, 315n * unit, 100n * unit, 3n * unit)
		expect([await named(0n), await named(1n), await named(4n), await named(5n)]).toEqual([0n, 0n, 4n, 0n])
		expect(await liquidationStarted(id)).toBe(started)
	})

	test('a start moves to the oldest kept report once its own report is gone', async () => {
		const unit = 10n ** 18n
		const recovered = await create(105n * unit, 100n * unit, unit)
		const short = await create(105n * unit, 100n * unit, unit / 4n)
		const named = async (id: bigint, epoch: bigint) => (await client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id, epoch] })).epoch
		await observe(2n * unit)
		await observe(unit)
		const kept = 32n
		const times = new Map<bigint, bigint>()
		for (let latest = 3n; latest <= 70n; latest++) {
			await observe(2n * unit)
			times.set(latest, (await client.getBlock()).timestamp)
			const oldest = latest > kept ? latest - kept + 1n : 1n
			const since = (epoch: bigint) => (epoch > oldest ? epoch : oldest)
			// The recovery at report two rules out the first start. Once that report is gone, naming it stands for the first valid start.
			expect([await named(recovered, 1n), await named(recovered, 3n), await named(short, 1n)]).toEqual([oldest > 1n ? since(3n) : 0n, since(3n), since(1n)])
			// A later report of the same shortage is no start, and neither is one that does not exist.
			expect([await named(short, oldest + 1n), await named(short, latest + 1n)]).toEqual([0n, 0n])
			expect(await liquidationStarted(recovered)).toBe(times.get(since(3n)) ?? 0n)
		}
	})

	test('a breach that left the history no longer starts a liquidation at a price between the two limits', async () => {
		// The liquidation price of a 10% error is below the health price and the conservative price above it.
		const unit = 10n ** 18n
		await setPriceError(1_000_000)
		const id = await create(105n * unit, 100n * unit, unit)
		const start = async () => (await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] })).liquidationEpoch
		await observe(2n * unit)
		for (let count = 1; count < 32; count++) await observe(unit)
		expect(await start()).toBe(1n)
		await observe(unit)
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'isShort', args: [id] })).toBe(true)
		expect(await start()).toBe(0n)
		await observe(2n * unit)
		expect(await start()).toBe(34n)
		// The next breach takes over as the start only when report 34 is gone.
		for (let count = 1; count < 31; count++) await observe(unit)
		await observe(2n * unit)
		expect(await start()).toBe(34n)
		await observe(unit)
		expect(await start()).toBe(65n)
		expect(await liquidationStarted(id)).toBe((await client.getBlock({ blockNumber: (await client.getBlockNumber()) - 1n })).timestamp)
	})

	test('a recovery that left the history does not reopen the liquidation it ended', async () => {
		const unit = 10n ** 18n
		await setPriceError(1_000_000)
		const id = await create(105n * unit, 100n * unit, unit)
		const terms = () => client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [id] })
		await observe(4n * unit)
		// The partial repair keeps the old health price for checking the start, until report two fully backs the position.
		await replace(id, 210n * unit, 100n * unit, 2n * unit)
		await observe(unit)
		for (let count = 0; count < 33; count++) {
			await observe(2n * unit)
			expect((await terms()).liquidationEpoch).toBe(0n)
			expect((await client.readContract({ abi: artifact.abi, address, functionName: 'repairSource', args: [id, 1n] })).epoch).toBe(0n)
		}
		await observe(4n * unit)
		expect((await terms()).liquidationEpoch).toBe(36n)
		expect((await terms()).elapsed).toBe(0n)
	})

	test('a report keeps the largest possible price and rejects a larger one', async () => {
		const largest = 2n ** 192n - 1n
		await create(10n, 10n, largest - 1n)
		await observe(largest)
		expect((await client.readContract({ abi: artifact.abi, address, functionName: 'liquidationTerms', args: [1n] })).liquidation).toBe(largest)
		await expect(observe(largest + 1n)).rejects.toThrow('Observation out of range')
	})

	test('a position with no REP backing is cut to the minimum and stays in liquidation', async () => {
		const unit = 10n ** 18n
		const unbacked = await create(0n, 40n * unit, 0n)
		const backed = await create(210n * unit, 100n * unit, 2n * unit)
		await observe(2n * unit)
		const started = await liquidationStarted(unbacked)
		await settleFreeCut(unbacked, 0n)
		expect(await account(unbacked)).toMatchObject({ rep: 0n, commitment: 1n })
		expect(await liquidationStarted(unbacked)).toBe(started)
		expect(await account(backed)).toMatchObject({ rep: 210n * unit, commitment: 100n * unit })
		expect(await totals()).toEqual([210n * unit, 100n * unit + 1n])
		await validate()
	})

	test('queueing and partial takeovers retain source distress, and a ready exit still completes', async () => {
		const source = await create(100n, 10n, 10n)
		await observe(11n)
		const started = await liquidationStarted(source)
		const receiver = await split(source, 50n, 5n, 10n, 12n)
		expect(await liquidationStarted(source)).toBe(started)
		expect(await liquidationStarted(receiver)).toBe(0n)
		await request(source)
		await tryExecuteReduction(0n, 6n)
		expect(await account(source)).toMatchObject({ commitment: 5n, queued: true })
		expect(await liquidationStarted(source)).toBe(started)
		await claim(source)
		expect(await liquidationStarted(source)).toBe(started)
		await tryExecuteReduction(0n, 5n)
		expect(await account(source)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await liquidationStarted(source)).toBe(0n)
	})

	test('imported positions start distress at their first adverse child oracle observation', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 1n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(2), 100n, 10n, 10n, 0n] }))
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
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'recordObservation', args: [0n, 0n, zeroAddress, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'updatePosition', args: [1n, 10n, 10n, 10n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'tryExecuteReduction', args: [0n, 1n, 0n] }))).rejects.toThrow('Only underwriter ledger')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: artifact.abi, address, functionName: 'creditProportionalFees', args: [1n] }))).rejects.toThrow('Only underwriter ledger')
	})

	test('fork imports preserve requests and cannot grow a queued commitment', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))
		for (const order of [0n, 1n, 2n]) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, order] }))
		expect(await totals()).toEqual([300n, 30n])
		expect((await account(2n)).queued).toBe(true)
		await expect(create(100n, 10n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(tryExecuteReduction(20n, 20n)).rejects.toThrow('Commitment imports are open')
		await expect(credit(10n)).rejects.toThrow('Commitment imports are open')
		await expect(observe(20n)).rejects.toThrow('Commitment imports are open')
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 20n, 1n] }))).rejects.toThrow('Commitment imports are sealed')
		await expect(writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))).rejects.toThrow('Commitment imports already started')
		await expect(replace(2n, 200n, 20n, 20n)).rejects.toThrow('Queued commitment cannot increase')
		await tryExecuteReduction(20n, 20n)
		expect(await account(2n)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await account(3n)).toMatchObject({ commitment: 10n })
		await validate()
	})

	test('fees reach every position that shared leftover REP backs, before anyone touches the tree', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))
		// Eight positions of 1,000 with healthy prices from 100,000 to 170,000. Leftover REP then adds 100,000 to each.
		const rep = (price: bigint) => (price * 1_000n * 10_500n) / 10_000n
		for (let id = 1n; id <= 8n; id++) await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(Number(id)), rep(90_000n + id * 10_000n), 1_000n, (90_000n + id * 10_000n) * 10n ** 18n, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'shareLeftoverRep', args: [8n * rep(100_000n)] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		const expected = Array.from({ length: 8 }, () => 0n)
		for (let short = 1; short <= 7; short++) {
			await observe((195_000n + BigInt(short) * 10_000n) * 10n ** 18n)
			await credit(BigInt(8 - short) * 10n)
			for (let index = short; index < 8; index++) expected[index] = (expected[index] ?? 0n) + 10n
			expect(await Promise.all(expected.map(async (_, index) => (await account(BigInt(index + 1))).feesRawCollateral))).toEqual(expected)
		}
		expect((await account(1n)).rep).toBe(rep(200_000n))
	})

	test('fork imports retain partial residual goals and their order without accepting active reduction intent', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))
		const importPartial = (order: bigint, remaining: bigint) => writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPartial', args: [owner(Number(order)), 100n, 10n, 20n, remaining, order] }))
		await expect(importPartial(0n, 6n)).rejects.toThrow('Invalid imported reduction target')
		await expect(importPartial(1n, 10n)).rejects.toThrow('Invalid imported reduction target')
		await importPartial(1n, 6n)
		await importPartial(2n, 4n)
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		expect(await account(1n)).toMatchObject({ queued: true, commitment: 10n, targetCommitment: 6n })
		expect(await account(2n)).toMatchObject({ queued: true, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(1n, 20n, 0n)
		expect(await account(1n)).toMatchObject({ queued: false, commitment: 6n, targetCommitment: 0n })
		expect(await account(2n)).toMatchObject({ queued: true, commitment: 10n, targetCommitment: 4n })
		await tryExecutePositionReduction(2n, 20n, 0n)
		expect(await account(2n)).toMatchObject({ queued: false, commitment: 4n, targetCommitment: 0n })
		expect(await totals()).toEqual([200n, 10n])
		await validate()
	})

	test('an imported active position can transfer commitment without transferring old fees', async () => {
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'beginImports' }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'importPosition', args: [owner(1), 100n, 10n, 10n, 0n] }))
		await writeContractAndWait(client, () => client.writeContract({ abi: harnessArtifact.abi, address: harness, functionName: 'sealImports' }))
		await credit(50n)
		const receiver = await split(1n, 50n, 5n, 10n, 20n)
		expect(await account(1n)).toMatchObject({ rep: 50n, commitment: 5n, feesRawCollateral: 50n })
		expect(await account(receiver)).toMatchObject({ queued: false, rep: 50n, commitment: 5n, feesRawCollateral: 0n })
		expect(await client.readContract({ abi: artifact.abi, address, functionName: 'healthyCommitmentForNewDemand', args: [20n] })).toBe(5n)
		await request(receiver)
		await tryExecuteReduction(10n, 5n)
		expect(await account(receiver)).toMatchObject({ commitment: 0n, rep: 0n })
		expect(await account(1n)).toMatchObject({ commitment: 5n })
		await request(1n)
		await tryExecuteReduction(20n, 0n)
		expect(await account(1n)).toMatchObject({ commitment: 0n, rep: 0n, feesRawCollateral: 50n })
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
