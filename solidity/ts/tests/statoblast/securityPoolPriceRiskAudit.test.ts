import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { describe, expect, test } from 'bun:test'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import {
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction as auctionArtifact,
} from '../../types/contractArtifact'
import { prepareSecurityPoolCollateralRepairAuction } from './securityPoolCollateralRepairAuctionFixture'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

// Executable audit boundaries, not assertions that the oracle is truthful.
// These cases deliberately settle undisputed wrong prices through the real feed.
// They prevent the backing-preserving repair change being mistaken for a fix
// to #1344's separate withdrawal and auction-allocation risks.
describe('Statoblast: remaining accepted-price assumptions (#1344)', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })

	test('the reserve blocks an immediate withdrawal but a sustained wrong-low price can still allow it', async () => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		const owner = fixture.owner()
		const capital = { abi: capitalArtifact.abi, address: fixture.underwriterLedger }
		const withdraw = () => writeContractAndWait(owner, () => owner.writeContract({ ...capital, functionName: 'withdrawPrincipal', args: [340n * unit, owner.account.address] }))
		await expect(withdraw()).rejects.toThrow('Owner collateral too low')
		await fixture.refreshPrice(fixture.base.questionId, unit / 8n)
		await expect(withdraw()).rejects.toThrow('Reserve backing insufficient')
		// After both high-water buckets expire, the reserve still stresses the new quote.
		await fixture.base.mockWindow.advanceTime(4n * 3600n)
		await fixture.refreshPrice(fixture.base.questionId, unit / 8n)
		await withdraw()
		expect((await readOwnerCollateral(owner, capital.address, owner.account.address))[0]).toBe(60n * unit)
		await fixture.refreshPrice(fixture.base.questionId, unit)
		const [, , backed] = await owner.readContract({ ...capital, functionName: 'totals' })
		const multiplier = await owner.readContract({ ...capital, functionName: 'securityMultiplierBps' })
		const conservative = await owner.readContract({ ...capital, functionName: 'conservativePrice' })
		expect(backed).toBe((((60n * unit * 10_000n) / multiplier) * unit) / conservative)
		expect(backed).toBeLessThan(await owner.readContract({ ...capital, functionName: 'demandRawCollateral' }))
	})

	test('an undisputed wrong-high closing price still increases a winning bid’s REP allocation', async () => {
		const context = await prepareSecurityPoolCollateralRepairAuction(fixture)
		await context.report()
		await context.open()
		const bid = await context.bid(context.other, 5n, 6n * unit)
		const saved = await context.mock.anvilSnapshot()
		await context.closingQuote()
		await context.finalize()
		const fair = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })
		expect(fair.principalAttoRep).toBe(30n * unit)
		await context.mock.anvilRevert(saved)
		await context.mock.setTime(context.deadline - 1000n)
		const reportStake = await context.owner.readContract({ abi: feedArtifact.abi, address: context.feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [50n * unit] })
		await context.report(50n * unit, reportStake)
		await context.finalize()
		const wrong = await context.owner.readContract({ abi: auctionArtifact.abi, address: context.auction, functionName: 'previewBid', args: [bid.id] })
		expect(wrong.usedRawCollateral).toBe(fair.usedRawCollateral)
		expect(wrong.filledLots).toBe(fair.filledLots)
		expect(wrong.principalAttoRep).toBeGreaterThan(fair.principalAttoRep)
	})
})
