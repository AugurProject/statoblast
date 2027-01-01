import { expect, test } from 'bun:test'
import { buildSecurityPoolCapitalTakeOverWithBoundsRequest } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { takeoverRequest } from '../testSupport/simulator/utils/contracts/takeover'
import { writeContractAndWait } from '../testSupport/simulator/utils/clients'
import { capitalUnit as unit, useCapitalTestFixture } from './statoblast/securityPoolCapitalTestFixture'

const OWNER = 0
const SECOND_ADDRESS = 1
const KEEPER = 2
const MAX = (1n << 256n) - 1n

const f = useCapitalTestFixture()

/** REP the owner loses to a keeper that takes 90 collateral two hours after the liquidation started. */
const ownerLoss = async (restart: boolean) => {
	const client = f.client()
	const price = (hundredths: bigint) => f.price((unit * hundredths) / 100n)
	const terms = (id: bigint) => client.readContract({ ...f.commitments, functionName: 'liquidationTerms', args: [id] })
	await writeContractAndWait(client, () => client.writeContract({ ...f.harness, functionName: 'setPriceError', args: [500_000n] }))
	await f.fundOwners()
	await f.deposit(OWNER, 105n * unit)
	const id = await f.authorize(OWNER, 100n * unit)
	await f.deposit(SECOND_ADDRESS, 500n * unit)
	await f.deposit(KEEPER, 5_000n * unit)
	await writeContractAndWait(client, () => client.writeContract({ ...f.harness, functionName: 'seedDemand', args: [100n * unit] }))

	await price(110n)
	const started = (await client.getBlock()).timestamp
	await f.getAnvilWindowEthereum().setTime(started + 3_000n)
	await price(104n)
	// The dip does not end the liquidation, and the clock keeps running.
	expect((await terms(id))[8]).toBe(started)
	await f.getAnvilWindowEthereum().setTime(started + 6_600n)
	await price(110n)
	expect((await terms(id))[8]).toBe(started)

	if (restart) {
		const sender = f.client(SECOND_ADDRESS)
		const epoch = await client.readContract({ ...f.commitments, functionName: 'latestObservationEpoch' })
		const bounds = { maximumOwnerPrincipal: MAX, maximumOwnerCommitment: MAX, expectedTargetHealthFactorBps: 10_000n, expectedAcceptedPriceEpoch: epoch }
		await writeContractAndWait(sender, () => sender.sendTransaction(buildSecurityPoolCapitalTakeOverWithBoundsRequest({ owner: sender.account.address, underwriterLedger: f.capital.address, positionId: id, commitment: unit, minimumTakeoverReward: 0n, maximumOwnAttoRep: 500n * unit, bounds })))
	}
	const pledged = (await f.position(id)).rep
	await f.getAnvilWindowEthereum().setTime(started + 7_200n)
	const keeper = f.client(KEEPER)
	await writeContractAndWait(keeper, async () => keeper.sendTransaction(await takeoverRequest(keeper, f.capital.address, id, 90n * unit, 0n, 5_000n * unit)))
	return pledged - (await f.position(id)).rep
}

const losses: bigint[] = []
test.each([false, true])('restart %s', async restart => {
	losses.push(await ownerLoss(restart))
})
test('a small takeover after a price dip does not restart the clock', () => {
	const [normal, restarted] = losses
	expect(restarted).toBeGreaterThan((normal ?? 0n) / 2n)
})
