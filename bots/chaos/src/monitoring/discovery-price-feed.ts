import { discoverCollateralMetadata } from './discovery-collateral.ts'
import { sharedPoolPriceFeedAbi } from '@zoltar/bot-shared/contracts/abi'
import { getAddress, zeroAddress, type Address } from '@zoltar/bot-shared/ethereum'
import { sameAddress } from '@zoltar/core-shared/evm/address'
import { assertAnchoredOracleRequestFunding, oracleRequestPriceCostAttoEth } from '../operations/oracle-request-funding.ts'
import type { PoolSnapshot, OracleRequestFundingSnapshot } from '../operations/types.ts'
import type { ChaosReadClient } from './discovery-client.ts'
import type { CanonicalCoordinatorReportRoute } from './protocol-index.ts'

export async function discoverPoolPriceFeed(client: ChaosReadClient, coordinator: Address, blockNumber: bigint, funding: OracleRequestFundingSnapshot, baseFee: bigint, pendingReportId: bigint) {
	const priceFeed = coordinator
	const oracleExposureRawCollateral = await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'aggregateExposureRawCollateral' })
	const collateralToken = getAddress(await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'collateralToken' }))
	const oracleRequestFunding = {
		...funding,
		minimumRepReportAttoRep: (await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'minimumToken2ReportAttoRep' })).toString(),
		settlementBountyMultiplierBps: (await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'maxSettlementBaseFeeMultiplierBps' })).toString(),
		...(await discoverCollateralMetadata(client, collateralToken, blockNumber)),
		minimumReportCollateral: (await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'minimumReportCollateral' })).toString(),
	}
	// Canonical shared-feed stake floors do not inspect BASEFEE. Ordinary calls
	// must work even when the public RPC client's default sender has no funds.
	const minimumReport = await client.readContract({ abi: sharedPoolPriceFeedAbi, address: coordinator, blockNumber, functionName: 'minimumToken1ReportRawCollateral' })
	const requestCost = oracleRequestPriceCostAttoEth({ baseFeePerGas: baseFee.toString(), coordinator: oracleRequestFunding })
	assertAnchoredOracleRequestFunding({ baseFeePerGas: baseFee.toString(), coordinator: oracleRequestFunding, minimumToken1ReportRawCollateral: minimumReport.toString(), requestPriceCostAttoEth: requestCost, settlementRawCollateral: oracleExposureRawCollateral.toString(), subject: `Coordinator ${coordinator}` })
	const reportCallback = getAddress(await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'reportCallback' }))
	if (pendingReportId !== 0n) {
		const [sponsor] = await client.readContract({ abi: sharedPoolPriceFeedAbi, address: priceFeed, blockNumber, functionName: 'reportCandidates', args: [pendingReportId] })
		if (sameAddress(sponsor, zeroAddress)) throw new Error('Shared feed pending report is not a registered candidate')
	}
	return { minimumToken1ReportRawCollateral: minimumReport.toString(), requestPriceCostAttoEth: requestCost, priceFeed: getAddress(priceFeed), oracleExposureRawCollateral: oracleExposureRawCollateral.toString(), oracleRequestFunding, reportCallback }
}

/** Collapse identical question aliases before authenticating canonical report routes. */
export function canonicalPoolReportRoutes(pools: readonly PoolSnapshot[]): CanonicalCoordinatorReportRoute[] {
	const routes = new Map<string, CanonicalCoordinatorReportRoute>()
	for (const pool of pools) {
		if (pool.pendingReportId === '0') continue
		if (pool.reportCallback === undefined) throw new Error('Shared feed pending report has no authenticated settlement callback')
		// The shared feed creates its report and binds its implementation's settlement callback.
		const route = { callback: pool.reportCallback, coordinator: pool.priceFeed, pendingReportId: pool.pendingReportId, repToken: pool.repToken }
		routes.set(`${pool.priceFeed.toLowerCase()}:${pool.pendingReportId}:${pool.repToken.toLowerCase()}`, route)
	}
	return [...routes.values()]
}
