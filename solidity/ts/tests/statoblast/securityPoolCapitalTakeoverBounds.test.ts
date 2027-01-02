import { statoblast_securityPool_capital_SecurityPoolCapitalLens_SecurityPoolCapitalLens as lensArtifact } from '../../types/contractArtifact'
import { liquidationProgress, takeoverRequest } from '../../testSupport/simulator/utils/contracts/takeover'
import { describe, expect, test } from 'bun:test'
import { encodeFunctionData, parseAbi } from '@zoltar/core-shared/evm/ethereum'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { readLedgerPrice } from '../../testSupport/ledgerPrices'

const boundedAbi = parseAbi(['function takeOverWithBounds(uint96 id,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 minimumHealthBps,uint256 expectedAcceptedPriceEpoch) bounds) returns(uint96)'])

describe('Statoblast: takeover owner consent bounds', () => {
	const fixture = useCapitalTestFixture((3n * E) / 5n)
	const prepare = async (receiverCommitment = 0n) => {
		await fixture.fundOwners()
		await fixture.deposit(0, 105n * E)
		await fixture.deposit(1, 500n * E)
		const source = await fixture.authorize(0, 100n * E)
		if (receiverCommitment !== 0n) await fixture.authorize(1, receiverCommitment)
		await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.harness, functionName: 'seedDemand', args: [100n * E + receiverCommitment] }))
		await fixture.price(2n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7201n)
		const epoch = await readLedgerPrice(fixture.client(), fixture.capital.address, 'epoch')
		return {
			source,
			bounds: { maximumOwnerPrincipal: (5525n * E) / 10n, maximumOwnerCommitment: receiverCommitment + 50n * E, minimumHealthBps: 10_000n, expectedAcceptedPriceEpoch: epoch },
		}
	}
	// Half the reward has vested after an hour, so half the pledged REP remains to back the source.
	for (const [principal, residual] of [
		[4_199_999_999_999_996n, 0n],
		[4_200_000_000_000_000n, 1_000_000_000_000_000n],
		[4_200_000_000_000_006n, 1_000_000_000_000_001n],
	] as const) {
		test(`takeover leaves ${residual} commitment for ${principal} attoREP near the minimum`, async () => {
			const commitment = 3_900_000_000_000_000n
			await fixture.fundOwners()
			await fixture.deposit(0, principal)
			await fixture.deposit(1, E)
			const source = await fixture.authorize(0, commitment)
			await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.harness, functionName: 'seedDemand', args: [commitment] }))
			await fixture.price(2n * E)
			await fixture.getAnvilWindowEthereum().advanceTime(3599n)
			const buyer = fixture.client(1)
			await writeContractAndWait(buyer, async () => buyer.sendTransaction(await takeoverRequest(buyer, fixture.capital.address, source, commitment, principal / 2n, E)))
			expect((await fixture.position((await fixture.owner(1)).positionId)).commitment).toBe(commitment - residual)
			expect((await fixture.position((await fixture.owner(1)).positionId)).rep).toBe(E + principal / 2n)
			expect((await fixture.owner(1)).freeAttoRep).toBe(0n)
			if (residual === 0n) {
				expect(await fixture.position(source)).toMatchObject({ rep: 0n, commitment: 0n })
				expect((await fixture.owner(0)).freeAttoRep).toBe(principal - principal / 2n)
			} else expect(await fixture.position(source)).toMatchObject({ rep: principal / 2n, commitment: residual })
		})
	}

	test('#1255 an active keeper repairs a target that queued reduction before becoming distressed', async () => {
		await fixture.fundOwners()
		await fixture.deposit(0, 105n * E)
		await fixture.deposit(1, 500n * E)
		const source = await fixture.authorize(0, 100n * E)
		const receiver = await fixture.authorize(1, 100n * E)
		await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.harness, functionName: 'seedDemand', args: [200n * E] }))
		await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [0n] }))
		const queued = await fixture.position(source)
		expect(queued.queued).toBe(true)
		await fixture.price(2n * E)
		await fixture.getAnvilWindowEthereum().advanceTime(7201n)
		const buyer = fixture.client(1)
		await writeContractAndWait(buyer, async () => buyer.sendTransaction(await takeoverRequest(buyer, fixture.capital.address, source, 50n * E, 0n, 0n)))
		expect(await fixture.position(receiver)).toMatchObject({ rep: (5525n * E) / 10n, commitment: 150n * E, queued: false, targetCommitment: 0n })
		expect(await fixture.position(source)).toMatchObject({ rep: (525n * E) / 10n, commitment: 50n * E, queued: queued.queued })
	})

	test.each([25n, 45n, 100n])('#2072 a takeover that fulfils a queued reduction leaves the receiver active for a request of %s', async requested => {
		await fixture.fundOwners()
		await fixture.deposit(0, 105n * E)
		await fixture.deposit(1, 500n * E)
		const source = await fixture.authorize(0, 100n * E)
		const setDemand = (demand: bigint) => writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.harness, functionName: 'seedDemand', args: [demand] }))
		await setDemand(100n * E)
		await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [80n * E] }))
		expect((await fixture.position(source)).queued).toBe(true)
		// Spare capacity appears, but nobody executes the queued reduction before the adverse price.
		await setDemand(75n * E)
		await fixture.price(2n * E)
		const started = (await fixture.client().getBlock()).timestamp
		await fixture.getAnvilWindowEthereum().setTime(started + 3599n)
		const buyer = fixture.client(1)
		await writeContractAndWait(buyer, async () => buyer.sendTransaction(await takeoverRequest(buyer, fixture.capital.address, source, requested * E, 0n, 500n * E)))
		const receiver = await fixture.position((await fixture.owner(1)).positionId)
		const remaining = await fixture.position(source)
		// Once half the reward has vested, a full repair transfers 50 and removes 25. The 25-unit
		// fill cuts 12.5 and leaves less than the requested 80.
		const filled = requested < 50n ? requested * E : 50n * E
		expect(remaining).toMatchObject({ queued: false, targetCommitment: 0n, commitment: 100n * E - filled - filled / 2n })
		expect(receiver.commitment).toBe(filled)
		expect(receiver).toMatchObject({ queued: false, targetCommitment: 0n })
		if (filled === 50n * E) expect(remaining.maxHealthyPrice).toBeGreaterThanOrEqual(2n * E)
	})

	test('the removed unbounded selector cannot acquire a position', async () => {
		const { source } = await prepare()
		const buyer = fixture.client(1)
		const data = encodeFunctionData({ abi: parseAbi(['function takeOver(uint96,uint256,uint256,uint256)']), functionName: 'takeOver', args: [source, 50n * E, 0n, 500n * E] })
		const before = await fixture.position(source)
		await expect(buyer.call({ to: fixture.capital.address, data })).rejects.toThrow(/^execution reverted$/)
		expect(await fixture.position(source)).toEqual(before)
	})

	test('a bounded takeover accepts the exact final principal and commitment consent', async () => {
		const { source, bounds } = await prepare()
		const buyer = fixture.client(1)
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 500n * E, bounds] }))
		expect(await fixture.position((await fixture.owner(1)).positionId)).toMatchObject({ rep: bounds.maximumOwnerPrincipal, commitment: bounds.maximumOwnerCommitment })
		expect(await fixture.position(source)).toMatchObject({ rep: (525n * E) / 10n, commitment: 50n * E })
	})
	test('owner snapshots show the partial reward and clear the clock on price recovery', async () => {
		const { source, bounds } = await prepare()
		const buyer = fixture.client(1)
		const lens = await buyer.readContract({ ...fixture.capital, functionName: 'lens' })
		const snapshot = async () => {
			const args = [fixture.capital.address, fixture.client().account.address] as const
			const owner = await buyer.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'ownerState', args })
			const collateral = await buyer.readContract({ abi: lensArtifact.abi, address: lens, functionName: 'ownerCollateral', args })
			expect([...collateral]).toEqual([owner.principal, owner.commitment, owner.withdrawable])
			expect(await liquidationProgress(buyer, fixture.commitments.address, source)).toEqual({ elapsed: owner.liquidationElapsed, paidAttoRep: owner.takeoverRewardPaidAttoRep })
			return owner
		}
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 500n * E, bounds] }))
		const open = await snapshot()
		expect(open.liquidationStarted).toBeGreaterThan(0)
		expect(open.liquidationElapsed).toBe((await buyer.getBlock()).timestamp - BigInt(open.liquidationStarted))
		expect(open.takeoverRewardPaidAttoRep).toBe((525n * E) / 10n)
		await fixture.price((3n * E) / 5n)
		expect(await snapshot()).toMatchObject({ liquidationStarted: 0n, liquidationElapsed: 0n, takeoverRewardPaidAttoRep: 0n })
		await fixture.price(2n * E)
		const reopened = await snapshot()
		expect(reopened.liquidationStarted).toBeGreaterThan(open.liquidationStarted)
		expect(reopened.takeoverRewardPaidAttoRep).toBe(0n)
	})
	test('an existing receiver must consent to its entire resulting position, including previous principal and commitment', async () => {
		const { source, bounds } = await prepare(100n * E)
		const buyer = fixture.client(1)
		const call = (maximumOwnerPrincipal: bigint, maximumOwnerCommitment: bigint) =>
			writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 0n, { ...bounds, maximumOwnerPrincipal, maximumOwnerCommitment }] }))
		await expect(call((525n * E) / 10n, bounds.maximumOwnerCommitment)).rejects.toThrow('Takeover owner principal exceeds limit')
		await expect(call(bounds.maximumOwnerPrincipal, 50n * E)).rejects.toThrow('Takeover owner commitment exceeds limit')
		expect(await fixture.position((await fixture.owner(1)).positionId)).toMatchObject({ rep: 500n * E, commitment: 100n * E })
		await call(bounds.maximumOwnerPrincipal, bounds.maximumOwnerCommitment)
		expect(await fixture.position((await fixture.owner(1)).positionId)).toMatchObject({ rep: bounds.maximumOwnerPrincipal, commitment: 150n * E })
	})
	test('a same-owner deposit after the quote cannot bypass the fixed final principal cap by raising the idle-funds allowance', async () => {
		const { source, bounds } = await prepare()
		const buyer = fixture.client(1)
		await fixture.deposit(1, E)
		const previous = await fixture.owner(1)
		await expect(writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 501n * E, bounds] }))).rejects.toThrow('Takeover owner principal exceeds limit')
		expect(await fixture.owner(1)).toEqual(previous)
		expect(await fixture.position(source)).toMatchObject({ rep: 105n * E, commitment: 100n * E })
	})

	test('an exit that the owner queues after the quote does not stop the takeover', async () => {
		const { source, bounds } = await prepare()
		const buyer = fixture.client(1)
		await writeContractAndWait(fixture.client(), () => fixture.client().writeContract({ ...fixture.capital, functionName: 'setCommitment', args: [0n] }))
		expect((await fixture.position(source)).queued).toBe(true)
		await writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 500n * E, bounds] }))
		// The owner's remaining commitment keeps its request. The receiver has none.
		expect(await fixture.position(source)).toMatchObject({ commitment: 50n * E, queued: true, targetCommitment: 0n })
		expect(await fixture.position((await fixture.owner(1)).positionId)).toMatchObject({ commitment: 50n * E, queued: false })
	})

	test.each([
		{ receiver: 'an empty', previous: 0n, highest: 52_619n },
		{ receiver: 'an existing', previous: 100n * E, highest: 17_539n },
	])('$receiver receiver is refused below its minimum health and accepted at it', async ({ previous, highest }) => {
		const { source, bounds } = await prepare(previous)
		const buyer = fixture.client(1)
		const call = (minimumHealthBps: bigint) => writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 500n * E, { ...bounds, minimumHealthBps }] }))
		for (const belowFullBacking of [0n, 9_999n]) await expect(call(belowFullBacking)).rejects.toThrow('Invalid health or price')
		await expect(call(highest + 1n)).rejects.toThrow('Receiver collateral insufficient')
		await call(highest)
		expect(await fixture.position((await fixture.owner(1)).positionId)).toMatchObject({ rep: bounds.maximumOwnerPrincipal, commitment: previous + 50n * E })
	})

	for (const mutation of ['principal', 'commitment', 'health', 'price'] as const) {
		test(`a changed ${mutation} bound reverts atomically without consuming principal or changing obligations`, async () => {
			const { source, bounds } = await prepare()
			const buyer = fixture.client(1)
			if (mutation === 'principal') bounds.maximumOwnerPrincipal--
			if (mutation === 'commitment') bounds.maximumOwnerCommitment--
			// 552.5 REP backs 50 of commitment at price 2, which needs 105 REP, at 526.19% health.
			if (mutation === 'health') bounds.minimumHealthBps = 52_620n
			if (mutation === 'price') await fixture.price(2n * E)
			const previous = {
				source: await fixture.position(source),
				buyer: await fixture.owner(1),
				balance: await buyer.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.capital.address] }),
			}
			const reason = { principal: 'Takeover owner principal exceeds limit', commitment: 'Takeover owner commitment exceeds limit', health: 'Receiver collateral insufficient', price: 'Takeover price epoch changed' }[mutation]
			await expect(writeContractAndWait(buyer, () => buyer.writeContract({ abi: boundedAbi, address: fixture.capital.address, functionName: 'takeOverWithBounds', args: [source, 50n * E, 0n, 500n * E, bounds] }))).rejects.toThrow(reason)
			expect(await fixture.position(source)).toEqual(previous.source)
			expect(await fixture.owner(1)).toEqual(previous.buyer)
			expect(await buyer.readContract({ ...fixture.token, functionName: 'balanceOf', args: [fixture.capital.address] })).toBe(previous.balance)
		})
	}
})
