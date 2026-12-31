import { describe, expect, test } from 'bun:test'
import { securityPoolTakeoverSource, securityPoolRestorativeFill, buildSecurityPoolCapitalTakeOverBatchRequest, buildSecurityPoolCapitalTakeOverWithBoundsRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'
import { readLedgerPrice } from '../../testSupport/ledgerPrices'

describe('Bounded takeover bundles', () => {
	const f = useCapitalTestFixture((3n * E) / 5n)
	const prepare = async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		await f.deposit(1, 105n * E)
		const ids = [await f.authorize(0, 100n * E), await f.authorize(1, 100n * E)]
		await f.deposit(2, 400n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [200n * E] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		const epoch = await readLedgerPrice(f.client(), f.capital.address, 'epoch')
		const bounds = { maximumOwnerPrincipal: 650n * E, maximumOwnerCommitment: 200n * E, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch: 0n }
		const legs = ids.map(positionId => ({ positionId, commitment: 100n * E, minimumTakeoverReward: 1n, maximumOwnAttoRep: 400n * E, bounds }))
		return { owner: f.client(2).account.address, underwriterLedger: f.capital.address, legs }
	}
	const execute = async (parameters: Awaited<ReturnType<typeof prepare>>) => {
		const sender = f.client(2)
		const hash = await writeContractAndWait(sender, () => sender.sendTransaction(buildSecurityPoolCapitalTakeOverBatchRequest(parameters)))
		return (await sender.waitForTransactionReceipt({ hash })).gasUsed
	}
	test.each([false, true])('a smaller SDK quote restores a twice-minimum position on chain (after a full leg=%s)', async bundled => {
		await f.fundOwners()
		const minimum = await f.client().readContract({ ...f.capital, functionName: 'minimumCommitmentRawCollateral' })
		await f.deposit(0, (315n * minimum) / 100n)
		const positionId = await f.authorize(0, 2n * minimum)
		await f.deposit(1, 40n * minimum)
		const receiver = await f.authorize(1, minimum)
		const extra = bundled ? 20n * minimum : 0n
		if (bundled) await f.deposit(2, (315n * extra) / 200n)
		const first = bundled ? await f.authorize(2, extra) : 0n
		const demandRawCollateral = minimum + ((2n * minimum + extra) * 9n) / 10n
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'seedDemand', args: [demandRawCollateral] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		const terms = () => f.client().readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [positionId] })
		const [trigger, price, spare, liquidationElapsed] = await terms()
		const source = securityPoolTakeoverSource(
			{ conservativePrice: price, securityMultiplierBps: 10500n, totalCommitmentRawCollateral: 3n * minimum + extra, demandRawCollateral, economics: { minimumCommitmentRawCollateral: minimum } },
			{ ...(await f.position(positionId)), liquidationTerms: [trigger, price, spare], liquidationElapsed },
		)
		expect(source.maximumTakeoverCommitment).toBe(source.commitment)
		const smaller = securityPoolRestorativeFill(source, minimum)
		if (!smaller) throw new Error('Expected a smaller repair')
		const sender = f.client(1)
		const epoch = await readLedgerPrice(sender, f.capital.address, 'epoch')
		const bounds = { maximumOwnerPrincipal: 60n * minimum, maximumOwnerCommitment: 25n * minimum, expectedTargetHealthFactorBps: 10000n, expectedAcceptedPriceEpoch: epoch, liquidationEpoch: 0n }
		const account = { owner: sender.account.address, underwriterLedger: f.capital.address }
		// The first repair changes the rounded allowance for the second source.
		// Only the batch needs a small margin below the standalone quote.
		const minimumTakeoverReward = bundled ? smaller.takeoverReward - 10n : smaller.takeoverReward
		const leg = { positionId, commitment: smaller.commitment, minimumTakeoverReward, maximumOwnAttoRep: 0n, bounds }
		const request = bundled ? buildSecurityPoolCapitalTakeOverBatchRequest({ ...account, legs: [{ ...leg, positionId: first, commitment: extra, minimumTakeoverReward: 1n }, leg] }) : buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...account, ...leg })
		await writeContractAndWait(sender, () => sender.sendTransaction(request))
		expect((await terms()).liquidation).toBe(0n)
		expect((await f.position(positionId)).maxHealthyPrice).toBeGreaterThanOrEqual(price)
		expect((await f.position(positionId)).commitment).toBeGreaterThanOrEqual(minimum)
		expect(smaller.remainingCommitment).toBeGreaterThanOrEqual(minimum)
		expect((await f.position(receiver)).rep).toBeGreaterThanOrEqual(40n * minimum + minimumTakeoverReward)
		if (bundled) expect((await f.position(first)).maxHealthyPrice).toBeGreaterThanOrEqual(price)
	})

	test('the SDK and ledger reject empty or oversized bundles', async () => {
		const parameters = await prepare()
		for (const legs of [
			[],
			Array.from({ length: 5 }, () => parameters.legs)
				.flat()
				.slice(0, 9),
		]) {
			expect(() => buildSecurityPoolCapitalTakeOverBatchRequest({ ...parameters, legs })).toThrow('one to eight')
			const requests = legs.map(({ positionId, commitment, minimumTakeoverReward, maximumOwnAttoRep, bounds }) => ({ positionId, request: { commitment, minimumReward: minimumTakeoverReward, maximumOwnAttoRep, bounds } }))
			await expect(f.client(2).simulateContract({ ...f.capital, functionName: 'takeOverBatch', args: [requests] })).rejects.toThrow('Invalid takeover batch size')
		}
	})
	test('a later exposure violation rolls back all legs', async () => {
		const parameters = await prepare()
		const before = await f.owner(2)
		const legs = parameters.legs.map(leg => ({ ...leg, bounds: { ...leg.bounds, maximumOwnerCommitment: 150n * E } }))
		await expect(execute({ ...parameters, legs })).rejects.toThrow('Takeover owner commitment exceeds limit')
		expect(await f.owner(2)).toEqual(before)
		for (const leg of legs) expect((await f.position(leg.positionId)).commitment).toBe(100n * E)
	})
	test('#2121 fees earned before a takeover stay with the owners who lost the positions', async () => {
		const parameters = await prepare()
		// No position is fully backed at this price, so both owners share the fees equally.
		await f.fundFees(100n * E)
		await f.getAnvilWindowEthereum().advanceTime(86_401n)
		for (const { positionId } of parameters.legs) expect((await f.position(positionId)).feesRawCollateral).toBe(0n)
		await execute(parameters)
		await f.checkpoint(0)
		for (const { positionId } of parameters.legs) expect((await f.position(positionId)).feesRawCollateral).toBe(50n * E)
		expect((await f.position((await f.owner(2)).positionId)).feesRawCollateral).toBe(0n)
	})
	test('one checkpoint costs less than two individual transactions with identical final exposure', async () => {
		const parameters = await prepare()
		const ethereum = f.getAnvilWindowEthereum()
		const snapshot = await ethereum.request({ method: 'evm_snapshot', params: [] })
		const bundled = await execute(parameters)
		const owner = await f.owner(2)
		const received = await f.position(owner.positionId)
		expect(received.commitment).toBe(200n * E)
		expect(received.rep).toBe(610n * E)
		await ethereum.request({ method: 'evm_revert', params: [snapshot] })
		const sender = f.client(2)
		let separate = 0n
		for (const leg of parameters.legs) {
			const hash = await writeContractAndWait(sender, () => sender.sendTransaction(buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...parameters, ...leg })))
			separate += (await sender.waitForTransactionReceipt({ hash })).gasUsed
		}
		expect(await f.position((await f.owner(2)).positionId)).toEqual(received)
		expect(bundled).toBeLessThan(separate)
		console.info({ bundled, separate })
	})
})
