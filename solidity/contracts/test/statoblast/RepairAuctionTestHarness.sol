// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Collateral } from '../../Collateral.sol';
import { IERC20 } from '../../IERC20.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolRepairAuction } from '../../statoblast/securityPool/repair/SecurityPoolRepairAuction.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../statoblast/interfaces/ISecurityPoolRepairAuctionCapital.sol';

/// @dev Acts as pool, capital, custody and coordinator for real auction clones with controlled inventory and shortfall.
contract RepairAuctionTestHarness {
	uint256 public constant UNIVERSE = 1;
	IERC20 public immutable collateralToken;
	address private immutable implementation;
	uint256 public registeredBids;

	constructor(IERC20 token, address auctionImplementation) {
		collateralToken = token;
		implementation = auctionImplementation;
	}

	/// @notice Opens a clone with `inventory` REP for a shortfall of exactly `lot * target`.
	/// `inventory` must hold 100 grid units per lot, or the auction would merge lots. Bids may ask for any positive REP amount.
	function create(uint256 closesAt, uint256 inventory, uint256 lot, uint256 target, uint256 grid) external returns (SecurityPoolRepairAuction auction) {
		auction = createWithTerms(closesAt, inventory, lot * target, lot, grid);
		require(auction.targetLots() == target && auction.lotRawCollateral() == lot, 'Harness auction lots were resized');
	}

	/// @notice Opens a clone with the terms a fork coordinator could give it.
	function createWithTerms(uint256 closesAt, uint256 inventory, uint256 shortfall, uint256 minimumLot, uint256 grid) public returns (SecurityPoolRepairAuction auction) {
		auction = SecurityPoolRepairAuction(SecurityPoolBoundClones.create(implementation, abi.encode(address(this), address(this), UNIVERSE, closesAt, inventory, shortfall, address(this), collateralToken, minimumLot, grid)));
		auction.initialize();
	}

	/// @notice Closes the auction and collects the approved collateral, as collateral custody does.
	function finalize(SecurityPoolRepairAuction auction) external returns (SecurityPoolRepairAuction.Clearing memory result, uint256 netRawCollateral) {
		(result, netRawCollateral) = auction.finalize();
		Collateral.pull(collateralToken, address(auction), address(this), netRawCollateral);
	}

	function collateralCustody() external view returns (address) {
		return address(this);
	}

	function claimBid(SecurityPoolRepairAuction auction, uint256 bidId) external returns (ISecurityPoolRepairAuctionCapital.BidPosition memory) {
		return auction.claimBid(bidId);
	}

	function registerRepairAuctionBidder(address) external {
		registeredBids += 1;
	}
}
