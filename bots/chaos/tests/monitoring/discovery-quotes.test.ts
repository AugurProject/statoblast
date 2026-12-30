import { discoverPurchaseQuote } from '../../src/monitoring/discovery-purchase.ts'
import { describe, expect, test } from 'bun:test'
import type { AbiValue, Address } from '@zoltar/bot-shared/ethereum'
import { discoverEcosystemSnapshot } from '../../src/monitoring/discovery.ts'
import type { ChaosReadClient } from '../../src/monitoring/discovery-client.ts'
import { discoverEscalationDepositQuotes, relevantTokenSpenders } from '../../src/monitoring/discovery-escalation.ts'
import { canonicalLifecyclePresence } from '../../src/operations/catalog.ts'
import { urgentOperationPlans } from '../support/operation-plans.ts'
import { address, snapshotFixture } from '../operations/fixture.ts'
import { refundBackfillClient } from '../support/discovery-client.ts'

describe('auction and escalation quotes', () => {
	test.each([0n, 1n, 1_111_894_317n])('preserves the anchored base fee %s in oracle funding reads', async baseFeePerGas => {
		const fake = refundBackfillClient(false, { baseFeePerGas })
		const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
		expect(snapshot.pools).toHaveLength(1)
		expect(snapshot.pools[0]).toMatchObject({
			minimumToken1ReportRawCollateral: 10001n.toString(),
			requestPriceCostAttoEth: (392_002n * 3n * (baseFeePerGas + 1n) + 101n).toString(),
		})
	})

	test('uses anchored refund simulation to classify finalized losing bids', async () => {
		const fixture = refundBackfillClient(false, { auctionFinalized: true })
		const snapshot = await discoverEcosystemSnapshot({
			anchorBlockNumber: 10n,
			client: fixture.client,
			deployments: snapshotFixture().deployments,
			wallet: address(1),
			indexedAuctionBids: { [address(23).toLowerCase()]: [{ bidId: '1', lots: '1', minimumAttoRepPerLot: 100n.toString(), settled: false }] },
		})
		expect(snapshot.auctions[0]).toMatchObject({ finalized: true, refundableBidIds: ['1'], capital: address(91), claimableBidIds: ['1'], unclaimedBidIds: ['1'] })
		expect(urgentOperationPlans(snapshot, { seed: 1, maximumBlockIntervalSeconds: 15 }).filter(plan => plan.definitionId === 'statoblast.auction.settle-bids')).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ bidId: '1' }) })])
		// A finalized bid must be claimed, winning or not, before the wallet can choose a branch in a later fork.
		expect(urgentOperationPlans(snapshot, { seed: 1, maximumBlockIntervalSeconds: 15 }).filter(plan => plan.definitionId === 'statoblast.auction.claim-bids')).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ bidIds: '1' }) })])
		expect(canonicalLifecyclePresence(snapshot, { seed: 1, maximumBlockIntervalSeconds: 15 }).filter(item => item.definitionId === 'statoblast.auction.settle-bids')).toEqual([expect.objectContaining({ blocksNovelty: true, metadata: expect.objectContaining({ bidId: '1' }) })])
	})

	test('keeps a 100-pool by 100-REP topology allowance scan linear', () => {
		const fixture = snapshotFixture()
		const template = fixture.pools[0]
		if (template === undefined) throw new Error('Pool fixture missing')
		const pools = Array.from({ length: 100 }, (_, index) => ({ ...template, address: address(1_000 + index), coordinator: address(1_100 + index), escalationGame: address(1_200 + index), repToken: address(2_000 + index) }))
		const tokens = [fixture.deployments.weth, ...pools.map(pool => pool.repToken)]
		const allowanceReads = tokens.reduce((total, token) => total + relevantTokenSpenders(fixture.deployments, pools, token).length, 0)
		expect(allowanceReads).toBe(502)
	})

	test('never treats an escalation game as a REP spender because wallet deposits approve the question ledger', () => {
		const fixture = snapshotFixture()
		const template = fixture.pools[0]
		if (template === undefined) throw new Error('Pool fixture missing')
		const game = address(90)
		const pools = [
			{ ...template, escalationGame: address(0) },
			{ ...template, address: address(91), escalationGame: game },
		]
		const spenders = relevantTokenSpenders(fixture.deployments, pools, template.repToken)
		expect(spenders).toContain(address(91))
		expect(spenders).not.toContain(game)
		expect(spenders).not.toContain(address(0))
	})

	test('selects only exact threshold-filling escalation deposit quotes', async () => {
		const wallet = address(1)
		const game = address(15)
		const previews: Array<readonly AbiValue[]> = []
		const simulations: Array<readonly AbiValue[]> = []
		const client = new Proxy({} as ChaosReadClient, {
			get(_target, property) {
				if (property === 'readContract') {
					return async (parameters: { args?: readonly AbiValue[]; functionName: string }) => {
						if (parameters.functionName !== 'previewDepositOnOutcome') throw new Error(`Unexpected read ${parameters.functionName}`)
						previews.push(parameters.args ?? [])
						const outcome = parameters.args?.[0]
						const requested = parameters.args?.[1]
						if (typeof outcome !== 'number' || typeof requested !== 'bigint') throw new Error('Direct quote arguments missing')
						return [requested, BigInt(outcome * 10) + requested] as const
					}
				}
				if (property === 'simulateContract') {
					return async (parameters: { address: Address; args?: readonly AbiValue[]; functionName: string }) => {
						// The mutation runs through the question ledger, the only wallet deposit entry point.
						if (parameters.functionName !== 'depositWalletRepToEscalationGame' || parameters.address !== address(14)) throw new Error(`Unexpected simulation ${parameters.functionName}`)
						simulations.push(parameters.args ?? [])
						return { result: undefined }
					}
				}
				throw new Error(`Unexpected client method ${String(property)}`)
			},
		})
		const quotes = await discoverEscalationDepositQuotes(client, wallet, address(14), game, 1_000n, [0n, 10n, 20n], 1_010n, 55n)
		const acceptedAmountAttoRep = 1_000n.toString()
		expect(quotes).toEqual([
			{ acceptedAmountAttoRep: 0n.toString(), maximumDepositAttoRep: 0n.toString(), mutationExpectedSuccess: false, resultingCumulativeAmountAttoRep: 0n.toString() },
			{ acceptedAmountAttoRep, maximumDepositAttoRep: acceptedAmountAttoRep, mutationExpectedSuccess: true, resultingCumulativeAmountAttoRep: 1_010n.toString() },
			{ acceptedAmountAttoRep: 0n.toString(), maximumDepositAttoRep: 0n.toString(), mutationExpectedSuccess: false, resultingCumulativeAmountAttoRep: 0n.toString() },
		])
		expect(previews).toHaveLength(3)
		expect(simulations).toEqual([[1, 1_000n]])
	})

	test('rejects a tie-decremented escalation deposit quote without simulating it', async () => {
		const client = new Proxy({} as ChaosReadClient, {
			get(_target, property) {
				if (property === 'readContract') {
					return async (parameters: { args?: readonly AbiValue[] }) => {
						const requested = parameters.args?.[1]
						if (typeof requested !== 'bigint') throw new Error('Direct quote amount missing')
						return [requested - 1n, requested - 1n] as const
					}
				}
				if (property === 'simulateContract')
					return async () => {
						throw new Error('Unstable quote must not be simulated')
					}
				throw new Error(`Unexpected client method ${String(property)}`)
			},
		})
		expect(await discoverEscalationDepositQuotes(client, address(1), address(14), address(15), 1_000n, [0n, 0n, 0n], 1_000n, 55n)).toEqual([
			{ acceptedAmountAttoRep: 0n.toString(), maximumDepositAttoRep: 0n.toString(), mutationExpectedSuccess: false, resultingCumulativeAmountAttoRep: 0n.toString() },
			{ acceptedAmountAttoRep: 0n.toString(), maximumDepositAttoRep: 0n.toString(), mutationExpectedSuccess: false, resultingCumulativeAmountAttoRep: 0n.toString() },
			{ acceptedAmountAttoRep: 0n.toString(), maximumDepositAttoRep: 0n.toString(), mutationExpectedSuccess: false, resultingCumulativeAmountAttoRep: 0n.toString() },
		])
	})

	test('keeps forked or otherwise reverted escalation deposit previews ineligible', async () => {
		let simulations = 0
		const client = new Proxy({} as ChaosReadClient, {
			get(_target, property) {
				if (property === 'readContract')
					return async () => {
						throw new Error('execution reverted: Invalid deposit preview')
					}
				if (property === 'simulateContract')
					return async () => {
						simulations += 1
					}
				throw new Error(`Unexpected client method ${String(property)}`)
			},
		})
		const quotes = await discoverEscalationDepositQuotes(client, address(1), address(14), address(15), 1_000n, [0n, 0n, 0n], 1_000n, 55n)
		expect(quotes.every(quote => quote.acceptedAmountAttoRep === '0' && !quote.mutationExpectedSuccess)).toBeTrue()
		expect(simulations).toBe(0)
	})
})

test.each(['requires one day of bidding', 'no saleable lots', 'quote is not funded and fresh'])('auction discovery rejects an anchored opening revert: %s', async reason => {
	const fake = refundBackfillClient(false, { auctionOpened: false, auctionOpeningError: new Error(`execution reverted: ${reason}`) })
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.auctions[0]?.openingExpectedSuccess).toBe(false)
})

test('auction discovery distinguishes a successful opening from a provider failure', async () => {
	const fake = refundBackfillClient(false, { auctionOpened: false })
	const snapshot = await discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: fake.client, deployments: snapshotFixture().deployments, wallet: undefined })
	expect(snapshot.auctions[0]?.openingExpectedSuccess).toBe(true)
	const failed = refundBackfillClient(false, { auctionOpened: false, auctionOpeningError: new Error('Read provider unavailable') })
	await expect(discoverEcosystemSnapshot({ anchorBlockNumber: 10n, client: failed.client, deployments: snapshotFixture().deployments, wallet: undefined })).rejects.toThrow('Read provider unavailable')
})

test('#1506: purchase discovery uses additional capacity without subtracting existing question cash', async () => {
	const { pools, deployments, wallet } = snapshotFixture()
	const pool = pools[0]
	if (pool === undefined) throw new Error('Missing purchase fixture')
	Object.assign(pool, { additionalMintCapacityRawCollateral: 100n.toString(), settlementRawCollateral: 50n.toString() })
	const context = { anchorBlockNumber: 10n, client: refundBackfillClient(false, { purchaseShares: 50n }).client, deployments, wallet: wallet.address }
	expect(await discoverPurchaseQuote({ ...context, purchaseQuoteAttoEth: 101n }, pool, 10n)).toBeUndefined()
	expect(await discoverPurchaseQuote({ ...context, purchaseQuoteAttoEth: 100n }, pool, 10n)).toMatchObject({ mintRawCollateral: 100n.toString() })
	pool.settlementRawCollateral = '101'
	expect(await discoverPurchaseQuote({ ...context, purchaseQuoteAttoEth: 1n }, pool, 10n)).toMatchObject({ mintRawCollateral: 1n.toString() })
	pool.additionalMintCapacityRawCollateral = '0'
	expect(await discoverPurchaseQuote({ ...context, purchaseQuoteAttoEth: 1n }, pool, 10n)).toBeUndefined()
})

test('#1701 fully filled bids do not schedule a zero-value standalone refund', async () => {
	const fixture = refundBackfillClient(false, { auctionFinalized: true, auctionRefundAttoEth: 0n })
	const snapshot = await discoverEcosystemSnapshot({
		anchorBlockNumber: 10n,
		client: fixture.client,
		deployments: snapshotFixture().deployments,
		wallet: address(1),
		indexedAuctionBids: { [address(23).toLowerCase()]: [{ bidId: '1', lots: '1', minimumAttoRepPerLot: 100n.toString(), settled: false }] },
	})
	expect(snapshot.auctions[0]?.refundableBidIds).toEqual([])
	expect(urgentOperationPlans(snapshot, { seed: 1, maximumBlockIntervalSeconds: 15 }).filter(plan => plan.definitionId === 'statoblast.auction.settle-bids')).toEqual([])
})
