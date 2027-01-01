import { decodeEventLog, keccak256, type Hash } from '@zoltar/core-shared/evm/ethereum'
import { priceReportRejectionReason } from '@zoltar/statoblast-shared/statoblast/priceReportRejection'
import { statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed as feedArtifact, statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger as capitalArtifact, statoblast_securityPool_SecurityPool_SecurityPool as securityPoolArtifact } from '../../types/contractArtifact'
import { writeContractAndWait } from '../../testSupport/simulator/utils/clients'
import { MAX_UINT256 } from '../../testSupport/simulator/utils/constants'
import { openOracleSettle, openOracleSettleWithGasPrice, wrapWeth } from '../../testSupport/simulator/utils/contracts/statoblast'
import { reportTakeovers } from '../../testSupport/simulator/utils/contracts/takeover'
import { approveToken } from '../../testSupport/simulator/utils/utilities'
import { unit, type useSecurityPoolFixture } from '../statoblast/securityPoolFixture'

/** Values of `SharedPoolPriceFeed.reportOutcome`. */
export const ReportOutcome = { Pending: 0n, Accepted: 1n, Rejected: 2n } as const

/**
 * Price reports against a pool whose owner pledges 1,000 REP behind 100 ETH of commitment. The other provider sponsors each
 * report and holds 3,000 free REP, which does not count as pledged.
 */
export function createPriceReports(fixture: ReturnType<typeof useSecurityPoolFixture>, candidatePrice: bigint) {
	const capital = () => ({ abi: capitalArtifact.abi, address: fixture.underwriterLedger })

	const prepare = async () => {
		await fixture.prepare(1_000n * unit, 100n * unit)
		const sponsor = fixture.other()
		await fixture.deposit(3_000n * unit, sponsor)
		const address = await sponsor.readContract({ abi: securityPoolArtifact.abi, address: fixture.securityPool, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
		const feed = { abi: feedArtifact.abi, address }
		await wrapWeth(sponsor, 200n * unit)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'weth' }), address)
		await approveToken(sponsor, await sponsor.readContract({ ...feed, functionName: 'reputationToken' }), address)
		const minimum = await sponsor.readContract({ ...feed, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [candidatePrice] })
		return { sponsor, feed, minimum }
	}

	/**
	 * Opens a report funded with the exact minimum plus `headroom`. Unless `withTakeover` is false, it carries a
	 * takeover of the owner's position. That position can supply no takeover, so an accepted report logs one failed attempt.
	 */
	const open = async ({ headroom = 0n, bountyMultiple = 3n, withTakeover = true } = {}) => {
		const { sponsor, feed, minimum } = await prepare()
		const funding = minimum + headroom
		const bounty = bountyMultiple * (await sponsor.readContract({ ...feed, functionName: 'getRequestPriceCostAttoEth' }))
		if (withTakeover) {
			const deadline = (await sponsor.getBlock()).timestamp + 2_000n
			const { positionId } = await sponsor.readContract({ ...capital(), functionName: 'ownerAccount', args: [fixture.owner().account.address] })
			const takeover = reportTakeovers({ positionId, commitment: 100n * unit, minimumPrice: 0n, maximumPrice: MAX_UINT256, deadline })
			await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPriceWithTakeovers', args: [candidatePrice, funding, bounty, MAX_UINT256, takeover], value: bounty }))
		} else await writeContractAndWait(sponsor, () => sponsor.writeContract({ ...feed, functionName: 'requestSecurityPoolPrice', args: [candidatePrice, funding, bounty, MAX_UINT256], value: bounty }))
		const report = await sponsor.readContract({ ...feed, functionName: 'pendingReportId' })

		const outcome = () => sponsor.readContract({ ...feed, functionName: 'reportOutcome', args: [report] })
		const results = async (hash: Hash) => {
			const receipt = await sponsor.waitForTransactionReceipt({ hash })
			const feedEvents = (signature: string) => receipt.logs.filter(log => log.address.toLowerCase() === feed.address.toLowerCase() && log.topics[0] === keccak256(signature)).map(log => decodeEventLog({ abi: feedArtifact.abi, topics: log.topics, data: log.data }))
			const rejections = feedEvents('PriceReportRejected(uint256,uint8,uint256,uint256)').map(event => (event.eventName === 'PriceReportRejected' ? priceReportRejectionReason(event.args.reason) : undefined))
			const attempts = feedEvents('ReportOperationAttempted(uint256,address,uint256,bool)').map(event => (event.eventName === 'ReportOperationAttempted' ? event.args.success : undefined))
			return { rejections, attempts, outcome: await outcome(), gasUsed: receipt.gasUsed }
		}
		const settle = async () => {
			await fixture.base.mockWindow.advanceTime(481n)
			return results(await openOracleSettle(fixture.owner(), report))
		}
		const settleAboveFeeCap = async () => {
			const [, feeCap] = await sponsor.readContract({ ...feed, functionName: 'reportCandidates', args: [report] })
			await fixture.base.mockWindow.advanceTime(481n)
			const baseFee = feeCap + 1n
			await fixture.base.mockWindow.request({ method: 'anvil_setNextBlockBaseFeePerGas', params: [`0x${baseFee.toString(16)}`] })
			return results(await openOracleSettleWithGasPrice(fixture.owner(), report, baseFee))
		}
		return { sponsor, feed, report, minimum, settle, settleAboveFeeCap }
	}

	return { open }
}
