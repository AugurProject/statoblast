// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IERC20 } from '../../IERC20.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolRepairAuction } from '../../statoblast/securityPool/repair/SecurityPoolRepairAuction.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../statoblast/interfaces/ISecurityPoolRepairAuctionCapital.sol';

/// @dev Acts as pool, capital, feed and coordinator for real auction clones with controlled inventory and quotes.
/// Multiplier `grid * 10000` makes a lot of size L require ceil(L * price / 1e18) REP grid units.
contract RepairAuctionTestHarness {
	uint256 public constant UNIVERSE = 1;
	IERC20 public immutable collateralToken;
	address private immutable implementation;
	uint256 public minimumCommitmentRawCollateral;
	uint256 public securityMultiplierBps;
	uint256 public conservativePrice;
	uint256 public lastSettlementTimestamp;
	uint256 public registeredBids;
	uint256 public priceValidUntil;
	uint256 public acceptedExposureLimitRawCollateral;
	uint256 public acceptedRepExposureLimitAttoRep;
	uint256 private exposure;
	uint256 private multiplierUnits;

	constructor(IERC20 token, address auctionImplementation) {
		collateralToken = token;
		implementation = auctionImplementation;
	}

	/// @notice Opens a clone with `inventory` REP, collateral shortfall `lot * target`, and minimum lot size `lot`.
	/// A lot of at most 1e18 opens at a price that needs one whole grid unit, so rounding never merges the requested lots.
	/// Larger lots open at price one.
	function create(uint256 closesAt, uint256 inventory, uint256 lot, uint256 target, uint256 grid) external returns (SecurityPoolRepairAuction auction) {
		minimumCommitmentRawCollateral = lot;
		securityMultiplierBps = grid * 10_000;
		multiplierUnits = grid;
		auction = SecurityPoolRepairAuction(SecurityPoolBoundClones.create(implementation, abi.encode(address(this), address(this), UNIVERSE, closesAt, inventory, lot * target, address(this), collateralToken, lot, grid * 10_000, grid)));
		auction.initialize();
		conservativePrice = lot < 1e18 ? 1e18 / lot : 1;
		lastSettlementTimestamp = block.timestamp;
		priceValidUntil = closesAt;
		exposure = lot * target;
		acceptedExposureLimitRawCollateral = exposure;
		acceptedRepExposureLimitAttoRep = inventory;
		auction.open();
		require(auction.targetLots() == target && auction.lotRawCollateral() == lot, 'Harness auction lots were resized');
	}

	/// @notice Closes at the floor `floorUnits` REP grid units per lot, for a lot of at most 1e18.
	/// Zero units make the closing quote stale, which cancels the sale.
	function finalize(SecurityPoolRepairAuction auction, uint256 floorUnits) external returns (SecurityPoolRepairAuction.Clearing memory) {
		lastSettlementTimestamp = floorUnits == 0 ? 0 : auction.closesAt();
		acceptedRepExposureLimitAttoRep = auction.inventoryAttoRep();
		// ceil(lot * price / 1e18) is then exactly `floorUnits`.
		conservativePrice = (floorUnits * 1e18) / auction.lotRawCollateral();
		return auction.finalize();
	}

	function claimBid(SecurityPoolRepairAuction auction, uint256 bidId) external returns (ISecurityPoolRepairAuctionCapital.BidPosition memory) {
		return auction.claimBid(bidId);
	}

	/// @dev Values a lot's REP at exactly the lot's commitment, so the least payment is the commitment itself.
	function lastPrice() external view returns (uint256) {
		return conservativePrice * multiplierUnits;
	}

	// Security pool, underwriter ledger and price feed views the auction reads.
	function underwriterLedger(uint256) external view returns (address) {
		return address(this);
	}
	function priceFeed(uint256) external view returns (address) {
		return address(this);
	}
	function oracleExposure(uint256) external view returns (uint256) {
		return exposure;
	}
	function setClosingQuote(uint256 timestamp, uint256 validUntil, uint256 collateralLimit, uint256 repLimit) external {
		lastSettlementTimestamp = timestamp;
		priceValidUntil = validUntil;
		acceptedExposureLimitRawCollateral = collateralLimit;
		acceptedRepExposureLimitAttoRep = repLimit;
	}
	function settleQuote(SecurityPoolRepairAuction auction) external {
		auction.finalize();
	}
	function registerRepairAuctionBidder(address) external {
		registeredBids += 1;
	}
}
