// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { RepairAuctionBindings } from '../../libraries/bindings/RepairAuctionBindings.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { Collateral } from '../../../Collateral.sol';
import { Constants } from '../../../Constants.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { SecurityPoolUnderwriterLedger } from '../capital/SecurityPoolUnderwriterLedger.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Sells REP for the collateral a branch is short of, without reading any price.
/// The shortfall is split into equal lots. A lot pays exactly its commitment in collateral. Bidders state the least REP per
/// lot they accept, the lowest limits win, and every winning lot receives the same REP, the highest winning limit.
/// No limit may exceed a lot's equal share of the REP for sale, so a buyer of few lots never gets more than their share.
/// There is no other minimum than one REP grid unit, so competition sets the result and a winner may start with thin backing.
/// If REP lost so much value that a lot's share is worth less than the lot costs, honest bidders stay away and the
/// shortfall remains. The coordinator holds the REP. What the auction does not sell goes to the owners who chose the branch.
/// @dev The bid AVL tree freezes at closing.
contract SecurityPoolRepairAuction is ISecurityPoolRepairAuctionCapital {
	using SafeERC20Ops for IERC20;

	/// @dev The bidder's own address receives any winning lots in the capital
	/// ledger; the flags share the bidder's slot. `settled` records the refund,
	/// `claimed` the underwriter ledger's claim of the bid.
	struct Bid {
		address bidder;
		bool settled;
		bool claimed;
		uint256 lots;
		uint256 minimumAttoRepPerLot;
	}

	/// @dev The sale raises `filledLots * lotRawCollateral` and sells `filledLots * attoRepPerLot` REP.
	struct Clearing {
		uint256 attoRepPerLot;
		uint256 filledLots;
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
	}

	uint256 private constant MINIMUM_GRID_STEPS_PER_LOT = 100;

	bool public finalized;
	bool private entered;
	uint256 public lotRawCollateral;
	uint256 public targetLots;
	uint256 public maximumBidAttoRepPerLot;
	uint256 public bidCount;
	Clearing public clearing;
	mapping(uint256 => Bid) public bids;
	mapping(address => uint256[]) private bidderIds;
	mapping(uint256 => Node) private nodes;
	uint96 private root;

	event RepairAuctionOpened(uint256 closesAt, uint256 lotRawCollateral, uint256 targetLots, uint256 inventoryAttoRep, uint256 maximumBidAttoRepPerLot);
	event BidSubmitted(uint256 indexed bidId, address indexed bidder, uint256 lots, uint256 minimumAttoRepPerLot);
	event RepairAuctionFinalized(uint256 attoRepPerLot, uint256 filledLots, uint256 raisedRawCollateral, uint256 soldAttoRep);
	event BidSettled(uint256 indexed bidId, address indexed bidder, uint256 filledLots, uint256 refundRawCollateral);
	event BidClaimed(uint256 indexed bidId, address indexed bidder, uint256 filledLots);
	event RefundWithdrawn(address indexed bidder, address indexed recipient, uint256 amountRawCollateral);

	function forkAuthority() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.FORK_AUTHORITY, RepairAuctionBindings.WORDS);
	}
	function securityPool() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.SECURITY_POOL, RepairAuctionBindings.WORDS);
	}
	function universeId() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.UNIVERSE_ID, RepairAuctionBindings.WORDS);
	}
	function closesAt() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.CLOSES_AT, RepairAuctionBindings.WORDS);
	}
	/// @notice Collateral of every bid so far, including refunded ones.
	function depositedRawCollateral() public view returns (uint256) {
		return nodes[root].subtreeLots * lotRawCollateral;
	}
	/// @notice REP the fork coordinator holds for this sale; it never enters this contract.
	function inventoryAttoRep() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.INVENTORY_ATTO_REP, RepairAuctionBindings.WORDS);
	}
	function shortfallRawCollateral() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.SHORTFALL_RAW_COLLATERAL, RepairAuctionBindings.WORDS);
	}
	function capital() public view returns (SecurityPoolUnderwriterLedger) {
		return SecurityPoolUnderwriterLedger(SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.CAPITAL, RepairAuctionBindings.WORDS));
	}
	function collateralToken() public view returns (IERC20) {
		return IERC20(SecurityPoolBoundClones.boundAddress(RepairAuctionBindings.COLLATERAL_TOKEN, RepairAuctionBindings.WORDS));
	}
	function minimumLotRawCollateral() public view returns (uint256) {
		return SecurityPoolBoundClones.word(RepairAuctionBindings.MINIMUM_LOT_RAW_COLLATERAL, RepairAuctionBindings.WORDS);
	}
	/// @notice Bids are positive multiples of this REP amount per lot, so it is also the lowest bid.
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

	/// @notice Sizes the lots and opens bidding until `closesAt`. The fork coordinator calls this once, right after creating the clone.
	function initialize() external {
		require(msg.sender == forkAuthority() && lotRawCollateral == 0, 'Collateral repair auction initialization unavailable');
		uint256 minimumLot = minimumLotRawCollateral();
		uint256 shortfall = shortfallRawCollateral();
		uint256 inventory = inventoryAttoRep();
		uint256 grid = repGrid();
		// Every lot covers at least the minimum commitment. Fewer, larger lots keep the REP lost to the grid below 1%.
		uint256 lots = Math.max(1, Math.min(shortfall / minimumLot, inventory / (MINIMUM_GRID_STEPS_PER_LOT * grid)));
		uint256 lot = Math.max(minimumLot, Math.ceilDiv(shortfall, lots));
		lots = Math.ceilDiv(shortfall, lot);
		require(lots <= type(uint128).max / lot && inventory <= Constants.MAX_ATTO_REP, 'Auction terms are outside the supported range');
		uint256 maximum = (inventory / lots / grid) * grid;
		// The coordinator sells at least one grid step.
		require(maximum != 0, 'Auction inventory cannot fund one REP grid unit per lot');
		(targetLots, lotRawCollateral, maximumBidAttoRepPerLot) = (lots, lot, maximum);
		emit RepairAuctionOpened(closesAt(), lot, lots, inventory, maximum);
	}

	/// @notice Pay collateral upfront and bid the least REP per lot to accept, a positive grid multiple up to the auction's maximum.
	/// Winning lots join the bidder's account, whose owner may choose a higher health target afterward.
	/// Bids require at least one lot and an open auction, strictly before `closesAt`.
	function submitBid(uint256 lots, uint256 minimumAttoRepPerLot, uint256 maximumCash, uint256 deadline) external nonReentrant returns (uint256 bidId) {
		SecurityPoolUtils.checkDeadline(deadline);
		require(block.timestamp < closesAt(), 'Auction bidding window is closed');
		uint256 lot = lotRawCollateral;
		require(lots > 0 && lots <= type(uint128).max / lot, 'Auction bid must fund exact whole lots');
		uint256 bidCash = lots * lot;
		require(bidCash <= maximumCash, 'Bid exceeds maximum collateral');
		require(bidCash <= type(uint128).max - depositedRawCollateral(), 'Auction deposits exceed the supported range');
		require(minimumAttoRepPerLot != 0 && minimumAttoRepPerLot % repGrid() == 0, 'Auction bid must use the REP price grid');
		require(minimumAttoRepPerLot <= maximumBidAttoRepPerLot, 'Auction bid exceeds the REP share of one lot');
		// Equal limits fill in submission order, so a new bid ranks after every equal one.
		require(!_isBidExcluded(minimumAttoRepPerLot), 'Better bids already exclude this bid');
		require(bidCount < type(uint96).max, 'Auction bid identifiers exhausted');
		bidId = ++bidCount;
		bids[bidId] = Bid({ bidder: msg.sender, settled: false, claimed: false, lots: lots, minimumAttoRepPerLot: minimumAttoRepPerLot });
		nodes[bidId].height = 1;
		nodes[bidId].subtreeLots = _amount128(lots);
		root = _insert(root, uint96(bidId));
		bidderIds[msg.sender].push(bidId);
		emit BidSubmitted(bidId, msg.sender, lots, minimumAttoRepPerLot);
		Collateral.pull(collateralToken(), msg.sender, address(this), bidCash);
		capital().registerRepairAuctionBidder(msg.sender);
	}

	/// @notice Closing never requires a bidder transaction. Even a native child fork cannot
	/// cancel the sale, as that fork's own phases start at branch activation.
	/// The auction burns what it raised above the shortfall and approves the pool's collateral custody for the rest, which
	/// custody pulls in the same transaction. The coordinator transfers sold REP to child capital and shares the remaining
	/// inventory among the owners who chose the branch.
	function finalize() external nonReentrant returns (Clearing memory result, uint256 netRawCollateral) {
		require(msg.sender == forkAuthority(), 'Only collateral repair auction fork authority');
		require(!finalized && block.timestamp >= closesAt(), 'Collateral repair auction closing unavailable');
		result = previewFinalization();
		finalized = true;
		clearing = result;
		uint256 raisedRawCollateral = result.filledLots * lotRawCollateral;
		emit RepairAuctionFinalized(result.attoRepPerLot, result.filledLots, raisedRawCollateral, result.filledLots * result.attoRepPerLot);
		netRawCollateral = Math.min(raisedRawCollateral, shortfallRawCollateral());
		// Lots of at least the minimum commitment can raise more than the deficit: equal lots round up, and a
		// deficit below the minimum sells one whole minimum lot. The child accepts only the deficit, so burn the rest.
		// A token that refuses the burn address must not stop the branch: the surplus then stays here, and nothing can take it out.
		if (raisedRawCollateral != netRawCollateral) {
			try this.burnSurplus(raisedRawCollateral - netRawCollateral) {} catch {}
		}
		collateralToken().safeApprove(address(ISecurityPool(securityPool()).collateralCustody()), netRawCollateral);
	}

	/// @dev External only so that finalize can catch a failed transfer.
	function burnSurplus(uint256 amountRawCollateral) external {
		require(msg.sender == address(this), 'Only the auction can burn its surplus');
		Collateral.send(collateralToken(), Constants.BURN_ADDRESS, amountRawCollateral);
	}

	function bidPosition(uint256 bidId) public view returns (BidPosition memory position) {
		Fill memory fill = previewBid(bidId);
		return BidPosition(fill.bidder, fill.filledLots, bids[bidId].claimed);
	}

	/// @notice The underwriter ledger claims each bid once; a repeated claim only reports it.
	/// @return position The bid as it was before this call, so `claimed` reports a repeat.
	function claimBid(uint256 bidId) external onlyCapital returns (BidPosition memory position) {
		position = bidPosition(bidId);
		if (position.claimed) return position;
		bids[bidId].claimed = true;
		emit BidClaimed(bidId, position.bidder, position.filledLots);
	}

	/// @notice The bidder takes back one bid's unused collateral to `recipient`: the whole
	/// bid once better bids exclude it before closing, or its unfilled lots after closing.
	/// Each bid refunds at most once, independently of claiming and without scanning bids.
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

	/// @notice Highest grid-aligned limit that a new bid can enter at this block, or zero while no bid can enter.
	/// Inclusive demand gives every existing equal-price bid its submission priority.
	function maximumAdmissibleBidAttoRepPerLot() external view returns (uint256) {
		if (block.timestamp >= closesAt() || lotRawCollateral > type(uint128).max - depositedRawCollateral()) return 0;
		uint256 binding = _bindingAttoRepPerLot();
		return binding == 0 ? maximumBidAttoRepPerLot : binding - repGrid();
	}

	/// @notice The clearing the current book gives. Once finalized, this returns the recorded clearing.
	function previewFinalization() public view returns (Clearing memory result) {
		if (finalized) return clearing;
		uint256 filledLots = Math.min(targetLots, nodes[root].subtreeLots);
		if (filledLots == 0) return result;
		result.filledLots = filledLots;
		result.attoRepPerLot = bids[_lotAt(filledLots)].minimumAttoRepPerLot;
	}

	function previewBid(uint256 bidId) public view returns (Fill memory fill) {
		require(finalized, 'Auction has not been finalized');
		Bid storage bid = bids[bidId];
		require(bid.bidder != address(0), 'Auction bid does not exist');
		uint256 before = _bidPrefix(bidId);
		fill.bidder = bid.bidder;
		fill.filledLots = _acceptedPrefix(before + bid.lots) - _acceptedPrefix(before);
		fill.usedRawCollateral = fill.filledLots * lotRawCollateral;
		fill.principalAttoRep = fill.filledLots * clearing.attoRepPerLot;
		fill.refundRawCollateral = (bid.lots - fill.filledLots) * lotRawCollateral;
	}

	/// @notice Refund only a bid excluded by binding demand that ranks before it:
	/// a lower limit, or an equal limit submitted earlier. That demand never
	/// decreases: bids cannot be cancelled or repriced and later equal bids rank after. A
	/// refunded bid stays in the tree, permanently outside every winning prefix,
	/// so neither clearing nor claiming needs a deletion or a scan.
	function earlyRefundRawCollateral(uint256 bidId) public view returns (uint256) {
		Bid storage bid = bids[bidId];
		if (finalized || bid.bidder == address(0) || bid.settled) return 0;
		if (_bidPrefix(bidId) < targetLots) return 0;
		return bid.lots * lotRawCollateral;
	}

	/// @notice Next unclaimed winning bid in price order, excluding afterBidId.
	/// Zero starts or ends a sweep. The frozen tree preserves cursors even after
	/// claims. The work grows with the claimed winners between the cursor and the result, so read this off-chain.
	function nextUnclaimedWinningBid(uint256 afterBidId) external view returns (uint256) {
		require(finalized, 'Auction has not been finalized');
		require(afterBidId <= bidCount, 'Auction cursor does not exist');
		uint256 cutoff = afterBidId == 0 ? 0 : _bidPrefix(afterBidId) + bids[afterBidId].lots;
		while (cutoff < clearing.filledLots) {
			uint256 bidId = _lotAt(cutoff + 1);
			if (!bids[bidId].claimed) return bidId;
			cutoff += bids[bidId].lots;
		}
		return 0;
	}

	function bidderBidCount(address bidder) external view returns (uint256) {
		return bidderIds[bidder].length;
	}

	function bidderBidId(address bidder, uint256 index) external view returns (uint256) {
		return bidderIds[bidder][index];
	}

	/// @dev Ask of the bid that fills the last lot, or zero while lots remain.
	function _bindingAttoRepPerLot() private view returns (uint256) {
		return nodes[root].subtreeLots < targetLots ? 0 : bids[_lotAt(targetLots)].minimumAttoRepPerLot;
	}

	/// @dev A new bid ranks after every equal one, so it can win a lot only by asking for less than the binding bid.
	function _isBidExcluded(uint256 minimum) private view returns (bool) {
		uint256 binding = _bindingAttoRepPerLot();
		return binding != 0 && minimum >= binding;
	}

	/// @dev Price-time priority: the tree orders equal limits by bid id, so the winning
	/// lots are exactly the first `filledLots` of the order. A late oversized bid at the
	/// marginal limit cannot crowd out equal bids submitted before it.
	function _acceptedPrefix(uint256 rawLots) private view returns (uint256) {
		return Math.min(rawLots, clearing.filledLots);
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
		uint256 first = bids[a].minimumAttoRepPerLot;
		uint256 second = bids[b].minimumAttoRepPerLot;
		return first < second || (first == second && a < b);
	}

	function _refresh(uint256 id) private {
		Node storage node = nodes[id];
		uint8 leftHeight = nodes[node.left].height;
		uint8 rightHeight = nodes[node.right].height;
		node.height = (leftHeight > rightHeight ? leftHeight : rightHeight) + 1;
		node.subtreeLots = _amount128(uint256(nodes[node.left].subtreeLots) + bids[id].lots + nodes[node.right].subtreeLots);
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
