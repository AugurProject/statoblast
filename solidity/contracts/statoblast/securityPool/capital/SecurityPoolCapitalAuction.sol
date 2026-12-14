// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { RepairAuctionFees } from './RepairAuctionFees.sol';
import { SecurityPoolCapitalDelegate } from './SecurityPoolCapitalState.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { maximumHealthyPriceOf } from './SecurityPoolCapitalMath.sol';

/// @dev Repair-auction accounting runs inside the capital ledger and adds no storage.
/// The ledger enforces fork authority on installation and checkpoints income
/// before claiming a bid, including claims made as part of a takeover.
abstract contract SecurityPoolCapitalAuction is SecurityPoolCapitalDelegate {
	function installRepairAuctionCohort(address adapter, uint256 lots, uint256 repPerLot, uint256 commitmentPerLot) external onlyDelegateCall {
		require(importing && address(repairAuctionCohort.adapter) == address(0), 'Auction cohort installation unavailable');
		require(adapter.code.length != 0 && lots != 0 && repPerLot != 0 && commitmentPerLot >= minimumCommitmentAttoEth(), 'Invalid auction cohort');
		// The ordinary index floors REP before dividing by K. This congruence
		// makes that first division exact per lot, including a one-lot winner.
		uint256 multiplier = securityMultiplierBps();
		require(mulmod(repPerLot, SecurityPoolUtils.BPS_DENOMINATOR, multiplier) == 0, 'Auction collateral ratio rounds per vault');
		uint256 principal = lots * repPerLot;
		uint256 commitment = lots * commitmentPerLot;
		(uint256 existing, ) = commitmentIndex.totals();
		require(repToken().balanceOf(address(this)) >= existing + principal + totalFreeAttoRep + retirementCashAttoRep, 'Auction principal unfunded');
		uint256 threshold = maximumHealthyPriceOf(repPerLot, commitmentPerLot, multiplier);
		uint96 id = commitmentIndex.importPosition(adapter, principal, commitment, threshold, 0, 0, 0);
		repairAuctionCohort = RepairAuctionCohort({adapter: ISecurityPoolRepairAuctionCapital(adapter), positionId: id, remainingLots: lots, repPerLot: repPerLot, commitmentPerLot: commitmentPerLot, unallocatedFeesAttoEth: 0, feesPerLot: 0, feesPerLotRemainder: 0});
		emit RepairAuctionCohortInstalled(adapter, id, lots, repPerLot, commitmentPerLot);
	}

	/// @dev A takeover needs the resulting position before moving its commitment.
	function claimRepairAuctionBid(uint256 bidId) external onlyDelegateCall returns (uint96) {
		return _claimRepairAuctionBid(bidId);
	}

	/// @dev The ledger checkpoints once and delegates the entire batch in one call.
	function claimRepairAuctionBids(uint256[] calldata bidIds) external onlyDelegateCall returns (uint96[] memory positionIds) {
		positionIds = new uint96[](bidIds.length);
		for (uint256 slot = 0; slot < bidIds.length; slot++) positionIds[slot] = _claimRepairAuctionBid(bidIds[slot]);
	}

	/// @dev A first claim removes one pending bid. Winning lots create or
	/// extend the bidder's position. Repeated claims return the current ID.
	/// Filled lots always come from the active, nonretiring auction cohort.
	function _claimRepairAuctionBid(uint256 bidId) private returns (uint96) {
		require(!importing, 'Auction capital unavailable');
		ISecurityPoolRepairAuctionCapital auction = _repairAuction(forkAuthority(), universeId());
		// An unfinalized auction claims only bids already excluded by better ones.
		ISecurityPoolRepairAuctionCapital.BidPosition memory bid = auction.claimBid(bidId);
		address bidder = bid.bidder;
		require(bidder != address(0), 'Auction bid missing');
		OwnerState storage state = owners[bidder];
		Owner storage account = state.account;
		if (bid.claimed) return account.positionId;
		state.unclaimedRepairAuctionBids -= 1;
		if (bid.filledLots == 0) return account.positionId;
		RepairAuctionCohort storage cohort = repairAuctionCohort;
		// Claim released REP and fees first, so the receiving position is live.
		_settleOwner(bidder);
		require(!state.exported, 'Auction bidder already exported');
		uint256 fees = _claimCohortFees(cohort, bid.filledLots);
		uint256 principal = bid.filledLots * cohort.repPerLot;
		uint256 commitment = bid.filledLots * cohort.commitmentPerLot;
		cohort.remainingLots -= bid.filledLots;
		uint96 id = _moveWinningLots(cohort.positionId, bidder, account.positionId, principal, commitment);
		account.positionId = id;
		account.feesAttoEth += fees;
		emit RepairAuctionBidClaimed(bidId, bidder, id, principal, commitment);
		return id;
	}

	/// @dev New positions inherit the cohort health key. A merge must reprice
	/// the receiver's combined backing and can end its existing liquidation.
	function _moveWinningLots(uint96 cohortId, address bidder, uint96 existingId, uint256 principal, uint256 commitment) private returns (uint96 resultingId) {
		uint256 maxPrice;
		if (existingId != 0) {
			SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(existingId);
			maxPrice = maximumHealthyPriceOf(current.rep + principal, current.commitment + commitment, securityMultiplierBps());
		}
		resultingId = commitmentIndex.moveRepairAuctionShare(cohortId, bidder, existingId, principal, commitment, maxPrice);
		if (existingId != 0 && maxPrice >= liquidationPrice && isPriceValid())
			commitmentIndex.clearLiquidation(resultingId);
	}

	/// @dev Accrue against the pre-claim lot count, then debit only this bid's share.
	function _claimCohortFees(RepairAuctionCohort storage cohort, uint256 filledLots) private returns (uint256 fees) {
		(, uint256 newFees, ) = commitmentIndex.claim(cohort.positionId);
		if (newFees != 0) {
			(cohort.feesPerLot, cohort.feesPerLotRemainder) = RepairAuctionFees.accrue(cohort.feesPerLot, cohort.feesPerLotRemainder, newFees, cohort.remainingLots);
			cohort.unallocatedFeesAttoEth += newFees;
		}
		// remainingLots * feesPerLot + remainder never exceeds scaled unallocated fees, so this floor is funded.
		// Final dust is unowned: less than one raw collateral unit per claimed winning bid, plus the
		// carried remainder / scale. That remainder is below the lot count at the last accrual, so its
		// contribution is below one raw unit when that count is below 1e18.
		fees = RepairAuctionFees.earned(filledLots, cohort.feesPerLot);
		cohort.unallocatedFeesAttoEth -= fees;
	}

	function _repairAuction(address authority, uint248 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
