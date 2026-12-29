// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { UnderwriterLedgerHarness, UnderwriterLedgerTestComponents } from './UnderwriterLedgerHarness.sol';
import { SecurityPoolUnderwriterLedger } from '../../statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../statoblast/interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolRepairAuction } from '../../statoblast/securityPool/repair/SecurityPoolRepairAuction.sol';
import { SecurityPoolUtils } from '../../statoblast/securityPool/SecurityPoolUtils.sol';

/// @dev Controlled adapter isolates the capital boundary. The actual auction's
/// tree and fills have separate engine tests.
contract CapitalRepairAuctionAdapterMock is ISecurityPoolRepairAuctionCapital {
	SecurityPoolUnderwriterLedger public immutable capital;
	mapping(uint256 => BidPosition) private bids;

	constructor(SecurityPoolUnderwriterLedger ledger) {
		capital = ledger;
	}
	function setBid(uint256 id, address bidder, uint256 lots) external {
		require(bids[id].bidder == address(0) && bidder != address(0), 'Duplicate test bid');
		bids[id] = BidPosition(bidder, lots, false);
		capital.registerRepairAuctionBidder(bidder);
	}
	function bidPosition(uint256 id) external view returns (BidPosition memory) {
		return bids[id];
	}
	function claimBid(uint256 id) external returns (BidPosition memory position) {
		require(msg.sender == address(capital), 'Test bid unavailable');
		position = bids[id];
		bids[id].claimed = true;
	}
}

contract CapitalRepairAuctionHarness is UnderwriterLedgerHarness {
	address public repairAuction;
	constructor(UnderwriterLedgerTestComponents components) UnderwriterLedgerHarness(components) {}
	function _coordinator() internal view override returns (address) {
		return address(this);
	}
	/// @dev Plays the fork coordinator's registry so the adapter may record bidders.
	function repairAuctions(uint256) external view returns (address) {
		return repairAuction;
	}
	function setRepairAuction(address adapter) external {
		repairAuction = adapter;
	}
	function installRepairAuction(address adapter, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot) external {
		ledger.installUnclaimedAuctionPosition(adapter, lots, repPerLot, commitmentPerLot);
	}
	function creditFees() external payable {
		collateralToken.deposit{ value: msg.value }();
		owedCapitalFees += msg.value;
		ledger.applySettlement(msg.value, ledger.demandRawCollateral());
	}
}

/// @dev Controlled fresh quote isolates lot selection from report funding economics.
contract RepairAuctionLotSizingHarness is UnderwriterLedgerHarness {
	uint256 public minimumCommitmentRawCollateral = 1;
	uint256 public conservativePrice = 1e18;
	uint256 public lastSettlementTimestamp;
	uint256 public priceValidUntil;
	uint256 public constant acceptedExposureLimitRawCollateral = type(uint256).max;
	uint256 public constant acceptedRepExposureLimitAttoRep = type(uint256).max;
	constructor(UnderwriterLedgerTestComponents components) UnderwriterLedgerHarness(components) {
		lastSettlementTimestamp = block.timestamp;
		priceValidUntil = block.timestamp + 7 days;
	}
	function underwriterLedger(uint256) external view returns (SecurityPoolUnderwriterLedger) {
		return ledger;
	}
	function lastPrice() external view returns (uint256) {
		return conservativePrice;
	}
	function oracleExposure(uint256) external pure returns (uint256) {
		return 0;
	}
	function setMinimum(uint256 minimum) external {
		minimumCommitmentRawCollateral = minimum;
	}
	/// @notice Clones `implementation` for universe one as the fork coordinator would, with this harness as pool and authority.
	function createAuction(address implementation, uint256 closesAt, uint256 inventory, uint256 shortfall) external returns (SecurityPoolRepairAuction auction) {
		auction = SecurityPoolRepairAuction(SecurityPoolBoundClones.create(implementation, abi.encode(address(this), address(this), uint256(1), closesAt, inventory, shortfall, ledger, collateralToken, minimumCommitmentRawCollateral, ledger.securityMultiplierBps(), SecurityPoolUtils.repairRepGrid(ledger.securityMultiplierBps()))));
		auction.initialize();
	}
}
