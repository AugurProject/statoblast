import { sharedPoolPriceFeedAbi, openOracleAbi } from '@zoltar/bot-shared/contracts/abi'
import type { SecurityPoolCapitalSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { zeroAddress, type Address } from '@zoltar/bot-shared/ethereum'
import type { ReadClient } from './read-client.ts'

/** The feed's pending report when this signer sponsored it. A feed waits for one report at a time. */
export async function loadSponsoredOperationReport(client: ReadClient, snapshot: SecurityPoolCapitalSnapshot) {
	const { acceptedPrice, blockNumber, owner, priceFeed } = snapshot
	const feed = { abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber }
	const id = await client.readContract({ ...feed, functionName: 'pendingReportId' })
	if (id === 0n) return undefined
	const [sponsor, maxSettlementBaseFee] = await client.readContract({ ...feed, functionName: 'reportCandidates', args: [id] })
	if (sponsor.toLowerCase() !== owner.toLowerCase()) return undefined
	const oracle = await client.readContract({ ...feed, functionName: 'openOracle' })
	const [game, helper, reportCallback] = await Promise.all([
		client.readContract({ address: oracle, abi: openOracleAbi, functionName: 'storedGame', args: [id], blockNumber }),
		client.readContract({ address: oracle, abi: openOracleAbi, functionName: 'storedHelper', args: [id], blockNumber }),
		client.readContract({ ...feed, functionName: 'reportCallback' }),
	])
	// The feed creates its reports and binds its implementation's settlement callback relay.
	if (game[16].toLowerCase() !== reportCallback.toLowerCase() || helper[0].toLowerCase() !== priceFeed.toLowerCase() || game[5].toLowerCase() === game[11].toLowerCase()) throw new Error('Report feed binding mismatch')
	// Returned funding and dispute proceeds land in the sponsor's OpenOracle balance, which the sponsor can withdraw
	// at any time. Its stake is locked only while it is the unsettled report's current reporter.
	const locked = game[4] === 0n && game[2].toLowerCase() === sponsor.toLowerCase()
	const [weth, rep] = locked ? [game[0], game[1]] : [0n, 0n]
	return { id, oracle, game, helper, maxSettlementBaseFee, exposureKnown: weth === 0n || acceptedPrice > 0n, reservedRep: rep + (weth * acceptedPrice) / 10n ** 18n }
}

/** The signer's OpenOracle balances and the time of its last report, or `undefined` before its first one. */
export async function loadReportAccount(client: ReadClient, { priceFeed, blockNumber, owner, repToken }: SecurityPoolCapitalSnapshot, weth: Address) {
	const lastReportId = await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, functionName: 'sponsorOperationReport', args: [owner], blockNumber })
	if (lastReportId === 0n) return undefined
	const oracle = await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, functionName: 'openOracle', blockNumber })
	// OpenOracle keeps a one-unit marker in every opened balance, so only the amount above it can be withdrawn.
	const withdrawable = async (token: Address) => {
		const balance = await client.readContract({ abi: openOracleAbi, address: oracle, functionName: 'tokenHolder', args: [owner, token], blockNumber })
		return balance > 1n ? balance - 1n : 0n
	}
	// OpenOracle holds ETH under the zero address. Settlement payments and bounty refunds arrive there.
	const [attoEth, rawWeth, attoRep] = await Promise.all([zeroAddress, weth, repToken].map(withdrawable))
	if (attoEth === undefined || rawWeth === undefined || attoRep === undefined) throw new Error('Missing OpenOracle balance')
	const lastReportedAt = BigInt((await client.readContract({ abi: openOracleAbi, address: oracle, functionName: 'storedGame', args: [lastReportId], blockNumber }))[3])
	return { oracle, attoEth, rawWeth, attoRep, lastReportedAt }
}
