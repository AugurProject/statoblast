import { projectedIncomeDelaySeconds } from '#core/security-pool-strategy'
import { loadReportAccount, loadSponsoredOperationReport } from './security-pool-report.ts'
import { loadPendingSecurityPoolAuctionExposure } from './security-pool-pending-auction.ts'
import { loadSecurityPoolCheckpoint, projectHoldingFees, type SecurityPoolHoldingFees } from './security-pool-checkpoint.ts'
import { verifySecurityPoolCustody } from './security-pool-identity.ts'
import { authenticateSecurityPoolAuction, loadSecurityPoolAuctionPosition, securityPoolAuctionPage, type SecurityPoolAuctionTarget, type SecurityPoolTarget } from './security-pool-auction.ts'
import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolSelection } from '#config/security-pool-policy'
import { erc20Abi, securityPoolUnderwriterLedgerAbi } from '@zoltar/bot-shared/contracts/abi'
import { getAddress, parseAbiItem, zeroAddress, type Address } from '@zoltar/bot-shared/ethereum'
import { loadSecurityPoolCapitalSnapshot, type SecurityPoolCapitalSnapshot, type SecurityPoolReporterBudget } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from './read-client.ts'
import { record } from '@zoltar/bot-shared/infrastructure/json-validation'

function uint(value: unknown): bigint {
	if (typeof value !== 'bigint' || value < 0n || value >= 2n ** 256n) throw new Error('Invalid security pool unsigned integer response')
	return value
}
function address(value: unknown): Address {
	if (typeof value !== 'string') throw new Error('Invalid security pool address response')
	return getAddress(value)
}

const securityPoolMonitorAbi = [
	parseAbiItem('function collateralToken() view returns (address)'),
	parseAbiItem('function factory() view returns (address)'),
	parseAbiItem('function isSecurityPool(address pool) view returns (bool)'),
	parseAbiItem('function forkController() view returns (address)'),
	parseAbiItem('function choices(uint256 universeId,address owner) view returns (uint256 outcome,bool recorded)'),
	parseAbiItem('function getChildUniverseId(uint256 universeId,uint256 outcome) view returns (uint256)'),
	parseAbiItem('function originUniverseId() view returns (uint256)'),
	parseAbiItem('function zoltar() view returns (address)'),
	parseAbiItem('function securityPool() view returns (address)'),
	parseAbiItem('function underwriterLedger() view returns (address)'),
	parseAbiItem('function universeId() view returns (uint256)'),
	parseAbiItem('function acceptedPriceEpoch() view returns (uint256)'),
	parseAbiItem('function getRepToken(uint256 universeId) view returns (address)'),
	parseAbiItem('function lastPositionId() view returns (uint96)'),
	parseAbiItem('function accountOf(uint96 id) view returns ((address owner,bool queued,uint256 rep,uint256 commitment,uint256 maxHealthyPrice,uint256 feesRawCollateral,uint256 targetCommitment) account)'),
	parseAbiItem('function liquidationTerms(uint96 id) view returns (uint256,uint256,uint256,uint256,uint256,address,uint256,uint64,uint48)'),
	parseAbiItem('function liquidationStarted(uint96 id) view returns (uint48)'),
	parseAbiItem('function previewReduction(uint96 id,uint256 conservativePrice,uint256 demand) view returns ((uint8 status,uint256 healthyCommitment,uint256 spareCommitment,uint256 queuedAheadCommitment,uint256 commitmentReduction,uint256 releasedRep) preview)'),
] as const

export type SecurityPoolScope = SecurityPoolSelection & { nextPositionId: bigint; sweepEnd: bigint; auctionAfterBidId?: bigint; reductionObservations?: { id: bigint; commitment: bigint; since: bigint }[] }
export type SecurityPoolPosition = {
	id: bigint
	auctionTarget?: SecurityPoolAuctionTarget
	owner: Address
	queued: boolean
	rep: bigint
	commitment: bigint
	maxHealthyPrice: bigint
	targetCommitment: bigint
	liquidationTerms?: readonly [bigint, bigint, bigint]
	liquidationStarted: bigint
	takeoverRewardPaidAttoRep?: bigint
	liquidationElapsed?: bigint
	/** Fee still owed to the sponsor of the report that started this position's reward clock. */
	reporterBudget?: SecurityPoolReporterBudget
	/** The report that started the liquidation, which a takeover must name. Zero names the latest report. */
	liquidationEpoch: bigint
	reductionStatus: string
	stalledReduction: boolean
	/** Pool backing at the conservative price after the claim or leftover REP collection that a takeover of this position runs first. */
	poolHealthyRawCollateral?: bigint
	/** The part of `rep` that its owner's uncollected share of the branch's leftover REP adds. */
	uncollectedAttoRep?: bigint
	/** The commitment index still counts this position as liquidating, but its uncollected REP share restores its backing. */
	backedByUncollectedRep?: boolean
}
export type SecurityPoolObservation = {
	selection: SecurityPoolSelection
	pendingOperationReport?: Awaited<ReturnType<typeof loadSponsoredOperationReport>>
	/** Read once the signer has sponsored an operations report. */
	reportAccount?: Awaited<ReturnType<typeof loadReportAccount>>
	selected: boolean
	managedPrincipalAttoRep?: bigint
	pendingAuction?: { address: Address; principal: bigint } | undefined
	managedCommitmentRawCollateral?: bigint
	chosenChildUniverseId?: bigint
	approvedUniverse: boolean
	snapshot: SecurityPoolCapitalSnapshot
	/** Fees the next ledger call deducts from `snapshot.demandRawCollateral`, which stays the stored value. */
	holdingFees: SecurityPoolHoldingFees
	acceptedPriceEpoch: bigint
	knownPositionCount: bigint
	knownAuctionBidCount?: bigint
	positions: SecurityPoolPosition[]
	nextScope: SecurityPoolScope
	walletRep: bigint
	walletAttoEth: bigint
}

/** Retain every previously managed scope: deselection cannot hide deployed principal from total limits. */
export function managedSecurityPoolScopes(previous: readonly SecurityPoolScope[], selected: readonly SecurityPoolSelection[]): SecurityPoolScope[] {
	const scopes = new Map(previous.map(scope => [`${scope.address.toLowerCase()}:${scope.universeId}`, scope]))
	for (const selection of selected) {
		const key = `${selection.address.toLowerCase()}:${selection.universeId}`
		if (!scopes.has(key)) scopes.set(key, { ...selection, nextPositionId: 1n, sweepEnd: 0n })
	}
	if (scopes.size > 64) throw new Error('Managed security pool scope history exceeds 64; reconcile exposure before adding more security pools')
	return [...scopes.values()]
}

/** @internal Tests verify the fixed sweep end prevents new positions from indefinitely postponing older ones. */
export function securityPoolPositionPage(scope: SecurityPoolScope, lastPositionId: bigint, maximum: number) {
	const end = scope.sweepEnd === 0n || scope.sweepEnd > lastPositionId ? lastPositionId : scope.sweepEnd
	const start = scope.nextPositionId > end ? 1n : scope.nextPositionId
	const ids: bigint[] = []
	for (let id = start; id <= end && ids.length < maximum; id++) ids.push(id)
	const next = (ids.at(-1) ?? 0n) + 1n
	return { ids, nextScope: { ...scope, nextPositionId: next > end ? 1n : next, sweepEnd: next > end ? 0n : end } }
}

/**
 * A takeover first adds the owner's uncollected share of the branch's leftover REP to the pledge, which the commitment
 * index leaves out. Read such a position after a simulated collection at the pinned block.
 */
async function loadAfterCollection(client: ReadClient, multicallAddress: Address, snapshot: SecurityPoolCapitalSnapshot, id: bigint, indexed: { owner: Address; rep: bigint; started: bigint }) {
	const { blockNumber, commitmentIndex, underwriterLedger } = snapshot
	const share = await client.readContract({ address: underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'leftoverRepOf', args: [indexed.owner], blockNumber })
	if (share === 0n) return undefined
	const [, account, started, terms, totals] = await client.multicall({
		contracts: [
			{ address: underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'collectLeftoverRep', args: [indexed.owner] },
			{ address: commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'accountOf', args: [id] },
			{ address: underwriterLedger, abi: securityPoolMonitorAbi, functionName: 'liquidationStarted', args: [id] },
			{ address: commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'liquidationTerms', args: [id] },
			{ address: underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'totals' },
		] as const,
		allowFailure: false,
		blockNumber,
		multicallAddress,
	})
	return { account, started, terms, uncollectedAttoRep: uint(record(account, 'Security pool position')['rep']) - indexed.rep, poolHealthyRawCollateral: uint(totals[2]), backedByUncollectedRep: indexed.started !== 0n && uint(started) === 0n }
}

async function loadSecurityPoolPosition(client: ReadClient, multicallAddress: Address, snapshot: SecurityPoolCapitalSnapshot, id: bigint, hasLeftoverRep: boolean): Promise<SecurityPoolPosition> {
	const blockNumber = snapshot.blockNumber
	const [indexedAccount, indexedStarted, indexedTerms] = await Promise.all([
		client.readContract({ address: snapshot.commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'accountOf', args: [id], blockNumber }),
		client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolMonitorAbi, functionName: 'liquidationStarted', args: [id], blockNumber }),
		client.readContract({ address: snapshot.commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'liquidationTerms', args: [id], blockNumber }),
	])
	const indexed = record(indexedAccount, 'Security pool position')
	const owner = address(indexed['owner'])
	const collected = hasLeftoverRep ? await loadAfterCollection(client, multicallAddress, snapshot, id, { owner, rep: uint(indexed['rep']), started: uint(indexedStarted) }) : undefined
	const { account: rawAccount, started, terms, ...collection } = collected ?? { account: indexedAccount, started: indexedStarted, terms: indexedTerms }
	if (!Array.isArray(terms) || terms.length !== 9) throw new Error('Invalid liquidation terms')
	const account = record(rawAccount, 'Security pool position')
	const queued = account['queued']
	if (typeof queued !== 'boolean') throw new Error('Invalid position queue state')
	let reductionStatus = 'No pending reduction'
	if (queued && uint(account['commitment']) !== 0n) {
		const raw = await client.readContract({ address: snapshot.commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'previewReduction', args: [id, snapshot.conservativePrice, snapshot.demandRawCollateral], blockNumber })
		const preview = record(raw, 'Reduction preview')
		const status = preview['status']
		if (typeof status !== 'bigint' && typeof status !== 'number') throw new Error('Invalid reduction preview status')
		const label = ['No pending reduction', 'Child preparation in progress', 'Pool lacks its safety buffer', 'Capacity reserved for earlier requests', 'Waiting for enough spare capacity', 'Enough capacity at this snapshot'][Number(status)]
		if (label === undefined) throw new Error('Invalid reduction preview status')
		reductionStatus = label
	}
	return {
		...collection,
		reductionStatus,
		stalledReduction: false,
		id,
		owner,
		queued,
		rep: uint(account['rep']),
		commitment: uint(account['commitment']),
		maxHealthyPrice: uint(account['maxHealthyPrice']),
		targetCommitment: uint(account['targetCommitment']),
		liquidationTerms: [uint(terms[0]), uint(terms[1]), uint(terms[2])],
		liquidationStarted: uint(started),
		takeoverRewardPaidAttoRep: uint(terms[4]),
		liquidationElapsed: uint(terms[3]),
		reporterBudget: { reporter: address(terms[5]), attoRep: uint(terms[6]) },
		liquidationEpoch: uint(terms[7]),
	}
}

/** @internal Single-scope reader exposed for authenticated monitoring regression tests. */
export async function loadSecurityPoolObservation(client: ReadClient, settings: OperatorSettings, wallet: Address | undefined, scope: SecurityPoolScope, blockNumber: bigint, targets?: readonly SecurityPoolTarget[]): Promise<SecurityPoolObservation> {
	const [factory, protocol] = await Promise.all([client.readContract({ address: scope.address, abi: securityPoolMonitorAbi, functionName: 'factory', blockNumber }), client.readContract({ address: scope.address, abi: securityPoolMonitorAbi, functionName: 'zoltar', blockNumber })])
	if (address(factory) !== settings.deployment.securityPoolFactory || address(protocol) !== settings.deployment.zoltar) throw new Error('Selected security pool belongs to another factory or Zoltar')
	// The pool's own `factory()` is unauthenticated, and runtime identity masks immutables. Only a pool the approved
	// factory deployed is known to clone the factory-pinned module implementations that the custody check below assumes.
	if ((await client.readContract({ address: settings.deployment.securityPoolFactory, abi: securityPoolMonitorAbi, functionName: 'isSecurityPool', args: [scope.address], blockNumber })) !== true) throw new Error('Selected security pool was not deployed by the approved factory')
	const collateral = address(await client.readContract({ address: scope.address, abi: securityPoolMonitorAbi, functionName: 'collateralToken', blockNumber }))
	if (collateral !== settings.deployment.weth) throw new Error('Automatic gas-profit estimates require WETH collateral')
	// A fixed nonzero observer permits monitoring before a signer is configured; no action can use it.
	const owner = wallet ?? getAddress('0x0000000000000000000000000000000000000001')
	const snapshot = await loadSecurityPoolCapitalSnapshot({ client, securityPool: scope.address, universeId: scope.universeId, owner, blockNumber })
	await verifySecurityPoolCustody(client, snapshot, settings.deployment.zoltar)
	const { claimableFeesRawCollateral, holdingFees } = await loadSecurityPoolCheckpoint(client, snapshot, settings.deployment.multicall3)
	snapshot.accruedFeesRawCollateral = claimableFeesRawCollateral
	let chosenChildUniverseId: bigint | undefined
	if (snapshot.forkChoiceExported) {
		const controller = address(await client.readContract({ address: scope.address, abi: securityPoolMonitorAbi, functionName: 'forkController', blockNumber }))
		const choice = await client.readContract({ address: controller, abi: securityPoolMonitorAbi, functionName: 'choices', args: [scope.universeId, owner], blockNumber })
		if (!Array.isArray(choice) || choice[1] !== true) throw new Error('Exported managed capital has no authenticated fork choice')
		chosenChildUniverseId = uint(await client.readContract({ address: settings.deployment.zoltar, abi: securityPoolMonitorAbi, functionName: 'getChildUniverseId', args: [scope.universeId, uint(choice[0])], blockNumber }))
	}
	const [authority, indexAuthority, universeId, token, epoch, lastPositionId, walletRep, walletAttoEth] = await Promise.all([
		client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolMonitorAbi, functionName: 'securityPool', blockNumber }),
		client.readContract({ address: snapshot.commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'underwriterLedger', blockNumber }),
		client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolMonitorAbi, functionName: 'universeId', blockNumber }),
		client.readContract({ address: settings.deployment.zoltar, abi: securityPoolMonitorAbi, functionName: 'getRepToken', args: [scope.universeId], blockNumber }),
		client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolMonitorAbi, functionName: 'acceptedPriceEpoch', blockNumber }),
		client.readContract({ address: snapshot.commitmentIndex, abi: securityPoolMonitorAbi, functionName: 'lastPositionId', blockNumber }),
		wallet === undefined ? 0n : client.readContract({ address: snapshot.repToken, abi: erc20Abi, functionName: 'balanceOf', args: [wallet], blockNumber }),
		wallet === undefined ? 0n : client.getBalance({ address: wallet, blockNumber }),
	])
	if (address(authority) !== scope.address || address(indexAuthority) !== snapshot.underwriterLedger || universeId !== scope.universeId || address(token) !== snapshot.repToken || snapshot.chainId !== settings.network.chainId) throw new Error('Security pool capital identity does not match the approved universe')
	const page = securityPoolPositionPage(scope, uint(lastPositionId), settings.securityPoolPolicy.maximumPositionsPerScan)
	const auctionPosition = await client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'unclaimedAuctionPosition', blockNumber })
	const pending = await loadPendingSecurityPoolAuctionExposure(client, snapshot)
	const [, , uncollectedAttoRep] = await client.readContract({ address: snapshot.underwriterLedger, abi: securityPoolUnderwriterLedgerAbi, functionName: 'leftoverRep', blockNumber })
	const positions: SecurityPoolPosition[] = []
	for (const id of targets ?? page.ids) {
		if (typeof id !== 'bigint') continue
		if (id === 0n || id > uint(lastPositionId)) throw new Error('Security pool position is outside the authenticated registry')
		if (id === auctionPosition[1]) continue
		const position = await loadSecurityPoolPosition(client, settings.deployment.multicall3, snapshot, id, uncollectedAttoRep !== 0n)
		if (position.owner === zeroAddress) throw new Error('Security pool registry position has no owner')
		positions.push(position)
	}
	let knownAuctionBidCount = 0n
	if (auctionPosition[2] !== 0n) {
		const auction = await authenticateSecurityPoolAuction(client, snapshot, getAddress(auctionPosition[0]))
		knownAuctionBidCount = auction.bidCount
		const bids = targets === undefined ? await securityPoolAuctionPage(client, auction.address, blockNumber, scope.auctionAfterBidId ?? 0n, auction.bidCount, settings.securityPoolPolicy.maximumPositionsPerScan) : { ids: [], auctionAfterBidId: scope.auctionAfterBidId ?? 0n }
		page.nextScope.auctionAfterBidId = bids.auctionAfterBidId
		// Each winning bid is its own target: a takeover claims only that bid before acting on the bidder's position.
		for (const candidate of targets ?? bids.ids.map(bidId => ({ auction: auction.address, bidId }))) {
			if (typeof candidate === 'bigint') continue
			if (candidate.auction !== auction.address) throw new Error('Auction target controller changed')
			const position = await loadSecurityPoolAuctionPosition(client, settings.deployment.multicall3, snapshot, auction, candidate.bidId)
			if (position === undefined) continue
			if ('bidder' in candidate && candidate.bidder !== position.owner) throw new Error('Auction target bidder changed')
			positions.push(position)
		}
	}
	const reductionObservations = new Map((scope.reductionObservations ?? []).map(entry => [entry.id, entry]))
	for (const position of positions) {
		if (position.auctionTarget !== undefined) continue
		if (!position.queued || position.commitment === 0n) {
			reductionObservations.delete(position.id)
			continue
		}
		const previous = reductionObservations.get(position.id)
		const progress = previous?.commitment === position.commitment ? previous : { id: position.id, commitment: position.commitment, since: snapshot.timestamp }
		position.stalledReduction = snapshot.timestamp - progress.since >= BigInt(settings.securityPoolPolicy.stalledReductionSeconds)
		reductionObservations.delete(position.id)
		reductionObservations.set(position.id, progress)
	}
	page.nextScope.reductionObservations = [...reductionObservations.values()].slice(-256)
	const horizon = settings.securityPoolPolicy.takeoverIncomeHorizonSeconds
	if (horizon > 0 && snapshot.economics.annualFeeBps > 0n && snapshot.demandRawCollateral - holdingFees.accruedRawCollateral > snapshot.healthyCommitmentRawCollateral && positions.some(position => position.liquidationStarted > 0n)) {
		const projection = await projectHoldingFees(client, snapshot, settings.deployment.multicall3, horizon, projectedIncomeDelaySeconds)
		if (projection) holdingFees.projection = projection
	}
	const hasPriceFeed = snapshot.priceFeed !== zeroAddress
	const pendingOperationReport = hasPriceFeed ? await loadSponsoredOperationReport(client, snapshot) : undefined
	const reportAccount = hasPriceFeed ? await loadReportAccount(client, snapshot, settings.deployment.weth) : undefined
	if ((await client.getBlock({ blockNumber })).hash !== snapshot.blockHash) throw new Error('Security pool snapshot changed during discovery')
	return {
		...(chosenChildUniverseId === undefined ? {} : { chosenChildUniverseId }),
		pendingOperationReport,
		reportAccount,
		pendingAuction: pending.pendingAuction,
		managedPrincipalAttoRep: (pendingOperationReport?.reservedRep ?? 0n) + snapshot.ownerPrincipalAttoRep + pending.pendingPrincipal,
		managedCommitmentRawCollateral: snapshot.ownerCommitmentRawCollateral + pending.pendingCommitment,
		selection: { address: scope.address, universeId: scope.universeId },
		selected: settings.selectedSecurityPools.some(selection => selection.address === scope.address && selection.universeId === scope.universeId),
		approvedUniverse: settings.approvedUniverses.includes(scope.universeId),
		snapshot,
		holdingFees,
		acceptedPriceEpoch: uint(epoch),
		knownPositionCount: uint(lastPositionId),
		knownAuctionBidCount,
		positions,
		nextScope: page.nextScope,
		walletRep,
		walletAttoEth,
	}
}

/** @internal Fork exports cannot erase risk: the chosen child must remain within the explicitly managed scope set. */
export function requireCompleteSecurityPoolExposure(observations: readonly SecurityPoolObservation[]) {
	for (const observation of observations) {
		const universe = observation.chosenChildUniverseId
		if (universe !== undefined && !observations.some(child => child.selection.address === observation.selection.address && child.selection.universeId === universe))
			throw new Error(`Add chosen fork universe ${universe} for security pool ${observation.selection.address} to selectedSecurityPools before continuing; exported principal must remain in managed exposure`)
	}
}

/** Fork exports must keep every chosen child universe inside managed exposure before any exposure-based decision. */
export async function loadManagedSecurityPoolObservations(client: ReadClient, settings: OperatorSettings, wallet: Address | undefined, requests: readonly { scope: SecurityPoolScope; targets?: readonly SecurityPoolTarget[] | undefined }[], blockNumber: bigint) {
	const observations: SecurityPoolObservation[] = []
	for (const request of requests) observations.push(await loadSecurityPoolObservation(client, settings, wallet, request.scope, blockNumber, request.targets))
	requireCompleteSecurityPoolExposure(observations)
	return observations
}
