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
		address sourceOwner;
		uint64 epoch;
		uint256 cut;
		uint256 commitment;
		uint256 debit;
		/// @dev REP leaving the source: the receiver's reward and the reporter's fee.
		uint256 payout;
		uint256 reward;
		address reporter;
		uint256 reporterFee;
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
			require(position.rep >= _requiredRep(position.commitment, targetHealthFactorBps, securityMultiplierBps()), 'Chosen health target unmet');
		}
		owner.targetHealthFactorBps = targetHealthFactorBps;
		emit HealthTargetSet(ownerAddress, targetHealthFactorBps);
	}

	/// @dev The ledger has authenticated the canonical feed, which validated the price (open
	/// reporting, fresh report, nonzero liquidation price), checkpointed accrued fees and reserved matured claims.
	/// `reporter` funded the report. The index keeps its fee budget only if the pool is short at this price.
	function acceptPrice(uint256 price, uint48 validUntil, uint256 epoch, uint256 uncertainty, address reporter, uint256 reporterBudgetAttoRep) external onlyDelegateCall {
		acceptedPriceEpoch = epoch;
		acceptedPrice = price;
		conservativePrice = OraclePriceMath.conservativePrice(price, uncertainty);
		liquidationPrice = OraclePriceMath.liquidationPrice(price, uncertainty);
		priceValidUntil = validUntil;
		commitmentIndex.recordObservation(price, demandRawCollateral, reporter, reporterBudgetAttoRep);
		emit CapitalPriceAccepted(price, validUntil);
	}

	/// @dev The ledger checkpointed fees, settled the owner and required an open universe with a fresh price.
	/// Only nondecreasing commitments reach here; an outstanding reduction fixes a smaller target and cannot enter this branch.
	function authorize(address ownerAddress, uint256 commitment, uint256 oldRep, uint256 oldCommitment) external onlyDelegateCall returns (uint96 id) {
		Owner storage owner = owners[ownerAddress].account;
		uint256 health = _target(owner);
		require(commitment >= minimumCommitmentRawCollateral(), 'Commitment below minimum');
		id = owner.positionId;
		uint256 rep = owner.freeAttoRep + oldRep;
		uint256 multiplier = securityMultiplierBps();
		require(rep >= _requiredRep(commitment, health, multiplier), 'Chosen health target unmet');
		totalFreeAttoRep -= owner.freeAttoRep;
		owner.freeAttoRep = 0;
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, commitment, multiplier);
		if (id == 0) {
			id = commitmentIndex.create(ownerAddress, rep, commitment, maxPrice);
			owner.positionId = id;
		} else {
			commitmentIndex.updatePosition(id, rep, commitment, maxPrice);
		}
		// Keeping the commitment adds no exposure.
		if (commitment > oldCommitment) SharedPoolPriceFeed(ISecurityPool(securityPool()).priceFeed(universeId())).validateExposure();
		emit CommitmentAuthorized(ownerAddress, id, rep, commitment, health);
	}

	/// @notice Move all of an owner's free REP into the position that just received winning auction lots.
	/// @dev Free REP stays outside an already triggered auction.
	function _pledgeFreePrincipal(address ownerAddress) private {
		Owner storage owner = owners[ownerAddress].account;
		uint96 id = owner.positionId;
		if (commitmentIndex.isShort(id)) return;
		SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
		uint256 free = owner.freeAttoRep;
		uint256 rep = position.rep + free;
		uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(rep, position.commitment, securityMultiplierBps());
		owner.freeAttoRep = 0;
		totalFreeAttoRep -= free;
		commitmentIndex.updatePosition(id, rep, position.commitment, maxPrice);
		emit FreePrincipalPledged(ownerAddress, id, free, rep, position.commitment);
	}

	/// @dev These owner operations run after the ledger checkpoints old income.
	/// Free principal always leaves. Pledged principal may leave while the position still covers its own commitment one safety
	/// buffer beyond the price. The pool's buffer and queued exits are then unchanged.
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
			require(pledged <= position.rep && position.rep - pledged >= _requiredRep(position.commitment, _target(owner), multiplier), 'Owner collateral too low');
			uint256 maxPrice = CapitalMath.maximumHealthyPriceOf(position.rep - pledged, position.commitment, multiplier);
			require(maxPrice >= CapitalMath.bufferedPrice(conservativePrice), 'Withdrawal uses safety buffer');
			commitmentIndex.updatePosition(owner.positionId, position.rep - pledged, position.commitment, maxPrice);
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

	/// @dev Quote the transfer at the post-cut size after checkpointing fees.
	/// A funded fill takes the same fraction of the cut, the reward and the reporter fee.
	/// A failed receiver bound reverts the entire operation.
	function takeOver(address receiverOwner, bool allowUnspecifiedEpoch, uint96 id, TakeoverRequest calldata request) external onlyDelegateCall returns (uint96 receiverId) {
		uint256 multiplier = securityMultiplierBps();
		uint256 minimumCommitment = minimumCommitmentRawCollateral();
		TakeoverPlan memory plan = _prepareTakeover(id, receiverOwner, request, minimumCommitment, multiplier);
		_creditOwner(receiverOwner);
		Owner storage receiver = owners[receiverOwner].account;
		SecurityPoolCommitmentIndex.Account memory existing = _checkedReceiver(receiver, request.bounds, allowUnspecifiedEpoch);
		// Free REP can grow after signing, for example from a reporter fee, so any excess stays free instead of failing the takeover.
		plan.freePrincipal = Math.min(receiver.freeAttoRep, request.maximumOwnAttoRep);
		_checkAndPriceTransfer(plan, receiverOwner, existing, request, multiplier, minimumCommitment);
		// The index applies the cut, the transfer and the payout record in one step.
		receiverId = commitmentIndex.takeOver(SecurityPoolCommitmentIndex.Takeover({ sourceId: id, receiverId: receiver.positionId, receiver: receiverOwner, epoch: plan.epoch, cut: plan.cut, commitment: plan.commitment, sourceDebitAttoRep: plan.debit, sourceMaxPrice: plan.remainingMaxPrice, receiverPrincipalAttoRep: plan.receiverPrincipalAttoRep, receiverMaxPrice: plan.receiverMaxPrice, payoutAttoRep: plan.payout, reporterFeeAttoRep: plan.reporterFee }));
		receiver.positionId = receiverId;
		_reconcilePrincipal(receiver, plan.sourceOwner, plan);
		if (plan.cut != 0) emit UnbackedCommitmentRemoved(id, plan.cut);
		emit CommitmentTakenOver(id, receiverId, plan.commitment, plan.reward);
		if (plan.reporterFee != 0 && plan.reporter != receiverOwner) emit ReporterFeePaid(id, plan.reporter, plan.reporterFee);
	}

	function _prepareTakeover(uint96 id, address receiverOwner, TakeoverRequest calldata request, uint256 minimumCommitment, uint256 multiplier) private view returns (TakeoverPlan memory plan) {
		SecurityPoolCommitmentIndex.RepairSource memory source = commitmentIndex.repairSource(id, request.bounds.liquidationEpoch);
		require(source.epoch != 0, 'Adverse observation missing');
		require(request.commitment != 0 && request.commitment <= source.commitment, 'Invalid takeover commitment');
		require(id != unclaimedAuctionPosition.positionId, 'Claim an individual repair auction bid');
		plan = _planTakeover(source, receiverOwner, request.commitment, minimumCommitment, multiplier);
		require(plan.reward >= request.minimumReward, 'Takeover reward below minimum');
		plan.sourceOwner = source.owner;
		plan.epoch = source.epoch;
	}

	/// Quote against the size after a complete repair's cut. A partial fill
	/// removes the same fraction of the current cut as of the quoted commitment.
	/// Each later fill recomputes spare from the remaining deficit.
	function _planTakeover(SecurityPoolCommitmentIndex.RepairSource memory source, address receiver, uint256 requested, uint256 minimum, uint256 multiplier) private pure returns (TakeoverPlan memory plan) {
		// A covered pool needs no new underwriter. Its uncovered commitment is cut through settleFreeCut.
		require(source.spare < source.commitment - source.supported, 'Backing already covers demand');
		require(source.owner != receiver, 'Cannot take over own position');
		// The spare is below the uncovered commitment, so it bounds the cut. The cut leaves at least the minimum commitment.
		plan.cut = Math.min(source.spare, Math.saturatingSub(source.commitment, minimum));
		// A size floor may reduce the cut, but must never increase the reward.
		uint256 shortfall = CapitalMath.repairShortfall(source.rep, source.commitment - source.spare, source.price, multiplier);
		// An owner who funded the report cannot use the fee to free its own pledge.
		(uint256 fullPayout, uint256 fullReporterFee) = CapitalMath.payoutRemaining(source.rep, source.paidAttoRep, source.elapsed, shortfall, source.reporter == source.owner ? 0 : source.reporterBudgetAttoRep);
		CapitalMath.TakeoverTerms memory terms = CapitalMath.TakeoverTerms({ minimumCommitment: minimum, multiplierBps: multiplier, conservativePrice: source.price });
		uint256 fullCommitment;
		(plan.commitment, plan.payout, plan.debit, fullCommitment) = CapitalMath.quoteTakeover(source.rep, source.commitment - plan.cut, requested, fullPayout, terms);
		plan.reporter = source.reporter;
		plan.reporterFee = Math.mulDiv(fullReporterFee, plan.commitment, fullCommitment);
		// A reporter that takes over the position itself keeps the fee pledged with its reward.
		plan.reward = receiver == source.reporter ? plan.payout : plan.payout - plan.reporterFee;
		plan.cut = Math.mulDiv(plan.cut, plan.commitment, fullCommitment);
		plan.remainingMaxPrice = CapitalMath.maximumHealthyPriceOf(source.rep - plan.debit, source.commitment - plan.cut - plan.commitment, multiplier);
	}

	/// @dev Price both post-transfer positions before the first index write
	/// that moves commitment. A receiver pledges its idle REP up to its signed limit, plus the reward.
	function _checkAndPriceTransfer(TakeoverPlan memory plan, address receiverOwner, SecurityPoolCommitmentIndex.Account memory existing, TakeoverRequest calldata request, uint256 multiplier, uint256 minimumCommitment) private view {
		plan.receiverCommitment = existing.commitment + plan.commitment;
		uint256 required = _requiredRep(plan.receiverCommitment, _target(owners[receiverOwner].account), multiplier);
		plan.receiverPrincipalAttoRep = existing.rep + plan.freePrincipal + plan.reward;
		require(plan.receiverPrincipalAttoRep >= required, 'Receiver collateral insufficient');
		require(plan.receiverCommitment >= minimumCommitment, 'Receiver commitment below minimum');
		require(plan.receiverPrincipalAttoRep <= request.bounds.maximumOwnerPrincipal, 'Takeover owner principal exceeds limit');
		require(plan.receiverCommitment <= request.bounds.maximumOwnerCommitment, 'Takeover owner commitment exceeds limit');
		plan.receiverMaxPrice = CapitalMath.maximumHealthyPriceOf(plan.receiverPrincipalAttoRep, plan.receiverCommitment, multiplier);
	}

	/// @dev The source debit funds the payout. A full exit returns the excess
	/// to the source owner. Another reporter's fee becomes its withdrawable principal.
	/// Only idle principal enters or leaves totalFreeAttoRep.
	function _reconcilePrincipal(Owner storage receiver, address sourceOwner, TakeoverPlan memory plan) private {
		receiver.freeAttoRep -= plan.freePrincipal;
		totalFreeAttoRep -= plan.freePrincipal;
		uint256 returnedPrincipalAttoRep = plan.debit - plan.payout;
		owners[sourceOwner].account.freeAttoRep += returnedPrincipalAttoRep;
		uint256 separateFee = plan.payout - plan.reward;
		if (separateFee != 0) owners[plan.reporter].account.freeAttoRep += separateFee;
		totalFreeAttoRep += returnedPrincipalAttoRep + separateFee;
	}

	/// @dev Check the signed assumptions against the settled receiver. Only sponsored operations can omit the epoch.
	/// The takeover must leave the receiver fully backed, so a liquidating receiver also ends its own liquidation.
	function _checkedReceiver(Owner storage receiver, TakeoverBounds calldata bounds, bool allowUnspecifiedEpoch) private view returns (SecurityPoolCommitmentIndex.Account memory existing) {
		require(acceptedPriceEpoch == bounds.expectedAcceptedPriceEpoch || (bounds.expectedAcceptedPriceEpoch == 0 && allowUnspecifiedEpoch), 'Takeover price epoch changed');
		require(_target(receiver) == bounds.expectedTargetHealthFactorBps, 'Takeover owner target changed');
		if (receiver.positionId != 0) existing = commitmentIndex.accountOf(receiver.positionId);
		require(!existing.queued, 'Receiver reduction pending');
	}

	function _requiredRep(uint256 commitment, uint256 health, uint256 multiplier) private view returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, conservativePrice, multiplier, health);
	}

	/// @dev Permissionless claims must not combine different liquidation prices,
	/// clocks or rewards. A distressed bid with an existing owner position, or any
	/// bid whose owner position is liquidating, gets its own active leaf until a
	/// later claim can safely join the remainder.
	/// Joining an owner's position can pledge all of its free REP and enlarge a queued exit, so only the bidder
	/// (`claimant`) may cause that (#2162). A keeper needs only lots in liquidation. Those are short, and claiming
	/// short lots before a fork never pledges free REP or joins an existing position.
	function claimBid(address claimant, uint256 bidId) external onlyDelegateCall returns (uint96) {
		require(!importing, 'Auction capital unavailable');
		ISecurityPoolRepairAuctionCapital.BidPosition memory bid = _repairAuction(forkAuthority(), universeId()).claimBid(bidId);
		address bidder = bid.bidder;
		OwnerState storage state = owners[bidder];
		Owner storage account = state.account;
		uint96 isolated = isolatedBidPosition[bidId];
		if (bid.claimed && isolated == 0) return account.positionId;
		if (bid.filledLots == 0) {
			state.unclaimedRepairAuctionBids -= 1;
			return account.positionId;
		}
		require(claimant == bidder || commitmentIndex.isShort(isolated == 0 ? unclaimedAuctionPosition.positionId : isolated), 'Only the bidder can claim fully backed lots');
		_creditOwner(bidder);
		require(!state.forkChoiceExported, 'Auction bidder already exported');
		bool forked = zoltar().getForkTime(universeId()) != 0;
		// After a fork only the bidder may put short lots and backed ones in one position. A short position earns no fees,
		// so a stranger could otherwise end the bidder's share of the fees still vesting. The bidder can always merge.
		bool separate = !forked || claimant != bidder;
		uint96 source;
		uint256 principal;
		uint256 commitment;
		// Lots cannot join a short owner position unless the bidder merges them after a fork. They wait in their own
		// position, so one waiting bid never reverts a batch of other bidders' claims (#2087).
		bool ownerLiquidating = separate && account.positionId != 0 && commitmentIndex.isShort(account.positionId);
		if (isolated == 0) {
			(source, principal, commitment) = _claimWinningLots(account, bid.filledLots);
			// Lots wait if the owner is liquidating, or if distressed lots would join an existing position.
			bool mustWait = ownerLiquidating || (separate && account.positionId != 0 && commitmentIndex.isShort(source));
			if (mustWait) return _isolateBid(bidId, bidder, source, principal, commitment);
		} else {
			if (ownerLiquidating) return isolated;
			if (separate && commitmentIndex.isShort(isolated) && !_canAdoptBid(bidder, account, isolated)) return isolated;
			source = isolated;
			(principal, commitment) = _settleIsolatedBid(bidId, account, isolated);
		}
		state.unclaimedRepairAuctionBids -= 1;
		// A takeover can have emptied an isolated position, leaving only its fees to claim.
		if (commitment != 0) _joinOwnerPosition(bidder, source, principal, commitment, forked);
		emit RepairAuctionBidClaimed(bidId, bidder, account.positionId, principal, commitment);
		return account.positionId;
	}

	/// @dev The caller has excluded a liquidating primary position.
	/// Only a direct repeat claim by the bidder may use an existing
	/// position's surplus to cure a distressed bid. An empty account can adopt
	/// the leaf unchanged, preserving its auction, and then use ordinary controls.
	function _canAdoptBid(address bidder, Owner storage account, uint96 isolated) private view returns (bool) {
		if (msg.sender != bidder) return false;
		if (account.positionId == 0) return true;
		if (!isPriceValid()) return false;
		SecurityPoolCommitmentIndex.Account memory current = commitmentIndex.accountOf(account.positionId);
		SecurityPoolCommitmentIndex.Account memory bid = commitmentIndex.accountOf(isolated);
		return current.rep + bid.rep >= _requiredRep(current.commitment + bid.commitment, _target(account), securityMultiplierBps());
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
		(uint256 fees, ) = commitmentIndex.claim(isolated);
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
		require(forked || !commitmentIndex.isShort(existing), 'Liquidation active');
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
		(uint256 newFees, ) = commitmentIndex.claim(auctionPosition.positionId);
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
