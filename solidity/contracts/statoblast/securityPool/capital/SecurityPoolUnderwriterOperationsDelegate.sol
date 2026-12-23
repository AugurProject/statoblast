// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { RepairAuctionFees } from './RepairAuctionFees.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SharedPoolPriceFeed } from '../../oracle/SharedPoolPriceFeed.sol';
import { OraclePriceMath } from '../../oracle/OraclePriceMath.sol';

import { SecurityPoolCapitalState } from './SecurityPoolCapitalState.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from './SecurityPoolCapitalMath.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';

/// @notice Runs owner operations, price acceptance and auction claims by delegatecall in the underwriter ledger’s storage.
/// @dev Direct mutations are rejected; ledger wrappers authorize owners and authenticate accounting callers.
contract SecurityPoolUnderwriterOperationsDelegate is SecurityPoolCapitalState {
	using SafeERC20Ops for IERC20;

	address public immutable implementation = address(this);
	modifier onlyDelegateCall() {
		require(address(this) != implementation, 'Only capital delegatecall');
		_;
	}

	/// @dev The ledger checkpoints accrued fees and settles the owner first.
	function setHealthTarget(address ownerAddress, uint256 targetHealthFactorBps) external onlyDelegateCall {
		require(targetHealthFactorBps >= SecurityPoolUtils.BPS_DENOMINATOR, 'Health below protocol floor');
		Owner storage owner = owners[ownerAddress].account;
		if (owner.positionId != 0 && targetHealthFactorBps > _target(owner)) {
			require(isPriceValid(), 'Capital price stale');
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(owner.positionId);
			require(position.rep >= _requiredRep(ownerAddress, position.commitment, targetHealthFactorBps, securityMultiplierBps()), 'Chosen health target unmet');
		}
		owner.targetHealthFactorBps = targetHealthFactorBps;
		emit HealthTargetSet(ownerAddress, targetHealthFactorBps);
	}

	/// @dev The ledger has authenticated the canonical feed, which validated the price (open
	/// reporting and a fresh, nonzero report), and checkpointed accrued fees at the old price.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty) external onlyDelegateCall {
		acceptedPriceEpoch = epoch;
		acceptedPrice = price;
		conservativePrice = OraclePriceMath.conservativePrice(price, uncertainty);
		priceValidUntil = validUntil;
		feesEarnedUntil = validUntil + FEE_PRICE_GRACE;
		emit CapitalPriceAccepted(price, validUntil);
	}

	/// @dev The ledger checkpointed fees, settled the owner and required an open universe with a fresh price.
	/// Only nondecreasing commitments reach here; an outstanding reduction fixes a smaller target and cannot enter this branch.
	function authorize(address ownerAddress, uint256 commitment, uint256 reportId, bool useReport, uint256 oldRep, uint256 oldCommitment) external onlyDelegateCall returns (uint96 id) {
		Owner storage owner = owners[ownerAddress].account;
		uint256 health = _target(owner);
		require(commitment >= minimumCommitmentRawCollateral(), 'Commitment below minimum');
		id = owner.positionId;
		SharedPoolPriceFeed feed = SharedPoolPriceFeed(ISecurityPool(securityPool()).priceFeed(universeId()));
		if (useReport) {
			(, uint256 totalCommitment) = commitmentIndex.totals();
			(uint256 reportPrice, uint256 epoch) = feed.reportAuthorization(reportId, Math.max(demandRawCollateral, totalCommitment - oldCommitment + commitment));
			require(epoch == acceptedPriceEpoch, 'Capital price epoch changed');
			owners[ownerAddress].fundingPrice = FundingPrice(Math.max(ownerConservativePrice(ownerAddress), reportPrice), epoch);
		}
		uint256 rep = owner.freeAttoRep + oldRep;
		uint256 multiplier = securityMultiplierBps();
		require(rep >= _requiredRep(ownerAddress, commitment, health, multiplier), 'Chosen health target unmet');
		totalFreeAttoRep -= owner.freeAttoRep;
		owner.freeAttoRep = 0;
		if (id == 0) {
			id = commitmentIndex.create(ownerAddress, rep, commitment, CapitalMath.maximumHealthyPriceOf(rep, commitment, multiplier));
			owner.positionId = id;
		} else {
			_replace(id, rep, commitment);
		}
		// Keeping the commitment adds no exposure.
		if (!useReport && commitment > oldCommitment) feed.validateExposure();
		emit CommitmentAuthorized(ownerAddress, id, rep, commitment, health);
	}

	/// @notice Move all of an owner's free REP into the position that just received winning auction lots.
	function _pledgeFreePrincipal(address ownerAddress) private {
		Owner storage owner = owners[ownerAddress].account;
		uint96 id = owner.positionId;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		uint256 free = owner.freeAttoRep;
		uint256 rep = position.rep + free;
		owner.freeAttoRep = 0;
		totalFreeAttoRep -= free;
		_replace(id, rep, position.commitment);
		emit FreePrincipalPledged(ownerAddress, id, free, rep, position.commitment);
	}

	/// @dev These owner operations run after the ledger checkpoints old income.
	function withdrawPrincipal(address ownerAddress, uint256 amount, address recipient) external onlyDelegateCall {
		require(recipient != address(0) && recipient != address(this) && amount > 0, 'Invalid capital withdrawal');
		_creditOwner(ownerAddress);
		Owner storage owner = owners[ownerAddress].account;
		uint256 free = Math.min(amount, owner.freeAttoRep);
		owner.freeAttoRep -= free;
		totalFreeAttoRep -= free;
		uint256 pledged = amount - free;
		if (pledged != 0) {
			require(owner.positionId != 0 && ownerAddress != forkAuthority(), 'Insufficient owner principal');
			_requireOpen();
			require(isPriceValid(), 'Capital price stale');
			// The position keeps its whole commitment covered, so pool coverage cannot fall. Another owner's shortfall must not block this one.
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(owner.positionId);
			uint256 multiplier = securityMultiplierBps();
			require(pledged <= position.rep && position.rep - pledged >= _requiredRep(ownerAddress, position.commitment, _target(owner), multiplier), 'Owner collateral too low');
			_replace(owner.positionId, position.rep - pledged, position.commitment);
		}
		repToken().safeTransfer(recipient, amount);
		emit PrincipalWithdrawn(ownerAddress, recipient, amount);
	}

	/// @dev Pays to a recipient the owner chooses, so a token that refuses the owner
	/// cannot strand the collateral earnings.
	function claimEarnings(address ownerAddress, address recipient) external onlyDelegateCall {
		require(recipient != address(0) && recipient != address(this), 'Invalid earnings recipient');
		_creditOwner(ownerAddress);
		Owner storage owner = owners[ownerAddress].account;
		uint256 collateralFees = owner.feesRawCollateral;
		owner.feesRawCollateral = 0;
		_sendCollateral(recipient, collateralFees);
		emit EarningsClaimed(ownerAddress, collateralFees);
	}

	function _requiredRep(address ownerAddress, uint256 commitment, uint256 health, uint256 multiplier) private view returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, ownerConservativePrice(ownerAddress), multiplier, health);
	}

	/// @dev Anyone may claim. A bid's lots join the bidder's position at once: pooled REP covers at least as much
	/// commitment as two separate positions would.
	function claimBid(uint256 bidId) external onlyDelegateCall returns (uint96) {
		require(!importing, 'Auction capital unavailable');
		ISecurityPoolRepairAuctionCapital.BidPosition memory bid = _repairAuction(forkAuthority(), universeId()).claimBid(bidId);
		address bidder = bid.bidder;
		require(bidder != address(0), 'Auction bid missing');
		OwnerState storage state = owners[bidder];
		Owner storage account = state.account;
		if (bid.claimed) return account.positionId;
		state.unclaimedRepairAuctionBids -= 1;
		if (bid.filledLots == 0) return account.positionId;
		_creditOwner(bidder);
		require(!state.forkChoiceExported, 'Auction bidder already exported');
		(uint96 source, uint256 principal, uint256 commitment) = _claimWinningLots(account, bid.filledLots);
		_joinOwnerPosition(bidder, source, principal, commitment);
		emit RepairAuctionBidClaimed(bidId, bidder, account.positionId, principal, commitment);
		return account.positionId;
	}

	/// @dev Debit a bid's lots and fees from the unclaimed auction position, which still holds the backing.
	function _claimWinningLots(Owner storage account, uint256 filledLots) private returns (uint96 source, uint256 principal, uint256 commitment) {
		UnclaimedAuctionPosition storage auctionPosition = unclaimedAuctionPosition;
		account.feesRawCollateral += _claimAuctionPositionFees(auctionPosition, filledLots);
		auctionPosition.remainingLots -= filledLots;
		return (auctionPosition.positionId, filledLots * auctionPosition.repPerLot, filledLots * auctionPosition.commitmentPerLot);
	}

	/// @dev Merge a bid's backing into its owner's position, or open one.
	function _joinOwnerPosition(address bidder, uint96 source, uint256 principal, uint256 commitment) private {
		Owner storage account = owners[bidder].account;
		uint96 existing = account.positionId;
		SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(existing);
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(current.rep + principal, current.commitment + commitment, securityMultiplierBps());
		account.positionId = commitmentIndex.moveRepairAuctionShare(source, bidder, existing, principal, commitment, maxPrice);
		if (account.freeAttoRep != 0 && zoltar().getForkTime(universeId()) == 0) _pledgeFreePrincipal(bidder);
	}

	/// @dev Accrue against the pre-claim lot count, then debit only this bid's share.
	function _claimAuctionPositionFees(UnclaimedAuctionPosition storage auctionPosition, uint256 filledLots) private returns (uint256 fees) {
		(, uint256 newFees, ) = commitmentIndex.claim(auctionPosition.positionId);
		if (newFees != 0) {
			(auctionPosition.feesPerLot, auctionPosition.feesPerLotRemainder) = RepairAuctionFees.accrue(auctionPosition.feesPerLot, auctionPosition.feesPerLotRemainder, newFees, auctionPosition.remainingLots);
			auctionPosition.unallocatedFeesRawCollateral += newFees;
		}
		// remainingLots * feesPerLot + remainder never exceeds scaled unallocated fees, so this floor is funded.
		// Final dust is unowned: less than one raw collateral unit per claimed winning bid, plus the
		// carried remainder / scale. That remainder is below the lot count at the last accrual, so its
		// contribution is below one raw unit when that count is below 1e18.
		fees = RepairAuctionFees.earned(filledLots, auctionPosition.feesPerLot);
		auctionPosition.unallocatedFeesRawCollateral -= fees;
	}

	function _repairAuction(address authority, uint256 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
