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
	/// @dev Earnings describe an unclaimed winning bid's share of the unclaimed auction position.
	/// A claimed bid's lots belong to its bidder's account.
	struct RepairAuctionPosition {
		address bidder;
		uint256 principal;
		uint256 commitment;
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
		uint256 acceptedPriceEpoch;
		uint48 priceValidUntil;
		bool priceValid;
		uint256 demandRawCollateral;
		uint256 totalFreeAttoRep;
		uint256 pendingCreditAttoRep;
		uint256 totalPledgedAttoRep;
		uint256 totalCommitmentRawCollateral;
		uint256 coveredCommitmentRawCollateral;
		uint48 feesEarnedUntil;
		uint96 currentBatch;
		uint96 nextBatch;
		uint96 lastPositionId;
		uint256 availableMintCapacityRawCollateral;
		uint256 forkTime;
		uint256 forkChoiceDeadline;
		uint256 forkPricingDeadline;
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
		uint256 coveredCommitment;
		SecurityPoolCommitmentIndex.ReductionPreview reduction;
	}
	/// @notice Canonical current pool state, including usable capacity and the coordinator's fork windows.
	/// @dev No checkpoint is simulated. Covered commitment uses the last accepted price even when priceValid is false.
	function poolState(SecurityPoolUnderwriterLedger host) external view returns (PoolState memory result) {
		result.securityPool = host.securityPool();
		result.universeId = host.universeId();
		result.commitmentIndex = host.commitmentIndex();
		require(address(result.commitmentIndex) != address(0), 'Capital not initialized');
		result.repToken = address(host.repToken());
		result.securityMultiplierBps = host.securityMultiplierBps();
		result.acceptedPrice = host.acceptedPrice();
		result.conservativePrice = host.conservativePrice();
		result.acceptedPriceEpoch = host.acceptedPriceEpoch();
		result.priceValidUntil = host.priceValidUntil();
		result.priceValid = host.isPriceValid();
		result.demandRawCollateral = host.demandRawCollateral();
		result.totalFreeAttoRep = host.totalFreeAttoRep();
		result.pendingCreditAttoRep = host.pendingCreditAttoRep();
		(result.totalPledgedAttoRep, result.totalCommitmentRawCollateral, result.coveredCommitmentRawCollateral) = host.totals();
		result.feesEarnedUntil = host.feesEarnedUntil();
		result.currentBatch = result.commitmentIndex.currentBatch();
		result.nextBatch = result.commitmentIndex.nextBatch();
		result.lastPositionId = result.commitmentIndex.lastPositionId();
		result.availableMintCapacityRawCollateral = SecurityPoolCollateralCustody(host.collateralCustody()).availableMintCapacity(result.universeId);
		ISecurityPoolForkCoordinator coordinator = ISecurityPoolForkCoordinator(host.forkAuthority());
		ISecurityPoolForkCoordinator.ForkSchedule memory schedule = coordinator.getForkSchedule(result.universeId);
		result.forkTime = schedule.forkTime;
		result.forkChoiceDeadline = schedule.choiceDeadline;
		result.forkPricingDeadline = schedule.pricingDeadline;
		result.forkRecapitalizationDeadline = schedule.activationDeadline;
		result.frozen = host.frozen();
		result.importing = host.importing();
	}
	/// @notice An owner's own account and lazy indexed position. Unclaimed winning bids remain separate.
	/// @dev accruedFeesRawCollateral includes only fees credited to the account or index, not future checkpoint income.
	/// Reduction readiness describes this state; execution may checkpoint matured demand first.
	function ownerState(SecurityPoolUnderwriterLedger host, address holder) external view returns (OwnerState memory result) {
		result.account = host.ownerAccount(holder);
		SecurityPoolCommitmentIndex index = host.commitmentIndex();
		result.position = index.accountOf(result.account.positionId);
		result.ownerConservativePrice = host.ownerConservativePrice(holder);
		(result.principal, result.commitment, result.withdrawable, result.reduction) = _collateral(host, holder, index, result.account, result.position, result.ownerConservativePrice);
		result.accruedFeesRawCollateral = result.account.feesRawCollateral + result.position.feesRawCollateral;
		result.forkChoiceExported = host.forkChoiceExported(holder);
		result.unclaimedRepairAuctionBids = host.unclaimedRepairAuctionBids(holder);
		result.coveredCommitment = _covered(host, index, result.position);
	}
	/// @dev The part of the position's commitment that earns fees and supports sales at the last accepted price; zero before the first price,
	/// when all commitment earns fees and none supports sales.
	function _covered(SecurityPoolUnderwriterLedger host, SecurityPoolCommitmentIndex index, SecurityPoolCommitmentIndex.Account memory position) private view returns (uint256) {
		uint256 price = host.conservativePrice();
		if (price == 0) return 0;
		if (position.maxHealthyPrice >= price) return position.commitment;
		return Math.min(position.commitment, CapitalMath.repBackedAmount(position.rep, index.securityMultiplierBps(), price));
	}
	/// @notice Account principal and withdrawable REP in attoREP, and commitment in raw collateral.
	/// Unclaimed winning lots remain in the unclaimed auction position. Read them separately with repairAuctionPositions.
	function ownerCollateral(SecurityPoolUnderwriterLedger host, address holder) external view returns (uint256 principal, uint256 commitment, uint256 withdrawable) {
		SecurityPoolCapitalState.Owner memory owner = host.ownerAccount(holder);
		SecurityPoolCommitmentIndex index = host.commitmentIndex();
		(principal, commitment, withdrawable, ) = _collateral(host, holder, index, owner, index.accountOf(owner.positionId), host.ownerConservativePrice(holder));
	}
	function _collateral(SecurityPoolUnderwriterLedger host, address holder, SecurityPoolCommitmentIndex index, SecurityPoolCapitalState.Owner memory owner, SecurityPoolCommitmentIndex.Account memory position, uint256 ownerPrice) private view returns (uint256 principal, uint256 commitment, uint256 withdrawable, SecurityPoolCommitmentIndex.ReductionPreview memory reduction) {
		if (position.batch != 0 && position.commitment != 0) reduction = index.previewReduction(owner.positionId, host.conservativePrice(), host.demandRawCollateral());
		withdrawable = owner.freeAttoRep + position.releasedRep;
		principal = withdrawable + position.rep;
		commitment = position.commitment;
		if (commitment == 0) return (principal, 0, principal, reduction);
		if (host.importing() || host.forkChoiceExported(holder) || host.zoltar().getForkTime(host.universeId()) != 0 || !host.isPriceValid()) return (principal, commitment, withdrawable, reduction);
		uint256 target = owner.targetHealthFactorBps == 0 ? SecurityPoolUtils.BPS_DENOMINATOR : owner.targetHealthFactorBps;
		uint256 withdrawalCommitment = commitment;
		if (position.batch != 0 && reduction.status == SecurityPoolCommitmentIndex.ReductionStatus.Ready) withdrawalCommitment -= position.commitment - position.targetCommitment;
		uint256 required = CapitalMath.requiredRepOf(withdrawalCommitment, ownerPrice, host.securityMultiplierBps(), target);
		if (position.rep > required) withdrawable += position.rep - required;
	}
	/// @notice Original principal and commitment per winning bid. Claimed bids retain
	/// that allocation and report zero earnedRawCollateral.
	/// Use ownerState for the bidder's current merged position and accrued earnings.
	function repairAuctionPositions(SecurityPoolUnderwriterLedger host, uint256[] calldata bidIds) external view returns (RepairAuctionPosition[] memory results) {
		ISecurityPoolRepairAuctionCapital auction = _repairAuction(host.forkAuthority(), host.universeId());
		(ISecurityPoolRepairAuctionCapital adapter, uint96 auctionPositionId, uint256 remainingLots, uint256 repPerLot, uint256 commitmentPerLot, , uint256 feesPerLot, uint256 feesPerLotRemainder) = host.unclaimedAuctionPosition();
		SecurityPoolCommitmentIndex index = host.commitmentIndex();
		results = new RepairAuctionPosition[](bidIds.length);
		SecurityPoolCommitmentIndex.Account memory aggregate;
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
			if (result.claimed) continue;
			if (!auctionPositionLoaded) {
				aggregate = index.accountOf(auctionPositionId);
				(feesPerLot, ) = RepairAuctionFees.accrue(feesPerLot, feesPerLotRemainder, aggregate.feesRawCollateral, remainingLots);
				auctionPositionLoaded = true;
			}
			result.earnedRawCollateral = RepairAuctionFees.earned(bid.filledLots, feesPerLot);
		}
	}
	function _repairAuction(address authority, uint256 universe) private view returns (ISecurityPoolRepairAuctionCapital auction) {
		auction = ISecurityPoolForkCoordinator(authority).repairAuctions(universe);
		require(address(auction) != address(0), 'Auction capital unavailable');
	}
}
