import { describe, expect, test } from 'bun:test'
import { buildSecurityPoolCapitalTakeOverBatchRequest, buildSecurityPoolCapitalTakeOverWithBoundsRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { capitalUnit as E, useCapitalTestFixture } from './securityPoolCapitalTestFixture'

describe('Bounded takeover bundles', () => {
	const f = useCapitalTestFixture()
	const prepare = async () => {
		await f.fundOwners()
		await f.deposit(0, 105n * E)
		await f.deposit(1, 105n * E)
		const ids = [await f.authorize(0, 100n * E), await f.authorize(1, 100n * E)]
		await f.deposit(2, 400n * E)
		await writeContractAndWait(f.client(), () => f.client().writeContract({ ...f.harness, functionName: 'setDemandForPurchase', args: [200n * E] }))
		await f.price(2n * E)
		await f.getAnvilWindowEthereum().advanceTime(7200n)
		const epoch = await f.client().readContract({ ...f.capital, functionName: 'acceptedPriceEpoch' })
		const bounds = { maximumOwnerPrincipal: 650n * E, maximumOwnerCommitment: 200n * E, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch, expectedSourceBatch: 0n }
		const legs = ids.map(positionId => ({ positionId, commitment: 100n * E, minimumTakeoverReward: 1n, maximumOwnAttoRep: 400n * E, bounds }))
		return { owner: f.client(2).account.address, underwriterLedger: f.capital.address, legs }
	}
	const execute = async (parameters: Awaited<ReturnType<typeof prepare>>) => {
		const sender = f.client(2)
		const hash = await writeContractAndWait(sender, () => sender.sendTransaction(buildSecurityPoolCapitalTakeOverBatchRequest(parameters)))
		return (await sender.waitForTransactionReceipt({ hash })).gasUsed
	}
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
