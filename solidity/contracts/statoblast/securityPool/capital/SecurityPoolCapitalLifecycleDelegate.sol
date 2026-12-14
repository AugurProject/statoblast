// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { OraclePriceMath } from '../../oracle/OraclePriceMath.sol';

import { RepairAuctionFees } from './RepairAuctionFees.sol';
import { SecurityPoolCapitalDelegate } from './SecurityPoolCapitalState.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { maximumHealthyPriceOf, requiredRepOf } from './SecurityPoolCapitalMath.sol';
import { ICapitalPriceExposure } from '../../interfaces/ICapitalAccounting.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';

/// @notice Capital owner operations, auction claims, price acceptance and settlement repair in the custody ledger's context.
/// @dev Direct mutations are rejected; ledger wrappers authorize owners and authenticate accounting callers.
contract SecurityPoolCapitalLifecycleDelegate is SecurityPoolCapitalDelegate {
	using SafeERC20Ops for IERC20;
	struct TakeoverPlan {
		uint256 commitment;
		uint256 debit;
		uint256 reward;
		uint256 freePrincipal;
		uint256 receiverPrincipalAttoRep;
		uint256 receiverCommitment;
		uint256 receiverMaxPrice;
		uint256 remainingMaxPrice;
	}

	/// @dev The ledger checkpoints old-price income and settles the owner first.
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

	/// @notice Record the ledger-authenticated settlement donation without changing index weights.
	function recordSettlementRepair(uint256 demand) external onlyDelegateCall {
		_requireOpen();
		require(demand >= demandAttoEth, 'Repair cannot remove demand');
		(, uint256 commitment) = commitmentIndex.totals();
		require(demand <= commitment, 'Repair exceeds underwriting commitment');
		demandAttoEth = demand;
	}

	/// @dev The ledger has authenticated the canonical feed, which validated the price (open
	/// reporting, fresh report, nonzero liquidation price), and checkpointed all old-price income.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty) external onlyDelegateCall {
		acceptedPriceEpoch = epoch;
		acceptedPrice = price;
		conservativePrice = OraclePriceMath.conservativePrice(price, uncertainty);
		liquidationPrice = OraclePriceMath.liquidationPrice(price, uncertainty);
		if (!importing && block.timestamp >= priceValidUntil) commitmentIndex.restartLiquidationClock();
		priceValidUntil = validUntil;
		// Child reports can fund the fork auction before capital activation.
		// Imported positions have no operating health history until imports seal.
		if (!importing) commitmentIndex.observeHealthy(liquidationPrice);
		emit CapitalPriceAccepted(price, validUntil);
	}

	/// @dev The ledger checkpointed fees, settled the owner and required an open universe with a fresh price.
	/// Only nondecreasing commitments reach here; an outstanding retirement fixes a smaller target and cannot enter this branch.
	function authorize(address ownerAddress, uint256 commitment, uint256 reportId, bool useReport, uint256 oldRep, uint256 oldCommitment) external onlyDelegateCall returns (uint96 id) {
		Owner storage owner = owners[ownerAddress].account;
		uint256 health = _target(owner);
		require(commitment >= minimumCommitmentAttoEth(), 'Commitment below minimum');
		id = owner.positionId;
		ICapitalPriceExposure feed = ICapitalPriceExposure(ISecurityPool(securityPool()).priceFeed(universeId()));
		if (useReport) {
			(, uint256 totalCommitment) = commitmentIndex.totals();
			(uint256 reportPrice, uint256 epoch) = feed.reportAuthorization(reportId, Math.max(demandAttoEth, totalCommitment - oldCommitment + commitment));
			require(epoch == acceptedPriceEpoch, 'Capital price epoch changed');
			owners[ownerAddress].fundingPrice = FundingPrice(Math.max(ownerConservativePrice(ownerAddress), reportPrice), epoch);
		}
		uint256 rep = owner.freeAttoRep + oldRep;
		uint256 multiplier = securityMultiplierBps();
		require(rep >= _requiredRep(ownerAddress, commitment, health, multiplier), 'Chosen health target unmet');
		totalFreeAttoRep -= owner.freeAttoRep;
		owner.freeAttoRep = 0;
		uint256 maxPrice = maximumHealthyPriceOf(rep, commitment, multiplier);
		if (id == 0) {
			id = commitmentIndex.create(ownerAddress, rep, commitment, maxPrice);
			owner.positionId = id;
		} else {
			_replaceAndClear(id, rep, commitment, maxPrice);
		}
		// Keeping the commitment adds no exposure.
		if (!useReport && commitment > oldCommitment) feed.validateExposure();
		emit CommitmentAuthorized(ownerAddress, id, rep, commitment, health);
	}

	/// @dev These owner operations run after the ledger checkpoints old income.
	function withdrawPrincipal(address ownerAddress, uint256 amount, address recipient) external onlyDelegateCall {
		require(recipient != address(0) && recipient != address(this) && amount > 0, 'Invalid capital withdrawal');
		_settleOwner(ownerAddress);
		Owner storage owner = owners[ownerAddress].account;
		uint256 free = Math.min(amount, owner.freeAttoRep);
		owner.freeAttoRep -= free;
		totalFreeAttoRep -= free;
		uint256 pledged = amount - free;
		if (pledged != 0) {
			require(owner.positionId != 0 && ownerAddress != forkAuthority(), 'Insufficient owner principal');
			_requireOpen();
			require(isPriceValid(), 'Capital price stale');
			require(commitmentIndex.eligibleCommitment(conservativePrice) >= demandAttoEth, 'Security pool backing insufficient');
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(owner.positionId);
			uint256 multiplier = securityMultiplierBps();
			require(pledged <= position.rep && position.rep - pledged >= _requiredRep(ownerAddress, position.commitment, _target(owner), multiplier), 'Owner collateral too low');
			uint256 maxPrice = maximumHealthyPriceOf(position.rep - pledged, position.commitment, multiplier);
			// A zero commitment prices at the maximum, so it also clears the liquidation.
			_replaceAndClear(owner.positionId, position.rep - pledged, position.commitment, maxPrice);
		}
		repToken().safeTransfer(recipient, amount);
		emit PrincipalWithdrawn(ownerAddress, recipient, amount);
	}

	/// @dev Pays to a recipient the owner chooses, so a token that refuses the owner
	/// cannot strand the collateral earnings.
	function claimEarnings(address ownerAddress, address recipient) external onlyDelegateCall {
		require(recipient != address(0) && recipient != address(this), 'Invalid earnings recipient');
		_settleOwner(ownerAddress);
		Owner storage owner = owners[ownerAddress].account;
		uint256 collateralFees = owner.feesAttoEth;
		owner.feesAttoEth = 0;
		_sendCollateral(recipient, collateralFees);
		emit EarningsClaimed(ownerAddress, collateralFees);
	}

	function cure(uint96 id, uint256 target, bool ownerExit) external onlyDelegateCall returns (uint256 removed) {
		// The ledger passes only the caller's own live position, never the auction cohort.
		SecurityPoolCommitmentIndex.Cure memory result = commitmentIndex.cure(id, liquidationPrice, securityMultiplierBps(), minimumCommitmentAttoEth(), demandAttoEth, target, ownerExit);
		removed = result.removed;
		_recordCure(id, result);
	}

	/// @dev The ledger has checkpointed earnings. The index applies any cure
	/// and records the penalty before returning a quote. Only after checking
	/// receiver consent and backing do we transfer the position and reconcile
	/// free REP. A failed bound reverts the cure and penalty with the transfer.
	function takeOver(address receiverOwner, bool allowUnspecifiedEpoch, uint96 id, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnRep, TakeoverBounds calldata bounds) external onlyDelegateCall returns (uint96 receiverId) {
		uint256 multiplier = securityMultiplierBps();
		uint256 minimumCommitment = minimumCommitmentAttoEth();
		(
			SecurityPoolCommitmentIndex.Cure memory cured,
			SecurityPoolCommitmentIndex.Account memory source,
			uint256 transferredCommitment,
			uint256 takeoverReward,
			uint256 sourceDebitAttoRep
		) = commitmentIndex.takeover({id: id, cohort: repairAuctionCohort.positionId, receiver: receiverOwner, requested: commitment, minimumCommitment: minimumCommitment, demand: demandAttoEth, price: liquidationPrice, repairPrice: conservativePrice, multiplier: multiplier, priceValid: isPriceValid()});
		require(takeoverReward >= minimumTakeoverReward, 'Takeover reward below minimum');
		_recordCure(id, cured);
		// A cure that alone repairs the source leaves nothing to take over.
		if (transferredCommitment == 0) return 0;
		ICapitalPriceExposure feed = ICapitalPriceExposure(ISecurityPool(securityPool()).priceFeed(universeId()));
		require(source.rep <= feed.acceptedRepExposureLimitAttoRep(), 'Accepted report REP exposure exceeded');
		_settleOwner(receiverOwner);
		Owner storage receiver = owners[receiverOwner].account;
		SecurityPoolCommitmentIndex.Account memory existing = _checkedReceiver(receiver, source.batch, bounds, allowUnspecifiedEpoch);
		TakeoverPlan memory plan;
		plan.commitment = transferredCommitment;
		plan.debit = sourceDebitAttoRep;
		plan.reward = takeoverReward;
		plan.freePrincipal = receiver.freeAttoRep;
		_checkAndPriceTransfer(plan, source, receiverOwner, existing, maximumOwnRep, multiplier, minimumCommitment, bounds);
		receiverId = _transferTakeoverPosition(id, receiver, plan, receiverOwner, minimumCommitment);
		// A fully transferred source has the maximum sentinel price.
		if (isPriceValid() && plan.remainingMaxPrice >= liquidationPrice) commitmentIndex.clearLiquidation(id);
		_reconcilePrincipal(receiver, source.owner, plan);
		emit CommitmentTakenOver(id, receiverId, plan.commitment, plan.reward);
	}

	/// @dev Price both post-transfer positions before the first index write
	/// that moves commitment. A receiver pledges all idle REP plus the reward.
	function _checkAndPriceTransfer(TakeoverPlan memory plan, SecurityPoolCommitmentIndex.Account memory source, address receiverOwner, SecurityPoolCommitmentIndex.Account memory existing, uint256 maximumOwnRep, uint256 multiplier, uint256 minimumCommitment, TakeoverBounds calldata bounds) private view {
		require(plan.freePrincipal <= maximumOwnRep, 'Receiver consent exceeded');
		plan.receiverCommitment = existing.commitment + plan.commitment;
		uint256 required = _requiredRep(receiverOwner, plan.receiverCommitment, _target(owners[receiverOwner].account), multiplier);
		plan.receiverPrincipalAttoRep = existing.rep + plan.freePrincipal + plan.reward;
		require(plan.receiverPrincipalAttoRep >= required, 'Receiver collateral insufficient');
		require(plan.receiverCommitment >= minimumCommitment, 'Receiver commitment below minimum');
		plan.remainingMaxPrice = maximumHealthyPriceOf(source.rep - plan.debit, source.commitment - plan.commitment, multiplier);
		require(plan.receiverPrincipalAttoRep <= bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit');
		require(plan.receiverCommitment <= bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit');
		plan.receiverMaxPrice = maximumHealthyPriceOf(plan.receiverPrincipalAttoRep, plan.receiverCommitment, multiplier);
	}

	/// @dev The source debit funds the reward. A full exit returns the excess
	/// to the source owner. Only idle principal enters or leaves totalFreeAttoRep.
	function _reconcilePrincipal(Owner storage receiver, address sourceOwner, TakeoverPlan memory plan) private {
		receiver.freeAttoRep -= plan.freePrincipal;
		totalFreeAttoRep -= plan.freePrincipal;
		uint256 returnedPrincipalAttoRep = plan.debit - plan.reward;
		owners[sourceOwner].account.freeAttoRep += returnedPrincipalAttoRep;
		totalFreeAttoRep += returnedPrincipalAttoRep;
	}

	/// @dev Check the signed assumptions against the settled receiver and the
	/// source cohort after curing. Only sponsored operations can omit the epoch.
	function _checkedReceiver(Owner storage receiver, uint96 sourceBatch, TakeoverBounds calldata bounds, bool allowUnspecifiedEpoch) private view returns (SecurityPoolCommitmentIndex.Account memory existing) {
		require(acceptedPriceEpoch == bounds.expectedAcceptedPriceEpoch || (bounds.expectedAcceptedPriceEpoch == 0 && allowUnspecifiedEpoch), 'Takeover price epoch changed');
		require(_target(receiver) == bounds.expectedTargetHealthFactorBps, 'Takeover owner target changed');
		require(sourceBatch == bounds.expectedSourceBatch, 'Takeover source cohort changed');
		uint96 receiverId = receiver.positionId;
		if (receiverId != 0) {
			existing = commitmentIndex.accountOf(receiverId);
			require(existing.batch == sourceBatch || existing.batch == 0, 'Receiver retirement differs');
		}
	}

	/// @dev The split or merge debits the full source amount. Immediately replace
	/// the receiver's backing with its prior REP, idle principal and reward.
	/// The caller credits any excess debit back to the source as free principal.
	function _transferTakeoverPosition(uint96 id, Owner storage receiver, TakeoverPlan memory plan, address receiverOwner, uint256 minimumCommitment) private returns (uint96 receiverId) {
		receiverId = receiver.positionId;
		if (receiverId == 0) {
			receiverId = commitmentIndex.split(id, receiverOwner, plan.debit, plan.commitment, plan.remainingMaxPrice, plan.receiverMaxPrice, minimumCommitment);
			receiver.positionId = receiverId;
		} else
			commitmentIndex.transferTo(id, receiverId, plan.debit, plan.commitment, plan.remainingMaxPrice, plan.receiverMaxPrice, minimumCommitment);
		// Balanced transfer preserved a closed cohort's commitment. This replacement only
		// adjusts collateral and therefore cannot refill that cohort.
		_replaceAndClear(receiverId, plan.receiverPrincipalAttoRep, plan.receiverCommitment, plan.receiverMaxPrice);
	}

	function _recordCure(uint96 id, SecurityPoolCommitmentIndex.Cure memory result) private {
		if (result.removed == 0) return;
		owners[result.owner].account.freeAttoRep += result.freedRep;
		totalFreeAttoRep += result.freedRep;
		emit CommitmentCured(id, result.removed);
	}

	function _requiredRep(address ownerAddress, uint256 commitment, uint256 health, uint256 multiplier) private view returns (uint256) {
		return requiredRepOf(commitment, ownerConservativePrice(ownerAddress), multiplier, health);
	}

	// Repair auction cohort and individual bid claims

	/// @dev The ledger checks fork authority before installing the cohort and
	/// checkpoints income once before each batch or takeover.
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
