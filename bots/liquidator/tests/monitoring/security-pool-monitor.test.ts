import { scanExecutionSnapshot } from '../../src/runtime/scan-cycle.ts'
import { initialRuntimeState } from '../../src/state/operator-state.ts'
import { createRpcEndpointPool } from '@zoltar/bot-shared/ethereum'
import { chainFor } from '../../src/monitoring/operator-chain.ts'
import { expect, test } from 'bun:test'
import { managedSecurityPoolScopes, securityPoolPositionPage, requireCompleteSecurityPoolExposure } from '../../src/monitoring/security-pool-monitor.ts'
import { parseSecurityPoolScopes } from '../../src/state/security-pool-scopes.ts'
import { securityPoolAddress } from '../support/security-pool-observation.ts'
import { getAddress } from '@zoltar/bot-shared/ethereum'

const selection = { address: securityPoolAddress, universeId: 0n }
test('bounded historical sweeps cannot be postponed by new registrations and revisit rekeyed old positions', () => {
	const scope = { ...selection, nextPositionId: 1n, sweepEnd: 0n }
	const first = securityPoolPositionPage(scope, 5n, 2)
	expect(first.ids).toEqual([1n, 2n])
	const second = securityPoolPositionPage(first.nextScope, 100n, 2)
	expect(second.ids).toEqual([3n, 4n])
	const third = securityPoolPositionPage(second.nextScope, 200n, 2)
	expect(third.ids).toEqual([5n])
	expect(securityPoolPositionPage(third.nextScope, 200n, 2).ids).toEqual([1n, 2n])
})

test('deselected scopes remain in exposure accounting and persisted cursors survive restart', () => {
	const scopes = managedSecurityPoolScopes([], [selection])
	expect(managedSecurityPoolScopes(scopes, [])).toEqual(scopes)
	const scope = { ...selection, nextPositionId: 33n, sweepEnd: 150n, reductionObservations: [{ id: 3n, commitment: 100n, since: 1000n }] }
	const serialized: unknown = JSON.parse(JSON.stringify([scope], (_key, value) => (typeof value === 'bigint' ? value.toString() : value)))
	expect(parseSecurityPoolScopes(serialized)).toEqual([scope])
	expect(() => parseSecurityPoolScopes([{ ...selection, universeId: '0', nextPositionId: '0', sweepEnd: '0' }])).toThrow('cursor')
})

import { loadSecurityPoolObservation } from '../../src/monitoring/security-pool-monitor.ts'
import { securityPoolClient } from '../support/security-pool-client.ts'

test('authenticates factory, ledger, index and REP identity and pins every read including wallet funding', async () => {
	const fixture = securityPoolClient()
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(result.positions).toHaveLength(1)
	expect(result.snapshot.blockNumber).toBe(123n)
	expect(fixture.reads.length).toBeGreaterThan(30)
	expect(fixture.reads.every(read => read.blockNumber === 123n)).toBe(true)
	fixture.values['factory'] = fixture.settings.deployment.zoltar
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, undefined, fixture.observation.nextScope, 123n)).rejects.toThrow('another factory')
	fixture.values['factory'] = fixture.settings.deployment.securityPoolFactory
	fixture.values['getRepToken'] = fixture.settings.deployment.zoltar
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, undefined, fixture.observation.nextScope, 123n)).rejects.toThrow('identity')
})

test('rejects a security pool the approved factory did not deploy before reading its modules', async () => {
	const fixture = securityPoolClient()
	// A lookalike pool can name the approved factory and clone lookalike implementations whose masked immutables pass runtime identity.
	fixture.values['isSecurityPool'] = false
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('not deployed by the approved factory')
	expect(fixture.reads.some(read => read.functionName === 'collateralCustody' || read.functionName === 'claimLedger')).toBe(false)
	const registration = fixture.reads.find(read => read.functionName === 'isSecurityPool')
	expect(registration).toMatchObject({ address: fixture.settings.deployment.securityPoolFactory, blockNumber: 123n, args: [fixture.observation.snapshot.securityPool] })
})

test('never exposes the protected aggregate auction position as an ordinary keeper target', async () => {
	const fixture = securityPoolClient({ unclaimedAuctionPosition: [securityPoolAddress, 1n, 0n, 1n, 1n, 0n, 0n, 0n] })
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(result.positions).toHaveLength(0)
})

test('marks unchanged blocked reduction only after repeated observations', async () => {
	const fixture = securityPoolClient({ accountOf: { owner: securityPoolAddress, queued: true, rep: 1n, commitment: 10n ** 18n, maxHealthyPrice: 1n, feesRawCollateral: 0n, targetCommitment: 0n }, previewReduction: { status: 2n } })
	const scope = { ...fixture.observation.nextScope, reductionObservations: [{ id: 1n, queued: true, commitment: 10n ** 18n, since: 1n }] }
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, scope, 123n)
	expect(result.positions[0]).toMatchObject({ reductionStatus: 'Capacity reserved for earlier requests', stalledReduction: true })
	const reset = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, { ...scope, reductionObservations: [] }, 123n)
	expect(reset.positions[0]?.stalledReduction).toBe(false)
	const branch = securityPoolClient({ importing: true, accountOf: { owner: securityPoolAddress, queued: true, rep: 1n, commitment: 10n ** 18n, maxHealthyPrice: 1n, feesRawCollateral: 0n, targetCommitment: 0n }, previewReduction: { status: 4n } })
	const preparing = await loadSecurityPoolObservation(branch.client, branch.settings, branch.observation.snapshot.owner, { ...branch.observation.nextScope, reductionObservations: [] }, 123n)
	expect(preparing.positions[0]?.reductionStatus).toBe('Child preparation in progress')
})

test('rejects a caller-owned factory namespace with counterfeit security pool runtime', async () => {
	const fixture = securityPoolClient()
	const client = new Proxy(fixture.client, {
		get(target, property) {
			if (property === 'getCode') return async () => '0x6000'
			return Reflect.get(target, property, target)
		},
	})
	await expect(loadSecurityPoolObservation(client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('Could not verify the code or linked addresses for the security pool.')
})

test('reads the pool configuration with the shared layout and rejects a clone binding another layout', async () => {
	const fixture = securityPoolClient()
	const genuine = fixture.codes.get(securityPoolAddress)
	if (genuine === undefined) throw new Error('Fixture security pool missing')
	// One extra configuration word is another security pool layout, not this deployment's pool.
	fixture.codes.set(securityPoolAddress, `${genuine}${'00'.repeat(32)}`)
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('Could not verify the code or linked addresses for the security pool.')
	fixture.codes.set(securityPoolAddress, genuine)
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).resolves.toBeDefined()
})

test('genuine runtime does not authenticate a hostile fork or protocol authority', async () => {
	const fixture = securityPoolClient()
	fixture.values['forkAuthority'] = securityPoolAddress
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('fork authority')
	fixture.values['forkAuthority'] = fixture.module('SecurityPoolForkCoordinator')
	// Every module is a clone whose appended bindings name its authorities; a clone bound to another protocol or ledger is rejected.
	const reporters = fixture.module('SecurityPoolReporterLedger')
	const genuineReporters = fixture.codes.get(reporters)
	if (genuineReporters === undefined) throw new Error('Fixture reporter ledger missing')
	fixture.codes.set(reporters, `0x${genuineReporters.slice(2, -40)}${securityPoolAddress.slice(2).toLowerCase()}`)
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('linked addresses for the SecurityPoolReporterLedger')
	fixture.codes.set(reporters, genuineReporters)
	const index = fixture.observation.snapshot.commitmentIndex
	const genuineIndex = fixture.codes.get(index)
	if (genuineIndex === undefined) throw new Error('Fixture commitment index missing')
	fixture.codes.set(index, `0x${genuineIndex.slice(2, -40)}${securityPoolAddress.slice(2).toLowerCase()}`)
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('linked addresses for the SecurityPoolCommitmentIndex')
})

test('authenticates a security pool directly without a seed question mapping', async () => {
	const fixture = securityPoolClient({ securityPoolOf: '0x0000000000000000000000000000000000000000' })
	const observation = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(observation.snapshot.securityPool).toBe(securityPoolAddress)
	expect(fixture.reads.some(read => read.functionName === 'securityPoolOf')).toBe(false)
})

test('exported managed principal cannot disappear without its authenticated chosen child scope', async () => {
	const fixture = securityPoolClient({ forkChoiceExported: true, choices: [2n, true], getChildUniverseId: 7n })
	const parent = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(parent.chosenChildUniverseId).toBe(7n)
	expect(() => requireCompleteSecurityPoolExposure([parent])).toThrow('chosen fork universe 7')
	const child = { ...fixture.observation, selection: { ...fixture.observation.selection, universeId: 7n } }
	expect(() => requireCompleteSecurityPoolExposure([parent, child])).not.toThrow()
	expect(managedSecurityPoolScopes([parent.nextScope], [])).toEqual([parent.nextScope])
})

import { securityPoolAuctionPage } from '../../src/monitoring/security-pool-auction.ts'
import { targetAddress } from '../support/security-pool-observation.ts'

test('winner cursors skip history, survive removal, wrap and reset after a shorter reorg', async () => {
	const fixture = auctionFixture()
	const next = (after: bigint, maximum = 2, count = 5000n) => securityPoolAuctionPage(fixture.client, fixture.auction, 123n, after, count, maximum)
	fixture.values['nextUnclaimedWinningBid'] = (args: readonly unknown[]) => {
		if (args[0] === 0n) return 4000n
		return args[0] === 4000n ? 2n : 0n
	}
	expect(await next(0n)).toEqual({ ids: [4000n, 2n], auctionAfterBidId: 2n })
	expect(await next(2n)).toEqual({ ids: [], auctionAfterBidId: 0n })
	// A detached cursor still locates its original position in the frozen tree.
	fixture.values['nextUnclaimedWinningBid'] = (args: readonly unknown[]) => (args[0] === 0n || args[0] === 4000n ? 2n : 0n)
	expect(await next(4000n)).toEqual({ ids: [2n], auctionAfterBidId: 0n })
	expect(await next(4000n, 2, 2n)).toEqual({ ids: [2n], auctionAfterBidId: 0n })
	// A same-sized reorg can reorder IDs; wrapping revisits winners before the cursor.
	fixture.values['nextUnclaimedWinningBid'] = (args: readonly unknown[]) => {
		if (args[0] === 0n) return 2n
		return args[0] === 2n ? 4000n : 0n
	}
	expect(await next(4000n)).toEqual({ ids: [], auctionAfterBidId: 0n })
	expect(await next(0n)).toEqual({ ids: [2n, 4000n], auctionAfterBidId: 4000n })
	const saved = { ...selection, nextPositionId: 1n, sweepEnd: 0n, auctionAfterBidId: 4000n, reductionObservations: [] }
	const serialized: unknown = JSON.parse(JSON.stringify([saved], (_key, value) => (typeof value === 'bigint' ? value.toString() : value)))
	expect(parseSecurityPoolScopes(serialized)).toEqual([saved])
	expect(() => parseSecurityPoolScopes([{ ...selection, universeId: '0', nextPositionId: '1', sweepEnd: '0', auctionAfterBidId: '-1' }])).toThrow('auction cursor')
	fixture.values['nextUnclaimedWinningBid'] = 4000n
	await expect(next(0n)).rejects.toThrow('Invalid auction winner cursor')
	await expect(next(0n, 257)).rejects.toThrow('Invalid auction page size')
	expect(fixture.reads.every(read => read.blockNumber === 123n)).toBe(true)
})

function auctionFixture() {
	const fixture = securityPoolClient()
	const auction = fixture.module('SecurityPoolRepairAuction')
	const bidder = targetAddress
	Object.assign(fixture.values, {
		unclaimedAuctionPosition: [auction, 1n, 2n, 9n, 10n, 0n, 0n, 0n],
		capital: fixture.observation.snapshot.underwriterLedger,
		finalized: true,
		repairAuctions: auction,
		bidCount: 2n,
		nextUnclaimedWinningBid: 1n,
		repairAuctionPositions: [{ bidder, positionId: 0n, claimed: false, principal: 18n, commitment: 20n, liquidationStarted: 100n, earnedRawCollateral: 0n }],
		previewBid: { bidder, filledLots: 2n, usedRawCollateral: 20n, principalAttoRep: 8n, refundRawCollateral: 0n },
		// The bidder already holds position 5; the simulated claim reports the combined position.
		claimRepairAuctionBids: [5n],
		'projected:accountOf': { owner: bidder, queued: false, rep: 117n, commitment: 120n, maxHealthyPrice: 7n, feesRawCollateral: 0n, targetCommitment: 0n },
	})
	fixture.settings.securityPoolPolicy.maximumPositionsPerScan = 1
	return { ...fixture, auction, bidder }
}

test('targets a winning bid as its bidder position after the simulated claim of that bid', async () => {
	const fixture = auctionFixture()
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(result.positions).toHaveLength(1)
	expect(result.positions[0]).toMatchObject({ id: 1n, auctionTarget: { auction: fixture.auction, bidId: 1n, bidder: fixture.bidder }, owner: fixture.bidder, rep: 117n, commitment: 120n, maxHealthyPrice: 7n, liquidationStarted: 100n })
	expect(result.nextScope.auctionAfterBidId).toBe(1n)
	// Both simulations claim only the targeted bid.
	expect(fixture.reads.filter(read => read.functionName === 'claimRepairAuctionBids').map(read => read.args)).toEqual([[[1n]], [[1n]]])
	expect(fixture.reads.every(read => read.blockNumber === 123n)).toBe(true)
	fixture.values['repairAuctionPositions'] = [{ bidder: fixture.bidder, positionId: 0n, claimed: true, principal: 18n, commitment: 20n, liquidationStarted: 100n, earnedRawCollateral: 0n }]
	const claimed = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(claimed.positions).toHaveLength(0)
})

test.each([0n, 100n])('skips a healthy win, which only its bidder can claim, with fork time %p', async forkTime => {
	const fixture = auctionFixture()
	Object.assign(fixture.values, {
		getForkTime: forkTime,
		repairAuctionPositions: [{ bidder: fixture.bidder, positionId: 0n, claimed: false, principal: 18n, commitment: 20n, liquidationStarted: 0n, earnedRawCollateral: 0n }],
	})
	expect((await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).positions).toHaveLength(0)
})

test('rejects counterfeit auction links, runtime and bidder identity before exposing a target', async () => {
	for (const [mutation, message] of [
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.values['repairAuctions'] = securityPoolAddress
			},
			'Auction custody identity does not match finalized security pool capital',
		],
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.values['closesAt'] = 1_001n
			},
			'Could not verify the code or linked addresses for the security pool auction',
		],
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.values['previewBid'] = { bidder: securityPoolAddress, filledLots: 2n, usedRawCollateral: 20n, principalAttoRep: 8n, refundRawCollateral: 0n }
			},
			'Auction bid identity changed',
		],
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.values['claimRepairAuctionBids'] = [0n]
			},
			'Auction bid did not join its bidder position',
		],
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.values['projected:accountOf'] = { owner: securityPoolAddress, queued: false, rep: 1n, commitment: 1n, maxHealthyPrice: 1n, feesRawCollateral: 0n, targetCommitment: 0n }
			},
			'Merged auction position belongs to another owner',
		],
		[
			(fixture: ReturnType<typeof auctionFixture>) => {
				fixture.codes.set(fixture.auction, '0x6000')
			},
			'Could not verify the code or linked addresses for the security pool auction',
		],
	] as const) {
		const fixture = auctionFixture()
		mutation(fixture)
		await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow(message)
	}
})

test('lists each winning bid of one bidder as its own target because a takeover claims only that bid', async () => {
	const fixture = auctionFixture()
	fixture.settings.securityPoolPolicy.maximumPositionsPerScan = 4
	const winners = new Map<unknown, bigint>([
		[0n, 1n],
		[1n, 2n],
	])
	fixture.values['nextUnclaimedWinningBid'] = ([after]: readonly unknown[]) => winners.get(after) ?? 0n
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(result.positions.map(position => position.auctionTarget?.bidId)).toEqual([1n, 2n])
	expect(result.positions.map(position => position.owner)).toEqual([fixture.bidder, fixture.bidder])
	expect(result.nextScope.auctionAfterBidId).toBe(0n)
})

test('auction discovery jumps directly to a winner beyond losing history', async () => {
	const fixture = auctionFixture()
	Object.assign(fixture.values, { bidCount: 5000n, nextUnclaimedWinningBid: 4000n })
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)
	expect(result.positions[0]?.id).toBe(4000n)
	expect(fixture.reads.filter(read => read.functionName === 'repairAuctionPositions')).toHaveLength(1)
})

test('targeted revalidation preserves discovery cursor without fetching another page', async () => {
	const fixture = auctionFixture()
	const scope = { ...fixture.observation.nextScope, auctionAfterBidId: 2n }
	const result = await loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, scope, 123n, [{ auction: fixture.auction, bidId: 1n, bidder: fixture.bidder }])
	expect(result.nextScope.auctionAfterBidId).toBe(2n)
	expect(fixture.reads.filter(read => read.functionName === 'nextUnclaimedWinningBid')).toHaveLength(0)
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, scope, 123n, [{ auction: fixture.auction, bidId: 1n, bidder: securityPoolAddress }])).rejects.toThrow('Auction target bidder changed')
})

test('refuses automatic gas-profit estimates for non-WETH collateral', async () => {
	const fixture = securityPoolClient()
	fixture.values['collateralToken'] = fixture.settings.deployment.zoltar
	await expect(loadSecurityPoolObservation(fixture.client, fixture.settings, fixture.observation.snapshot.owner, fixture.observation.nextScope, 123n)).rejects.toThrow('require WETH collateral')
})

test('#1643 projects passive claimable earnings at the pinned execution block', async () => {
	const f = securityPoolClient()
	f.settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 0
	f.values['projected:ownerAccount'] = { ...f.observation.snapshot.ownerAccount, feesRawCollateral: 10n ** 18n }
	const result = await loadSecurityPoolObservation(f.client, f.settings, f.observation.snapshot.owner, f.observation.nextScope, 123n)
	expect(result.snapshot.ownerAccount.feesRawCollateral).toBe(0n)
	expect(result.snapshot.accruedFeesRawCollateral).toBe(10n ** 18n)
	expect(f.reads.filter(read => read.functionName === 'checkpoint')).toHaveLength(1)
	expect(f.reads.every(read => read.blockNumber === 123n)).toBe(true)
})

test('opt-in projections start after funding and exclude fees accrued before the keeper joins', async () => {
	const f = securityPoolClient()
	f.settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 3600
	const { timestamp, demandRawCollateral } = f.observation.snapshot
	f.values['scheduledDemand'] = new Map([
		[timestamp + 720n, demandRawCollateral - 20n],
		[timestamp + 4320n, demandRawCollateral - 25n],
	])
	const result = await loadSecurityPoolObservation(f.client, f.settings, f.observation.snapshot.owner, f.observation.nextScope, 123n)
	expect(result.holdingFees.projection).toEqual({ horizonSeconds: 3600, scheduledRawCollateral: 5n })
	expect(f.reads.filter(read => read.functionName === 'checkpoint')).toHaveLength(3)
	expect(f.reads.every(read => read.blockNumber === 123n)).toBe(true)
})

test('#2030 measures uncheckpointed holding fees in the simulated checkpoint', async () => {
	const f = securityPoolClient()
	const demand = f.observation.snapshot.demandRawCollateral
	const load = () => loadSecurityPoolObservation(f.client, f.settings, f.observation.snapshot.owner, f.observation.nextScope, 123n)
	expect((await load()).holdingFees).toEqual({ accruedRawCollateral: 0n, elapsedSeconds: 0n })
	f.values['projected:demandRawCollateral'] = demand - 7n
	f.values['projected:feeTimestamp'] = [1_000n, 1_250n]
	const result = await load()
	expect(result.holdingFees).toEqual({ accruedRawCollateral: 7n, elapsedSeconds: 250n })
	// The snapshot keeps the stored demand; only final questions leave it.
	expect(result.snapshot.demandRawCollateral).toBe(demand)
	f.values['projected:demandRawCollateral'] = demand + 1n
	await expect(load()).rejects.toThrow('Holding-fee checkpoint increased security pool demand')
})

test('#2116 plans without the demand of final questions and with the allowance a takeover computes', async () => {
	const f = auctionFixture()
	f.settings.securityPoolPolicy.maximumPositionsPerScan = 4
	f.values['nextUnclaimedWinningBid'] = ([after]: readonly unknown[]) => (after === 0n ? 1n : 0n)
	const demand = f.observation.snapshot.demandRawCollateral
	const released = 40n * 10n ** 18n
	const terms = f.values['liquidationTerms']
	if (!Array.isArray(terms)) throw new Error('Fixture liquidation terms missing')
	f.values['lastPositionId'] = 2n
	f.values['reserved:liquidationTerms'] = [terms[0], terms[1], released, ...terms.slice(3)]
	const load = () => loadSecurityPoolObservation(f.client, f.settings, f.observation.snapshot.owner, f.observation.nextScope, 123n)
	const before = await load()
	expect(before.snapshot.demandRawCollateral).toBe(demand)
	expect(before.positions.map(position => position.liquidationTerms?.[2])).toEqual([0n, 0n])
	f.values['maturedDemand'] = () => released
	f.values['projected:demandRawCollateral'] = demand - 7n
	f.values['projected:feeTimestamp'] = [1_000n, 1_250n]
	const result = await load()
	// Final questions are not holding fees, so the fee rate does not include them.
	expect(result.holdingFees).toEqual({ accruedRawCollateral: 7n, elapsedSeconds: 250n })
	expect(result.snapshot.demandRawCollateral).toBe(demand - released)
	// An ordinary position and an unclaimed auction bid both use it.
	expect(result.positions.map(position => position.auctionTarget !== undefined)).toEqual([false, true])
	expect(result.positions.map(position => position.liquidationTerms?.[2])).toEqual([released, released])
	expect(f.reads.every(read => read.blockNumber === 123n)).toBe(true)
})

test('#2116 a forked universe is still observed, where reserving final claims reverts', async () => {
	const f = securityPoolClient({ getForkTime: 1n, frozen: true, maturedDemand: () => 5n })
	const result = await loadSecurityPoolObservation(f.client, f.settings, f.observation.snapshot.owner, f.observation.nextScope, 123n)
	expect(result.snapshot.demandRawCollateral).toBe(f.observation.snapshot.demandRawCollateral)
	expect(f.reads.some(read => read.functionName === 'tryExecuteReduction')).toBe(false)
})

test('#1638 failed prospective selections never enter durable managed history', async () => {
	const f = securityPoolClient()
	const state = initialRuntimeState(false, f.observation.snapshot.owner, 1)
	state.securityPoolScopes = [f.observation.nextScope]
	const original = structuredClone(state.securityPoolScopes)
	const unsupported = { address: getAddress('0x0000000000000000000000000000000000000099'), universeId: 0n }
	f.values['universes'] = { forkQuestionId: 0n, forkTime: 0n, forkingOutcomeIndex: 0n, parentUniverseId: 0n, reputationToken: f.observation.snapshot.repToken }
	f.settings.runtime.execute = false
	const runtime = { settings: f.settings, client: f.client, readPool: createRpcEndpointPool(['https://read.example']) }
	const scan = () => scanExecutionSnapshot(runtime, { state, shutdown: { isRequested: () => false } }, chainFor(f.settings))
	expect((await scan()).securityPools).toHaveLength(1)
	f.settings.selectedSecurityPools.push(unsupported)
	await expect(scan()).rejects.toThrow('Selected security pool was not deployed by the approved factory')
	expect(state.securityPoolScopes).toEqual(original)
	// The persisted restart set retains the healthy pool and cannot reintroduce the failed selection.
	const restarted = parseSecurityPoolScopes(JSON.parse(JSON.stringify(state.securityPoolScopes, (_key, value) => (typeof value === 'bigint' ? value.toString() : value))))
	f.settings.selectedSecurityPools = [selection]
	expect(managedSecurityPoolScopes(restarted, f.settings.selectedSecurityPools).map(scope => scope.address)).toEqual([selection.address])
	await expect(loadSecurityPoolObservation(f.client, f.settings, state.wallet, restarted[0] ?? f.observation.nextScope, 123n)).resolves.toHaveProperty('snapshot')
})
