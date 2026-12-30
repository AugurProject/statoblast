import { describe, expect, test } from 'bun:test'
import { createPublicClient } from '@zoltar/bot-shared/ethereum'
import { custom } from '@zoltar/bot-shared/ethereum/rpc-transport'
import { sharedPoolPriceFeedAbi, securityPoolAbi } from '@zoltar/bot-shared/contracts/abi'
import { canonicalSecurityPoolFactory, networkConfiguration } from '#config/network'
import { parseOperatorSettings } from '#config/settings-store'
import { discoverStoredReports } from '#monitoring/report-index'
import { discoverCoordinatorPolicies } from '#monitoring/coordinator-discovery'
import { pendingCoordinatorReports } from '#execution/recovery-support'
import example from '../../config/operator.example.json'
import { useSecurityPoolFixture, unit } from '../../../../solidity/ts/tests/statoblast/securityPoolFixture'
import { prepareSecurityPoolCollateralRepairAuction } from '../../../../solidity/ts/tests/statoblast/securityPoolCollateralRepairAuctionFixture'
import { getInfraContractAddresses } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/deployStatoblast'
import { writeContractAndWait } from '../../../../solidity/ts/testSupport/simulator/utils/clients'
import { approveToken } from '../../../../solidity/ts/testSupport/simulator/utils/utilities'
import { getRepTokenAddress } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/zoltar'
import { openOracleSettle, wrapWeth } from '../../../../solidity/ts/testSupport/simulator/utils/contracts/statoblast'

describe('native security pool report discovery', () => {
	const fixture = useSecurityPoolFixture({ annualFeeBps: 0n })
	for (const branch of ['origin', 'child'] as const)
		test(`indexes each ${branch} report without question adapters and removes settled reports`, async () => {
			const context = await (async () => {
				if (branch === 'child') {
					const child = await prepareSecurityPoolCollateralRepairAuction(fixture)
					expect(await child.owner.getCode({ address: fixture.poolFor(fixture.base.questionId, child.child, fixture.poolFor(fixture.base.questionId).questionLedger).questionLedger })).toBeUndefined()
					// A branch accepts price reports only once it is active.
					await child.finalize()
					return { owner: child.owner, mock: child.mock, feed: child.feed, universeId: child.child }
				}
				const securityPool = await fixture.deploySecurityPool()
				const owner = fixture.owner()
				expect(await owner.readContract({ address: securityPool, abi: securityPoolAbi, functionName: 'questionCount' })).toBe(0n)
				const feed = await owner.readContract({ address: securityPool, abi: securityPoolAbi, functionName: 'priceFeed', args: [fixture.base.genesisUniverse] })
				const weth = await owner.readContract({ address: feed, abi: sharedPoolPriceFeedAbi, functionName: 'weth' })
				await wrapWeth(owner, 100n * unit)
				await approveToken(owner, weth, feed)
				await approveToken(owner, getRepTokenAddress(fixture.base.genesisUniverse), feed)
				return { owner, mock: fixture.base.mockWindow, feed, universeId: fixture.base.genesisUniverse }
			})()
			const network = { ...networkConfiguration('mainnet'), multicall3: getInfraContractAddresses().multicall3 }
			// The fixture deploys current bytecode at deterministic addresses, while the
			// mainnet manifest names the release deployment. Redirect only that address;
			// all code, registry and report reads still execute against the native chain.
			const factory = canonicalSecurityPoolFactory('mainnet').toLowerCase()
			const client = createPublicClient({
				chain: network.chain,
				transport: custom({
					request: ({ method, params }) =>
						context.mock.request({
							method,
							params: Array.isArray(params)
								? params.map(value => {
										if (typeof value === 'string' && value.toLowerCase() === factory) return getInfraContractAddresses().securityPoolFactory
										if (typeof value === 'object' && value !== null && 'to' in value && typeof value.to === 'string' && value.to.toLowerCase() === factory) return { ...value, to: getInfraContractAddresses().securityPoolFactory }
										return value
									})
								: params,
						}),
				}),
			})
			const settings = parseOperatorSettings({ ...example, approvedUniverses: [context.universeId.toString()] })
			const config = { collateralTokens: [], network, openOracle: getInfraContractAddresses().openOracle, operatorSettings: settings, execute: true, connectivity: settings.connectivity, quorumRpcUrls: [], rpcQuorum: 1 as const }
			const request = async () => {
				const bounty = await context.owner.readContract({ address: context.feed, abi: sharedPoolPriceFeedAbi, functionName: 'getRequestPriceCostAttoEth' })
				const minimum = await context.owner.readContract({ address: context.feed, abi: sharedPoolPriceFeedAbi, functionName: 'minimumToken1ReportRawCollateralForPrice', args: [unit] })
				const funding = minimum > 10n * unit ? minimum : 10n * unit
				const inclusionDeadline = (await context.owner.getBlock()).timestamp + 120n
				await writeContractAndWait(context.owner, () => context.owner.writeContract({ address: context.feed, abi: sharedPoolPriceFeedAbi, functionName: 'requestSecurityPoolPrice', args: [unit, funding, bounty, inclusionDeadline], value: bounty }))
				return context.owner.readContract({ address: context.feed, abi: sharedPoolPriceFeedAbi, functionName: 'pendingReportId' })
			}
			const snapshot = async (cursor?: Awaited<ReturnType<typeof discoverStoredReports>>['cursor'], watched: readonly bigint[] = []) => {
				const block = await client.getBlock()
				if (block.number === undefined || block.hash === undefined) throw new Error('Missing canonical report block')
				const stored = await discoverStoredReports([client], config, block.number, block.hash, cursor, watched)
				const policies = await discoverCoordinatorPolicies([client], config, block.number, block.hash, [], stored.reports)
				expect(policies).toHaveLength(1)
				expect(policies[0]?.coordinator.toLowerCase()).toBe(context.feed.toLowerCase())
				const pending = await pendingCoordinatorReports(client, { ...config, coordinatorAddresses: [context.feed] }, block.number, policies)
				return { block: { number: block.number, hash: block.hash }, stored, policies, pending }
			}
			const reportIds = (reports: readonly { readonly reportId: bigint }[]) => reports.map(report => report.reportId)
			const first = await request()
			const opened = await snapshot()
			expect(reportIds(opened.stored.reports)).toContain(first)
			expect(opened.pending.map(report => report.helper.reportId)).toEqual([first])
			// The feed itself creates the report and binds its callback relay into it.
			expect(opened.pending[0]?.helper.creator.toLowerCase()).toBe(context.feed.toLowerCase())
			const relay = opened.policies[0]?.reportCallback?.toLowerCase()
			if (relay === undefined) throw new Error('Shared feed policy has no callback relay')
			expect(relay).not.toBe(context.feed.toLowerCase())
			expect(opened.pending[0]?.game.callbackContract.toLowerCase()).toBe(relay)
			await context.mock.advanceTime(481n)
			await openOracleSettle(context.owner, first)
			const second = await request()
			const renewed = await snapshot(opened.stored.cursor)
			expect(reportIds(renewed.stored.reports)).not.toContain(first)
			expect(reportIds(renewed.stored.reports)).toContain(second)
			expect(renewed.pending.map(report => report.helper.reportId)).toEqual([second])
			// A watched settled report stays available beside the pending one.
			expect(reportIds((await snapshot(renewed.stored.cursor, [first])).stored.reports)).toEqual(expect.arrayContaining([first, second]))
			const unapproved = { ...config, operatorSettings: { ...settings, approvedUniverses: [context.universeId + 1n] } }
			expect(await discoverCoordinatorPolicies([client], unapproved, renewed.block.number, renewed.block.hash, [], renewed.stored.reports)).toEqual([])
		}, 300_000)
})
