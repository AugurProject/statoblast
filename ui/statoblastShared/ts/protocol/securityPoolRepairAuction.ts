import { auctionErrors } from '../copy/protocolErrors.js'
import { collateralPresentation } from './collateral.js'
import { encodeAbiParameters, getAddress, parseAbi, parseAbiParameters, type Address } from '@zoltar/core-shared/evm/ethereum'
import { buildSecurityPoolAuctionClaimAllRequest, securityPoolAuctionClaimBatch, boundCloneRuntimeCode, loadSecurityPoolAuctionClaimableBidIds, loadSecurityPoolAuctionSnapshot, repairAuctionCloneBindings, verifyBoundCloneCode, type SecurityPoolAuctionBid } from '@zoltar/statoblast-shared/statoblast/securityPool'
import type { ReadClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { decodeStoredValue, isStoredRecord } from '@zoltar/ui-core-shared/lib/storedValueReader.js'
import type { NetworkProfile } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { statoblastDisplayCache } from './statoblastPageCache.js'
import { getInfraContractAddresses } from './deploymentHelpers.js'
import { requireCanonicalSecurityPool, securityPoolReadClient, verifyUnderwriterLedgerClone, verifyCapitalModuleClone, verifyFeeStreamsClone, verifySecurityPoolClone } from './securityPool.js'
import { requireAddressValue } from './decoders.js'

const custodyAbi = parseAbi([
	'function underwriterOperationsDelegate() view returns (address)',
	'function commitmentIndex() view returns (address)',
	'function feeStreams() view returns (address)',
	'function collateralCustody() view returns (address)',
	'function collateralToken() view returns (address)',
	'function repairAuctionImplementation() view returns (address)',
	'function originUniverseId() view returns (uint256)',
	'function minimumCommitmentRawCollateral() view returns (uint256)',
	'function statoblastSecurityMultiplierBps() view returns (uint256)',
])

/** Authenticate compiler runtime and canonical bindings before presenting any funding action. */
export async function loadSecurityPoolBranchAuction(client: ReadClient, securityPool: Address, bidder: Address, universeId: bigint, bidStart = 0n) {
	const reader = securityPoolReadClient(client)
	const anchor = await client.getBlock()
	if (anchor.number === undefined || anchor.hash === undefined) throw new Error(auctionErrors.auctionChanged)
	await requireCanonicalSecurityPool(client, securityPool, anchor.number)
	const auctionClient = {
		...reader,
		getBlock: async (parameters?: { blockNumber?: bigint }) => (parameters?.blockNumber === undefined ? anchor : await reader.getBlock(parameters)),
		getBalance: (parameters: { address: Address; blockNumber: bigint }) => client.getBalance(parameters),
	}
	const snapshot = await loadSecurityPoolAuctionSnapshot({ client: auctionClient, securityPool, bidder, universeId, bidStart })
	const infrastructure = getInfraContractAddresses()
	if (getAddress(snapshot.factory) !== getAddress(infrastructure.securityPoolFactory) || getAddress(snapshot.zoltar) !== getAddress(infrastructure.zoltar)) throw new Error(auctionErrors.auctionNotVerified)
	const blockNumber = snapshot.blockNumber
	await verifySecurityPoolClone(client, securityPool, blockNumber)
	const originUniverseId = await client.readContract({ abi: custodyAbi, address: securityPool, functionName: 'originUniverseId', blockNumber })
	const forkBindings = encodeAbiParameters(parseAbiParameters('address, address, uint256'), [securityPool, snapshot.zoltar, originUniverseId])
	verifyBoundCloneCode(await client.getCode({ address: snapshot.controller, blockNumber }), boundCloneRuntimeCode(infrastructure.securityPoolForkCoordinatorImplementation, forkBindings), 'fork contract')
	const auction = snapshot.auction
	if (auction !== undefined) {
		await verifyAuctionCapitalCustody(client, securityPool, snapshot.underwriterLedger, blockNumber)
		await verifyUnderwriterLedgerClone(client, securityPool, snapshot.underwriterLedger, universeId, snapshot.repToken, blockNumber)
		// The auction clone binds its fork coordinator, pool, branch, sale terms, underwriter ledger and the pool's lot economics to the shared implementation.
		const [minimumCommitmentRawCollateral, securityMultiplierBps] = await Promise.all([
			client.readContract({ abi: custodyAbi, address: securityPool, functionName: 'minimumCommitmentRawCollateral', blockNumber }),
			client.readContract({ abi: custodyAbi, address: securityPool, functionName: 'statoblastSecurityMultiplierBps', blockNumber }),
		])
		if (typeof minimumCommitmentRawCollateral !== 'bigint' || typeof securityMultiplierBps !== 'bigint') throw new Error(auctionErrors.auctionNotVerified)
		const auctionBindings = repairAuctionCloneBindings({
			forkAuthority: snapshot.controller,
			securityPool,
			universeId,
			closesAt: auction.closesAt,
			inventoryAttoRep: auction.inventoryAttoRep,
			shortfallRawCollateral: auction.shortfallRawCollateral,
			underwriterLedger: snapshot.underwriterLedger,
			collateralToken: snapshot.collateralToken,
			minimumCommitmentRawCollateral,
			securityMultiplierBps,
			minimumRepPerCollateral: auction.minimumRepPerCollateral,
		})
		verifyBoundCloneCode(await client.getCode({ address: auction.address, blockNumber }), boundCloneRuntimeCode(infrastructure.securityPoolRepairAuctionImplementation, auctionBindings), 'security pool auction')
	}
	// Every bid of this bidder that can be claimed now, on any page, for one claim-all transaction.
	const claimableBidIds = await loadSecurityPoolAuctionClaimableBidIds(auctionClient, snapshot)
	const [block, chainId] = await Promise.all([client.getBlock({ blockNumber }), client.getChainId()])
	if (block.hash !== snapshot.blockHash || chainId !== snapshot.chainId) throw new Error(auctionErrors.auctionChanged)
	return { ...snapshot, claimableBidIds, collateral: collateralPresentation(snapshot.collateralToken) }
}

// The wallet sends the reviewed IDs. A different valid batch cannot authorize them.
export function validateAuctionClaimBatch(latest: Awaited<ReturnType<typeof loadSecurityPoolBranchAuction>>, reviewed: readonly bigint[]) {
	buildSecurityPoolAuctionClaimAllRequest(latest, latest.claimableBidIds)
	const eligible = new Set(latest.claimableBidIds)
	if (securityPoolAuctionClaimBatch(reviewed).bidIds.some(id => !eligible.has(id))) throw new Error(latest.auction?.mergeReason ?? auctionErrors.auctionChanged)
}

function decodeAuctionBid(value: unknown): SecurityPoolAuctionBid | undefined {
	return decodeStoredValue(value, read => {
		const fill = read.optional('fill', read.record)
		const position = read.optional('position', read.record)
		return {
			id: read.bigint('id'),
			bidder: read.address('bidder'),
			lots: read.bigint('lots'),
			minimumAttoRepPerLot: read.bigint('minimumAttoRepPerLot'),
			refundSettled: read.boolean('refundSettled'),
			earlyRefundRawCollateral: read.bigint('earlyRefundRawCollateral'),
			claimable: read.boolean('claimable'),
			claimed: read.boolean('claimed'),
			fill: fill && { filledLots: fill.bigint('filledLots'), usedRawCollateral: fill.bigint('usedRawCollateral'), refundRawCollateral: fill.bigint('refundRawCollateral'), principalAttoRep: fill.bigint('principalAttoRep') },
			position: position && {
				principalAttoRep: position.bigint('principalAttoRep'),
				commitmentRawCollateral: position.bigint('commitmentRawCollateral'),
				liquidationStarted: position.bigint('liquidationStarted'),
				earnedRawCollateral: position.bigint('earnedRawCollateral'),
			},
		}
	})
}

export function securityPoolAuctionCache(profile: NetworkProfile, pool: Address, universeId: bigint, bidder: Address, start: bigint) {
	return statoblastDisplayCache(profile, { universeId, owner: bidder, page: `auction:${pool.toLowerCase()}:${start}` }, value => {
		if (!isStoredRecord(value) || !isStoredRecord(value['auction']) || !Array.isArray(value['auction']['bids']) || value['auction']['bids'].length > 16) return undefined
		const bids: SecurityPoolAuctionBid[] = []
		for (const raw of value['auction']['bids']) {
			const bid = decodeAuctionBid(raw)
			if (bid === undefined || bid.bidder.toLowerCase() !== bidder.toLowerCase()) return undefined
			bids.push(bid)
		}
		return decodeStoredValue(value, read => {
			const auction = read.record('auction')
			const clearing = auction.optional('clearing', auction.record)
			return {
				universeId,
				timestamp: read.bigint('timestamp'),
				collateral: collateralPresentation(read.address('collateralToken')),
				collateralAllowance: read.bigint('collateralAllowance'),
				auction: {
					address: auction.address('address'),
					finalized: auction.boolean('finalized'),
					closesAt: auction.bigint('closesAt'),
					inventoryAttoRep: auction.bigint('inventoryAttoRep'),
					shortfallRawCollateral: auction.bigint('shortfallRawCollateral'),
					lotRawCollateral: auction.bigint('lotRawCollateral'),
					targetLots: auction.bigint('targetLots'),
					minimumBidAttoRepPerLot: auction.bigint('minimumBidAttoRepPerLot'),
					maximumBidAttoRepPerLot: auction.bigint('maximumBidAttoRepPerLot'),
					maximumAdmissibleBidAttoRepPerLot: auction.bigint('maximumAdmissibleBidAttoRepPerLot'),
					repGrid: auction.bigint('repGrid'),
					clearing: clearing && { attoRepPerLot: clearing.bigint('attoRepPerLot'), filledLots: clearing.bigint('filledLots') },
					bidStart: auction.bigint('bidStart'),
					totalBidCount: auction.bigint('totalBidCount'),
					unclaimedBidCount: auction.bigint('unclaimedBidCount'),
					bids,
				},
			}
		})
	})
}

/** Delegate and accounting contracts can spend or mutate deposited capital. */
async function verifyAuctionCapitalCustody(client: ReadClient, securityPool: Address, underwriterLedger: Address, blockNumber: bigint) {
	const read = (address: Address, functionName: string) => client.readContract({ abi: custodyAbi, address, functionName, blockNumber })
	const [lifecycle, index, fees, capitalSettlement, poolSettlement, auctionImplementation] = await Promise.all([
		read(underwriterLedger, 'underwriterOperationsDelegate'),
		read(underwriterLedger, 'commitmentIndex'),
		read(underwriterLedger, 'feeStreams'),
		read(underwriterLedger, 'collateralCustody'),
		read(securityPool, 'collateralCustody'),
		read(securityPool, 'repairAuctionImplementation'),
	])
	if (
		getAddress(requireAddressValue(capitalSettlement, 'pool operations address')) !== getAddress(requireAddressValue(poolSettlement, 'pool operations contract')) ||
		getAddress(requireAddressValue(auctionImplementation, 'auction contract')) !== getAddress(getInfraContractAddresses().securityPoolRepairAuctionImplementation)
	)
		throw new Error(auctionErrors.collateralContractMismatch)
	const infrastructure = getInfraContractAddresses()
	// The underwriter ledger clone binds its lifecycle delegate, so they must be the shared infrastructure delegate.
	if (getAddress(requireAddressValue(lifecycle, 'pool setup contract')) !== getAddress(infrastructure.securityPoolUnderwriterOperationsDelegate)) throw new Error(auctionErrors.collateralContractMismatch)
	const collateralToken = requireAddressValue(await read(securityPool, 'collateralToken'), 'collateral token')
	await Promise.all([
		verifyCapitalModuleClone(client, requireAddressValue(index, 'pool capacity contract'), infrastructure.securityPoolCommitmentIndexImplementation, underwriterLedger, 'pool capacity contract', blockNumber),
		verifyFeeStreamsClone(client, securityPool, requireAddressValue(fees, 'pool fees contract'), underwriterLedger, blockNumber),
		client
			.getCode({ address: requireAddressValue(poolSettlement, 'pool operations contract'), blockNumber })
			.then(code => verifyBoundCloneCode(code, boundCloneRuntimeCode(infrastructure.securityPoolCollateralCustodyImplementation, encodeAbiParameters(parseAbiParameters('address, address'), [securityPool, collateralToken])), 'pool operations contract')),
	])
}
