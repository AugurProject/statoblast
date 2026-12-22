import { capitalPoolStateFixture, capitalOwnerStateFixture } from '../../../../tooling/testing/capitalLensFixture.js'
import { describe, expect, test } from 'bun:test'
import { decodeFunctionData, parseAbi, zeroAddress, type Address, type Hex } from '@zoltar/core-shared/evm/ethereum'
import {
	buildSecurityPoolCapitalDepositRequest,
	buildSecurityPoolCapitalDepositAndSetHealthRequest,
	buildSecurityPoolCapitalTryExecuteReductionRequest,
	buildSecurityPoolCapitalSetCommitmentRequest,
	buildSecurityPoolCapitalSetHealthRequest,
	buildSecurityPoolCapitalSettleFreeCutRequest,
	buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest,
	buildSecurityPoolCapitalTakeOverWithBoundsRequest,
	buildSecurityPoolCapitalWithdrawPrincipalRequest,
	loadSecurityPoolCapitalSnapshot,
	loadSecurityPoolStress,
	securityPoolPreventiveOpportunity,
	securityPoolBackingOpportunity,
	type SecurityPoolReadClient,
} from './securityPool.js'

const lens: Address = '0x0000000000000000000000000000000000000011'
const owner: Address = '0x0000000000000000000000000000000000000001'
const securityPool: Address = '0x0000000000000000000000000000000000000002'
const underwriterLedger: Address = '0x0000000000000000000000000000000000000003'
const index: Address = '0x0000000000000000000000000000000000000004'
const repToken: Address = '0x0000000000000000000000000000000000000005'
const forkController: Address = '0x0000000000000000000000000000000000000006'
const hash: Hex = `0x${'11'.repeat(32)}`
const base = { owner, underwriterLedger }
const abi = parseAbi([
	'function deposit(uint256 amount)',
	'function withdrawPrincipal(uint256 amount,address recipient)',
	'function setCommitment(uint256 commitment)',
	'function setCommitmentWithReport(uint256 reportId,uint256 commitment)',
	'function tryExecuteReduction(uint96 id)',
	'function settleFreeCut(uint96 id)',
	'function depositAndSetHealthTarget(uint256 amount,uint256 targetHealthFactorBps)',
	'function takeOverWithBounds(uint96 id,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,uint96 expectedSourceBatch) bounds)',
	'function takeOverRepairAuctionBid(uint256 bidId,uint256 commitment,uint256 minimumTakeoverReward,uint256 maximumOwnAttoRep,(uint256 maximumOwnerPrincipal,uint256 maximumOwnerCommitment,uint256 expectedTargetHealthFactorBps,uint256 expectedAcceptedPriceEpoch,uint96 expectedSourceBatch) bounds)',
])

function fixture(overrides: Record<string, unknown> = {}) {
	const calls: { functionName: string; address: Address; blockNumber: bigint; args: readonly unknown[] | undefined }[] = []
	const values: Record<string, unknown> = {
		securityPool,
		originUniverseId: 7n,
		underwriterLedger,
		commitmentIndex: index,
		repToken,
		zoltar: securityPool,
		forkController,
		collateralCustody: securityPool,
		claimLedger: securityPool,
		minimumOutcomeExchangeRate: 1_000n,
		annualFeeBps: 1_000n,
		minimumPurchaseFeeRawCollateral: 1n,
		minimumCommitmentRawCollateral: 1n,
		purchaseFeePeriod: 7n * 86_400n,
		resolutionFeePeriod: 7n * 86_400n,
		priceFeed: securityPool,
		acceptedExposureLimitRawCollateral: 100n,
		acceptedPrice: 2n,
		conservativePrice: 3n,
		ownerConservativePrice: 3n,
		liquidationPrice: 1n,
		securityMultiplierBps: 10_500n,
		priceValidUntil: 5_000n,
		isPriceValid: true,
		demandRawCollateral: 40n,
		availableMintCapacity: 7n,
		totalFreeAttoRep: 100n,
		frozen: false,
		importing: false,
		forkChoiceExported: false,
		totals: [600n, 60n, 50n],
		currentBatch: 9n,
		nextBatch: 10n,
		getForkTime: 0n,
		getForkChoiceDeadline: 0n,
		getForkRecapitalizationDeadline: 0n,
		ownerAccount: { freeAttoRep: 0n, feesRawCollateral: 3n, targetHealthFactorBps: 12_000n, positionId: 1n },
		lens,
		ownerCollateral: [260n, 20n, 17n],
		accountOf: { owner, batch: 0n, rep: 200n, commitment: 20n, maxHealthyPrice: 20n, releasedRep: 60n, feesRawCollateral: 11n, targetCommitment: 0n },
		liquidationStarted: 0n,
		takeoverRewardPaidAttoRep: 0n,
		liquidationElapsed: 0n,
		previewReduction: [5n, 9n, 50n, 10n, 0n, 13n, 0n],
		unclaimedRepairAuctionBids: 0n,
		...overrides,
	}
	const client: SecurityPoolReadClient = {
		getChainId: async () => 1,
		getBlock: async () => ({ number: 42n, hash, timestamp: 1_000n }),
		readContract: async parameters => {
			calls.push({ functionName: parameters.functionName, address: parameters.address, blockNumber: parameters.blockNumber, args: parameters.args })
			if (parameters.functionName === 'poolState') return values['poolState'] ?? capitalPoolStateFixture(values)
			if (parameters.functionName === 'ownerState') return values['ownerState'] ?? capitalOwnerStateFixture(values)
			if (!(parameters.functionName in values)) throw new Error(`Unexpected read ${parameters.functionName}`)
			return values[parameters.functionName]
		},
	}
	return { client, calls }
}

describe('personal security pool capital SDK', () => {
	test('the backing gap uses demand and backed commitment, independent of mint capacity and collateral decimals', async () => {
		const { client } = fixture({ demandRawCollateral: 51n, availableMintCapacity: 0n, minimumCommitmentRawCollateral: 10n, acceptedExposureLimitRawCollateral: 61n })
		const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
		expect(securityPoolBackingOpportunity(snapshot)).toEqual({ shortageRawCollateral: 1n, suggestedCommitmentRawCollateral: 21n, requiresFundedReport: false })
		expect(securityPoolBackingOpportunity({ ...snapshot, demandRawCollateral: 50n })).toBeUndefined()
		expect(securityPoolBackingOpportunity({ ...snapshot, demandRawCollateral: 49n })).toBeUndefined()
		const newcomer = { ...snapshot, ownerAccount: { ...snapshot.ownerAccount, positionId: 0n }, positions: [], ownerCommitmentRawCollateral: 0n }
		expect(securityPoolBackingOpportunity(newcomer)).toEqual({ shortageRawCollateral: 1n, suggestedCommitmentRawCollateral: 10n, requiresFundedReport: true })
	})

	test('commitment suggestions require an open pool, a fresh price and a fully backed owner without a queued reduction', async () => {
		const { client } = fixture({ demandRawCollateral: 57n })
		const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
		expect(securityPoolBackingOpportunity(snapshot)?.suggestedCommitmentRawCollateral).toBe(27n)
		const primary = snapshot.positions[0]
		if (!primary) throw new Error('Expected an owner position')
		const other = { ...primary, id: primary.id + 1n }
		expect(securityPoolBackingOpportunity({ ...snapshot, positions: [other, { ...primary, batch: 9n }] })).toBeUndefined()
		expect(securityPoolBackingOpportunity({ ...snapshot, positions: [other] })).toBeUndefined()
		for (const overrides of [{ priceValid: false }, { conservativePrice: 0n }, { forkTime: 1n }, { frozen: true }, { importing: true }, { forkChoiceExported: true }]) {
			expect(securityPoolBackingOpportunity({ ...snapshot, ...overrides })).toBeUndefined()
		}
		for (const updates of [{ liquidationStarted: 10n }, { batch: 9n }, { maxHealthyPrice: snapshot.conservativePrice - 1n }]) {
			expect(securityPoolBackingOpportunity({ ...snapshot, positions: snapshot.positions.map(position => ({ ...position, ...updates })) })).toBeUndefined()
		}
	})

	test('deposits and withdrawals operate exact REP and preserve recipient and owner identities', () => {
		const deposit = buildSecurityPoolCapitalDepositRequest({ ...base, amountAttoRep: 123n })
		expect(deposit).toMatchObject({ account: owner, to: underwriterLedger, value: 0n })
		expect(decodeFunctionData({ abi, data: deposit.data })).toEqual({ functionName: 'deposit', args: [123n] })
		const withdrawal = buildSecurityPoolCapitalWithdrawPrincipalRequest({ ...base, amountAttoRep: 77n, recipient: securityPool })
		expect(decodeFunctionData({ abi, data: withdrawal.data })).toEqual({ functionName: 'withdrawPrincipal', args: [77n, securityPool] })
	})

	test('underwriting, reduction and takeovers carry explicit bounded authorization without ETH funding', () => {
		expect(buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: 100n }).value).toBe(0n)
		expect(decodeFunctionData({ abi, data: buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: 100n }).data })).toEqual({ functionName: 'setCommitment', args: [100n] })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: 0n }).data })).toEqual({ functionName: 'setCommitment', args: [0n] })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: 100n, reportId: 4n }).data })).toEqual({ functionName: 'setCommitmentWithReport', args: [4n, 100n] })
		expect(() => buildSecurityPoolCapitalSetHealthRequest({ ...base, targetHealthFactorBps: 9_999n })).toThrow('100%')
		expect(() => buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: -1n })).toThrow('Commitment is out of range.')
		expect(() => buildSecurityPoolCapitalSetCommitmentRequest({ ...base, commitment: 0n, reportId: 4n })).toThrow('positive')
		expect(() => buildSecurityPoolCapitalDepositRequest({ ...base, amountAttoRep: 0n })).toThrow('positive')
	})
	test('atomic health funding specifies the exact deposit and target without a second transaction', () => {
		const request = buildSecurityPoolCapitalDepositAndSetHealthRequest({ ...base, amountAttoRep: 17n, targetHealthFactorBps: 12_000n })
		expect(request).toMatchObject({ account: owner, to: underwriterLedger, value: 0n })
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'depositAndSetHealthTarget', args: [17n, 12_000n] })
		expect(() => buildSecurityPoolCapitalDepositAndSetHealthRequest({ ...base, amountAttoRep: 0n, targetHealthFactorBps: 12_000n })).toThrow('positive')
		expect(() => buildSecurityPoolCapitalDepositAndSetHealthRequest({ ...base, amountAttoRep: 17n, targetHealthFactorBps: 9_999n })).toThrow('100%')
	})
	test('keeper takeover binds final exposure, saved target, report epoch and source batch', () => {
		const bounds = { maximumOwnerPrincipal: 100n, maximumOwnerCommitment: 40n, expectedTargetHealthFactorBps: 12_000n, expectedAcceptedPriceEpoch: 7n, expectedSourceBatch: 9n }
		const parameters = { ...base, positionId: 3n, commitment: 20n, minimumTakeoverReward: 0n, maximumOwnAttoRep: 30n, bounds }
		const request = buildSecurityPoolCapitalTakeOverWithBoundsRequest(parameters)
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'takeOverWithBounds', args: [3n, 20n, 0n, 30n, bounds] })
		expect(request).toMatchObject({ account: owner, to: underwriterLedger, value: 0n })
		expect(decodeFunctionData({ abi, data: buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...parameters, minimumTakeoverReward: 1n }).data }).args).toEqual([3n, 20n, 1n, 30n, bounds])
		expect(() => buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...parameters, bounds: { ...bounds, expectedTargetHealthFactorBps: 9_999n } })).toThrow('100%')
		expect(() => buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...parameters, bounds: { ...bounds, expectedSourceBatch: 1n << 96n } })).toThrow('Expected reduction batch ID is out of range.')
		expect(() => buildSecurityPoolCapitalTakeOverWithBoundsRequest({ ...parameters, bounds: { ...bounds, maximumOwnerPrincipal: -1n } })).toThrow('Maximum pledged REP is out of range.')
	})
	test('auction takeovers preserve full-width bid IDs and enforce the same receiver limits', () => {
		const bounds = { maximumOwnerPrincipal: 100n, maximumOwnerCommitment: 40n, expectedTargetHealthFactorBps: 12_000n, expectedAcceptedPriceEpoch: 7n, expectedSourceBatch: 9n }
		const bidId = (1n << 256n) - 1n
		const parameters = { ...base, bidId, commitment: 20n, minimumTakeoverReward: 1n, maximumOwnAttoRep: 30n, bounds }
		const request = buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest(parameters)
		expect(request).toMatchObject({ account: owner, to: underwriterLedger, value: 0n })
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'takeOverRepairAuctionBid', args: [bidId, 20n, 1n, 30n, bounds] })
		for (const invalid of [0n, 1n << 256n]) expect(() => buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest({ ...parameters, bidId: invalid })).toThrow('Bid ID')
		expect(() => buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest({ ...parameters, bounds: { ...bounds, expectedTargetHealthFactorBps: 9999n } })).toThrow('100%')
		expect(() => buildSecurityPoolCapitalTakeOverRepairAuctionBidRequest({ ...parameters, bounds: { ...bounds, expectedSourceBatch: 1n << 96n } })).toThrow('Expected reduction batch ID')
	})
	test('settling a free cut targets one position without any takeover authorization', () => {
		const request = buildSecurityPoolCapitalSettleFreeCutRequest({ ...base, positionId: 3n })
		expect(request).toMatchObject({ account: owner, to: underwriterLedger, value: 0n })
		expect(decodeFunctionData({ abi, data: request.data })).toEqual({ functionName: 'settleFreeCut', args: [3n] })
		for (const positionId of [0n, 1n << 96n]) expect(() => buildSecurityPoolCapitalSettleFreeCutRequest({ ...base, positionId })).toThrow('Position ID')
	})
	test('reduction service requires the owner position instead of global processing', () => {
		expect(() => buildSecurityPoolCapitalTryExecuteReductionRequest({ ...base, positionId: 0n })).toThrow('Position ID')
		expect(decodeFunctionData({ abi, data: buildSecurityPoolCapitalTryExecuteReductionRequest({ ...base, positionId: 9n }).data })).toEqual({ functionName: 'tryExecuteReduction', args: [9n] })
		expect(() => buildSecurityPoolCapitalTryExecuteReductionRequest({ ...base, positionId: 1n << 96n })).toThrow('Position ID is out of range.')
	})

	test('pins one owner position and the canonical collateral allowance to the same block', async () => {
		const { client, calls } = fixture()
		const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
		expect(snapshot).toMatchObject({
			underwriterLedger,
			commitmentIndex: index,
			repToken,
			universeId: 7n,
			totalPledgedAttoRep: 600n,
			totalCommitmentRawCollateral: 60n,
			healthyCommitmentRawCollateral: 50n,
			availableMintCapacityRawCollateral: 7n,
			currentBatch: 9n,
			nextBatch: 10n,
			ownerPrincipalAttoRep: 260n,
			ownerCommitmentRawCollateral: 20n,
			withdrawableAttoRep: 17n,
			accruedFeesRawCollateral: 14n,
		})
		expect(snapshot.positions.map(position => position.id)).toEqual([1n])
		expect(snapshot.positions[0]).toMatchObject({ releasedRep: 60n, commitment: 20n })
		expect(calls.find(call => call.functionName === 'lens')).toMatchObject({ address: underwriterLedger, blockNumber: 42n })
		expect(calls.find(call => call.functionName === 'ownerState')).toMatchObject({ address: lens, args: [underwriterLedger, owner], blockNumber: 42n })
		expect(new Set(calls.map(call => call.blockNumber))).toEqual(new Set([42n]))
		expect(calls.some(call => ['accountOf', 'ownerCollateral', 'previewReduction', 'totals'].includes(call.functionName))).toBe(false)
		expect(calls.find(call => call.functionName === 'poolState')).toMatchObject({ address: lens, args: [underwriterLedger], blockNumber: 42n })
		expect(calls.length).toBeLessThan(20)
	})

	test('independent economics, oracle and payout reads progress while capital discovery is blocked', async () => {
		const { client } = fixture()
		const originalRead = client.readContract
		const started: string[] = []
		let release: (() => void) | undefined
		const gate = new Promise<void>(resolve => {
			release = resolve
		})
		client.readContract = async parameters => {
			started.push(parameters.functionName)
			if (parameters.functionName === 'underwriterLedger') await gate
			return originalRead(parameters)
		}
		const loading = loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
		for (let turn = 0; turn < 30; turn++) await Promise.resolve()
		const beforeRelease = [...started]
		if (release === undefined) throw new Error('Capital discovery gate was not initialized')
		release()
		await loading
		expect(beforeRelease).toContain('annualFeeBps')
		expect(beforeRelease).toContain('minimumOutcomeExchangeRate')
		expect(beforeRelease).toContain('acceptedExposureLimitRawCollateral')
	})

	test('public capital reads preserve pool totals without loading a position', async () => {
		const { client, calls } = fixture()
		const snapshot = await loadSecurityPoolCapitalSnapshot({
			client: {
				...client,
				getCode: async () => {
					throw new Error('Public capital reads do not fetch position code.')
				},
			},
			securityPool,
		})
		expect(snapshot).toMatchObject({ totalPledgedAttoRep: 600n, healthyCommitmentRawCollateral: 50n, ownerPrincipalAttoRep: 0n, positions: [] })
		expect(calls.some(call => ['forkChoiceExported', 'ownerAccount', 'ownerCollateral', 'ownerConservativePrice', 'accountOf'].includes(call.functionName))).toBe(false)
		await expect(loadSecurityPoolCapitalSnapshot({ client, securityPool, owner: zeroAddress })).rejects.toThrow('Owner must be a nonzero address.')
	})

	test('a composing fork reader can select the same confirmed block for every capital read', async () => {
		const { client, calls } = fixture()
		const requested: (bigint | undefined)[] = []
		client.getBlock = async parameters => {
			requested.push(parameters?.blockNumber)
			return { number: 39n, hash, timestamp: 900n }
		}
		const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner, blockNumber: 39n })
		expect(snapshot.blockNumber).toBe(39n)
		expect(requested).toEqual([39n, 39n])
		expect(new Set(calls.map(call => call.blockNumber))).toEqual(new Set([39n]))
	})
	test('a partial reduction exposes its fixed target without additional history reads', async () => {
		const { client, calls } = fixture({ accountOf: { owner, batch: 9n, rep: 200n, commitment: 20n, maxHealthyPrice: 20n, releasedRep: 0n, feesRawCollateral: 11n, targetCommitment: 7n } })
		const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
		expect(snapshot.positions[0]).toMatchObject({ batch: 9n, commitment: 20n, targetCommitment: 7n, reductionPreview: { status: 'ready', effectiveCurrentBatch: 9n, healthyCommitment: 50n, spareCommitment: 10n, queuedAheadCommitment: 0n, commitmentReduction: 13n, releasedRep: 0n } })
		expect(calls.some(call => ['accountOf', 'ownerCollateral', 'previewReduction', 'totals'].includes(call.functionName))).toBe(false)
		expect(calls.some(call => call.functionName === 'previewReduction')).toBe(false)
	})
	test('reduction preview rejects an unknown status and does not inspect active or lazily closed history', async () => {
		const queued = { owner, batch: 9n, rep: 200n, commitment: 20n, maxHealthyPrice: 20n, releasedRep: 0n, feesRawCollateral: 0n, targetCommitment: 7n }
		await expect(loadSecurityPoolCapitalSnapshot({ client: fixture({ accountOf: queued, previewReduction: [7n, 9n, 50n, 10n, 0n, 13n, 0n] }).client, securityPool, owner })).rejects.toThrow('Invalid commitment reduction preview status')
		for (const overrides of [{}, { accountOf: { ...queued, commitment: 0n, rep: 0n, releasedRep: 200n } }]) {
			const { client, calls } = fixture(overrides)
			const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
			expect(snapshot.positions[0]?.reductionPreview).toBeUndefined()
			expect(calls.filter(call => call.functionName === 'previewReduction')).toHaveLength(0)
		}
	})

	test('rejects pool snapshots belonging to a different pool or universe', async () => {
		for (const overrides of [{ securityPool: owner }, { universeId: 8n }]) {
			const { client } = fixture(overrides)
			await expect(loadSecurityPoolCapitalSnapshot({ client, securityPool, owner, universeId: 7n })).rejects.toThrow('Capital pool snapshot identity mismatch.')
		}
	})
	test('rejects malformed ownership and reorgs instead of double-counting or mixing snapshots', async () => {
		const malformed = fixture({ ownerAccount: [10n, 3n, 12_000n, 1n << 96n] })
		await expect(loadSecurityPoolCapitalSnapshot({ client: malformed.client, securityPool, owner })).rejects.toThrow('Position ID is out of range.')
		const reorg = fixture()
		let reads = 0
		reorg.client.getBlock = async () => ({ number: 42n, hash: reads++ === 0 ? hash : '0x22', timestamp: 1_000n })
		await expect(loadSecurityPoolCapitalSnapshot({ client: reorg.client, securityPool, owner })).rejects.toThrow('Chain changed')
	})
})

test('idle owners need no position reads and retain the canonical stale-price withdrawal allowance', async () => {
	const { client, calls } = fixture({ ownerAccount: [100n, 3n, 12_000n, 0n], ownerCollateral: [100n, 0n, 100n], isPriceValid: false })
	const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
	expect(snapshot).toMatchObject({ positions: [], ownerPrincipalAttoRep: 100n, ownerCommitmentRawCollateral: 0n, withdrawableAttoRep: 100n, priceValid: false })
	expect(calls.some(call => call.functionName === 'accountOf')).toBe(false)
})

test('live collateral never becomes withdrawable merely because principal exists', async () => {
	const { client } = fixture({ ownerCollateral: [260n, 20n, 0n], isPriceValid: false })
	expect((await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })).withdrawableAttoRep).toBe(0n)
	await expect(loadSecurityPoolCapitalSnapshot({ client: fixture({ ownerCollateral: [260n, 20n, 261n] }).client, securityPool, owner })).rejects.toThrow('exceeds pledged REP')
	await expect(loadSecurityPoolCapitalSnapshot({ client: fixture({ accountOf: { owner: securityPool, batch: 0n, rep: 200n, commitment: 20n, maxHealthyPrice: 20n, releasedRep: 60n, feesRawCollateral: 11n } }).client, securityPool, owner })).rejects.toThrow('another owner')
})

test('#1683 claimable earnings pay only the account; unclaimed auction lots keep their earnings per bid', async () => {
	const { loadSecurityPoolClaimableEarnings } = await import('./securityPoolCapital.js')
	const snapshot = { blockNumber: 42n, underwriterLedger, commitmentIndex: index, owner, ownerAccount: { freeAttoRep: 0n, feesRawCollateral: 0n, targetHealthFactorBps: 10000n, positionId: 0n } }
	const plain = await loadSecurityPoolClaimableEarnings(snapshot, async (calls, block) => {
		expect(block).toBe(42n)
		expect(calls.map(call => call.functionName)).toEqual(['checkpoint', 'ownerAccount'])
		return [undefined, [0n, 5n, 10000n, 0n]]
	})
	expect(plain).toEqual({ feesRawCollateral: 5n })
	const withPosition = await loadSecurityPoolClaimableEarnings({ ...snapshot, ownerAccount: { ...snapshot.ownerAccount, positionId: 3n } }, async calls => {
		expect(calls.map(call => call.functionName)).toEqual(['checkpoint', 'ownerAccount', 'accountOf'])
		return [undefined, [0n, 1n, 10000n, 3n], { owner, batch: 0n, rep: 200n, commitment: 20n, maxHealthyPrice: 20n, releasedRep: 0n, feesRawCollateral: 10n, targetCommitment: 0n }]
	})
	expect(withPosition).toEqual({ feesRawCollateral: 11n })
})

test('#1683 reports the unclaimed repair auction bid count of the owner from the ledger', async () => {
	const pending = fixture({ unclaimedRepairAuctionBids: 3n })
	const snapshot = await loadSecurityPoolCapitalSnapshot({ client: pending.client, securityPool, owner })
	expect(snapshot.unclaimedRepairAuctionBids).toBe(3n)
	expect(pending.calls.find(call => call.functionName === 'ownerState')).toMatchObject({ address: lens, args: [underwriterLedger, owner], blockNumber: 42n })
	expect((await loadSecurityPoolCapitalSnapshot({ client: fixture().client, securityPool, owner })).unclaimedRepairAuctionBids).toBe(0n)
})

for (const rejectedRead of ['annualFeeBps', 'minimumOutcomeExchangeRate', 'acceptedExposureLimitRawCollateral']) {
	test(`a rejected ${rejectedRead} RPC is handled while lens discovery remains pending`, async () => {
		const source = new URL('./securityPoolCapital.ts', import.meta.url).href
		const child = Bun.spawn(
			[
				process.execPath,
				'--eval',
				`
 const { loadSecurityPoolCapitalSnapshot } = await import(${JSON.stringify(source)})
 const address = '0x0000000000000000000000000000000000000001'
 process.on('unhandledRejection', () => console.log('unhandled'))
 process.on('rejectionHandled', () => {})
 const client = {
  getChainId: async () => 1,
  getBlock: async () => ({ number: 42n, hash: '0x' + '11'.repeat(32), timestamp: 1000n }),
  readContract: async ({ functionName }) => {
   if (functionName === ${JSON.stringify(rejectedRead)}) throw new Error('RPC failed')
   if (functionName === 'lens') return new Promise(resolve => setTimeout(() => resolve(address), 30))
   return ['underwriterLedger', 'zoltar', 'forkController', 'collateralCustody', 'priceFeed', 'claimLedger'].includes(functionName) ? address : 1n
  },
 }
 try { await loadSecurityPoolCapitalSnapshot({ client, securityPool: address, owner: address }) }
 catch (error) { console.log(error.message) }
 `,
			],
			{ stdout: 'pipe', stderr: 'pipe' },
		)
		const [output, errors, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
		expect({ output: output.trim(), errors: errors.trim(), exitCode }).toEqual({ output: 'RPC failed', errors: '', exitCode: 0 })
	})
}

test('stress reads use the same block, round REP per collateral upwards and preserve the queue bound', async () => {
	const { client, calls } = fixture({ healthyCommitment: 35n, healthyCommitmentForNewDemand: 28n })
	const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
	expect(calls.some(call => call.functionName === 'healthyCommitment')).toBe(false)
	const scenarios = await loadSecurityPoolStress(client, snapshot)
	expect(scenarios.map(row => row.price)).toEqual([5n, 5n, 6n, 8n, 12n])
	expect(scenarios[1]?.dropPercent).toBe(40)
	expect(scenarios[2]).toEqual({ dropPercent: 50, price: 6n, backingRawCollateral: 35n, retainedRawCollateral: 28n, shortageRawCollateral: 5n })
	expect(calls.slice(-10).every(call => call.address === index && call.blockNumber === 42n)).toBe(true)
	await expect(loadSecurityPoolStress(client, { ...snapshot, priceValid: false })).rejects.toThrow('fresh price')
	await expect(loadSecurityPoolStress(client, { ...snapshot, chainId: 2 })).rejects.toThrow('Chain changed')
	await expect(loadSecurityPoolStress(fixture({ healthyCommitment: 20n, healthyCommitmentForNewDemand: 25n }).client, snapshot)).rejects.toThrow('Inconsistent')
})

test('preventive guidance sizes the owner contribution, counting idle REP only on commitment growth', async () => {
	const unit = 10n ** 18n
	const { client } = fixture({ conservativePrice: unit, ownerConservativePrice: unit, securityMultiplierBps: 10000n, acceptedExposureLimitRawCollateral: 63n })
	const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool, owner })
	const primary = snapshot.positions[0]
	if (!primary) throw new Error('Missing primary')
	const active = { ...primary, maxHealthyPrice: (15n * unit) / 10n, rep: 30n }
	const funded = { ...snapshot, positions: [active], ownerPrincipalAttoRep: 32n }
	const row = { dropPercent: 50, price: 2n * unit, backingRawCollateral: 35n, shortageRawCollateral: 5n, retainedRawCollateral: 28n }
	expect(securityPoolPreventiveOpportunity(funded, row)).toEqual({ depositOnly: true, additionalAttoRep: 10n, suggestedCommitmentRawCollateral: 20n, requiresFundedReport: false })
	const larger = { ...row, shortageRawCollateral: 10n, backingRawCollateral: 30n }
	expect(securityPoolPreventiveOpportunity(funded, larger)).toEqual({ depositOnly: false, additionalAttoRep: 18n, suggestedCommitmentRawCollateral: 25n, requiresFundedReport: true })
	expect(securityPoolPreventiveOpportunity({ ...funded, ownerAccount: { ...funded.ownerAccount, targetHealthFactorBps: 30000n } }, larger)?.additionalAttoRep).toBe(43n)
	for (const change of [{ positions: [] }, { positions: [{ ...active, batch: 1n }] }, { positions: [{ ...active, liquidationStarted: 1n }] }, { healthyCommitmentRawCollateral: 39n }, { frozen: true }, { priceValid: false }]) expect(securityPoolPreventiveOpportunity({ ...funded, ...change }, row)).toBeUndefined()
	const newcomer = { ...funded, ownerAccount: { ...funded.ownerAccount, positionId: 0n }, positions: [], ownerCommitmentRawCollateral: 0n, ownerPrincipalAttoRep: 0n, economics: { ...funded.economics, minimumCommitmentRawCollateral: 8n } }
	expect(securityPoolPreventiveOpportunity(newcomer, row)).toEqual({ depositOnly: false, additionalAttoRep: 12n, suggestedCommitmentRawCollateral: 8n, requiresFundedReport: true })
})
