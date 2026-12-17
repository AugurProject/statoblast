// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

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

/// @notice Runs owner operations, price acceptance and collateral top-ups by delegatecall in the underwriter ledger’s storage.
/// @dev Direct mutations are rejected; ledger wrappers authorize owners and authenticate accounting callers.
contract SecurityPoolUnderwriterOperationsDelegate is SecurityPoolCapitalState {
	using SafeERC20Ops for IERC20;

	address public immutable implementation = address(this);
	modifier onlyDelegateCall() {
		require(address(this) != implementation, 'Only capital delegatecall');
		_;
	}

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

	/// @notice Record the ledger-authenticated settlement donation without changing index weights.
	function setDemandAfterTopUp(uint256 newDemandRawCollateral) external onlyDelegateCall {
		_requireOpen();
		require(newDemandRawCollateral >= demandRawCollateral, 'Repair cannot remove demand');
		(, uint256 commitment) = commitmentIndex.totals();
		require(newDemandRawCollateral <= commitment, 'Repair exceeds underwriting commitment');
		demandRawCollateral = newDemandRawCollateral;
	}

	/// @dev The ledger has authenticated the canonical feed, which validated the price (open
	/// reporting, fresh report, nonzero liquidation price), and checkpointed accrued fees.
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
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, commitment, multiplier);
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

	/// @notice Move all of an owner's free REP into the position that just received winning auction lots.
	/// @dev The ledger has settled the owner and requires an unforked universe. Like a deposit, the REP must
	/// fully rescue a liquidating position; otherwise it stays free instead of funding a takeover reward.
	function pledgeFreePrincipal(address ownerAddress) external onlyDelegateCall {
		Owner storage owner = owners[ownerAddress].account;
		uint96 id = owner.positionId;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		uint256 free = owner.freeAttoRep;
		uint256 rep = position.rep + free;
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, position.commitment, securityMultiplierBps());
		if (position.maxHealthyPrice < liquidationPrice && maxPrice < conservativePrice) return;
		owner.freeAttoRep = 0;
		totalFreeAttoRep -= free;
		_replaceAndClear(id, rep, position.commitment, maxPrice);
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
			require(commitmentIndex.healthyCommitment(conservativePrice) >= demandRawCollateral, 'Security pool backing insufficient');
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(owner.positionId);
			uint256 multiplier = securityMultiplierBps();
			require(pledged <= position.rep && position.rep - pledged >= _requiredRep(ownerAddress, position.commitment, _target(owner), multiplier), 'Owner collateral too low');
			uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(position.rep - pledged, position.commitment, multiplier);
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
		_creditOwner(ownerAddress);
		Owner storage owner = owners[ownerAddress].account;
		uint256 collateralFees = owner.feesRawCollateral;
		owner.feesRawCollateral = 0;
		_sendCollateral(recipient, collateralFees);
		emit EarningsClaimed(ownerAddress, collateralFees);
	}

	function removeUnbackedCommitment(uint96 id, uint256 targetCommitment, bool ownerExit) external onlyDelegateCall returns (uint256 removed) {
		// The ledger passes only the caller's own live position, never the unclaimed auction position.
		SecurityPoolCommitmentIndex.UnbackedRemoval memory result = commitmentIndex.removeUnbackedCommitment(id, liquidationPrice, securityMultiplierBps(), minimumCommitmentRawCollateral(), demandRawCollateral, targetCommitment, ownerExit);
		removed = result.removed;
		_recordUnbackedRemoval(id, result);
	}

	/// @dev The ledger has checkpointed earnings. The index first removes
	/// unbacked commitment within spare capacity and records the takeover reward before
	/// returning a quote. Only after checking receiver consent and backing do we
	/// transfer the position and reconcile free REP. A failed bound
	/// reverts the removal and reward record with the transfer.
	function takeOver(address receiverOwner, bool allowUnspecifiedEpoch, uint96 id, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnAttoRep, TakeoverBounds calldata bounds) external onlyDelegateCall returns (uint96 receiverId) {
		uint256 multiplier = securityMultiplierBps();
		uint256 minimumCommitment = minimumCommitmentRawCollateral();
		(SecurityPoolCommitmentIndex.UnbackedRemoval memory removal, SecurityPoolCommitmentIndex.Account memory source, uint256 transferredCommitment, uint256 takeoverReward, uint256 sourceDebitAttoRep) = commitmentIndex.takeover({ id: id, auctionPositionId: unclaimedAuctionPosition.positionId, receiver: receiverOwner, requested: commitment, minimumCommitment: minimumCommitment, demand: demandRawCollateral, liquidationPrice: liquidationPrice, conservativePrice: conservativePrice, multiplier: multiplier });
		require(takeoverReward >= minimumTakeoverReward, 'Takeover reward below minimum');
		_recordUnbackedRemoval(id, removal);
		// A removal that alone repairs the source leaves nothing to take over.
		if (transferredCommitment == 0) return 0;
		_creditOwner(receiverOwner);
		Owner storage receiver = owners[receiverOwner].account;
		SecurityPoolCommitmentIndex.Account memory existing = _checkedReceiver(receiver, source.batch, bounds, allowUnspecifiedEpoch);
		TakeoverPlan memory plan;
		plan.commitment = transferredCommitment;
		plan.debit = sourceDebitAttoRep;
		plan.reward = takeoverReward;
		plan.freePrincipal = receiver.freeAttoRep;
		_checkAndPriceTransfer(plan, source, receiverOwner, existing, maximumOwnAttoRep, multiplier, minimumCommitment, bounds);
		receiverId = _transferTakeoverPosition(id, receiver, plan, receiverOwner, minimumCommitment);
		// A fully transferred source has the maximum sentinel price.
		if (plan.remainingMaxPrice >= liquidationPrice) commitmentIndex.clearLiquidation(id);
		_reconcilePrincipal(receiver, source.owner, plan);
		emit CommitmentTakenOver(id, receiverId, plan.commitment, plan.reward);
	}

	/// @dev Price both post-transfer positions before the first index write
	/// that moves commitment. A receiver pledges all idle REP plus the reward.
	function _checkAndPriceTransfer(TakeoverPlan memory plan, SecurityPoolCommitmentIndex.Account memory source, address receiverOwner, SecurityPoolCommitmentIndex.Account memory existing, uint256 maximumOwnAttoRep, uint256 multiplier, uint256 minimumCommitment, TakeoverBounds calldata bounds) private view {
		require(plan.freePrincipal <= maximumOwnAttoRep, 'Receiver consent exceeded');
		plan.receiverCommitment = existing.commitment + plan.commitment;
		uint256 required = _requiredRep(receiverOwner, plan.receiverCommitment, _target(owners[receiverOwner].account), multiplier);
		plan.receiverPrincipalAttoRep = existing.rep + plan.freePrincipal + plan.reward;
		require(plan.receiverPrincipalAttoRep >= required, 'Receiver collateral insufficient');
		require(plan.receiverCommitment >= minimumCommitment, 'Receiver commitment below minimum');
		plan.remainingMaxPrice = CapitalMath.maximumHealthyPriceOf(source.rep - plan.debit, source.commitment - plan.commitment, multiplier);
		require(plan.receiverPrincipalAttoRep <= bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit');
		require(plan.receiverCommitment <= bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit');
		plan.receiverMaxPrice = CapitalMath.maximumHealthyPriceOf(plan.receiverPrincipalAttoRep, plan.receiverCommitment, multiplier);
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
	/// source batch after removing unbacked commitment. Only sponsored operations
	/// can omit the epoch.
	function _checkedReceiver(Owner storage receiver, uint96 sourceBatch, TakeoverBounds calldata bounds, bool allowUnspecifiedEpoch) private view returns (SecurityPoolCommitmentIndex.Account memory existing) {
		require(acceptedPriceEpoch == bounds.expectedAcceptedPriceEpoch || (bounds.expectedAcceptedPriceEpoch == 0 && allowUnspecifiedEpoch), 'Takeover price epoch changed');
		require(_target(receiver) == bounds.expectedTargetHealthFactorBps, 'Takeover owner target changed');
		require(sourceBatch == bounds.expectedSourceBatch, 'Takeover source batch changed');
		uint96 receiverId = receiver.positionId;
		if (receiverId != 0) {
			existing = commitmentIndex.accountOf(receiverId);
			require(existing.batch == sourceBatch || existing.batch == 0, 'Receiver reduction differs');
		}
	}

	/// @dev The split or merge debits the full source amount. Immediately replace
	/// the receiver's backing with its prior REP, idle principal and reward.
	/// The caller credits any excess debit back to the source as free principal.
	function _transferTakeoverPosition(uint96 id, Owner storage receiver, TakeoverPlan memory plan, address receiverOwner, uint256 minimumCommitment) private returns (uint96 receiverId) {
		receiverId = receiver.positionId;
		if (receiverId == 0) {
			receiverId = commitmentIndex.transferToNewPosition(id, receiverOwner, plan.debit, plan.commitment, plan.remainingMaxPrice, plan.receiverMaxPrice, minimumCommitment);
			receiver.positionId = receiverId;
		} else {
			commitmentIndex.transferToExistingPosition(id, receiverId, plan.debit, plan.commitment, plan.remainingMaxPrice, plan.receiverMaxPrice, minimumCommitment);
		}
		// Balanced transfer preserved a closed batch's commitment. This replacement only
		// adjusts collateral and therefore cannot refill that batch.
		_replaceAndClear(receiverId, plan.receiverPrincipalAttoRep, plan.receiverCommitment, plan.receiverMaxPrice);
	}

	function _recordUnbackedRemoval(uint96 id, SecurityPoolCommitmentIndex.UnbackedRemoval memory result) private {
		if (result.removed == 0) return;
		owners[result.owner].account.freeAttoRep += result.freedRep;
		totalFreeAttoRep += result.freedRep;
		emit UnbackedCommitmentRemoved(id, result.removed);
	}

	function _requiredRep(address ownerAddress, uint256 commitment, uint256 health, uint256 multiplier) private view returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, ownerConservativePrice(ownerAddress), multiplier, health);
	}
}
