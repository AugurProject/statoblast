// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUnderwriterLedger } from './SecurityPoolUnderwriterLedger.sol';
import { RepairAuctionFees } from './RepairAuctionFees.sol';
import { SecurityPoolCapitalState } from './SecurityPoolCapitalState.sol';
import { SecurityPoolCollateralCustody } from '../settlement/SecurityPoolCollateralCustody.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from './SecurityPoolCapitalMath.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { ISecurityPoolRepairAuctionCapital } from '../../interfaces/ISecurityPoolRepairAuctionCapital.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';

/// @notice Stateless capital views assembled from canonical ledger, index and auction state.
/// @dev Shared by every ledger clone of one implementation. Views do not checkpoint accounting.
contract SecurityPoolCapitalLens {
	/// @dev Liquidation and earnings describe an unclaimed winning bid's share of
	/// the unclaimed auction position. A claimed bid's lots belong to its bidder's account.
	struct RepairAuctionPosition {
		address bidder;
		uint256 principal;
		uint256 commitment;
		uint48 liquidationStarted;
		bool claimed;
		uint256 earnedRawCollateral;
	}

	struct PoolState {
		address securityPool;
		uint256 universeId;
		SecurityPoolCommitmentIndex commitmentIndex;
		address repToken;
		uint256 securityMultiplierBps;
		uint256 acceptedPrice;
		uint256 conservativePrice;
		uint256 liquidationPrice;
		uint256 acceptedPriceEpoch;
		uint48 priceValidUntil;
		bool priceValid;
		uint256 demandRawCollateral;
		uint256 totalFreeAttoRep;
		uint256 pendingCreditAttoRep;
		uint256 totalPledgedAttoRep;
		uint256 totalCommitmentRawCollateral;
		uint256 healthyCommitmentRawCollateral;
		uint96 currentBatch;
		uint96 nextBatch;
		uint96 lastPositionId;
		uint256 availableMintCapacityRawCollateral;
		uint256 forkTime;
		uint256 forkChoiceDeadline;
		uint256 forkRecapitalizationDeadline;
		bool frozen;
		bool importing;
	}
	struct OwnerState {
		SecurityPoolCapitalState.Owner account;
		SecurityPoolCommitmentIndex.Account position;
		uint256 principal;
		uint256 commitment;
		uint256 withdrawable;
		uint256 ownerConservativePrice;
		uint256 accruedFeesRawCollateral;
		bool forkChoiceExported;
		uint256 unclaimedRepairAuctionBids;
		uint48 liquidationStarted;
		uint256 liquidationElapsed;
		uint256 takeoverRewardPaidAttoRep;
		SecurityPoolCommitmentIndex.ReductionPreview reduction;
	}
	/// @notice Canonical current pool state, including usable capacity and the coordinator's fork windows.
	/// @dev No checkpoint is simulated. Healthy commitment uses the last accepted price even when priceValid is false.
	function poolState(SecurityPoolUnderwriterLedger host) external view returns (PoolState memory result) {
		result.securityPool = host.securityPool();
		result.universeId = host.universeId();
		result.commitmentIndex = host.commitmentIndex();
		require(address(result.commitmentIndex) != address(0), 'Capital not initialized');
		result.repToken = address(host.repToken());
		result.securityMultiplierBps = host.securityMultiplierBps();
		result.acceptedPrice = host.acceptedPrice();
		result.conservativePrice = host.conservativePrice();
		result.liquidationPrice = host.liquidationPrice();
		result.acceptedPriceEpoch = host.acceptedPriceEpoch();
		result.priceValidUntil = host.priceValidUntil();
		result.priceValid = host.isPriceValid();
		result.demandRawCollateral = host.demandRawCollateral();
		result.totalFreeAttoRep = host.totalFreeAttoRep();
		result.pendingCreditAttoRep = host.pendingCreditAttoRep();
		(result.totalPledgedAttoRep, result.totalCommitmentRawCollateral, result.healthyCommitmentRawCollateral) = host.totals();
		result.currentBatch = result.commitmentIndex.currentBatch();
		result.nextBatch = result.commitmentIndex.nextBatch();
		result.lastPositionId = result.commitmentIndex.lastPositionId();
		result.availableMintCapacityRawCollateral = SecurityPoolCollateralCustody(host.collateralCustody()).availableMintCapacity(result.universeId);
		ISecurityPoolForkCoordinator coordinator = ISecurityPoolForkCoordinator(host.forkAuthority());
		ISecurityPoolForkCoordinator.ForkSchedule memory schedule = coordinator.getForkSchedule(result.universeId);
		result.forkTime = schedule.forkTime;
		result.forkChoiceDeadline = schedule.choiceDeadline;
		result.forkRecapitalizationDeadline = schedule.activationDeadline;
		result.frozen = host.frozen();
		result.importing = host.importing();
	}
	/// @notice An owner's own account and lazy indexed position. Unclaimed winning bids remain separate.
	/// @dev accruedFeesRawCollateral includes only fees credited to the account or index, not future checkpoint income.
	/// Reduction readiness describes this state; execution may checkpoint matured demand first.
	function ownerState(SecurityPoolUnderwriterLedger host, address holder) external view returns (OwnerState memory result) {
		result = _ownerCollateral(host, holder);
		result.accruedFeesRawCollateral = result.account.feesRawCollateral + result.position.feesRawCollateral;
		result.forkChoiceExported = host.forkChoiceExported(holder);
		result.unclaimedRepairAuctionBids = host.unclaimedRepairAuctionBids(holder);
	}
	/// @notice Account principal and withdrawable REP in attoREP, and commitment in raw collateral.
	/// Unclaimed winning lots remain in the unclaimed auction position. Read them separately with repairAuctionPositions.
	function ownerCollateral(SecurityPoolUnderwriterLedger host, address holder) external view returns (uint256 principal, uint256 commitment, uint256 withdrawable) {
		OwnerState memory result = _ownerCollateral(host, holder);
		return (result.principal, result.commitment, result.withdrawable);
	}

	function _ownerCollateral(SecurityPoolUnderwriterLedger host, address holder) private view returns (OwnerState memory result) {
		result.account = host.ownerAccount(holder);
		SecurityPoolCommitmentIndex index = host.commitmentIndex();
		result.position = index.accountOf(result.account.positionId);
		result.ownerConservativePrice = host.ownerConservativePrice(holder);
		if (result.account.positionId != 0) {
			(result.liquidationStarted, result.takeoverRewardPaidAttoRep) = index.liquidationStatus(result.account.positionId);
			if (result.liquidationStarted != 0) result.liquidationElapsed = block.timestamp - result.liquidationStarted;
		}
		SecurityPoolCapitalState.Owner memory owner = result.account;
		SecurityPoolCommitmentIndex.Account memory position = result.position;
		if (position.batch != 0 && position.commitment != 0) result.reduction = index.previewReduction(owner.positionId, host.conservativePrice(), host.demandRawCollateral());
		result.withdrawable = owner.freeAttoRep + position.releasedRep;
		result.principal = result.withdrawable + position.rep;
		result.commitment = position.commitment;
		if (result.commitment == 0) return result;
		if ((result.reduction.status != SecurityPoolCommitmentIndex.ReductionStatus.Ready && result.liquidationStarted != 0) || host.importing() || host.forkChoiceExported(holder) || host.zoltar().getForkTime(host.universeId()) != 0 || !host.isPriceValid() || index.healthyCommitment(host.conservativePrice()) < host.demandRawCollateral()) return result;
		uint256 target = owner.targetHealthFactorBps == 0 ? SecurityPoolUtils.BPS_DENOMINATOR : owner.targetHealthFactorBps;
		uint256 withdrawalCommitment = result.commitment;
		bool queued = position.batch != 0;
		if (queued && result.reduction.status == SecurityPoolCommitmentIndex.ReductionStatus.Ready) {
			withdrawalCommitment = position.targetCommitment;
			queued = false;
		}
		uint256 required = Math.max(CapitalMath.requiredRepOf(withdrawalCommitment, result.ownerConservativePrice, host.securityMultiplierBps(), target), _bufferedRep(host, index, position.rep, withdrawalCommitment, queued));
		if (position.rep > required) result.withdrawable += position.rep - required;
	}
	/// @dev Pledge that must stay so a withdrawal leaves the safety buffer; see the ledger's withdrawPrincipal. An owner may
	/// use the pool's spare buffer unless its own reduction stays queued. Two raw units cover the pool's
	/// rounding. With nothing to spare, even the rounding dust of a partly covered pledge must stay.
	function _bufferedRep(SecurityPoolUnderwriterLedger host, SecurityPoolCommitmentIndex index, uint256 rep, uint256 commitment, bool queued) private view returns (uint256) {
		uint256 price = CapitalMath.bufferedPrice(host.conservativePrice());
		uint256 multiplier = host.securityMultiplierBps();
		uint256 retained = commitment;
		uint256 capacity = index.healthyCommitmentForNewDemand(price);
		uint256 demand = host.demandRawCollateral();
		if (!queued && (capacity > demand || demand == 0)) {
			uint256 backed = Math.min(commitment, CapitalMath.repBackedAmount(rep, multiplier, price));
			retained = Math.saturatingSub(backed, Math.saturatingSub(capacity - demand, 2));
		}
		return CapitalMath.requiredRepOf(retained, price, multiplier, SecurityPoolUtils.BPS_DENOMINATOR);
	}
	/// @notice Original principal and commitment per winning bid. Claimed bids retain
	/// that allocation and report zero earnedRawCollateral and liquidationStarted.
	/// Use ownerState for the bidder's current merged position and accrued earnings.
	function repairAuctionPositions(SecurityPoolUnderwriterLedger host, uint256[] calldata bidIds) external view returns (RepairAuctionPosition[] memory results) {
		ISecurityPoolRepairAuctionCapital auction = _repairAuction(host.forkAuthority(), host.universeId());
		(ISecurityPoolRepairAuctionCapital adapter, uint96 auctionPositionId, uint256 remainingLots, uint256 repPerLot, uint256 commitmentPerLot, , uint256 feesPerLot, uint256 feesPerLotRemainder) = host.unclaimedAuctionPosition();
		SecurityPoolCommitmentIndex index = host.commitmentIndex();
		results = new RepairAuctionPosition[](bidIds.length);
		SecurityPoolCommitmentIndex.Account memory aggregate;
		uint48 liquidationStarted;
		bool auctionPositionLoaded;
		for (uint256 slot = 0; slot < bidIds.length; slot++) {
			RepairAuctionPosition memory result = results[slot];
			ISecurityPoolRepairAuctionCapital.BidPosition memory bid = auction.bidPosition(bidIds[slot]);
			result.bidder = bid.bidder;
			result.claimed = bid.claimed;
			// Without an installed auction position no bid won any lot.
			if (address(adapter) != address(auction) || bid.filledLots == 0) continue;
			result.principal = bid.filledLots * repPerLot;
			result.commitment = bid.filledLots * commitmentPerLot;
			if (result.claimed) {
				uint96 isolated = host.isolatedBidPosition(bidIds[slot]);
				if (isolated != 0) {
					SecurityPoolCommitmentIndex.Account memory rest = index.accountOf(isolated);
					result.claimed = false;
					result.principal = rest.rep;
					result.commitment = rest.commitment;
					result.earnedRawCollateral = rest.feesRawCollateral;
					result.liquidationStarted = index.liquidationStarted(isolated);
				}
				continue;
			}
			if (!auctionPositionLoaded) {
				aggregate = index.accountOf(auctionPositionId);
				liquidationStarted = index.liquidationStarted(auctionPositionId);
				(feesPerLot, ) = RepairAuctionFees.accrue(feesPerLot, feesPerLotRemainder, aggregate.feesRawCollateral, remainingLots);
				auctionPositionLoaded = true;
			}
			result.liquidationStarted = liquidationStarted;
			result.earnedRawCollateral = RepairAuctionFees.earned(bid.filledLots, feesPerLot);
		}
	}
	function _repairAuction(address authority, uint256 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
