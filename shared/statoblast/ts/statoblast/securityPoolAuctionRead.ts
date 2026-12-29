import { parseAbi, zeroAddress, type AbiValue, type Address } from '@zoltar/core-shared/evm/ethereum'
import { ceilDiv } from '@zoltar/core-shared/math/bigint'
import type { SecurityPoolReadClient } from './securityPoolRead.js'
import { decodeAddress, decodeBool, decodeFields, decodeUint } from './securityPoolDecoding.js'

const abi = parseAbi([
	'function ownerCollateral(address ledger,address holder) view returns (uint256 principal,uint256 commitment,uint256 withdrawable)',
	'function isPriceValid() view returns (bool)',
	'function isolatedBidPosition(uint256 bidId) view returns (uint96)',
	'function ownerAccount(address owner) view returns ((uint256 freeAttoRep,uint256 feesRawCollateral,uint256 targetHealthFactorBps,uint96 positionId) account)',
	'function liquidationStarted(uint96 id) view returns (uint48)',
	'function lens() view returns (address)',
	'function collateralToken() view returns (address)',
	'function minimumCommitmentRawCollateral() view returns (uint256)',
	'function branches(uint256 universeId) view returns (uint256 parent,uint256 outcome,uint256 chosenPledgedAttoRep,uint256 chosenCommitment,uint256 parentCash,bool prepared,bool started,address repairAuction,uint64 fixedRoot)',
	'function balanceOf(address owner) view returns (uint256)',
	'function allowance(address owner,address spender) view returns (uint256)',
	'function factory() view returns (address)',
	'function forkController() view returns (address)',
	'function securityPool() view returns (address)',
	'function zoltar() view returns (address)',
	'function repairAuctions(uint256 universeId) view returns (address)',
	'function underwriterLedger(uint256 universeId) view returns (address)',
	'function priceFeed(uint256 universeId) view returns (address)',
	'function oracleExposure(uint256 universeId) view returns (uint256)',
	'function getRepToken(uint256 universeId) view returns (address)',
	'function getForkTime(uint256 universeId) view returns (uint256)',
	'function forkAuthority() view returns (address)',
	'function capital() view returns (address)',
	'function repToken() view returns (address)',
	'function universeId() view returns (uint256)',
	'function closesAt() view returns (uint256)',
	'function inventoryAttoRep() view returns (uint256)',
	'function shortfallRawCollateral() view returns (uint256)',
	'function lotRawCollateral() view returns (uint256)',
	'function targetLots() view returns (uint256)',
	'function repGrid() view returns (uint256)',
	'function openingConservativePrice() view returns (uint256)',
	'function minimumCollateralAttoRepPerLot() view returns (uint256)',
	'function opened() view returns (bool)',
	'function finalized() view returns (bool)',
	'function minimumPaymentRawCollateralPerLot() view returns (uint256)',
	'function minimumAdmissiblePaymentRawCollateralPerLot() view returns (uint256)',
	'function depositedRawCollateral() view returns (uint256)',
	'function securityMultiplierBps() view returns (uint256)',
	'function conservativePrice() view returns (uint256)',
	'function priceValidUntil() view returns (uint256)',
	'function lastSettlementTimestamp() view returns (uint256)',
	'function acceptedExposureLimitRawCollateral() view returns (uint256)',
	'function acceptedRepExposureLimitAttoRep() view returns (uint256)',
	'function earlyRefundRawCollateral(uint256 bidId) view returns (uint256)',
	'function bidderBidCount(address bidder) view returns (uint256)',
	'function bidderBidId(address bidder,uint256 index) view returns (uint256)',
	'function bids(uint256 id) view returns (address bidder,bool settled,bool claimed,uint256 lots,uint256 paymentRawCollateralPerLot)',
	'function previewBid(uint256 id) view returns ((address bidder,uint256 filledLots,uint256 usedRawCollateral,uint256 principalAttoRep,uint256 refundRawCollateral) fill)',
	'function repairAuctionPositions(address ledger,uint256[] bidIds) view returns ((address bidder,uint256 principal,uint256 commitment,uint48 liquidationStarted,bool claimed,uint256 earnedRawCollateral)[] results)',
	'function unclaimedRepairAuctionBids(address owner) view returns (uint256)',
	'function importing() view returns (bool)',
	'function clearing() view returns (uint256 attoRepPerLot,uint256 filledLots,uint256 raisedRawCollateral,uint256 soldAttoRep,bool raiseLimitReached)',
])
type AuctionReadClient = SecurityPoolReadClient & { getBalance(parameters: { address: Address; blockNumber: bigint }): Promise<bigint> }
export type SecurityPoolAuctionBid = {
	id: bigint
	bidder: Address
	lots: bigint
	/** Collateral the bid pays for each winning lot. */
	paymentRawCollateralPerLot: bigint
	refundSettled: boolean
	earlyRefundRawCollateral: bigint
	/** Finalized or excluded and refunded, and able to settle or split. */
	claimable: boolean
	claimBlocked?: string | undefined
	/** Bidder-only adoption of a still-liquidating remainder requires individual review. */
	repeatClaim?: 'primary' | 'merge' | undefined
	/** Every bid must be claimed, winning or not, before its bidder can choose a branch in a later fork. A claimed bid's winning lots joined the bidder's own capital account, whose earnings then include theirs. */
	claimed: boolean
	/** A winning bid's lots; its liquidation clock and earnings are reported here only until the bid is claimed. */
	position: { principalAttoRep: bigint; commitmentRawCollateral: bigint; liquidationStarted: bigint; earnedRawCollateral: bigint } | undefined
	fill: { filledLots: bigint; usedRawCollateral: bigint; refundRawCollateral: bigint; principalAttoRep: bigint } | undefined
}

/** One confirmed block, one explicit bidder page. No historical log or bidder scan. */
export async function loadSecurityPoolAuctionSnapshot(parameters: { client: AuctionReadClient; securityPool: Address; bidder: Address; universeId: bigint; bidStart?: bigint; bidCount?: number }) {
	const { client } = parameters
	const securityPool = decodeAddress(parameters.securityPool, 'Security pool')
	const bidder = decodeAddress(parameters.bidder, 'Bidder')
	const universeId = decodeUint(parameters.universeId, 'Universe', 256)
	const bidStart = decodeUint(parameters.bidStart ?? 0n, 'Bid page start')
	const pageSize = parameters.bidCount ?? 16
	if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 64) throw new Error('Choose between 1 and 64 bids per page.')
	const [block, chainId] = await Promise.all([client.getBlock(), client.getChainId()])
	if (block.number === undefined || block.hash === undefined || !Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('Auction snapshot requires a confirmed block and chain.')
	const blockNumber = block.number
	const read = (target: Address, functionName: string, args: readonly AbiValue[] = []) => client.readContract({ address: target, abi, functionName, args, blockNumber })
	const [controllerValue, protocolValue, factoryValue, capitalValue, feedValue, collateralValue] = await Promise.all([
		read(securityPool, 'forkController'),
		read(securityPool, 'zoltar'),
		read(securityPool, 'factory'),
		read(securityPool, 'underwriterLedger', [universeId]),
		read(securityPool, 'priceFeed', [universeId]),
		read(securityPool, 'collateralToken'),
	])
	const controller = decodeAddress(controllerValue, 'Fork contract')
	const zoltar = decodeAddress(protocolValue, 'universe contract for the security pool')
	const factory = decodeAddress(factoryValue, 'Security pool deployment contract')
	const underwriterLedger = decodeAddress(capitalValue, 'Capital contract', true)
	const priceFeed = decodeAddress(feedValue, 'Price feed', true)
	const [authorityValue, controllerProtocol, auctionValue, tokenValue, forkTimeValue] = await Promise.all([read(controller, 'securityPool'), read(controller, 'zoltar'), read(controller, 'repairAuctions', [universeId]), read(zoltar, 'getRepToken', [universeId]), read(zoltar, 'getForkTime', [universeId])])
	if (decodeAddress(authorityValue, 'Security pool linked to the fork') !== securityPool || decodeAddress(controllerProtocol, 'universe contract for the fork') !== zoltar) throw new Error('The fork contract for this auction belongs to another security pool.')
	const auctionAddress = decodeAddress(auctionValue, 'Auction', true)
	const repToken = decodeAddress(tokenValue, 'Branch REP', true)
	const collateralToken = decodeAddress(collateralValue, 'Collateral token')
	const [balanceValue, allowanceValue] = await Promise.all([read(collateralToken, 'balanceOf', [bidder]), auctionAddress === zeroAddress ? 0n : read(collateralToken, 'allowance', [bidder, auctionAddress])])
	const base = {
		collateralToken,
		walletCollateral: decodeUint(balanceValue, 'Wallet collateral'),
		collateralAllowance: decodeUint(allowanceValue, 'Collateral allowance'),
		chainId,
		blockNumber,
		blockHash: block.hash,
		timestamp: block.timestamp,
		securityPool,
		bidder,
		universeId,
		controller,
		zoltar,
		factory,
		underwriterLedger,
		priceFeed,
		repToken,
		forkTime: decodeUint(forkTimeValue, 'Fork time'),
	}
	let auction: Awaited<ReturnType<typeof readAuction>> | undefined
	if (auctionAddress !== zeroAddress) {
		if (underwriterLedger === zeroAddress || repToken === zeroAddress) throw new Error('Auction capital or REP is unavailable.')
		auction = await readAuction(auctionAddress)
	}
	const [finalBlock, finalChain] = await Promise.all([client.getBlock({ blockNumber }), client.getChainId()])
	if (finalBlock.hash !== block.hash || finalChain !== chainId) throw new Error('Auction state changed. Refresh and retry.')
	return { ...base, auction }

	async function winningClaimState() {
		const account = decodeFields(await read(underwriterLedger, 'ownerAccount', [bidder]), ['freeAttoRep', 'feesRawCollateral', 'targetHealthFactorBps', 'positionId'], 'Invalid bidder position data.')
		const id = decodeUint(account[3], 'Bidder position', 96)
		const liquidating = id !== 0n && decodeUint(await read(underwriterLedger, 'liquidationStarted', [id]), 'Liquidation start', 48) !== 0n
		return { id, free: decodeUint(account[0], 'Free REP'), target: decodeUint(account[2], 'Health target'), mergeReason: liquidating ? 'Winning lots cannot merge until your liquidation ends.' : undefined }
	}

	async function readPrimary(lens: Address) {
		const [collateral, valid, price] = await Promise.all([read(lens, 'ownerCollateral', [underwriterLedger, bidder]), read(underwriterLedger, 'isPriceValid'), read(underwriterLedger, 'conservativePrice')])
		const values = decodeFields(collateral, ['principal', 'commitment', 'withdrawable'], 'Invalid bidder collateral.')
		return { commitment: decodeUint(values[1], 'Bidder commitment'), principal: decodeUint(values[0], 'Bidder REP'), valid: decodeBool(valid, 'Invalid price status.'), price: decodeUint(price, 'Health price') }
	}

	async function readAuction(auctionAddress: Address) {
		const [fork, root, capital, child, closes, inventory, shortfall, lot, target, grid, openingPrice, minimumCollateral, openedValue, finalizedValue, multiplier, capitalRoot, capitalProtocol, capitalChild, capitalToken, capitalFork, minimumLot, branchValue] = await Promise.all([
			read(auctionAddress, 'forkAuthority'),
			read(auctionAddress, 'securityPool'),
			read(auctionAddress, 'capital'),
			read(auctionAddress, 'universeId'),
			read(auctionAddress, 'closesAt'),
			read(auctionAddress, 'inventoryAttoRep'),
			read(auctionAddress, 'shortfallRawCollateral'),
			read(auctionAddress, 'lotRawCollateral'),
			read(auctionAddress, 'targetLots'),
			read(auctionAddress, 'repGrid'),
			read(auctionAddress, 'openingConservativePrice'),
			read(auctionAddress, 'minimumCollateralAttoRepPerLot'),
			read(auctionAddress, 'opened'),
			read(auctionAddress, 'finalized'),
			read(underwriterLedger, 'securityMultiplierBps'),
			read(underwriterLedger, 'securityPool'),
			read(underwriterLedger, 'zoltar'),
			read(underwriterLedger, 'universeId'),
			read(underwriterLedger, 'repToken'),
			read(underwriterLedger, 'forkAuthority'),
			read(securityPool, 'minimumCommitmentRawCollateral'),
			read(controller, 'branches', [universeId]),
		])
		if (
			decodeAddress(fork, 'Auction fork contract') !== controller ||
			decodeAddress(root, 'Auction security pool') !== securityPool ||
			decodeAddress(capital, 'Auction capital') !== underwriterLedger ||
			decodeUint(child, 'Auction universe', 256) !== universeId ||
			decodeAddress(capitalRoot, 'Capital security pool') !== securityPool ||
			decodeAddress(capitalProtocol, 'universe contract for pool capital') !== zoltar ||
			decodeUint(capitalChild, 'Capital universe', 256) !== universeId ||
			decodeAddress(capitalToken, 'Capital REP') !== repToken ||
			decodeAddress(capitalFork, 'Fork contract for pool capital') !== controller
		)
			throw new Error('Auction identities do not match the selected branch.')
		const opened = decodeBool(openedValue, 'Invalid auction state.')
		const finalized = decodeBool(finalizedValue, 'Invalid auction state.')
		const [minimumPayment, admissible, deposited, count, unclaimed, capitalImporting] = await Promise.all([
			read(auctionAddress, 'minimumPaymentRawCollateralPerLot'),
			read(auctionAddress, 'minimumAdmissiblePaymentRawCollateralPerLot'),
			read(auctionAddress, 'depositedRawCollateral'),
			read(auctionAddress, 'bidderBidCount', [bidder]),
			read(underwriterLedger, 'unclaimedRepairAuctionBids', [bidder]),
			read(underwriterLedger, 'importing'),
		])
		const [, , , chosenCommitment] = decodeFields(branchValue, ['parent', 'outcome', 'chosenPledgedAttoRep', 'chosenCommitment', 'parentCash', 'prepared', 'started', 'repairAuction', 'fixedRoot'], 'Invalid auction branch state.')
		const terms = {
			address: auctionAddress,
			opened,
			finalized,
			closesAt: decodeUint(closes, 'Auction close'),
			inventoryAttoRep: decodeUint(inventory, 'REP inventory'),
			shortfallRawCollateral: decodeUint(shortfall, 'Collateral shortfall'),
			lotRawCollateral: decodeUint(lot, 'Collateral lot'),
			minimumCommitmentRawCollateral: decodeUint(minimumLot, 'Minimum commitment'),
			chosenCommitmentRawCollateral: decodeUint(chosenCommitment, 'Chosen branch commitment'),
			targetLots: decodeUint(target, 'Target lots'),
			repGrid: decodeUint(grid, 'REP grid'),
			openingConservativePrice: decodeUint(openingPrice, 'Opening price'),
			minimumCollateralAttoRepPerLot: decodeUint(minimumCollateral, 'Minimum collateral per lot'),
			securityMultiplierBps: decodeUint(multiplier, 'Security multiplier'),
			minimumPaymentRawCollateralPerLot: decodeUint(minimumPayment, 'Minimum payment per lot'),
			/** Lowest payment a new bid can enter with now, or zero while no bid can enter. */
			minimumAdmissiblePaymentRawCollateralPerLot: decodeUint(admissible, 'Lowest admissible payment per lot'),
			depositedRawCollateral: decodeUint(deposited, 'Bid collateral'),
			/** All of the bidder's bids in this universe still to be claimed, on any page. */
			unclaimedBidCount: decodeUint(unclaimed, 'Unclaimed bids'),
			capitalImporting: decodeBool(capitalImporting, 'Invalid capital state.'),
		}
		if (terms.minimumCommitmentRawCollateral === 0n || terms.lotRawCollateral === 0n || terms.repGrid === 0n || terms.targetLots !== (terms.shortfallRawCollateral + terms.lotRawCollateral - 1n) / terms.lotRawCollateral) throw new Error('Invalid auction lot configuration.')
		let price: { conservativePrice: bigint; validUntil: bigint; lastSettlementTimestamp: bigint; exposureLimitRawCollateral: bigint; exposureLimitAttoRep: bigint; requiredExposureRawCollateral: bigint } | undefined
		if (priceFeed !== zeroAddress) {
			const [values, exposureValue] = await Promise.all([Promise.all(['conservativePrice', 'priceValidUntil', 'lastSettlementTimestamp', 'acceptedExposureLimitRawCollateral', 'acceptedRepExposureLimitAttoRep'].map(name => read(priceFeed, name))), read(securityPool, 'oracleExposure', [universeId])])
			price = {
				conservativePrice: decodeUint(values[0], 'Health price'),
				validUntil: decodeUint(values[1], 'Price validity'),
				lastSettlementTimestamp: decodeUint(values[2], 'Price settlement'),
				exposureLimitRawCollateral: decodeUint(values[3], 'Funded collateral exposure'),
				exposureLimitAttoRep: decodeUint(values[4], 'Funded REP exposure'),
				requiredExposureRawCollateral: decodeUint(exposureValue, 'Required report exposure'),
			}
		}
		const totalBidCount = decodeUint(count, 'Bid count')
		const owner = finalized && !terms.capitalImporting && terms.unclaimedBidCount > 0n && base.forkTime === 0n ? await winningClaimState() : undefined
		const mergeReason = owner?.mergeReason
		const start = bidStart > totalBidCount ? totalBidCount : bidStart
		const remaining = totalBidCount - start
		const size = Number(remaining < BigInt(pageSize) ? remaining : BigInt(pageSize))
		const pageBids = await Promise.all(Array.from({ length: size }, (_, offset) => readBid(decodeUint(start + BigInt(offset), 'Bid ID'))))
		const claimableIds = pageBids.filter(bid => bid.claimable).map(bid => bid.id)
		const lens = claimableIds.length === 0 ? undefined : decodeAddress(await read(underwriterLedger, 'lens'), 'Capital lens')
		let primary: ReturnType<typeof readPrimary> | undefined
		const ledgerPositions = lens === undefined ? [] : decodeRepairAuctionPositions(await read(lens, 'repairAuctionPositions', [underwriterLedger, claimableIds]), claimableIds.length)
		const bids = await Promise.all(
			pageBids.map(async (bid): Promise<SecurityPoolAuctionBid> => {
				const index = claimableIds.indexOf(bid.id)
				const current = index === -1 ? undefined : ledgerPositions[index]
				if (current === undefined) return { ...bid, position: undefined }
				// The adapter retires isolated wins while the ledger still needs a final claim.
				const isolated = bid.claimed && !current.claimed && decodeUint(await read(underwriterLedger, 'isolatedBidPosition', [bid.id]), 'Isolated bid position', 96) !== 0n
				if (current.bidder !== bidder || (!isolated && bid.claimed !== current.claimed)) throw new Error('Auction capital position identity mismatch.')
				if ((bid.fill?.filledLots ?? 0n) === 0n) return { ...bid, position: undefined }
				const { principalAttoRep, commitmentRawCollateral, liquidationStarted, earnedRawCollateral } = current
				const position = { principalAttoRep, commitmentRawCollateral, liquidationStarted, earnedRawCollateral }
				const claim =
					isolated && liquidationStarted !== 0n && commitmentRawCollateral !== 0n && owner !== undefined && lens !== undefined
						? await repeatClaimState(owner, lens, principalAttoRep, commitmentRawCollateral)
						: { claimBlocked: bidClaimBlock(base.forkTime, mergeReason, commitmentRawCollateral, liquidationStarted, isolated) }
				return { ...bid, claimed: current.claimed, ...claim, claimable: claim.claimBlocked === undefined, position }
			}),
		)
		let clearing: { attoRepPerLot: bigint; filledLots: bigint; raisedRawCollateral: bigint; soldAttoRep: bigint; raiseLimitReached: boolean } | undefined
		if (opened && finalized) {
			const result = decodeFields(await read(auctionAddress, 'clearing'), ['attoRepPerLot', 'filledLots', 'raisedRawCollateral', 'soldAttoRep', 'raiseLimitReached'], 'Invalid auction response.')
			clearing = {
				attoRepPerLot: decodeUint(result[0], 'Clearing REP per lot'),
				filledLots: decodeUint(result[1], 'Filled lots'),
				raisedRawCollateral: decodeUint(result[2], 'Raised collateral'),
				soldAttoRep: decodeUint(result[3], 'Sold REP'),
				raiseLimitReached: decodeBool(result[4], 'Invalid auction state.'),
			}
		}
		return { ...terms, mergeReason, price, clearing, totalBidCount, bidStart: start, bids }

		async function repeatClaimState(account: Awaited<ReturnType<typeof winningClaimState>>, lensAddress: Address, rep: bigint, commitment: bigint): Promise<Pick<SecurityPoolAuctionBid, 'claimBlocked' | 'repeatClaim'>> {
			if (account.mergeReason !== undefined) return { claimBlocked: account.mergeReason }
			if (account.id === 0n) return { repeatClaim: 'primary' }
			const existing = await (primary ??= readPrimary(lensAddress))
			// The ledger first clears an empty primary, even when its old id is still set.
			if (existing.commitment === 0n) return { repeatClaim: 'primary' }
			if (!existing.valid) return { claimBlocked: 'A fresh price is needed to merge this bid.' }
			// Only pledged REP counts. Round each step up as in requiredRepOf.
			const value = ceilDiv((existing.commitment + commitment) * existing.price, 10n ** 18n)
			const required = ceilDiv(ceilDiv(value * terms.securityMultiplierBps, 10_000n) * (account.target || 10_000n), 10_000n)
			if (existing.principal - account.free + rep < required) return { claimBlocked: 'The combined position needs more pledged REP to meet your health target.' }
			return { repeatClaim: 'merge' }
		}

		async function readBid(index: bigint): Promise<Omit<SecurityPoolAuctionBid, 'position'>> {
			const id = decodeUint(await read(auctionAddress, 'bidderBidId', [bidder, index]), 'Bid ID')
			if (id === 0n) throw new Error('Auction bid ID is missing.')
			const values = decodeFields(await read(auctionAddress, 'bids', [id]), ['bidder', 'settled', 'claimed', 'lots', 'paymentRawCollateralPerLot'], 'Invalid auction response.')
			if (decodeAddress(values[0], 'Bid owner') !== bidder) throw new Error('Auction bid belongs to another wallet.')
			const bid = {
				id,
				bidder,
				lots: decodeUint(values[3], 'Bid lots'),
				paymentRawCollateralPerLot: decodeUint(values[4], 'Bid payment per lot'),
				refundSettled: decodeBool(values[1], 'Invalid auction state.'),
				claimed: decodeBool(values[2], 'Invalid auction state.'),
			}
			let fill: SecurityPoolAuctionBid['fill']
			if (finalized) {
				const result = decodeFields(await read(auctionAddress, 'previewBid', [id]), ['bidder', 'filledLots', 'usedRawCollateral', 'principalAttoRep', 'refundRawCollateral'], 'Invalid auction response.')
				if (decodeAddress(result[0], 'Fill bidder') !== bidder) throw new Error('Auction fill identity mismatch.')
				const filledLots = decodeUint(result[1], 'Filled bid lots')
				fill = { filledLots, usedRawCollateral: decodeUint(result[2], 'Used collateral'), refundRawCollateral: decodeUint(result[4], 'Unused bid collateral'), principalAttoRep: decodeUint(result[3], 'Purchased collateral REP') }
				if (filledLots > bid.lots || fill.usedRawCollateral !== filledLots * bid.paymentRawCollateralPerLot || fill.refundRawCollateral !== (bid.lots - filledLots) * bid.paymentRawCollateralPerLot) throw new Error('Invalid auction fill accounting.')
			}
			const earlyRefundRawCollateral = !finalized && !bid.refundSettled ? decodeUint(await read(auctionAddress, 'earlyRefundRawCollateral', [id]), 'Early collateral refund') : 0n
			if (earlyRefundRawCollateral !== 0n && earlyRefundRawCollateral !== bid.lots * bid.paymentRawCollateralPerLot) throw new Error('Invalid early auction refund accounting.')
			return { ...bid, claimable: finalized || bid.refundSettled, earlyRefundRawCollateral, fill }
		}
	}
}
export type SecurityPoolAuctionSnapshot = Awaited<ReturnType<typeof loadSecurityPoolAuctionSnapshot>>

function decodeRepairAuctionPositions(value: unknown, length: number) {
	if (!Array.isArray(value) || value.length !== length) throw new Error('Invalid auction response.')
	return value.map(item => {
		const current = decodeFields(item, ['bidder', 'principal', 'commitment', 'liquidationStarted', 'claimed', 'earnedRawCollateral'], 'Invalid auction response.')
		return {
			bidder: decodeAddress(current[0], 'Capital auction bidder'),
			principalAttoRep: decodeUint(current[1], 'Current pledged REP'),
			commitmentRawCollateral: decodeUint(current[2], 'Current collateral commitment'),
			liquidationStarted: decodeUint(current[3], 'Liquidation start', 48),
			claimed: decodeBool(current[4], 'Invalid auction state.'),
			earnedRawCollateral: decodeUint(current[5], 'Earned collateral'),
		}
	})
}

function bidClaimBlock(forkTime: bigint, mergeReason: string | undefined, commitment: bigint, started: bigint, isolated: boolean) {
	// An emptied isolated win still waits to collect fees. A losing bid can always settle.
	if (forkTime !== 0n || (commitment === 0n && !isolated)) return undefined
	if (started === 0n) return mergeReason
	if (isolated) return 'Review this bid separately with Claim bid.'
	return undefined
}

/** Settle healthy lots first so a newly split distressed win cannot block their merge. */
export async function loadSecurityPoolAuctionClaimableBidIds(client: AuctionReadClient, snapshot: SecurityPoolAuctionSnapshot) {
	const auction = snapshot.auction
	if (auction === undefined || auction.unclaimedBidCount === 0n) return []
	const unclaimed: bigint[] = []
	const distressed: bigint[] = []
	function include(id: bigint, started: bigint) {
		if (started !== 0n) distressed.push(id)
		else unclaimed.push(id)
	}
	if (auction.bidStart === 0n && BigInt(auction.bids.length) === auction.totalBidCount) {
		for (const bid of auction.bids) if (bid.claimable && !bid.claimed && bid.repeatClaim === undefined) include(bid.id, bid.position?.liquidationStarted ?? 0n)
		return [...unclaimed, ...distressed]
	}
	const { blockNumber } = snapshot
	const read = (target: Address, functionName: string, args: readonly AbiValue[] = []) => client.readContract({ address: target, abi, functionName, args, blockNumber })
	// Bounded concurrency: a bidder may hold any number of bids.
	const ids: bigint[] = []
	for (let start = 0n; start < auction.totalBidCount; start += 64n) {
		const size = Number(auction.totalBidCount - start < 64n ? auction.totalBidCount - start : 64n)
		ids.push(...(await Promise.all(Array.from({ length: size }, async (_, offset) => decodeUint(await read(auction.address, 'bidderBidId', [snapshot.bidder, start + BigInt(offset)]), 'Bid ID')))))
	}
	const claimable: bigint[] = []
	if (auction.finalized) claimable.push(...ids)
	else
		for (let start = 0; start < ids.length; start += 64)
			claimable.push(...(await Promise.all(ids.slice(start, start + 64).map(async id => (decodeBool(decodeFields(await read(auction.address, 'bids', [id]), ['bidder', 'settled', 'claimed', 'lots', 'paymentRawCollateralPerLot'], 'Invalid auction response.')[1], 'Invalid auction state.') ? [id] : [])))).flat())
	if (claimable.length === 0) return []
	const lens = decodeAddress(await read(snapshot.underwriterLedger, 'lens'), 'Capital lens')
	for (let start = 0; start < claimable.length; start += 64) {
		const chunk = claimable.slice(start, start + 64)
		const positions = decodeRepairAuctionPositions(await read(lens, 'repairAuctionPositions', [snapshot.underwriterLedger, chunk]), chunk.length)
		const eligible = await Promise.all(
			positions.map(async (position, index) => {
				const id = chunk[index]
				if (id === undefined || position.bidder !== snapshot.bidder) throw new Error('Auction capital position identity mismatch.')
				if (position.claimed) return undefined
				const checkIsolation = position.liquidationStarted !== 0n || (position.commitmentRawCollateral === 0n && auction.mergeReason !== undefined)
				const isolated = checkIsolation && decodeUint(await read(snapshot.underwriterLedger, 'isolatedBidPosition', [id]), 'Isolated bid position', 96) !== 0n
				if (bidClaimBlock(snapshot.forkTime, auction.mergeReason, position.commitmentRawCollateral, position.liquidationStarted, isolated)) return undefined
				return { id, started: position.liquidationStarted }
			}),
		)
		for (const bid of eligible) if (bid !== undefined) include(bid.id, bid.started)
	}
	return [...unclaimed, ...distressed]
}
