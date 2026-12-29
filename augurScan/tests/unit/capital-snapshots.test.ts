import { capitalPoolStateFixture, capitalOwnerStateFixture } from '../../../tooling/testing/capitalLensFixture.js'
import { expect, test } from 'bun:test'
import { abiForKind } from '../../src/abi-catalog.ts'
import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, getAddress, toFunctionSelector, zeroAddress } from '../../src/ethereum.ts'
import { capitalPositionRisk } from '../../src/operations.ts'
import { normalizeSnapshotTarget, type StateRead, sampleEntityStateWithRead } from '../../src/snapshots.ts'

const ledger = getAddress('0x1111111111111111111111111111111111111111')
const lens = getAddress('0x1313131313131313131313131313131313131313')
const index = getAddress('0x2222222222222222222222222222222222222222')
const securityPool = getAddress('0x3333333333333333333333333333333333333333')
const feed = getAddress('0x4444444444444444444444444444444444444444')
const token = getAddress('0x5555555555555555555555555555555555555555')
const owner = getAddress('0x6666666666666666666666666666666666666666')
const other = getAddress('0x7777777777777777777777777777777777777777')
const zoltar = getAddress('0x8888888888888888888888888888888888888888')
const streams = getAddress('0x9999999999999999999999999999999999999999')
const controller = getAddress('0x1212121212121212121212121212121212121212')
const settlement = getAddress('0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa')
const claimLedger = getAddress('0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB')
const services = getAddress('0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC')
const kinds: Readonly<Record<string, string>> = {
	[ledger]: 'securityPoolUnderwriterLedger',
	[lens]: 'securityPoolCapitalLens',
	[index]: 'securityPoolCommitmentIndex',
	[securityPool]: 'securityPool',
	[zoltar]: 'zoltar',
	[streams]: 'securityPoolCapitalFeeStreams',
	[controller]: 'securityPoolForkCoordinator',
	[settlement]: 'securityPoolCollateralCustody',
	[other]: 'securityPoolRepairAuction',
	[claimLedger]: 'securityPoolClaimLedger',
}

type Outputs = Readonly<Record<string, readonly unknown[] | ((args: readonly unknown[]) => readonly unknown[])>>
const ledgerOutputs: Outputs = {
	repToken: [token],
	forkChoiceExported: [false],
	lens: [lens],
	securityPool: [securityPool],
	universeId: [3n],
	commitmentIndex: [index],
	securityMultiplierBps: [15_000n],
	acceptedPrice: [200n * 10n ** 18n],
	conservativePrice: [210n * 10n ** 18n],
	liquidationPrice: [190n * 10n ** 18n],
	priceValidUntil: [1_800_000_000],
	isPriceValid: [true],
	frozen: [false],
	importing: [false],
	zoltar: [zoltar],
	getForkTime: [0n],
	totals: [900n, 40n, 30n],
	leftoverRep: [60n, 600n, 25n],
	leftoverRepOf: [0n],
	demandRawCollateral: [25n],
	totalFreeAttoRep: [5n],
	forkController: [controller],
	forks: [0n, 0n, 0n, 0n, 0n, false, false],
	lastPositionId: [9n],
	priceFeed: [feed],
	collateralToken: [token],
	ownerAccount: [{ freeAttoRep: 20n, feesRawCollateral: 4n, targetHealthFactorBps: 12_000n, positionId: 7n }],
	ownerCollateral: [520n, 10n, 30n],
	unclaimedAuctionPosition: [zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
	unclaimedRepairAuctionBids: [0n],
	annualFeeBps: [200n],
	purchaseFeePeriod: [86_400],
	resolutionFeePeriod: [259_200],
	feeStreams: [streams],
	collateralCustody: [settlement],
	services: [services],
	// Schedule 0 vests purchase fees and schedule 1 resolution fees; both release through the same time.
	outstandingRawCollateral: args => [args[0] === 0n ? 700n : 50n],
	releasedThrough: [1_700_000_100],
	rewardDuration: args => [args[0] === 0n ? 86_400 : 259_200],
	claimLedger: [claimLedger],
	collateralStateIds: [4n],
	collateralStates: [5_000n, 4_900n, 60n, 0n, 0n, 0n, 1_700_000_000, false, 0n, 0n, true, 0, 0, 0n],
	liquidationStarted: [1_700_000_000],
	accountOf: args => [{ owner: args[0] === 7n ? owner : other, queued: false, rep: 500n, commitment: 10n, maxHealthyPrice: 180n * 10n ** 18n, feesRawCollateral: 1n, targetCommitment: 0n }],
}

// Encodes every answer through the compiled ABI, so the snapshot decodes exactly what a node returns.
const reader =
	(overrides: Outputs = {}, calls: string[] = []): StateRead =>
	async (address, abi, functionName, args = []) => {
		if (address === token) return functionName === 'symbol' ? 'USDC' : 6
		const kind = kinds[address]
		const compiled = kind === undefined ? undefined : abiForKind(kind)
		if (compiled === undefined) throw new Error(`Unexpected read target ${address}`)
		const input = encodeFunctionData({ abi: compiled, functionName, args })
		const method = compiled.find(item => item.type === 'function' && toFunctionSelector(item) === input.slice(0, 10))
		if (method?.type !== 'function' || method.outputs === undefined) throw new Error(`Missing compiled function ${kind}.${functionName}`)
		calls.push(`${kind}.${functionName}`)
		const resolve = (name: string, arguments_: readonly unknown[] = args) => {
			const value = overrides[`${name}:${address}`] ?? ledgerOutputs[`${name}:${address}`] ?? overrides[name] ?? ledgerOutputs[name]
			if (value === undefined) return undefined
			const output = typeof value === 'function' ? value(arguments_) : value
			return output.length === 1 ? output[0] : output
		}
		let answer = overrides[`${functionName}:${address}`] ?? ledgerOutputs[`${functionName}:${address}`] ?? overrides[functionName] ?? ledgerOutputs[functionName]
		if (functionName === 'poolState' || functionName === 'ownerState') {
			const names = [
				'acceptedPrice',
				'acceptedPriceEpoch',
				'accountOf',
				'availableMintCapacity',
				'commitmentIndex',
				'conservativePrice',
				'demandRawCollateral',
				'forkChoiceExported',
				'frozen',
				'getForkChoiceDeadline',
				'getForkRecapitalizationDeadline',
				'getForkTime',
				'importing',
				'isPriceValid',
				'lastPositionId',
				'liquidationElapsed',
				'takeoverRewardPaidAttoRep',
				'liquidationPrice',
				'liquidationStarted',
				'originUniverseId',
				'ownerAccount',
				'ownerCollateral',
				'previewReduction',
				'priceValidUntil',
				'repToken',
				'securityMultiplierBps',
				'securityPool',
				'totalFreeAttoRep',
				'totals',
				'unclaimedRepairAuctionBids',
				'universeId',
			]
			const ownerArgs = functionName === 'ownerState' ? [args[1]] : args
			const account = resolve('ownerAccount', ownerArgs)
			const positionId = typeof account === 'object' && account !== null ? Reflect.get(account, 'positionId') : 0n
			const values = Object.fromEntries(names.map(name => [name, resolve(name, name === 'accountOf' ? [positionId] : ownerArgs)]))
			answer = [functionName === 'poolState' ? capitalPoolStateFixture(values) : capitalOwnerStateFixture(values)]
		}
		if (answer === undefined) throw new Error(`Unexpected read ${functionName}`)
		return decodeFunctionResult({ abi, functionName, data: encodeAbiParameters(method.outputs, typeof answer === 'function' ? answer(args) : answer) })
	}

test('an underwriter ledger snapshot reads its price, totals, feed and last position id', async () => {
	const snapshot = await sampleEntityStateWithRead({ entityType: 'underwriter-ledger', entityIdentity: ledger.toLowerCase(), address: ledger }, reader())
	expect(snapshot).toMatchObject({ entityType: 'underwriter-ledger', sourceMethod: 'augurscan.underwriter-ledger-state.v1', readStatus: 'success' })
	expect(snapshot.readResult).toEqual({
		securityPool: securityPool.toLowerCase(),
		universeId: '3',
		securityMultiplierBps: '15000',
		acceptedPrice: (200n * 10n ** 18n).toString(),
		conservativePrice: (210n * 10n ** 18n).toString(),
		liquidationPrice: (190n * 10n ** 18n).toString(),
		priceValidUntil: '1800000000',
		priceValid: true,
		frozen: false,
		importing: false,
		universeForked: false,
		commitmentIndex: index.toLowerCase(),
		priceFeed: feed.toLowerCase(),
		pledgedAttoRep: '900',
		uncollectedLeftoverAttoRep: '25',
		commitmentRawCollateral: '40',
		healthyCommitmentRawCollateral: '30',
		demandRawCollateral: '25',
		// totals().commitment 40 above demand 25.
		spareCommitmentRawCollateral: '15',
		totalFreeAttoRep: '5',
		frozenBackingAttoRep: '0',
		frozenCommitmentRawCollateral: '0',
		lastPositionId: '9',
		fees: {
			annualFeeBps: '200',
			purchaseFeePeriod: '86400',
			resolutionFeePeriod: '259200',
			feeStreams: streams.toLowerCase(),
			settlement: settlement.toLowerCase(),
			vestingOutstandingRawCollateral: '700',
			vestingReleasedThrough: '1700000100',
			vestingDurationSeconds: '86400',
			resolutionVestingOutstandingRawCollateral: '50',
			resolutionVestingReleasedThrough: '1700000100',
			resolutionVestingDurationSeconds: '259200',
			claimLedger: claimLedger.toLowerCase(),
			collateralStateId: '4',
			cashRawCollateral: '5000',
			escrowedFeesRawCollateral: '60',
			feesEnabled: true,
		},
		collateral: { address: token.toLowerCase(), symbol: 'USDC', decimals: 6 },
	})
})

test('fee reads are optional beside the ledger state and skip an unregistered collateral state', async () => {
	const sample = async (overrides: Outputs) => (await sampleEntityStateWithRead({ entityType: 'underwriter-ledger', entityIdentity: ledger.toLowerCase(), address: ledger }, reader(overrides))).readResult
	// ID zero means the universe has no collateral state, even though its ledger exists.
	const unregistered = await sample({
		collateralStateIds: [0n],
		collateralStates: () => {
			throw new Error('Unregistered collateral state must not be read')
		},
	})
	expect(unregistered?.['fees']).toMatchObject({ collateralStateId: '0', annualFeeBps: '200' })
	expect(unregistered?.['fees']).not.toHaveProperty('cashRawCollateral')
	// A failed fee read leaves the ledger's price and totals in place and records the reason.
	const failed = await sample({
		outstandingRawCollateral: () => {
			throw new Error('fee streams unavailable')
		},
	})
	expect(failed).toMatchObject({ commitmentRawCollateral: '40', feeReadError: 'fee streams unavailable' })
	expect(failed).not.toHaveProperty('fees')
})

test('a capital position snapshot reads the permanent owner of one id', async () => {
	const target = (positionId: bigint) => ({ entityType: 'capital-position' as const, entityIdentity: `${ledger.toLowerCase()}:${positionId}`, address: ledger, positionId })
	expect((await sampleEntityStateWithRead(target(7n), reader())).readResult).toEqual({ ledger: ledger.toLowerCase(), positionId: '7', owner: owner.toLowerCase() })
	expect((await sampleEntityStateWithRead(target(8n), reader())).readResult).toMatchObject({ owner: other.toLowerCase() })
	// An id the index never issued has no owner; the read fails instead of recording the zero address.
	const unknown = reader({ accountOf: () => [{ owner: zeroAddress, queued: false, rep: 0n, commitment: 0n, maxHealthyPrice: 0n, feesRawCollateral: 0n, targetCommitment: 0n }] })
	expect(await sampleEntityStateWithRead(target(99n), unknown)).toMatchObject({ readStatus: 'failed', readFailureReason: 'Capital position does not exist' })
	expect(await sampleEntityStateWithRead({ entityType: 'capital-position', entityIdentity: 'position', address: ledger }, reader())).toMatchObject({ readStatus: 'failed', readFailureReason: 'Capital position snapshot is missing its id' })
})

test('the auction adapter owns the auction position that the ledger keeps outside its owner account', async () => {
	// The ledger reports zero principal and commitment for the adapter; the auction position's REP and commitment are in the index.
	const auctionPositionReader = reader({
		liquidationPrice: [15n * 10n ** 18n],
		liquidationStarted: [0],
		unclaimedAuctionPosition: [owner, 9n, 4n, 125n, 5n, 0n, 0n, 0n],
		ownerAccount: [{ freeAttoRep: 0n, feesRawCollateral: 0n, targetHealthFactorBps: 0n, positionId: 0n }],
		ownerCollateral: [0n, 0n, 0n],
		accountOf: args => [{ owner, queued: false, rep: args[0] === 9n ? 500n : 0n, commitment: 20n, maxHealthyPrice: (333n * 10n ** 18n) / 20n, feesRawCollateral: 0n, targetCommitment: 0n }],
	})
	const snapshot = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, auctionPositionReader)
	expect(snapshot.readResult).toMatchObject({ unclaimedAuctionPosition: true, unclaimedAuctionPositionRemainingLots: '4', positionId: '9', principalAttoRep: '500', pledgedAttoRep: '500', commitmentRawCollateral: '20', requiredAttoRep: '450', healthFactorBps: '11111', belowLiquidationPrice: false })
	// An unclaimed auction position is taken over per bid through `takeOverRepairAuctionBid`, never as a whole, even below the liquidation price.
	const underwater = await sampleEntityStateWithRead(
		{ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner },
		reader({ unclaimedAuctionPosition: [owner, 9n, 4n, 125n, 5n, 0n, 0n, 0n], ownerAccount: [{ freeAttoRep: 0n, feesRawCollateral: 0n, targetHealthFactorBps: 0n, positionId: 0n }], ownerCollateral: [0n, 0n, 0n] }),
	)
	expect(underwater.readResult).toMatchObject({ unclaimedAuctionPosition: true, belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	const auctionPositionRisk = capitalPositionRisk(underwater.readResult ?? {})
	expect(auctionPositionRisk).toMatchObject({ protocolState: 'under-collateralized', scannerSeverity: 'critical' })
	expect(auctionPositionRisk.scannerReason).toContain('per bid')
	expect(auctionPositionRisk.scannerReason).not.toContain('adverse observation')
	expect(capitalPositionRisk(snapshot.readResult ?? {})).toMatchObject({ protocolState: 'healthy' })
	// Any other owner is unaffected by an installed auction position.
	const bystander = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader({ unclaimedAuctionPosition: [other, 9n, 4n, 125n, 5n, 0n, 0n, 0n] }))
	expect(bystander.readResult).toMatchObject({ positionId: '7', principalAttoRep: '520' })
	expect(bystander.readResult?.['unclaimedAuctionPosition']).toBeUndefined()
})

test('a capital owner snapshot reads principal, commitment and the health of the live position', async () => {
	const snapshot = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: `${ledger.toLowerCase()}:${owner.toLowerCase()}`, address: ledger, ownerAddress: owner }, reader())
	expect(snapshot.readStatus).toBe('success')
	expect(snapshot.readResult).toMatchObject({
		ledger: ledger.toLowerCase(),
		owner: owner.toLowerCase(),
		securityPool: securityPool.toLowerCase(),
		universeId: '3',
		positionId: '7',
		principalAttoRep: '520',
		commitmentRawCollateral: '10',
		withdrawableAttoRep: '30',
		freeAttoRep: '20',
		// The live position's pledged REP, not principal minus free REP.
		pledgedAttoRep: '500',
		uncollectedLeftoverAttoRep: '0',
		targetHealthFactorBps: '12000',
		// Account fees plus the earnings the index still holds for the position.
		unclaimedFeesRawCollateral: '5',
		requiredAttoRep: '2850',
		healthFactorBps: '1754',
		maxHealthyPrice: (180n * 10n ** 18n).toString(),
		liquidationStartedAt: '1700000000',
		belowLiquidationPrice: true,
		takeoverPreconditionsMet: true,
		priceValid: true,
		collateral: { address: token.toLowerCase(), symbol: 'USDC', decimals: 6 },
	})
})

test("an owner's uncollected leftover REP is counted once, as the lens reports it", async () => {
	const snapshot = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader({ leftoverRepOf: (args: readonly unknown[]) => [args[0] === owner ? 50n : 0n] }))
	expect(snapshot.readResult).toMatchObject({ principalAttoRep: '520', pledgedAttoRep: '500', uncollectedLeftoverAttoRep: '50', healthFactorBps: '1754' })
})

test('take-over eligibility survives price expiry only once an adverse observation starts the clock', async () => {
	const sample = async (overrides: Outputs) => (await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader(overrides))).readResult
	expect(await sample({ liquidationStarted: [0] })).toMatchObject({ belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	expect(await sample({ isPriceValid: [false] })).toMatchObject({ priceValid: false, belowLiquidationPrice: true, takeoverPreconditionsMet: true })
	expect(await sample({ isPriceValid: [false], liquidationStarted: [0] })).toMatchObject({ belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	expect(await sample({ importing: [true] })).toMatchObject({ belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	expect(await sample({ frozen: [true] })).toMatchObject({ belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	// Zoltar forked the universe but the coordinator has not frozen the ledger yet: `_requireOpen` already rejects a take-over.
	expect(await sample({ getForkTime: [1_700_000_500n] })).toMatchObject({ universeForked: true, frozen: false, belowLiquidationPrice: true, takeoverPreconditionsMet: false })
	const healthy = { owner, queued: false, rep: 500n, commitment: 10n, maxHealthyPrice: 191n * 10n ** 18n, feesRawCollateral: 0n, targetCommitment: 0n }
	expect(await sample({ accountOf: () => [healthy] })).toMatchObject({ belowLiquidationPrice: false, takeoverPreconditionsMet: true })
	expect(await sample({ accountOf: () => [healthy], liquidationStarted: [0] })).toMatchObject({ belowLiquidationPrice: false, takeoverPreconditionsMet: false })
})

test('a bidder reports its unclaimed bids and the winning lots outside its account', async () => {
	const calls: string[] = []
	const sample = async (overrides: Outputs) => (await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader(overrides, calls))).readResult
	// Bid 2 won 500 REP of lots and is unclaimed; bid 5 filled nothing and is unclaimed; bid 6 won lots and was claimed.
	const lots = (bidId: unknown) => {
		if (bidId === 2n) return { bidder: owner, principal: 500n, commitment: 10n, liquidationStarted: 1_700_000_000, claimed: false, earnedRawCollateral: 5n }
		if (bidId === 6n) return { bidder: owner, principal: 300n, commitment: 6n, liquidationStarted: 0, claimed: true, earnedRawCollateral: 0n }
		return { bidder: owner, principal: 0n, commitment: 0n, liquidationStarted: 0, claimed: false, earnedRawCollateral: 0n }
	}
	const bidIds = [2n, 5n, 6n]
	const auction = {
		unclaimedAuctionPosition: [other, 9n, 4n, 125n, 5n, 0n, 0n, 0n],
		unclaimedRepairAuctionBids: (args: readonly unknown[]) => [args[0] === owner ? 2n : 0n],
		bidderBidCount: (args: readonly unknown[]) => [args[0] === owner ? BigInt(bidIds.length) : 0n],
		bidderBidId: (args: readonly unknown[]) => [bidIds[Number(args[1])]],
		repairAuctionPositions: (args: readonly unknown[]) => [Array.isArray(args[1]) ? args[1].map(lots) : []],
	}
	// A fresh bidder: `ownerCollateral` is empty, so the unclaimed lots supply the principal, commitment, earnings and clock.
	const fresh = await sample({
		...auction,
		ownerCollateral: [0n, 0n, 0n],
		ownerAccount: [{ freeAttoRep: 0n, feesRawCollateral: 0n, targetHealthFactorBps: 12_000n, positionId: 0n }],
	})
	expect(fresh).toMatchObject({
		positionId: '0',
		principalAttoRep: '500',
		commitmentRawCollateral: '10',
		pledgedAttoRep: '500',
		withdrawableAttoRep: '0',
		liquidationStartedAt: '1700000000',
		unclaimedFeesRawCollateral: '5',
		repairAuctionUnclaimedBids: '2',
		repairAuctionPendingBidIds: ['2'],
		repairAuctionPendingLiquidationStartedAt: '1700000000',
		repairAuctionPendingPrincipalAttoRep: '500',
		repairAuctionPendingCommitmentRawCollateral: '10',
		repairAuctionPendingEarnedRawCollateral: '5',
	})
	// The bids are read in one batched call.
	expect(calls.filter(call => call === 'securityPoolCapitalLens.repairAuctionPositions')).toEqual(['securityPoolCapitalLens.repairAuctionPositions'])

	// A bidder without a live position keeps fees from earlier positions; the unclaimed lots' earnings add to them.
	const earlier = await sample({
		...auction,
		ownerCollateral: [0n, 0n, 0n],
		ownerAccount: [{ freeAttoRep: 0n, feesRawCollateral: 3n, targetHealthFactorBps: 0n, positionId: 0n }],
	})
	expect(earlier).toMatchObject({ positionId: '0', unclaimedFeesRawCollateral: '8' })

	// A bidder with its own position: `ownerCollateral` covers only that position, and the unclaimed lots add to it once.
	const merged = await sample(auction)
	expect(merged).toMatchObject({ positionId: '7', principalAttoRep: '1020', commitmentRawCollateral: '20', pledgedAttoRep: '1000', withdrawableAttoRep: '30', unclaimedFeesRawCollateral: '10', repairAuctionPendingBidIds: ['2'] })
	// The position's own take-over condition is unchanged by lots that still sit in the auction position.
	expect(merged).toMatchObject({ belowLiquidationPrice: true, takeoverPreconditionsMet: true })

	// A fully taken isolated bid can still hold fees until the bidder claims the remainder.
	const residual = await sample({
		...auction,
		repairAuctionPositions: (args: readonly unknown[]) => [Array.isArray(args[1]) ? args[1].map(bidId => (bidId === 2n ? { ...lots(bidId), principal: 0n, commitment: 0n, liquidationStarted: 0 } : lots(bidId))) : []],
	})
	expect(residual).toMatchObject({ principalAttoRep: '520', commitmentRawCollateral: '10', unclaimedFeesRawCollateral: '10', repairAuctionPendingBidIds: ['2'] })

	// Only the losing bid is unclaimed: it still blocks the fork choice but carries no lots.
	const losing = await sample({
		...auction,
		unclaimedRepairAuctionBids: [1n],
		repairAuctionPositions: (args: readonly unknown[]) => [Array.isArray(args[1]) ? args[1].map(bidId => ({ ...lots(bidId), ...(bidId === 2n ? { claimed: true, positionId: 7n, earnedRawCollateral: 0n } : {}) })) : []],
	})
	expect(losing).toMatchObject({ positionId: '7', principalAttoRep: '520', pledgedAttoRep: '500', unclaimedFeesRawCollateral: '5', repairAuctionUnclaimedBids: '1' })
	expect(losing?.['repairAuctionPendingBidIds']).toBeUndefined()

	// An auction that installed no position awarded no lots, so only the unclaimed count is reported.
	calls.length = 0
	const noAuctionPosition = await sample({ ...auction, unclaimedAuctionPosition: [zeroAddress, 0n, 0n, 0n, 0n, 0n, 0n, 0n] })
	expect(noAuctionPosition).toMatchObject({ principalAttoRep: '520', repairAuctionUnclaimedBids: '2' })
	expect(calls.filter(call => call.startsWith('securityPoolRepairAuction.') || call.endsWith('.repairAuctionPositions'))).toEqual([])

	// Once every bid is claimed, the bidder's bids are not read.
	calls.length = 0
	const settled = await sample({ ...auction, unclaimedRepairAuctionBids: [0n] })
	expect(settled).toMatchObject({ positionId: '7', principalAttoRep: '520', pledgedAttoRep: '500', unclaimedFeesRawCollateral: '5' })
	expect(settled?.['repairAuctionUnclaimedBids']).toBeUndefined()
	expect(settled?.['repairAuctionPendingBidIds']).toBeUndefined()
	expect(calls.filter(call => call.startsWith('securityPoolRepairAuction.'))).toEqual([])
})

test('an owner without a position or a price has principal but no health factor', async () => {
	const calls: string[] = []
	const idle = reader({ ownerAccount: [{ freeAttoRep: 70n, feesRawCollateral: 0n, targetHealthFactorBps: 0n, positionId: 0n }], ownerCollateral: [70n, 0n, 70n] }, calls)
	const snapshot = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, idle)
	// A stored zero target is the ledger's default 100% target, not 0%.
	expect(snapshot.readResult).toMatchObject({ positionId: '0', principalAttoRep: '70', commitmentRawCollateral: '0', pledgedAttoRep: '0', targetHealthFactorBps: '10000' })
	expect(snapshot.readResult?.['healthFactorBps']).toBeUndefined()
	expect(snapshot.readResult?.['maxHealthyPrice']).toBeUndefined()
	// An idle owner needs no position lookup.
	expect(calls.filter(call => call.startsWith('securityPoolCommitmentIndex.'))).toEqual([])

	// An unpriced position has no health factor.
	const beforePrice = await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader({ liquidationPrice: [0n], isPriceValid: [false], liquidationStarted: [0] }))
	expect(beforePrice.readResult).toMatchObject({ commitmentRawCollateral: '10', belowLiquidationPrice: false, takeoverPreconditionsMet: false })
	expect(beforePrice.readResult?.['healthFactorBps']).toBeUndefined()
	expect(beforePrice.readResult?.['requiredAttoRep']).toBeUndefined()
})

test('a failed capital read is recorded as failed and an owner target requires its owner', async () => {
	const failing: StateRead = async () => {
		throw new Error('execution reverted')
	}
	expect(await sampleEntityStateWithRead({ entityType: 'underwriter-ledger', entityIdentity: ledger.toLowerCase(), address: ledger }, failing)).toMatchObject({ readStatus: 'failed', readFailureReason: 'execution reverted' })
	expect(await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger }, reader())).toMatchObject({ readStatus: 'failed', readFailureReason: 'Capital owner snapshot is missing its owner' })
})

test('capital snapshot targets carry the owner or the position id', () => {
	expect(normalizeSnapshotTarget({ entity_type: 'capital-owner', entity_identity: `${ledger}:${owner}`, address: ledger, owner_address: owner.toLowerCase() })).toEqual({ entityType: 'capital-owner', entityIdentity: `${ledger}:${owner}`, address: ledger, ownerAddress: owner })
	expect(normalizeSnapshotTarget({ entity_type: 'capital-position', entity_identity: `${ledger}:11`, address: ledger, position_id: '11' })).toEqual({ entityType: 'capital-position', entityIdentity: `${ledger}:11`, address: ledger, positionId: 11n })
	expect(() => normalizeSnapshotTarget({ entity_type: 'capital-position', entity_identity: ledger, address: ledger, position_id: 'x' })).toThrow('position id is invalid')
})

test('capital snapshots round each backing conversion up and the health ratio down', async () => {
	const sample = async (price: bigint) => (await sampleEntityStateWithRead({ entityType: 'capital-owner', entityIdentity: 'position', address: ledger, ownerAddress: owner }, reader({ liquidationPrice: [price] }))).readResult
	// Ten units at exactly one REP per unit need 15 at the fixture's 150% multiplier.
	expect(await sample(10n ** 18n)).toMatchObject({ requiredAttoRep: '15', healthFactorBps: '333333' })
	// A one-unit price increase rounds the base to 11, then the requirement to 17.
	expect(await sample(10n ** 18n + 1n)).toMatchObject({ requiredAttoRep: '17', healthFactorBps: '294117' })
})

test('capital risk follows the ledger facts and adds only the scanner warning band', () => {
	const base = { commitmentRawCollateral: '10', priceValid: true, frozen: false, importing: false, belowLiquidationPrice: false, takeoverPreconditionsMet: false, healthFactorBps: '15000' }
	expect(capitalPositionRisk(base)).toMatchObject({ protocolState: 'healthy', scannerSeverity: 'healthy' })
	expect(capitalPositionRisk({ ...base, healthFactorBps: '11999' })).toMatchObject({ protocolState: 'healthy', scannerSeverity: 'warning' })
	expect(capitalPositionRisk({ ...base, healthFactorBps: '12000' })).toMatchObject({ scannerSeverity: 'healthy' })
	expect(capitalPositionRisk({ ...base, healthFactorBps: '9000', belowLiquidationPrice: true })).toMatchObject({ protocolState: 'under-collateralized', scannerSeverity: 'critical' })
	expect(capitalPositionRisk({ ...base, healthFactorBps: '9000', belowLiquidationPrice: true, takeoverPreconditionsMet: true })).toMatchObject({ protocolState: 'takeover-preconditions-met', scannerSeverity: 'critical' })
	expect(capitalPositionRisk({ ...base, commitmentRawCollateral: '0', healthFactorBps: undefined })).toMatchObject({ protocolState: 'uncommitted', scannerSeverity: 'healthy' })
	expect(capitalPositionRisk({ ...base, frozen: true, belowLiquidationPrice: true })).toMatchObject({ protocolState: 'frozen', scannerSeverity: 'unavailable' })
	expect(capitalPositionRisk({ ...base, importing: true })).toMatchObject({ protocolState: 'frozen', scannerSeverity: 'unavailable' })
	expect(capitalPositionRisk({ ...base, universeForked: true, belowLiquidationPrice: true, takeoverPreconditionsMet: false })).toMatchObject({ protocolState: 'frozen', scannerSeverity: 'unavailable' })
	// An owner whose winning auction lots have not joined its account has no index position, so only its health factor shows it is under the requirement.
	expect(capitalPositionRisk({ commitmentRawCollateral: '10', priceValid: true, healthFactorBps: '9000' })).toMatchObject({ protocolState: 'under-collateralized', scannerSeverity: 'critical' })
	expect(capitalPositionRisk({ commitmentRawCollateral: '10', priceValid: true, healthFactorBps: '10000' })).toMatchObject({ protocolState: 'healthy', scannerSeverity: 'warning' })
	expect(capitalPositionRisk({ ...base, healthFactorBps: undefined })).toMatchObject({ protocolState: 'unavailable', scannerSeverity: 'unavailable' })
	expect(capitalPositionRisk({})).toMatchObject({ protocolState: 'unavailable', scannerSeverity: 'unavailable' })
	expect(capitalPositionRisk({ ...base, priceValid: false }).scannerReason).toContain('accepted price has expired')
	const active = capitalPositionRisk({ ...base, takeoverPreconditionsMet: true })
	expect(active.scannerReason).toContain('latest accepted conservative price')
	expect(active.scannerReason).toContain('A take-over requires a pool shortfall')
	expect(capitalPositionRisk({ ...base, repairAuctionPendingLiquidationStartedAt: '1700000000' }).scannerReason).toContain('latest accepted conservative price')
	expect(capitalPositionRisk({ ...base, repairAuctionPendingLiquidationStartedAt: '0' })).toMatchObject({ protocolState: 'healthy', scannerSeverity: 'healthy' })
	expect(capitalPositionRisk({ ...base, repairAuctionPendingLiquidationStartedAt: '1700000000' })).toMatchObject({ protocolState: 'under-collateralized', scannerSeverity: 'critical' })
	expect(capitalPositionRisk({ ...base, unclaimedAuctionPosition: true, liquidationStartedAt: '1700000000' })).toMatchObject({ protocolState: 'under-collateralized', scannerSeverity: 'critical' })
	const expired = capitalPositionRisk({ ...base, priceValid: false, belowLiquidationPrice: true, takeoverPreconditionsMet: true })
	expect(expired).toMatchObject({ protocolState: 'takeover-preconditions-met', scannerSeverity: 'critical' })
	expect(expired.scannerReason).toContain('last accepted price')
	expect(expired.scannerReason).not.toContain('wait for renewal')
})

test('a rejected pool snapshot RPC propagates without an unhandled rejection', async () => {
	const source = new URL('../../src/capital-snapshots.ts', import.meta.url).href
	const child = Bun.spawn(
		[
			process.execPath,
			'--eval',
			`
 const { capitalOwnerSnapshot } = await import(${JSON.stringify(source)})
 const address = '0x1111111111111111111111111111111111111111'
 process.on('unhandledRejection', () => console.log('unhandled'))
 process.on('rejectionHandled', () => {})
 const read = async (_target, _abi, functionName) => {
  if (functionName === 'poolState') throw new Error('RPC failed')
  if (functionName === 'lens') return new Promise(resolve => setTimeout(() => resolve(address), 30))
  throw new Error('Unexpected read ' + functionName)
 }
 try { await capitalOwnerSnapshot(address, address, read) }
 catch (error) { console.log(error.message) }
 `,
		],
		{ stdout: 'pipe', stderr: 'pipe' },
	)
	const [output, errors, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
	expect({ output: output.trim(), errors: errors.trim(), exitCode }).toEqual({ output: 'RPC failed', errors: '', exitCode: 0 })
})
