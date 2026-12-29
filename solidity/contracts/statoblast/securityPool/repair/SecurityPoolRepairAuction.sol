// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SharedPoolPriceFeed } from '../../oracle/SharedPoolPriceFeed.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { RepairAuctionBindings } from '../../libraries/bindings/RepairAuctionBindings.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { Collateral } from '../../../Collateral.sol';
import { Constants } from '../../../Constants.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SecurityPoolUnderwriterLedger } from '../capital/SecurityPoolUnderwriterLedger.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Fixed-deadline collateral auction for newly forfeited REP backing.
/// Every winning lot carries the same commitment and exactly the REP that backs it at the closing price. Bids compete on
/// the collateral they pay per lot: higher payments win first, equal payments in submission order, and each winner pays
/// its own bid. Payments above the sold commitments first cover the part of the shortfall that the inventory cannot
/// back, and the rest is burned. The coordinator holds REP, sends sold inventory to child capital, and burns
/// unsold/grid residue. Chosen backing is excluded; missing demand or quotes leave claims in runoff.
/// @dev The coordinator clones and initializes the auction atomically with the bindings below. The bid AVL tree
/// freezes at closing and tracks claimed winning lots; bidding, clearing and claiming follow logarithmic paths.
contract SecurityPoolRepairAuction is ISecurityPoolRepairAuctionCapital {
	/// @dev The bidder's own address receives any winning lots in the capital
	/// ledger; the flags share the bidder's slot. `settled` records the refund,
	/// `claimed` the underwriter ledger's claim of the bid.
	struct Bid {
		address bidder;
		bool settled;
		bool claimed;
		uint256 lots;
		uint256 paymentRawCollateralPerLot;
	}

	struct Clearing {
		uint256 attoRepPerLot;
		uint256 filledLots;
		uint256 raisedRawCollateral;
		uint256 soldAttoRep;
		bool raiseLimitReached;
	}

	/// @dev Gross clearing is the bid book result. Net collateral is the amount the child receives.
	struct Settlement {
		bool quoteEligible;
		uint256 conservativePrice;
		uint256 floorAttoRepPerLot;
		Clearing gross;
		uint256 burnedAttoRep;
		uint256 netRawCollateral;
		uint256 surplusRawCollateral;
		uint256 remainingShortfallRawCollateral;
	}

	struct Fill {
		address bidder;
		uint256 filledLots;
		uint256 usedRawCollateral;
		uint256 principalAttoRep;
		uint256 refundRawCollateral;
	}

	struct Node {
		uint96 left;
		uint96 right;
		uint8 height;
		uint128 subtreeLots;
		uint128 claimedWinningLots;
		uint128 subtreePaymentRawCollateral;
	}

	/// @notice Largest gain a winner may have at the last accepted price, as a share of its lot's commitment.
	/// @dev It bounds what a bidder without competitors, such as an owner buying back REP it forfeited by choosing
	/// another branch, can take. A lot never costs less than its commitment.
	uint256 public constant MAXIMUM_DISCOUNT_BPS = 5_000;

	bool private constant REQUIRE_FRESH_QUOTE = true;
	bool private constant ALLOW_EXPIRED_QUOTE = false;

	bool public opened;
	bool public finalized;
	bool private entered;
	bool private closingQuoteEligible;
	uint256 public lotRawCollateral;
	uint256 public targetLots;
	uint256 public openingConservativePrice;
	uint256 public minimumCollateralAttoRepPerLot;
	/// @notice Least collateral a bid may pay per lot, fixed at opening.
	uint256 public minimumPaymentRawCollateralPerLot;
	uint256 public depositedRawCollateral;
	uint256 public bidCount;
	Clearing public clearing;
	mapping(uint256 => Bid) public bids;
	mapping(address => uint256[]) private bidderIds;
	mapping(uint256 => Node) private nodes;
	uint96 private root;
	uint256 private closingConservativePrice;

	event RepairAuctionOpened(uint256 closesAt, uint256 lotRawCollateral, uint256 targetLots, uint256 inventoryAttoRep, uint256 conservativePrice, uint256 minimumCollateralAttoRepPerLot, uint256 minimumPaymentRawCollateralPerLot);
	event BidSubmitted(uint256 indexed bidId, address indexed bidder, uint256 lots, uint256 paymentRawCollateralPerLot);
	event RepairAuctionFinalized(uint256 attoRepPerLot, uint256 filledLots, uint256 raisedRawCollateral, uint256 soldAttoRep);
	event BidSettled(uint256 indexed bidId, address indexed bidder, uint256 filledLots, uint256 refundRawCollateral);
	event BidClaimed(uint256 indexed bidId, address indexed bidder, uint256 filledLots);
	event RefundWithdrawn(address indexed bidder, address indexed recipient, uint256 amountRawCollateral);

	function forkAuthority() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.FORK_AUTHORITY, RepairAuctionBindings.WORDS);
	}
	function securityPool() public view returns (ISecurityPool) {
		return ISecurityPool(SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.SECURITY_POOL, RepairAuctionBindings.WORDS));
	}
	function universeId() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.UNIVERSE_ID, RepairAuctionBindings.WORDS);
	}
	function closesAt() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.CLOSES_AT, RepairAuctionBindings.WORDS);
	}
	/// @notice REP the fork coordinator holds for this sale; it never enters this contract.
	function inventoryAttoRep() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.INVENTORY_ATTO_REP, RepairAuctionBindings.WORDS);
	}
	function shortfallRawCollateral() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.SHORTFALL_ATTO_ETH, RepairAuctionBindings.WORDS);
	}
	function capital() public view returns (SecurityPoolUnderwriterLedger) {
		return SecurityPoolUnderwriterLedger(SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.CAPITAL, RepairAuctionBindings.WORDS));
	}
	function collateralToken() public view returns (IERC20) {
		return IERC20(SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.COLLATERAL_TOKEN, RepairAuctionBindings.WORDS));
	}
	function minimumLotRawCollateral() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.MINIMUM_LOT_ATTO_ETH, RepairAuctionBindings.WORDS);
	}
	function securityMultiplierBps() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.SECURITY_MULTIPLIER_BPS, RepairAuctionBindings.WORDS);
	}
	/// @notice The REP per lot is a multiple of this amount.
	function repGrid() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.REP_GRID, RepairAuctionBindings.WORDS);
	}

	modifier nonReentrant() {
		require(!entered, 'Collateral repair auction operation active');
		entered = true;
		_;
		entered = false;
	}
	modifier onlyCapital() {
		require(msg.sender == address(capital()), 'Only auction capital');
		_;
	}

	/// @notice Sizes the lots before any price report so reports can reserve the maximum
	/// winning liability. The fork coordinator calls this once, right after creating the clone.
	function initialize() external {
		require(msg.sender == forkAuthority() && lotRawCollateral == 0, 'Collateral repair auction initialization unavailable');
		uint256 minimumLot = minimumLotRawCollateral();
		uint256 shortfall = shortfallRawCollateral();
		(targetLots, lotRawCollateral) = _coveringLots(shortfall, Math.max(1, shortfall / minimumLot), minimumLot);
	}

	/// @notice Opening needs a challenged quote covering the maximum possible
	/// winning commitments and the REP inventory before any bid is accepted.
	/// Bidding then runs until `closesAt`.
	function open() external nonReentrant {
		uint256 deadline = closesAt();
		uint256 inventory = inventoryAttoRep();
		require(!opened && block.timestamp < deadline, 'Collateral repair auction opening unavailable');
		require(deadline - block.timestamp >= 1 days, 'Collateral repair auction requires one day of bidding');
		require(targetLots != 0 && inventory != 0, 'Collateral repair auction has no saleable lots');
		SharedPoolPriceFeed feed = _priceFeed();
		require(address(feed) != address(0) && _fundedQuote(feed, block.timestamp, REQUIRE_FRESH_QUOTE), 'Collateral repair auction quote is not funded and fresh');
		uint256 price = feed.conservativePrice();
		openingConservativePrice = price;
		uint256 floor = _lotFloor(price);
		// Fewer, larger lots bound all collateral rounding while still covering the
		// whole deficit. A single lot is the liveness exception, including the one minimum lot
		// that covers a shortfall below the minimum commitment.
		while (targetLots > 1 && floor >= _roundingLimit(price)) {
			(targetLots, lotRawCollateral) = _coveringLots(shortfallRawCollateral(), targetLots / 2, minimumLotRawCollateral());
			floor = _lotFloor(price);
		}
		// A positive lot at a positive price needs at least one REP grid unit.
		minimumCollateralAttoRepPerLot = floor;
		require(floor <= inventory, 'Collateral repair auction inventory cannot back one lot');
		require(_fundedQuote(feed, block.timestamp, REQUIRE_FRESH_QUOTE), 'Collateral repair auction quote does not cover final lots');
		require(targetLots <= type(uint128).max / lotRawCollateral, 'Auction collateral target is outside the supported range');
		require(inventory <= Constants.MAX_ATTO_REP, 'Auction REP inventory is outside the supported range');
		// What one lot's REP is worth at the accepted price itself, without the conservative margin.
		uint256 lot = lotRawCollateral;
		uint256 lotValue = Math.mulDiv(lot * securityMultiplierBps(), price, feed.lastPrice() * SecurityPoolUtils.BPS_DENOMINATOR, Math.Rounding.Ceil);
		uint256 discount = (lot * MAXIMUM_DISCOUNT_BPS) / SecurityPoolUtils.BPS_DENOMINATOR;
		uint256 minimumPayment = lotValue > lot + discount ? lotValue - discount : lot;
		minimumPaymentRawCollateralPerLot = minimumPayment;
		opened = true;
		emit RepairAuctionOpened(deadline, lot, targetLots, inventory, price, floor, minimumPayment);
	}

	/// @notice Pay `paymentRawCollateralPerLot` upfront for each of `lots` lots. A winner pays exactly that.
	/// The closing quote alone sets the REP per lot, so a bidder judges at bid time how much a wrong report could cost.
	/// Winning lots join the bidder's account, whose owner may choose a higher health target afterward.
	/// Bids require at least one lot and an open auction, strictly before `closesAt`.
	function submitBid(uint256 lots, uint256 paymentRawCollateralPerLot, uint256 maximumCash, uint256 deadline) external nonReentrant returns (uint256 bidId) {
		SecurityPoolUtils.checkDeadline(deadline);
		require(opened, 'Auction is not accepting bids');
		require(block.timestamp < closesAt(), 'Auction bidding window is closed');
		require(paymentRawCollateralPerLot >= minimumPaymentRawCollateralPerLot, 'Auction bid is below the minimum payment');
		require(lots > 0 && lots <= type(uint128).max / paymentRawCollateralPerLot, 'Auction bid must fund exact whole lots');
		uint256 bidCash = lots * paymentRawCollateralPerLot;
		require(bidCash <= maximumCash, 'Bid exceeds maximum collateral');
		require(bidCash <= type(uint128).max - depositedRawCollateral, 'Auction deposits exceed the supported range');
		// Equal payments fill in submission order, so a new bid ranks after every equal one.
		require(!_isBidExcluded(paymentRawCollateralPerLot), 'Better bids already exclude this bid');
		require(bidCount < type(uint96).max, 'Auction bid identifiers exhausted');
		depositedRawCollateral += bidCash;
		bidId = ++bidCount;
		bids[bidId] = Bid({ bidder: msg.sender, settled: false, claimed: false, lots: lots, paymentRawCollateralPerLot: paymentRawCollateralPerLot });
		nodes[bidId].height = 1;
		nodes[bidId].subtreeLots = _amount128(lots);
		nodes[bidId].subtreePaymentRawCollateral = _amount128(bidCash);
		root = _insert(root, uint96(bidId));
		bidderIds[msg.sender].push(bidId);
		emit BidSubmitted(bidId, msg.sender, lots, paymentRawCollateralPerLot);
		Collateral.pull(collateralToken(), msg.sender, address(this), bidCash);
		capital().registerRepairAuctionBidder(msg.sender);
	}

	/// @dev A funded final-day observation survives short validity windows and delayed branch activation.
	function _closingQuoteEligible(SharedPoolPriceFeed feed, uint256 deadline) private view returns (bool) {
		return _fundedQuote(feed, deadline, ALLOW_EXPIRED_QUOTE) && deadline - feed.lastSettlementTimestamp() <= 1 days;
	}

	/// @notice Project the fixed-deadline settlement using the current book and latest accepted observation.
	/// Before closesAt, new bids and reports can change the projection. Unopened auctions and ineligible
	/// observations have no closing price or floor. After finalization the recorded outcome is immutable.
	function previewSettlement() public view returns (Settlement memory sale) {
		if (finalized) {
			sale.quoteEligible = closingQuoteEligible;
			sale.conservativePrice = closingConservativePrice;
		} else if (opened) {
			SharedPoolPriceFeed feed = _priceFeed();
			sale.quoteEligible = _closingQuoteEligible(feed, closesAt());
			if (sale.quoteEligible) sale.conservativePrice = feed.conservativePrice();
		}
		// A higher closing floor can reduce the winning prefix without cancelling all bids.
		if (sale.quoteEligible) sale.floorAttoRepPerLot = _lotFloor(sale.conservativePrice);
		if (finalized || sale.quoteEligible) sale.gross = previewFinalization(targetLots, sale.floorAttoRepPerLot);
		sale.burnedAttoRep = inventoryAttoRep() - sale.gross.soldAttoRep;
		uint256 shortfall = shortfallRawCollateral();
		sale.netRawCollateral = Math.min(sale.gross.raisedRawCollateral, shortfall);
		sale.surplusRawCollateral = sale.gross.raisedRawCollateral - sale.netRawCollateral;
		sale.remainingShortfallRawCollateral = shortfall - sale.netRawCollateral;
	}

	/// @notice Closing never requires a bidder transaction. Even a native child fork cannot
	/// cancel the sale, as that fork's own phases start at branch activation.
	/// The event and stored clearing are gross. The coordinator receives the net result,
	/// transfers sold REP to child capital and burns the remaining inventory.
	function finalize() external nonReentrant returns (Clearing memory result) {
		address authority = forkAuthority();
		require(msg.sender == authority, 'Only collateral repair auction fork authority');
		require(!finalized && block.timestamp >= closesAt(), 'Collateral repair auction closing unavailable');
		Settlement memory sale = previewSettlement();
		finalized = true;
		closingQuoteEligible = sale.quoteEligible;
		closingConservativePrice = sale.conservativePrice;
		Clearing memory gross = sale.gross;
		clearing = gross;
		emit RepairAuctionFinalized(gross.attoRepPerLot, gross.filledLots, gross.raisedRawCollateral, gross.soldAttoRep);
		// Winners can pay more than the deficit: bids start above the lot's commitment when its REP is worth more, and
		// equal lots of at least the minimum commitment round up. The child accepts only the deficit, so burn the rest.
		// Paying the rest to anyone would give a bidder a way to get part of its own payment back.
		// A token that refuses the burn address must not stop the branch: the surplus then stays here, and nothing can take it out.
		if (sale.surplusRawCollateral != 0) {
			try this.burnSurplus(sale.surplusRawCollateral) {} catch {}
		}
		result = Clearing({ attoRepPerLot: gross.attoRepPerLot, filledLots: gross.filledLots, raisedRawCollateral: sale.netRawCollateral, soldAttoRep: gross.soldAttoRep, raiseLimitReached: gross.raiseLimitReached });
		Collateral.send(collateralToken(), authority, sale.netRawCollateral);
	}

	/// @dev External only so that finalize can catch a failed transfer.
	function burnSurplus(uint256 amountRawCollateral) external {
		require(msg.sender == address(this), 'Only the auction can burn its surplus');
		Collateral.send(collateralToken(), Constants.BURN_ADDRESS, amountRawCollateral);
	}

	function bidPosition(uint256 bidId) public view returns (BidPosition memory position) {
		Bid storage bid = bids[bidId];
		if (!finalized) {
			// Before closing, a bid can settle only when it is permanently excluded.
			require(bid.settled, 'Auction has not been finalized');
			return BidPosition(bid.bidder, 0, bid.claimed);
		}
		Fill memory fill = previewBid(bidId);
		return BidPosition(fill.bidder, fill.filledLots, bid.claimed);
	}

	/// @notice The underwriter ledger claims each bid once; a repeated claim only reports it.
	/// Before closing only a refunded bid, which better bids exclude, can be claimed.
	/// A winning bid's lots leave the unclaimed count of every subtree on its path.
	/// @return position The bid as it was before this call, so `claimed` reports a repeat.
	function claimBid(uint256 bidId) external onlyCapital returns (BidPosition memory position) {
		position = bidPosition(bidId);
		if (position.claimed) return position;
		bids[bidId].claimed = true;
		uint256 filledLots = position.filledLots;
		emit BidClaimed(bidId, position.bidder, filledLots);
		if (filledLots == 0) return position;
		// Finalization froze the tree, so this path is the bid's permanent path.
		uint256 id = root;
		while (true) {
			nodes[id].claimedWinningLots += _amount128(filledLots);
			if (id == bidId) return position;
			id = _before(bidId, id) ? nodes[id].left : nodes[id].right;
		}
	}

	/// @notice The bidder takes back one bid's unused collateral to `recipient`: the whole
	/// bid once better bids exclude it before closing, or its unfilled lots after closing.
	/// Each bid refunds at most once, independently of claiming and without scanning bids.
	/// Before opening no bid exists, so every refund is rejected.
	function refundBid(uint256 bidId, address recipient) external nonReentrant returns (uint256 amountRawCollateral) {
		Bid storage bid = bids[bidId];
		require(bid.bidder == msg.sender, 'Auction bid belongs to another bidder');
		require(!bid.settled, 'Auction bid has already been settled');
		require(recipient != address(0), 'Auction refund recipient is required');
		uint256 filledLots;
		if (finalized) {
			Fill memory fill = previewBid(bidId);
			filledLots = fill.filledLots;
			amountRawCollateral = fill.refundRawCollateral;
		} else {
			amountRawCollateral = earlyRefundRawCollateral(bidId);
			require(amountRawCollateral != 0, 'Bid may still win');
		}
		require(amountRawCollateral != 0, 'Auction bid has no refund');
		bid.settled = true;
		emit BidSettled(bidId, msg.sender, filledLots, amountRawCollateral);
		emit RefundWithdrawn(msg.sender, recipient, amountRawCollateral);
		Collateral.send(collateralToken(), recipient, amountRawCollateral);
	}

	/// @notice Lowest payment per lot that a new bid can enter with at this block, or zero while no bid can enter.
	function minimumAdmissiblePaymentRawCollateralPerLot() external view returns (uint256) {
		if (!opened || block.timestamp >= closesAt()) return 0;
		uint256 minimum = minimumPaymentRawCollateralPerLot;
		if (nodes[root].subtreeLots >= targetLots) minimum = Math.max(minimum, bids[_lotAt(targetLots)].paymentRawCollateralPerLot + 1);
		return minimum > type(uint128).max - depositedRawCollateral ? 0 : minimum;
	}

	/// @notice Hypothetical clearing with caller-supplied limits. Use previewSettlement for the actual quote policy.
	/// `floorAttoRepPerLot` is the REP every winning lot receives. It limits the lots the inventory can back and never
	/// changes which bids rank first. Once finalized, this returns the recorded clearing.
	function previewFinalization(uint256 maximumFilledLots, uint256 floorAttoRepPerLot) public view returns (Clearing memory result) {
		if (finalized) return clearing;
		require(opened, 'Auction has not started');
		require(maximumFilledLots <= targetLots, 'Auction raise limit exceeds its target');
		require(floorAttoRepPerLot != 0 && floorAttoRepPerLot % repGrid() == 0, 'Auction floor must use the REP price grid');
		uint256 filledLots = Math.min(Math.min(maximumFilledLots, inventoryAttoRep() / floorAttoRepPerLot), nodes[root].subtreeLots);
		if (filledLots == 0) return result;
		result.filledLots = filledLots;
		result.raiseLimitReached = filledLots == maximumFilledLots;
		result.attoRepPerLot = floorAttoRepPerLot;
		result.raisedRawCollateral = _prefixPayment(filledLots);
		result.soldAttoRep = filledLots * floorAttoRepPerLot;
	}

	function previewBid(uint256 bidId) public view returns (Fill memory fill) {
		require(finalized, 'Auction has not been finalized');
		Bid storage bid = bids[bidId];
		require(bid.bidder != address(0), 'Auction bid does not exist');
		uint256 before = _bidPrefix(bidId);
		fill.bidder = bid.bidder;
		fill.filledLots = _acceptedPrefix(before + bid.lots) - _acceptedPrefix(before);
		fill.usedRawCollateral = fill.filledLots * bid.paymentRawCollateralPerLot;
		fill.principalAttoRep = fill.filledLots * clearing.attoRepPerLot;
		fill.refundRawCollateral = (bid.lots - fill.filledLots) * bid.paymentRawCollateralPerLot;
	}

	/// @notice Refund only a bid excluded by binding demand that ranks before it:
	/// a higher payment, or an equal payment submitted earlier. That demand never
	/// decreases: bids cannot be cancelled or repriced and later equal bids rank after. A
	/// refunded bid stays in the tree, permanently outside every winning prefix,
	/// so neither clearing nor claiming needs a deletion or a scan.
	function earlyRefundRawCollateral(uint256 bidId) public view returns (uint256) {
		Bid storage bid = bids[bidId];
		// Only an opened auction records bidders.
		if (finalized || bid.bidder == address(0) || bid.settled) return 0;
		if (_bidPrefix(bidId) < targetLots) return 0;
		return bid.lots * bid.paymentRawCollateralPerLot;
	}

	/// @notice Next unclaimed winning bid in payment order, excluding afterBidId.
	/// Zero starts or ends a sweep. The frozen tree preserves cursors even after
	/// claims. Subtrees without unclaimed winning lots skip losers and claimed winners.
	function nextUnclaimedWinningBid(uint256 afterBidId) external view returns (uint256) {
		require(finalized, 'Auction has not been finalized');
		require(afterBidId <= bidCount, 'Auction cursor does not exist');
		uint256 cutoff = afterBidId == 0 ? 0 : _bidPrefix(afterBidId) + bids[afterBidId].lots;
		return _nextUnclaimedWinner(root, 0, cutoff);
	}

	function bidderBidCount(address bidder) external view returns (uint256) {
		return bidderIds[bidder].length;
	}

	function bidderBidId(address bidder, uint256 index) external view returns (uint256) {
		return bidderIds[bidder][index];
	}

	function _priceFeed() private view returns (SharedPoolPriceFeed) {
		return SharedPoolPriceFeed(securityPool().priceFeed(universeId()));
	}
	function _fundedQuote(SharedPoolPriceFeed feed, uint256 atTime, bool requireFresh) private view returns (bool) {
		uint256 settled = feed.lastSettlementTimestamp();
		return settled != 0 && settled <= atTime && (!requireFresh || feed.priceValidUntil() > atTime) && feed.acceptedExposureLimitRawCollateral() >= securityPool().oracleExposure(universeId()) && feed.acceptedRepExposureLimitAttoRep() >= inventoryAttoRep();
	}
	/// @dev REP that backs one lot at the protocol floor at `price`, rounded up to the REP grid.
	function _lotFloor(uint256 price) private view returns (uint256) {
		uint256 required = CapitalMath.requiredRepOf(lotRawCollateral, price, securityMultiplierBps(), SecurityPoolUtils.BPS_DENOMINATOR);
		uint256 grid = repGrid();
		return Math.ceilDiv(required, grid) * grid;
	}
	/// @dev 101% of the lot's exact backing, rounded up, so an integer floor below it adds less than 1%.
	/// The required REP is already rounded: for dust lots that step alone can exceed the limit.
	function _roundingLimit(uint256 price) private view returns (uint256) {
		return Math.mulDiv(lotRawCollateral * securityMultiplierBps() * 101, price, SecurityPoolUtils.PRICE_PRECISION * SecurityPoolUtils.BPS_DENOMINATOR * 100, Math.Rounding.Ceil);
	}
	/// @dev Equal lots of at least the minimum commitment that together cover the
	/// whole deficit: at most `requestedLots` lots of ceil(deficit / requestedLots),
	/// trimmed so no lot lies entirely beyond the deficit. Divisibility is not required.
	function _coveringLots(uint256 shortfall, uint256 requestedLots, uint256 minimumLot) private pure returns (uint256 lots, uint256 lot) {
		lot = Math.max(minimumLot, Math.ceilDiv(shortfall, requestedLots));
		lots = Math.ceilDiv(shortfall, lot);
	}

	function _isBidExcluded(uint256 payment) private view returns (bool) {
		return _paymentPrefix(payment) >= targetLots;
	}

	function _nextUnclaimedWinner(uint256 id, uint256 start, uint256 cutoff) private view returns (uint256) {
		if (id == 0 || start + nodes[id].subtreeLots <= cutoff || _unclaimedWinningLots(id, start) == 0) return 0;
		Node storage node = nodes[id];
		uint256 found = _nextUnclaimedWinner(node.left, start, cutoff);
		if (found != 0) return found;
		uint256 before = start + nodes[node.left].subtreeLots;
		uint256 end = before + bids[id].lots;
		if (end > cutoff && !bids[id].claimed && _acceptedPrefix(end) > _acceptedPrefix(before)) return id;
		return _nextUnclaimedWinner(node.right, end, cutoff);
	}

	/// @dev Payment-time priority: the tree orders equal payments by bid id, so the winning
	/// lots are exactly the first `filledLots` of the order. A late oversized bid at the
	/// marginal payment cannot crowd out equal bids submitted before it.
	function _acceptedPrefix(uint256 rawLots) private view returns (uint256) {
		return Math.min(rawLots, clearing.filledLots);
	}

	function _unclaimedWinningLots(uint256 id, uint256 start) private view returns (uint256) {
		Node storage node = nodes[id];
		return _acceptedPrefix(start + node.subtreeLots) - _acceptedPrefix(start) - node.claimedWinningLots;
	}

	/// @dev Lots of every bid that pays at least `payment` per lot.
	function _paymentPrefix(uint256 payment) private view returns (uint256 lots) {
		uint256 id = root;
		while (id != 0) {
			Node storage node = nodes[id];
			if (bids[id].paymentRawCollateralPerLot >= payment) {
				lots += nodes[node.left].subtreeLots + bids[id].lots;
				id = node.right;
			} else {
				id = node.left;
			}
		}
	}

	/// @dev Collateral the first `lots` lots of the order pay. The caller keeps `lots` within the book.
	function _prefixPayment(uint256 lots) private view returns (uint256 payment) {
		uint256 id = root;
		while (id != 0) {
			Node storage node = nodes[id];
			uint256 left = nodes[node.left].subtreeLots;
			if (lots <= left) {
				id = node.left;
				continue;
			}
			payment += nodes[node.left].subtreePaymentRawCollateral;
			lots -= left;
			uint256 own = Math.min(lots, bids[id].lots);
			payment += own * bids[id].paymentRawCollateralPerLot;
			if (lots == own) return payment;
			lots -= own;
			id = node.right;
		}
	}

	function _bidPrefix(uint256 target) private view returns (uint256 lots) {
		uint256 id = root;
		while (id != target) {
			Node storage node = nodes[id];
			if (_before(target, id)) {
				id = node.left;
			} else {
				lots += nodes[node.left].subtreeLots + bids[id].lots;
				id = node.right;
			}
		}
		return lots + nodes[nodes[id].left].subtreeLots;
	}

	function _lotAt(uint256 ordinal) private view returns (uint256 id) {
		id = root;
		while (true) {
			require(id != 0, 'Auction demand does not cover its clearing limit');
			Node storage node = nodes[id];
			uint256 left = nodes[node.left].subtreeLots;
			if (ordinal <= left) {
				id = node.left;
			} else if (ordinal <= left + bids[id].lots) {
				return id;
			} else {
				ordinal -= left + bids[id].lots;
				id = node.right;
			}
		}
	}

	function _before(uint256 a, uint256 b) private view returns (bool) {
		uint256 first = bids[a].paymentRawCollateralPerLot;
		uint256 second = bids[b].paymentRawCollateralPerLot;
		return first > second || (first == second && a < b);
	}

	function _refresh(uint256 id) private {
		Node storage node = nodes[id];
		uint8 leftHeight = nodes[node.left].height;
		uint8 rightHeight = nodes[node.right].height;
		node.height = (leftHeight > rightHeight ? leftHeight : rightHeight) + 1;
		node.subtreeLots = _amount128(uint256(nodes[node.left].subtreeLots) + bids[id].lots + nodes[node.right].subtreeLots);
		node.subtreePaymentRawCollateral = _amount128(uint256(nodes[node.left].subtreePaymentRawCollateral) + bids[id].lots * bids[id].paymentRawCollateralPerLot + nodes[node.right].subtreePaymentRawCollateral);
	}

	function _rotateLeft(uint96 id) private returns (uint96 pivot) {
		pivot = nodes[id].right;
		nodes[id].right = nodes[pivot].left;
		nodes[pivot].left = id;
		_refresh(id);
		_refresh(pivot);
	}

	function _rotateRight(uint96 id) private returns (uint96 pivot) {
		pivot = nodes[id].left;
		nodes[id].left = nodes[pivot].right;
		nodes[pivot].right = id;
		_refresh(id);
		_refresh(pivot);
	}

	function _insert(uint96 id, uint96 added) private returns (uint96) {
		if (id == 0) return added;
		Node storage node = nodes[id];
		if (_before(added, id)) {
			node.left = _insert(node.left, added);
		} else {
			node.right = _insert(node.right, added);
		}
		_refresh(id);
		if (nodes[node.left].height > nodes[node.right].height + 1) {
			if (!_before(added, node.left)) node.left = _rotateLeft(node.left);
			return _rotateRight(id);
		}
		if (nodes[node.right].height > nodes[node.left].height + 1) {
			if (_before(added, node.right)) node.right = _rotateRight(node.right);
			return _rotateLeft(id);
		}
		return id;
	}

	// Lot counts are bounded by the uint128 deposit range at submission.
	function _amount128(uint256 value) private pure returns (uint128) {
		require(value <= type(uint128).max, 'Auction amount exceeds the supported range');
		return uint128(value);
	}
}
