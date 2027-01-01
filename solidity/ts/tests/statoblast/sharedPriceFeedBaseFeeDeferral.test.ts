import { readOwnerCollateral } from '../../testSupport/capitalLens'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { describe, expect, test } from 'bun:test'
import { priceReportRejectionReason } from '@zoltar/statoblast-shared/statoblast/priceReportRejection'
import { decodeEventLog, keccak256, maxUint256, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact,
	statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact,
	statoblast_openOracle_OpenOracle_OpenOracle as oracleArtifact,
} from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { openOracleSettleWithGasPrice, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { reportTakeovers } from '../../testSupport/simulator/utils/contracts/takeover'
import { unit, useSecurityPoolFixture } from './securityPoolFixture'

const attoEthPerNanoEth = 10n ** 9n
// The owner's 400 REP no longer backs its sold 100 ETH commitment at this price, so the attached takeover succeeds.
const price = 4n * unit
const REPORT_PENDING = 0n
const REPORT_ACCEPTED = 1n
const REPORT_REJECTED = 2n

type Log = { address: string; topics: readonly Hex[]; data: Hex }
const feedTopics = new Set([keccak256('PriceReportRejected(uint256,uint8,uint256,uint256)'), keccak256('PriceReportDeferred(uint256,uint256,uint256)'), keccak256('PriceReported(uint256,uint256,uint256)'), keccak256('ReportOperationAttempted(uint256,address,uint256,bool)')])

const feedEvents = (logs: readonly Log[], address: string) =>
	logs
		.filter(log => log.address.toLowerCase() === address.toLowerCase() && log.topics[0] !== undefined && feedTopics.has(log.topics[0]))
		.map(log => {
			const [signature, ...rest] = log.topics
			if (signature === undefined) throw new Error('Feed log has no signature topic')
			const event = decodeEventLog({ abi: feedArtifact.abi, topics: [signature, ...rest], data: log.data })
			if (event.eventName === 'PriceReportRejected') return `PriceReportRejected(${priceReportRejectionReason(event.args.reason)})`
			if (event.eventName === 'ReportOperationAttempted') return `ReportOperationAttempted(success=${event.args.success})`
			return event.eventName
		})

// Every report records maxSettlementBaseFee = 3 x (request base fee + priority fee), but anyone
// may choose the settlement block. A settlement above that ceiling must not void the report:
// it stays pending until a recovery at or below the ceiling completes it, or it goes stale.
describe('Statoblast: shared price feed defers settlements above the report base-fee ceiling', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })
	const setNextBlockBaseFee = async (baseFee: bigint) => await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${baseFee.toString(16)}`] })

	const sponsorReportWithTakeover = async () => {
		await fixture.prepare(400n * unit, 100n * unit)
		await fixture.mint(100n * unit)
		const sponsor = fixture.other()
		const settler = fixture.owner()
		await fixture.deposit(3_000n * unit, sponsor)
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		const weth = await sponsor.readContract({ ...feed, functionName: 'weth' })
		const reportWeth = await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [price] })
		await wrapWeth(sponsor, reportWeth)
		await approveToken(sponsor, weth, address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		const bounty = 3n * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		const timestamp = (await sponsor.getBlock()).timestamp
		const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [settler.account.address] })
		const takeover = reportTakeovers({ positionId, commitment: 100n * unit, minimumPrice: price, maximumPrice: price, deadline: timestamp + 5_000n })
		// Requested at a 1 nanoETH per gas base fee with the default 10 nanoETH per gas report priority fee: a 33 nanoETH per gas ceiling.
		await setNextBlockBaseFee(1n * attoEthPerNanoEth)
		await writeContractAndWait(sponsor, () =>
			sponsor.writeContract({
				...feed,
				functionName: 'requestSecurityPoolPriceWithTakeovers',
				args: [price, reportWeth, bounty, MAX_UINT256, takeover],
				value: bounty,
				gasPrice: 2n * attoEthPerNanoEth,
			}),
		)
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })
		const [, ceiling] = await sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [report] })
		expect(ceiling).toBe(33n * attoEthPerNanoEth)
		return { sponsor, settler, feed, weth, report, ceiling }
	}

	const settleAboveCeiling = async () => {
		const setup = await sponsorReportWithTakeover()
		const { sponsor, settler, feed, report, ceiling } = setup
		const lastSettlementBefore = await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })
		await fixture.base.mockWindow.advanceTime(481n)
		const spike = ceiling + 1n
		await setNextBlockBaseFee(spike)
		const receipt = await settler.waitForTransactionReceipt({ hash: await openOracleSettleWithGasPrice(settler, report, spike) })
		expect(receipt.status).toBe('success')
		return { ...setup, receipt, spike, lastSettlementBefore }
	}

	const commitmentOf = async (owner: `0x${string}`) => (await readOwnerCollateral(fixture.owner(), capital().address, owner)).commitment

	test('a third-party settlement one attoETH per gas above the ceiling leaves the report pending and its funding released', async () => {
		const { sponsor, feed, weth, report, receipt, spike, lastSettlementBefore } = await settleAboveCeiling()

		expect(feedEvents(receipt.logs, feed.address)).toEqual(['PriceReportDeferred'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_PENDING)
		expect(await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(report)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(lastSettlementBefore)
		expect(await commitmentOf(sponsor.account.address)).toBe(0n)
		// OpenOracle settled the game and credited the sponsor; withdrawal is a separate sponsor action.
		const oracle = await sponsor.readContract({ ...feed, functionName: 'openOracle' })
		await writeContractAndWait(sponsor, () => sponsor.writeContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'withdraw', args: [weth, maxUint256], gasPrice: spike }))
		expect(await sponsor.readContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'tokenHolder', args: [sponsor.account.address, weth] })).toBeLessThanOrEqual(1n)
		const [, , , , settledAt] = await sponsor.readContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'storedGame', args: [report] })
		expect(BigInt(settledAt)).toBeGreaterThan(0n)
		// Recovery cannot complete the report while the base fee is still above the ceiling.
		await setNextBlockBaseFee(spike)
		await expect(sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: spike, gas: 8_000_000n })).rejects.toThrow('Base fee too high')
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_PENDING)
	})

	test('a settlement at the ceiling is accepted', async () => {
		const { sponsor, settler, feed, report, ceiling } = await sponsorReportWithTakeover()
		await fixture.base.mockWindow.advanceTime(481n)
		await setNextBlockBaseFee(ceiling)
		const receipt = await settler.waitForTransactionReceipt({ hash: await openOracleSettleWithGasPrice(settler, report, ceiling) })

		expect(feedEvents(receipt.logs, feed.address)).toEqual(['PriceReported', 'ReportOperationAttempted(success=true)'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_ACCEPTED)
	})

	test('a settlement after the validity window is rejected', async () => {
		const { sponsor, settler, feed, report, ceiling } = await sponsorReportWithTakeover()
		const oracle = await sponsor.readContract({ ...feed, functionName: 'openOracle' })
		const [, , , reportedAt, , , , settlementTime] = await sponsor.readContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'storedGame', args: [report] })
		const validity = await sponsor.readContract({ ...feed, functionName: 'priceValidityWindowSeconds' })
		await fixture.base.mockWindow.setTime(BigInt(reportedAt) + BigInt(settlementTime) + validity)
		await setNextBlockBaseFee(ceiling)
		const receipt = await settler.waitForTransactionReceipt({ hash: await openOracleSettleWithGasPrice(settler, report, ceiling) })

		expect(feedEvents(receipt.logs, feed.address)).toEqual(['PriceReportRejected(Report stale)'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_REJECTED)
	})

	test('recovery at the ceiling accepts the settled price at its original timestamp and runs the sponsor takeover', async () => {
		const { sponsor, settler, feed, report, ceiling } = await settleAboveCeiling()
		const oracle = await sponsor.readContract({ ...feed, functionName: 'openOracle' })
		const [, , , reportedAt, , , , settlementTime] = await sponsor.readContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'storedGame', args: [report] })

		await fixture.base.mockWindow.advanceTime(12n)
		await setNextBlockBaseFee(ceiling)
		const receipt = await settler.waitForTransactionReceipt({ hash: await writeContractAndWait(settler, () => settler.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: ceiling, gas: 8_000_000n })) })

		expect(feedEvents(receipt.logs, feed.address)).toEqual(['PriceReported', 'ReportOperationAttempted(success=true)'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_ACCEPTED)
		expect(await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })).toBe(0n)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastPrice' })).toBe(price)
		// Freshness runs from the settled observation, not from the later recovery block.
		expect(await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(BigInt(reportedAt) + BigInt(settlementTime))
		expect(await commitmentOf(sponsor.account.address)).toBeGreaterThan(0n)
	})

	test('recovery without enough gas for the sponsor takeover reverts and leaves the report recoverable', async () => {
		const { sponsor, settler, feed, report, ceiling } = await settleAboveCeiling()
		const priceBefore = await sponsor.readContract({ ...feed, functionName: 'lastPrice' })
		const recover = async (gas: bigint) => {
			await setNextBlockBaseFee(ceiling)
			return writeContractAndWait(settler, () => settler.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: ceiling, gas }))
		}
		// Enough to accept the price, but not to also forward the 3,000,000 gas that the sponsor paid for.
		await expect(recover(3_000_000n)).rejects.toThrow('Takeover gas too low')
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_PENDING)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastPrice' })).toBe(priceBefore)
		expect(await commitmentOf(sponsor.account.address)).toBe(0n)
		await recover(8_000_000n)
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_ACCEPTED)
		expect(await commitmentOf(sponsor.account.address)).toBeGreaterThan(0n)
	})

	test('recovery after the validity window retires the deferred report as stale without running the takeover', async () => {
		const { sponsor, settler, feed, report, spike } = await settleAboveCeiling()
		const oracle = await sponsor.readContract({ ...feed, functionName: 'openOracle' })
		const [, , , reportedAt, , , , settlementTime] = await sponsor.readContract({ abi: oracleArtifact.abi, address: oracle, functionName: 'storedGame', args: [report] })
		const validity = await sponsor.readContract({ ...feed, functionName: 'priceValidityWindowSeconds' })
		const lastSettlementBefore = await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })

		await fixture.base.mockWindow.setTime(BigInt(reportedAt) + BigInt(settlementTime) + validity)
		// Staleness is final regardless of the base fee, so nobody has to wait for a quiet block to retire it.
		await setNextBlockBaseFee(spike)
		const receipt = await settler.waitForTransactionReceipt({ hash: await writeContractAndWait(settler, () => settler.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: spike, gas: 8_000_000n })) })

		expect(feedEvents(receipt.logs, feed.address)).toEqual(['PriceReportRejected(Report stale)'])
		expect(await sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })).toBe(REPORT_REJECTED)
		expect(await sponsor.readContract({ ...feed, functionName: 'lastSettlementTimestamp' })).toBe(lastSettlementBefore)
		expect(await commitmentOf(sponsor.account.address)).toBe(0n)
		await setNextBlockBaseFee(1n * attoEthPerNanoEth)
		await expect(sponsor.writeContract({ ...feed, functionName: 'recoverReport', args: [report], gasPrice: 2n * attoEthPerNanoEth, gas: 8_000_000n })).rejects.toThrow('No report to recover')
	})
})
