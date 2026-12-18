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

/// @notice Runs owner operations, price acceptance and takeovers by delegatecall in the underwriter ledger’s storage.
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

	/// @dev The ledger has authenticated the canonical feed, which validated the price (open
	/// reporting, fresh report, nonzero liquidation price), checkpointed accrued fees and reserved matured claims.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty) external onlyDelegateCall {
		acceptedPriceEpoch = epoch;
		acceptedPrice = price;
		conservativePrice = OraclePriceMath.conservativePrice(price, uncertainty);
		liquidationPrice = OraclePriceMath.liquidationPrice(price, uncertainty);
		priceValidUntil = validUntil;
		// Child reports can fund the fork auction before capital activation.
		// Imported positions have no operating health history until imports seal.
		if (!importing) commitmentIndex.recordObservation(liquidationPrice, conservativePrice, demandRawCollateral);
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
	/// @dev Free REP stays outside an already triggered auction.
	function _pledgeFreePrincipal(address ownerAddress) private {
		Owner storage owner = owners[ownerAddress].account;
		uint96 id = owner.positionId;
		if (commitmentIndex.liquidationStarted(id) != 0) return;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		uint256 free = owner.freeAttoRep;
		uint256 rep = position.rep + free;
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, position.commitment, securityMultiplierBps());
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

	/// @dev Quote the transfer at the post-cut size after checkpointing fees.
	/// Apply the cut only if it restores backing alone or the fill completes
	/// the repair. A partial fill earns a proportional reward and defers the cut.
	/// A failed receiver bound reverts the entire operation.
	function takeOver(address receiverOwner, bool allowUnspecifiedEpoch, uint96 id, uint256 commitment, uint256 minimumTakeoverReward, uint256 maximumOwnAttoRep, TakeoverBounds calldata bounds) external onlyDelegateCall returns (uint96 receiverId) {
		uint256 multiplier = securityMultiplierBps();
		uint256 minimumCommitment = minimumCommitmentRawCollateral();
		(SecurityPoolCommitmentIndex.Account memory source, TakeoverPlan memory plan) = _prepareTakeover(id, receiverOwner, commitment, minimumCommitment, multiplier);
		require(plan.reward >= minimumTakeoverReward, 'Takeover reward below minimum');
		if (plan.commitment == 0) return 0;
		_creditOwner(receiverOwner);
		Owner storage receiver = owners[receiverOwner].account;
		SecurityPoolCommitmentIndex.Account memory existing = _checkedReceiver(receiver, source.batch, bounds, allowUnspecifiedEpoch);
		plan.freePrincipal = receiver.freeAttoRep;
		_checkAndPriceTransfer(plan, receiverOwner, existing, maximumOwnAttoRep, multiplier, minimumCommitment, bounds);
		receiverId = _transferTakeoverPosition(id, receiver, plan, receiverOwner, minimumCommitment);
		_reconcilePrincipal(receiver, source.owner, plan);
		emit CommitmentTakenOver(id, receiverId, plan.commitment, plan.reward);
	}

	/// Quote against the size after a complete repair's cut. A partial fill
	/// pays only its share of the reward and leaves all nominal spare available.
	/// Otherwise repeated small fills could use up other owners' relief.
	function _prepareTakeover(uint96 id, address receiver, uint256 requested, uint256 minimum, uint256 multiplier) private returns (SecurityPoolCommitmentIndex.Account memory source, TakeoverPlan memory plan) {
		(, uint256 repairPrice, uint256 spare, uint256 firstHour) = commitmentIndex.liquidationTerms(id);
		require(repairPrice != 0, 'Adverse observation missing');
		source = commitmentIndex.accountOf(id);
		require(requested != 0 && requested <= source.commitment, 'Invalid takeover commitment');
		require(id != unclaimedAuctionPosition.positionId, 'Claim an individual repair auction bid');
		uint256 supported = CapitalMath.repBackedAmount(source.rep, multiplier, repairPrice);
		uint256 cut = CapitalMath.removableUnbackedCommitment({ commitment: source.commitment, amountAttoRep: source.rep, supported: supported, targetCommitment: 0, minimumCommitment: minimum, spare: spare, ownerExit: false });
		uint256 outstanding = source.commitment - cut;
		bool complete;
		if (outstanding > supported) {
			require(supported >= minimum || spare < source.commitment - supported, 'Backing already covers demand');
			require(source.owner != receiver, 'Cannot take over own position');
			// Do not reward the extra commitment transferred solely to meet
			// the size floor. The guard above leaves a positive net deficit.
			uint256 shortfall = CapitalMath.repairShortfall(source.rep, source.commitment - spare, repairPrice, multiplier);
			if (firstHour == 0) firstHour = shortfall;
			uint256 unpaid = CapitalMath.vestedRewardRemaining(source.rep, commitmentIndex.takeoverRewardPaidAttoRep(id), commitmentIndex.liquidationElapsed(id), firstHour);
			// Bound the unpaid quote before scaling it once for a partial fill.
			unpaid = Math.min(unpaid, 2 * shortfall);
			CapitalMath.TakeoverTerms memory terms = CapitalMath.TakeoverTerms({ minimumCommitment: minimum, multiplierBps: multiplier, conservativePrice: repairPrice });
			(plan.commitment, plan.reward, plan.debit, complete) = CapitalMath.quoteTakeover(source.rep, outstanding, requested, unpaid, terms);
		}
		if (cut != 0 && (complete || outstanding <= supported)) {
			SecurityPoolCommitmentIndex.UnbackedRemoval memory removal = commitmentIndex.removeUnbackedCommitment({ id: id, price: repairPrice, multiplier: multiplier, minimumCommitment: minimum, demand: demandRawCollateral, targetCommitment: 0, ownerExit: false });
			_recordUnbackedRemoval(id, removal);
			source = commitmentIndex.accountOf(id);
			if (plan.commitment == 0) return (source, plan);
		}
		plan.remainingMaxPrice = CapitalMath.maximumHealthyPriceOf(source.rep - plan.debit, source.commitment - plan.commitment, multiplier);
		commitmentIndex.recordTakeover(id, plan.remainingMaxPrice, firstHour, plan.reward);
	}

	/// @dev Price both post-transfer positions before the first index write
	/// that moves commitment. A receiver pledges all idle REP plus the reward.
	function _checkAndPriceTransfer(TakeoverPlan memory plan, address receiverOwner, SecurityPoolCommitmentIndex.Account memory existing, uint256 maximumOwnAttoRep, uint256 multiplier, uint256 minimumCommitment, TakeoverBounds calldata bounds) private view {
		require(plan.freePrincipal <= maximumOwnAttoRep, 'Receiver consent exceeded');
		plan.receiverCommitment = existing.commitment + plan.commitment;
		uint256 required = _requiredRep(receiverOwner, plan.receiverCommitment, _target(owners[receiverOwner].account), multiplier);
		plan.receiverPrincipalAttoRep = existing.rep + plan.freePrincipal + plan.reward;
		require(plan.receiverPrincipalAttoRep >= required, 'Receiver collateral insufficient');
		require(plan.receiverCommitment >= minimumCommitment, 'Receiver commitment below minimum');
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
			require(commitmentIndex.liquidationStarted(receiverId) == 0, 'Liquidation active');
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
		// _checkedReceiver ruled out distress before the merge. The new
		// threshold applies from now, never to the receiver's earlier history.
		commitmentIndex.updatePosition(receiverId, plan.receiverPrincipalAttoRep, plan.receiverCommitment, plan.receiverMaxPrice);
		commitmentIndex.clearLiquidation(receiverId);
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

	/// @dev Permissionless claims must not combine different liquidation prices,
	/// clocks or rewards. A distressed bid with an existing owner position, or any
	/// bid whose owner position is liquidating, gets its own active leaf until a
	/// later claim can safely join the remainder.
	function claimBid(uint256 bidId) external onlyDelegateCall returns (uint96) {
		require(!importing, 'Auction capital unavailable');
		ISecurityPoolRepairAuctionCapital.BidPosition memory bid = _repairAuction(forkAuthority(), universeId()).claimBid(bidId);
		address bidder = bid.bidder;
		require(bidder != address(0), 'Auction bid missing');
		OwnerState storage state = owners[bidder];
		Owner storage account = state.account;
		uint96 isolated = isolatedBidPosition[bidId];
		if (bid.claimed && isolated == 0) return account.positionId;
		if (bid.filledLots == 0) {
			state.unclaimedRepairAuctionBids -= 1;
			return account.positionId;
		}
		_creditOwner(bidder);
		require(!state.forkChoiceExported, 'Auction bidder already exported');
		bool forked = zoltar().getForkTime(universeId()) != 0;
		uint96 source;
		uint256 principal;
		uint256 commitment;
		// Lots cannot join a liquidating owner position before a fork. They wait in their own
		// position, so one waiting bid never reverts a batch of other bidders' claims (#2087).
		bool ownerLiquidating = !forked && account.positionId != 0 && commitmentIndex.liquidationStarted(account.positionId) != 0;
		if (isolated == 0) {
			(source, principal, commitment) = _claimWinningLots(account, bid.filledLots);
			// Lots wait if the owner is liquidating, or if distressed lots would join an existing position.
			bool mustWait = ownerLiquidating || (!forked && account.positionId != 0 && commitmentIndex.liquidationStarted(source) != 0);
			if (mustWait) return _isolateBid(bidId, bidder, source, principal, commitment);
		} else {
			if (ownerLiquidating) return isolated;
			if (!forked && commitmentIndex.liquidationStarted(isolated) != 0 && !_canAdoptBid(bidder, account, isolated)) return isolated;
			source = isolated;
			(principal, commitment) = _settleIsolatedBid(bidId, account, isolated);
		}
		state.unclaimedRepairAuctionBids -= 1;
		// A takeover can have emptied an isolated position, leaving only its fees to claim.
		if (commitment != 0) _joinOwnerPosition(bidder, source, principal, commitment, forked);
		emit RepairAuctionBidClaimed(bidId, bidder, account.positionId, principal, commitment);
		return account.positionId;
	}

	/// @dev Only a direct repeat claim by the bidder may use an existing
	/// position's surplus to cure a distressed bid. An empty account can adopt
	/// the leaf unchanged, preserving its auction, and then use ordinary controls.
	function _canAdoptBid(address bidder, Owner storage account, uint96 isolated) private view returns (bool) {
		if (msg.sender != bidder) return false;
		if (account.positionId == 0) return true;
		if (!isPriceValid()) return false;
		SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(account.positionId);
		SecurityPoolCommitmentIndex.Account memory bid = commitmentIndex.accountOf(isolated);
		return current.rep + bid.rep >= _requiredRep(bidder, current.commitment + bid.commitment, _target(account), securityMultiplierBps());
	}

	/// @dev Debit a bid's lots and fees from the unclaimed auction position, which still holds the backing.
	function _claimWinningLots(Owner storage account, uint256 filledLots) private returns (uint96 source, uint256 principal, uint256 commitment) {
		UnclaimedAuctionPosition storage auctionPosition = unclaimedAuctionPosition;
		account.feesRawCollateral += _claimAuctionPositionFees(auctionPosition, filledLots);
		auctionPosition.remainingLots -= filledLots;
		return (auctionPosition.positionId, filledLots * auctionPosition.repPerLot, filledLots * auctionPosition.commitmentPerLot);
	}

	/// @dev Keep lots separate while the bidder or the lots are in liquidation.
	function _isolateBid(uint256 bidId, address bidder, uint96 source, uint256 principal, uint256 commitment) private returns (uint96 isolated) {
		isolated = commitmentIndex.moveRepairAuctionShare(source, bidder, 0, principal, commitment, 0);
		isolatedBidPosition[bidId] = isolated;
		emit RepairAuctionBidIsolated(bidId, bidder, isolated);
	}

	/// @dev Collect an isolated position's fees and return what its auction left there.
	function _settleIsolatedBid(uint256 bidId, Owner storage account, uint96 isolated) private returns (uint256 principal, uint256 commitment) {
		SecurityPoolCommitmentIndex.Account memory remainder = commitmentIndex.accountOf(isolated);
		(, uint256 fees, ) = commitmentIndex.claim(isolated);
		account.feesRawCollateral += fees;
		delete isolatedBidPosition[bidId];
		return (remainder.rep, remainder.commitment);
	}

	/// @dev Merge a bid's backing into its owner's position. An owner without one adopts an isolated
	/// position as it stands; lots from the unclaimed auction position open a new position.
	function _joinOwnerPosition(address bidder, uint96 source, uint256 principal, uint256 commitment, bool forked) private {
		Owner storage account = owners[bidder].account;
		uint96 existing = account.positionId;
		// Invariant guard: before a fork, claimBid already parks lots aimed at a liquidating owner
		// position, so this cannot fail. It keeps a future caller from merging into a live auction.
		require(forked || commitmentIndex.liquidationStarted(existing) == 0, 'Liquidation active');
		if (existing == 0 && source != unclaimedAuctionPosition.positionId) {
			account.positionId = source;
		} else {
			SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(existing);
			uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(current.rep + principal, current.commitment + commitment, securityMultiplierBps());
			account.positionId = commitmentIndex.moveRepairAuctionShare(source, bidder, existing, principal, commitment, maxPrice);
		}
		if (account.freeAttoRep != 0 && !forked) _pledgeFreePrincipal(bidder);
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

	function _repairAuction(address authority, uint248 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
