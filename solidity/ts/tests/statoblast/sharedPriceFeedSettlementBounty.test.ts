import { describe, expect, test } from 'bun:test'
import { decodeEventLog, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { getOpenOracleGameTuple, getOpenOracleHelperTuple } from '@zoltar/open-oracle-shared/openOracle/openOracle'
import { statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact, statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact } from '../../types/contractArtifact'
import { createWriteClient, writeContractAndWait, type WriteClient } from '../../testSupport/simulator/utils/clients'
import { TEST_ADDRESSES } from '../../testSupport/simulator/utils/constants'
import { getOpenOracleReportMeta, getPendingReportId, getRequestPriceCostAttoEth, loadOpenOracleEventState, openOracleSettle, openOracleSettleWithGasPrice, requestPriceWithValue, sharedFeedSettle } from '../../testSupport/simulator/utils/contracts/statoblast'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'
import { openOracleError } from './openOracleErrors'

const REPORT_PENDING = 0n
const REPORT_ACCEPTED = 1n
const REPORT_REJECTED = 2n
const RAMP_SECONDS = 300n

describe('Statoblast: shared price feed settlement bounty', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const setNextBlockBaseFee = async (baseFee: bigint) => await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${baseFee.toString(16)}`] })
	const prepare = async () => {
		await fixture.prepare(1_000n * unit, 100n * unit)
		const sponsor = fixture.owner()
		const settler = createWriteClient(fixture.base.mockWindow, TEST_ADDRESSES[3])
		const feed = { abi: feedArtifact.abi, address: fixture.poolFor(fixture.base.questionId).priceFeed }
		const oracle = { abi: oracleArtifact.abi, address: await sponsor.readContract({ ...feed, functionName: 'openOracle' }) }
		// Leave the validity window of the report made by the fixture before asking for a newer one.
		await fixture.base.mockWindow.advanceTime(3600n)
		const bounty = await getRequestPriceCostAttoEth(sponsor, feed.address)
		await requestPriceWithValue(sponsor, feed.address, bounty, unit)
		const report = await getPendingReportId(sponsor, feed.address)
		const { game } = (await loadOpenOracleEventState(sponsor, report)).latest
		const eligibleAt = game.reportTimestamp + game.settlementTime
		/** OpenOracle keeps one unit behind the first credit of an account. */
		const credit = async (client: WriteClient) => {
			const stored = await sponsor.readContract({ ...oracle, functionName: 'tokenHolder', args: [client.account.address, zeroAddress] })
			return stored === 0n ? 0n : stored - 1n
		}
		const candidate = () => sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [report] })
		const outcome = () => sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })
		/** Runs the next transaction exactly `elapsed` seconds after the report became eligible. */
		const at = (elapsed: bigint) => fixture.base.mockWindow.setTime(eligibleAt + elapsed - 1n)
		const payment = (elapsed: bigint) => (elapsed >= RAMP_SECONDS ? bounty : (bounty * elapsed * elapsed) / (RAMP_SECONDS * RAMP_SECONDS))
		const sponsorBefore = await credit(sponsor)
		return { sponsor, settler, feed, oracle, bounty, report, eligibleAt, credit, candidate, outcome, at, payment, sponsorBefore }
	}

	test('the feed holds the bounty and OpenOracle offers no reward of its own', async () => {
		const { sponsor, feed, bounty, report, candidate } = await prepare()
		expect((await getOpenOracleReportMeta(sponsor, report)).settlerRewardAttoEth).toBe(0n)
		expect((await candidate()).bountyAttoEth).toBe(bounty)
		expect(await sponsor.getBalance({ address: feed.address })).toBe(bounty)
	})

	test.each([1n, 30n, 150n, 299n, 300n, 400n])('a settler %s seconds after eligibility earns the quadratic share and the sponsor gets the rest', async elapsed => {
		const { sponsor, settler, feed, oracle, bounty, report, credit, candidate, outcome, at, payment, sponsorBefore } = await prepare()
		await at(elapsed)
		const receipt = await settler.waitForTransactionReceipt({ hash: await sharedFeedSettle(settler, report) })
		const paid = payment(elapsed)
		expect(await outcome()).toBe(REPORT_ACCEPTED)
		expect(await credit(settler)).toBe(paid)
		expect(await credit(sponsor)).toBe(sponsorBefore + bounty - paid)
		expect((await candidate()).bountyAttoEth).toBe(0n)
		expect(await sponsor.getBalance({ address: feed.address })).toBe(0n)
		const split = receipt.logs.flatMap(log => {
			if (log.address.toLowerCase() !== feed.address.toLowerCase()) return []
			const event = decodeEventLog({ abi: feed.abi, topics: log.topics, data: log.data })
			return event.eventName === 'SettlementBountyPaid' ? [event.args] : []
		})
		expect(split).toEqual([{ reportId: report, settler: settler.account.address, paidAttoEth: paid, refundedAttoEth: bounty - paid }])
		await writeContractAndWait(settler, () => settler.writeContract({ ...oracle, functionName: 'withdraw', args: [zeroAddress, paid] }))
		expect(await credit(settler)).toBe(0n)
	})

	test('the payment preview follows the same curve', async () => {
		const { sponsor, feed, report, eligibleAt, payment } = await prepare()
		const preview = () => sponsor.readContract({ ...feed, functionName: 'settlementPayment', args: [report] })
		expect(await preview()).toBe(0n)
		for (const elapsed of [0n, 60n, 300n]) {
			await fixture.base.mockWindow.setTime(eligibleAt + elapsed)
			await fixture.base.mockWindow.request({ method: 'evm_mine', params: [] })
			const now = (await sponsor.getBlock()).timestamp - eligibleAt
			expect(await preview()).toBe(payment(now))
		}
	})

	test('settling in OpenOracle directly earns nothing and refunds the sponsor in full', async () => {
		const { sponsor, settler, bounty, report, credit, outcome, at, sponsorBefore } = await prepare()
		await at(400n)
		await openOracleSettle(settler, report)
		expect(await outcome()).toBe(REPORT_ACCEPTED)
		expect(await credit(settler)).toBe(0n)
		expect(await credit(sponsor)).toBe(sponsorBefore + bounty)
	})

	test('a settled report cannot pay twice and an unknown report cannot be settled', async () => {
		const { sponsor, settler, feed, report, credit, at } = await prepare()
		await at(400n)
		await sharedFeedSettle(settler, report)
		const settled = await credit(settler)
		await expect(sharedFeedSettle(settler, report)).rejects.toThrow(openOracleError('AlreadySettled'))
		await expect(settler.writeContract({ ...feed, functionName: 'recoverReport', args: [report] })).rejects.toThrow('No report to recover')
		expect(await credit(settler)).toBe(settled)
		const { game, helper } = (await loadOpenOracleEventState(sponsor, report)).latest
		await expect(settler.writeContract({ ...feed, functionName: 'settle', args: [report + 1n, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper)] })).rejects.toThrow('Unknown report')
	})

	test('a settlement attempted before eligibility leaves the bounty in place', async () => {
		const { settler, bounty, report, candidate } = await prepare()
		await expect(sharedFeedSettle(settler, report)).rejects.toThrow(openOracleError('SettleTooEarly'))
		expect((await candidate()).bountyAttoEth).toBe(bounty)
	})

	test('above the base-fee ceiling the feed refuses, and a deferred report pays whoever recovers it', async () => {
		const { sponsor, settler, feed, bounty, report, credit, candidate, outcome, at, payment, sponsorBefore } = await prepare()
		const [, ceiling] = await candidate()
		const { game, helper } = (await loadOpenOracleEventState(sponsor, report)).latest
		await at(10n)
		await setNextBlockBaseFee(ceiling + 1n)
		await expect(writeContractAndWait(settler, () => settler.writeContract({ ...feed, functionName: 'settle', args: [report, getOpenOracleGameTuple(game), getOpenOracleHelperTuple(helper)], gas: 6_000_000n, gasPrice: ceiling + 1n }))).rejects.toThrow('Base fee too high')
		await at(20n)
		await setNextBlockBaseFee(ceiling + 1n)
		await openOracleSettleWithGasPrice(sponsor, report, ceiling + 1n)
		expect(await outcome()).toBe(REPORT_PENDING)
		expect((await candidate()).bountyAttoEth).toBe(bounty)
		await at(100n)
		await setNextBlockBaseFee(ceiling)
		await writeContractAndWait(settler, () => settler.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: ceiling, gas: 6_000_000n }))
		expect(await outcome()).toBe(REPORT_ACCEPTED)
		// The payment still counts from eligibility, not from the deferred settlement.
		expect(await credit(settler)).toBe(payment(100n))
		expect(await credit(sponsor)).toBe(sponsorBefore + bounty - payment(100n))
	})

	test('a report rejected as stale still pays its settler', async () => {
		const { sponsor, settler, feed, bounty, report, credit, outcome, at } = await prepare()
		await at(await sponsor.readContract({ ...feed, functionName: 'priceValidityWindowSeconds' }))
		await sharedFeedSettle(settler, report)
		expect(await outcome()).toBe(REPORT_REJECTED)
		expect(await credit(settler)).toBe(bounty)
	})
})
