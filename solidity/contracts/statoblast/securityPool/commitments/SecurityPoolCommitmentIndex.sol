// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolPriceHistory } from './SecurityPoolPriceHistory.sol';
import { SecurityPoolCapitalModule } from '../capital/SecurityPoolCapitalModule.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';

interface IUnderwriterDemand {
	function demandRawCollateral() external view returns (uint256);
}

/// @notice Security pool-owned collateral, commitment, fee and reduction accounting.
/// @dev The controller settles time and prices before mutations and owns token
/// custody. Keys are exact uint256 health thresholds followed by unique uint96
/// position IDs. Balanced paths depend on live positions, never price-key entropy.
/// Batch zero holds active positions. The current reduction batch is closed to
/// new requests, which enter the next batch. A reservation tracks the reduction
/// requested when a position reduces to its target commitment.
contract SecurityPoolCommitmentIndex is SecurityPoolCommitmentTree, SecurityPoolCapitalModule {
	// The same position has three independent orderings:
	// - Price trees route fees and measure capacity across active, current and next batches.
	// - Queue order reserves reductions across both reduction batches, even after a price rekey.
	// - Observation intervals locate the first adverse price after a position change.
	// Detach before changing a leaf. _reinsert reconciles its batch and queue reservation.
	using SecurityPoolPriceHistory for SecurityPoolPriceHistory.History;

	uint256 private constant REDUCTION_TREE_ROOT = uint256(1) << 64;

	uint64 private lastReductionOrder;
	mapping(uint96 => uint64) public reductionOrder;
	mapping(uint96 positionId => uint256 reduction) private reservedReduction;
	mapping(uint256 order => uint256 total) private reservedByOrderTree;
	bool public importsOpen;
	uint64 public latestObservationEpoch;
	uint64 private shortageStart;
	uint64 private reserveBucket;
	uint256 private currentHigh;
	uint256 private previousHigh;
	uint256 public reservePrice;
	uint256 private constant RESERVE_WINDOW = 2 hours;
	uint256 public constant LIQUIDATION_AUCTION_DURATION = CapitalMath.LIQUIDATION_AUCTION_DURATION;

	// The range tree owns the price pair. Only timestamps need a separate lookup.
	SecurityPoolPriceHistory.History private liquidationPrices;
	mapping(uint64 epoch => uint48 timestamp) private observedAt;
	mapping(uint96 positionId => uint256 amountAttoRep) private rewardsPaid;

	struct UnbackedRemoval {
		uint256 removed;
		uint256 freedRep;
		address owner;
	}

	struct Reduction {
		uint256 rep;
		uint256 commitment;
	}

	enum ReductionStatus {
		NoRequest,
		ImportsOpen,
		DemandExceedsHealthy,
		EarlierRequests,
		InsufficientSpare,
		Ready,
		Liquidating
	}

	struct ReductionPreview {
		ReductionStatus status;
		uint96 effectiveCurrentBatch;
		uint256 healthyCommitment;
		uint256 spareCommitment;
		uint256 queuedAheadCommitment;
		uint256 commitmentReduction;
		uint256 releasedRep;
	}

	modifier operational() {
		require(!importsOpen, 'Commitment imports are open');
		_;
	}

	/// @dev An index clone binds only its underwriter ledger.
	function _bindingWords() internal pure override returns (uint256) {
		return 1;
	}

	/// @dev The bound underwriter ledger initializes its fresh clone once, in the transaction that creates it.
	function initialize(uint256 multiplier, uint256 minimum) external onlyUnderwriterLedger {
		require(nextBatch == 0, 'Commitment index initialized');
		backingMultiplierBps = multiplier;
		minimumPosition = minimum;
		nextBatch = 1;
	}

	/// @dev Only a newly created child ledger can initialize imported batches.
	/// Opening the child requires sealImports; sealed batches cannot reopen.
	function initBatches(uint96 currentId, uint96 nextId) external onlyUnderwriterLedger {
		require(nextBatch == 1 && lastPositionId == 0, 'Commitment imports already initialized');
		require(currentId != 0 && currentId < nextId, 'Invalid imported batches');
		currentBatch = currentId;
		nextBatch = nextId;
		importsOpen = true;
	}

	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 maxHealthyPrice, uint96 batch, uint256 targetCommitment, uint64 order) external onlyUnderwriterLedger returns (uint96) {
		require(importsOpen, 'Commitment imports are sealed');
		require(batch == ACTIVE_BATCH || batch == currentBatch || batch == nextBatch, 'Unknown imported batch');
		require(targetCommitment < commitment && (batch != ACTIVE_BATCH || targetCommitment == 0), 'Invalid imported reduction target');
		return _create(owner, batch, rep, commitment, maxHealthyPrice, targetCommitment, order);
	}

	function sealImports(uint96 unclaimed, uint256 commitmentPerLot) external onlyUnderwriterLedger {
		require(importsOpen, 'Commitment imports are sealed');
		auctionId = unclaimed;
		lotSize = commitmentPerLot;
		importsOpen = false;
	}

	/// @dev New commitments always start active. The controller limits the live
	/// slots per owner and checks collateral and desired health.
	function create(address owner, uint256 rep, uint256 commitment, uint256 maxHealthyPrice) external onlyUnderwriterLedger operational returns (uint96) {
		return _create(owner, ACTIVE_BATCH, rep, commitment, maxHealthyPrice, 0, 0);
	}

	/// @dev A closed reduction batch may shrink or gain collateral, never gain commitment, preserving reduction priority.
	function updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 maxHealthyPrice) public onlyUnderwriterLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(!leaf.released && leaf.commitment != 0, 'Position is not live');
		if (position.batch == currentBatch && currentBatch != 0) require(commitment <= leaf.commitment, 'Closed reduction commitment cannot increase');
		_detach(position.batch, position.node);
		leaf.rep = rep;
		leaf.commitment = commitment;
		leaf.lowestMaxHealthyPrice = maxHealthyPrice;
		if (commitment == 0) require(rep == 0, 'Uncommitted REP must leave index');
		_reinsert(position);
	}

	/// @dev Fees remain attached to the old owner. The receiver gets a fresh ID
	/// in precisely the source batch; its insertion is balanced by source removal.
	/// Each position uses its supplied post-split health price. The receiver can inherit
	/// the portion of the target above the source's new commitment, subject to the minimum.
	function transferToNewPosition(uint96 id, address receiver, uint256 rep, uint256 commitment, uint256 remainingMaxPrice, uint256 receiverMaxPrice, uint256 minimumCommitment) external onlyUnderwriterLedger operational returns (uint96 receiverId) {
		_touch(id);
		Position storage source = positions[id];
		Node storage leaf = nodes[source.node];
		require(!leaf.released && commitment != 0 && commitment <= leaf.commitment && rep <= leaf.rep, 'Invalid commitment transfer');
		require(commitment != leaf.commitment || rep == leaf.rep, 'Residual REP has no commitment');
		uint96 batch = source.batch;
		_detach(source.batch, source.node);
		_debitSource(leaf, rep, commitment, remainingMaxPrice);
		uint256 receiverTarget = _takeExcessTarget(leaf);
		// A residual target below the economic minimum becomes a full exit (#1563).
		if (receiverTarget < minimumCommitment) receiverTarget = 0;
		_reinsert(source);
		receiverId = _create(receiver, batch, rep, commitment, receiverMaxPrice, receiverTarget, 0);
	}

	/// @notice Move an exact share of the active unclaimed auction position into a new or existing owner position; the controller handles custody and past fees.
	/// A split inherits the bid's observation boundary. The ledger admits
	/// merges after recovery, on a fully backed bidder cure, or after a fork.
	function moveRepairAuctionShare(uint96 id, address owner, uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) external onlyUnderwriterLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(source.batch == ACTIVE_BATCH && !from.released && from.commitment != 0, 'Auction position is not active');
		require(rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment, 'Invalid auction commitment split');
		require(Math.mulDiv(from.rep, commitment, from.commitment) == rep && mulmod(from.rep, commitment, from.commitment) == 0, 'Auction split must be proportional');
		_detach(ACTIVE_BATCH, source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source);
		if (receiverId == 0) {
			receiverId = _create(owner, ACTIVE_BATCH, rep, commitment, from.lowestMaxHealthyPrice, 0, 0);
			positions[receiverId].lastRestoredHealthyEpoch = source.lastRestoredHealthyEpoch;
		} else {
			_mergeAuctionShare(receiverId, rep, commitment, receiverMaxPrice);
		}
		return receiverId;
	}

	/// @dev A merge keeps the receiver's history, independent of the auction position, and ends its
	/// auction. Before a fork a liquidating receiver never merges; after one, a funded remainder's
	/// pinned auction ends like an unfunded one (#2092). A queued receiver keeps the same reduction by retaining all new lots.
	function _mergeAuctionShare(uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) private {
		_touch(receiverId);
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		require(!to.released && to.commitment != 0, 'Position is not live');
		_resolveAt(receiverId);
		_detach(receiver.batch, receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		if (receiver.batch != ACTIVE_BATCH) to.targetCommitment += commitment;
		_reinsert(receiver);
	}

	/// @dev Supports an existing receiver slot without refreshing reduction
	/// priority for the source. Both old fee entitlements stay with their respective
	/// owners. The positions use post-transfer health prices. A queued receiver can
	/// inherit the portion of the target above the source's new commitment.
	function transferToExistingPosition(uint96 sourceId, uint96 receiverId, uint256 rep, uint256 commitment, uint256 sourceMaxPrice, uint256 receiverMaxPrice, uint256 minimumCommitment) external onlyUnderwriterLedger operational {
		require(sourceId != receiverId, 'Same commitment position');
		_touch(sourceId);
		_touch(receiverId);
		Position storage source = positions[sourceId];
		Position storage receiver = positions[receiverId];
		Node storage from = nodes[source.node];
		Node storage to = nodes[receiver.node];
		require(receiver.batch == ACTIVE_BATCH || source.batch == receiver.batch, 'Commitment batches differ');
		require(!from.released && !to.released && to.commitment != 0, 'Position is not live');
		require(commitment != 0 && commitment <= from.commitment && rep <= from.rep, 'Invalid commitment transfer');
		require(commitment != from.commitment || rep == from.rep, 'Residual REP has no commitment');
		_detach(source.batch, source.node);
		_detach(receiver.batch, receiver.node);
		if (receiver.batch != ACTIVE_BATCH) _requeueReduction(receiverId);
		_debitSource(from, rep, commitment, sourceMaxPrice);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		uint256 inheritedTarget = _takeExcessTarget(from);
		// Never leave the receiver a residual target below the economic minimum (#1563).
		if (receiver.batch != ACTIVE_BATCH && to.targetCommitment + inheritedTarget >= minimumCommitment) to.targetCommitment += inheritedTarget;
		_reinsert(source);
		_reinsert(receiver);
	}

	// Price observations and liquidation auctions

	/// @notice Record the price and the start of a new shortage. The reserve
	/// constrains sales and releases only. Repairs still use the ordinary price.
	function recordObservation(uint256 liquidationPrice, uint256 conservativePrice, uint256 demandRawCollateral) external onlyUnderwriterLedger operational {
		_updateReserve(conservativePrice);
		uint64 epoch = ++latestObservationEpoch;
		observedAt[epoch] = CheckedCast.toUint48(block.timestamp);
		liquidationPrices.record(epoch, liquidationPrice, conservativePrice);
		// Time during which the whole pool could repair without a paid fill
		// must not vest a reward for a subsequent shortfall.
		if (healthyCommitment(conservativePrice) < demandRawCollateral && healthyCommitment(liquidationPrices.repairPrice(epoch - 1)) >= demandRawCollateral) shortageStart = epoch;
	}

	/// @dev REP per collateral rises as REP weakens. Round the 40% downside test up.
	/// Carry the outgoing quote into the new bucket, even after a reporting gap.
	/// Only a fresh report can retire an old high. No clock-driven capacity jumps.
	function _updateReserve(uint256 price) private {
		uint64 bucket = uint64(block.timestamp / RESERVE_WINDOW);
		if (bucket != reserveBucket) {
			previousHigh = bucket == reserveBucket + 1 ? currentHigh : 0;
			currentHigh = 0;
			reserveBucket = bucket;
		}
		currentHigh = Math.max(currentHigh, Math.max(price, liquidationPrices.repairPrice(latestObservationEpoch)));
		uint256 stressed = price > (type(uint256).max / 5) * 3 ? type(uint256).max : Math.mulDiv(price, 5, 3, Math.Rounding.Ceil);
		reservePrice = Math.max(stressed, Math.max(previousHigh, currentHigh));
	}

	function _pin(uint96 id, uint64 epoch) private {
		Position storage position = positions[id];
		if (position.pinnedEpoch != epoch) delete rewardsPaid[id];
		position.pinnedEpoch = epoch;
		position.lastRestoredHealthyEpoch = latestObservationEpoch;
	}

	/// @notice Review one candidate without funding a takeover. A virtual
	/// auction must remain divisible into identical, independently valid lots.
	function settleFreeCut(uint96 id) external onlyUnderwriterLedger returns (uint256 removed, uint256 newLotSize) {
		uint64 epoch = _distressObservation(id);
		if (epoch == 0) return (0, 0);
		uint256 minimum = minimumPosition;
		Node storage leaf = nodes[positions[id].node];
		uint256 price = liquidationPrices.repairPrice(latestObservationEpoch);
		uint256 allowance = _allowance(id, IUnderwriterDemand(underwriterLedger()).demandRawCollateral());
		if (allowance == 0) return (0, 0);
		uint256 lots = id == auctionId ? leaf.commitment / lotSize : 1;
		// Before claims, each lot must independently support its new size.
		uint256 supported = CapitalMath.repBackedAmount(leaf.rep / lots, backingMultiplierBps, price);
		uint256 remaining = supported * lots;
		if (supported < minimum || remaining < leaf.commitment - allowance) return (0, 0);
		uint256 threshold = CapitalMath.maximumHealthyPriceOf(leaf.rep / lots, supported, backingMultiplierBps);
		removed = leaf.commitment - remaining;
		if (id == auctionId) {
			lotSize = supported;
			newLotSize = lotSize;
		}
		_resolveAt(id);
		updatePosition(id, leaf.rep, remaining, threshold);
	}

	/// @dev A changed position has a pinned trigger or starts looking after
	/// its last mutation. Never apply earlier prices to its new health key.
	function _distressObservation(uint96 id) private view returns (uint64) {
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		uint256 threshold = leaf.lowestMaxHealthyPrice;
		if (leaf.commitment == 0 || leaf.released || liquidationPrices.repairPrice(latestObservationEpoch) <= threshold) return 0;
		uint64 boundary = position.lastRestoredHealthyEpoch;
		if (boundary == latestObservationEpoch) return position.pinnedEpoch;
		uint64 recovery = liquidationPrices.latestAtOrBelow(latestObservationEpoch, threshold);
		if (recovery > boundary) {
			boundary = recovery;
		} else if (position.pinnedEpoch != 0) {
			return position.pinnedEpoch;
		}
		return liquidationPrices.firstAbove(boundary, latestObservationEpoch, threshold);
	}

	/// @notice Price, relief, clock and past payments for one quote, with one history search.
	function liquidationTerms(uint96 id) external view returns (uint256 liquidation, uint256 conservative, uint256 spare, uint256 elapsed, uint256 paidAttoRep) {
		uint64 epoch = _distressObservation(id);
		if (epoch == 0) return (0, 0, 0, 0, 0);
		liquidation = liquidationPrices.triggerPrice(epoch);
		conservative = liquidationPrices.repairPrice(latestObservationEpoch);
		spare = _allowance(id, IUnderwriterDemand(underwriterLedger()).demandRawCollateral());
		elapsed = block.timestamp - _started(epoch);
		if (positions[id].pinnedEpoch == epoch) paidAttoRep = rewardsPaid[id];
	}

	/// Once backing covers demand every unsupported unit can be removed.
	/// During a shortage each completed repair can remove only its current
	/// fraction of spare. Repeating an observation cannot renew a budget.
	function _allowance(uint96 id, uint256 demand) private view returns (uint256) {
		uint256 price = liquidationPrices.repairPrice(latestObservationEpoch);
		Node storage leaf = nodes[positions[id].node];
		uint256 lots = id == auctionId ? leaf.commitment / lotSize : 1;
		uint256 supported = CapitalMath.repBackedAmount(leaf.rep / lots, backingMultiplierBps, price);
		uint256 deficit = Math.saturatingSub(leaf.commitment / lots, supported);
		uint256 backed = healthyCommitment(price);
		if (backed >= demand) return lots * deficit;
		(, uint256 total) = totals();
		return lots * Math.mulDiv(deficit, Math.saturatingSub(total, demand), total - backed);
	}

	function liquidationStarted(uint96 id) public view returns (uint48) {
		uint64 trigger = _distressObservation(id);
		if (trigger == 0) return 0;
		return _started(trigger);
	}

	function _started(uint64 trigger) private view returns (uint48) {
		return observedAt[trigger > shortageStart ? trigger : shortageStart];
	}

	function liquidationElapsed(uint96 id) public view returns (uint256) {
		uint48 started = liquidationStarted(id);
		return started == 0 ? 0 : block.timestamp - started;
	}

	/// @notice REP already paid as takeover rewards in the position's open auction.
	function takeoverRewardPaidAttoRep(uint96 id) external view returns (uint256) {
		uint64 epoch = positions[id].pinnedEpoch;
		return epoch != 0 && epoch == _distressObservation(id) ? rewardsPaid[id] : 0;
	}

	/// @dev The caller has ruled out an open auction. Later lookups start after the latest observation.
	function clearLiquidation(uint96 id) external onlyUnderwriterLedger {
		_resolveAt(id);
	}

	/// A partial fill is final, but cannot veto recovery of the remaining exposure.
	function pledgeDeposit(uint96 id, uint256 rep, uint256 maxPrice, uint256 freshOwnerFloor) external onlyUnderwriterLedger {
		if (_distressObservation(id) != 0) require(freshOwnerFloor != 0 && maxPrice >= Math.max(freshOwnerFloor, liquidationPrices.repairPrice(latestObservationEpoch)), 'Liquidation active');
		_resolveAt(id);
		updatePosition(id, rep, nodes[positions[id].node].commitment, maxPrice);
	}

	// Unbacked commitment removal and takeovers

	/// @dev Funded fills can spend at most their quoted share of spare during a shortage.
	/// Its cut can be smaller than the minimum, up to the lesser of the
	/// deficit, the current allowance and commitment above the size floor.
	/// Voluntary reductions queue if the deficit is below the minimum.
	/// A partial exit leaves at least the minimum outstanding reduction or
	/// completes it. A full exit may queue any remainder. Custody stays with the ledger.
	function removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 targetCommitment, bool ownerExit, uint256 maximumCut) public onlyUnderwriterLedger operational returns (UnbackedRemoval memory result) {
		uint64 epoch = _distressObservation(id);
		uint256 spare;
		if (epoch != 0) {
			price = liquidationPrices.repairPrice(latestObservationEpoch);
			if ((!ownerExit && targetCommitment == 0) || healthyCommitment(price) >= demand) spare = _allowance(id, demand);
			// A voluntary exit must not leave dust that a takeover would have
			// had to replace. Preserve its minimum-sized live remainder.
			uint256 commitment = nodes[positions[id].node].commitment;
			if (ownerExit) spare = Math.min(spare, Math.saturatingSub(commitment, minimumCommitment));
		} else if (healthyCommitment(liquidationPrices.repairPrice(latestObservationEpoch)) >= demand) {
			spare = _spare(demand);
		}
		result = _removeUnbackedCommitment({ id: id, price: price, multiplier: multiplier, minimumCommitment: minimumCommitment, spare: Math.min(spare, maximumCut), targetCommitment: targetCommitment, ownerExit: ownerExit });
	}

	function _resolveAt(uint96 id) private {
		delete rewardsPaid[id];
		positions[id].pinnedEpoch = 0;
		positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
	}

	// An owner's own removal requires a fresh price. A takeover's removal requires an existing adverse observation.
	function _removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 spare, uint256 targetCommitment, bool ownerExit) private returns (UnbackedRemoval memory result) {
		Account memory account = accountOf(id);
		require(account.owner != address(0) && account.commitment > targetCommitment, 'Position is not live');
		uint256 supported = CapitalMath.repBackedAmount(account.rep, multiplier, price);
		result.owner = account.owner;
		if (supported >= account.commitment) {
			_resolveAt(id);
			return result;
		}
		// Below the minimum a nominal cut cannot leave a valid position.
		// The owner may queue an exit, but a receiver cannot collect a reward
		// solely because of that size constraint.
		if (!ownerExit && targetCommitment == 0 && supported < minimumCommitment && _distressObservation(id) != 0) require(spare < account.commitment - supported, 'Backing already covers demand');
		uint256 removed = CapitalMath.removableUnbackedCommitment(account.commitment, account.rep, supported, targetCommitment, minimumCommitment, spare, ownerExit);
		uint256 remaining = account.commitment - removed;
		result.removed = removed;
		if (removed != 0) {
			uint64 epoch = _distressObservation(id);
			if (remaining <= supported) {
				_resolveAt(id);
			} else if (epoch != 0) {
				_pin(id, epoch);
			}
			if (remaining == 0) {
				updatePosition(id, 0, 0, 0);
				result.freedRep = account.rep;
			} else {
				updatePosition(id, account.rep, remaining, CapitalMath.repBackedAmount(account.rep, multiplier, remaining));
			}
		}
	}

	/// @notice Commit the ledger's funded quote immediately before its position
	/// transfer. The whole operation, including any earlier cut, is atomic.
	function recordTakeover(uint96 id, uint256 threshold, uint256 takeoverReward) external onlyUnderwriterLedger {
		uint64 observation = _distressObservation(id);
		if (threshold < liquidationPrices.repairPrice(latestObservationEpoch)) {
			_pin(id, observation);
			rewardsPaid[id] += takeoverReward;
		} else {
			_resolveAt(id);
		}
	}

	/// @notice Allocate fees on backed commitment at the last accepted price.
	function creditProportionalFees(uint256 amountRawCollateral, uint256 demandRawCollateral) external onlyUnderwriterLedger returns (uint256 unassignedRawCollateral) {
		(, uint256 total) = totals();
		if (total == 0) return amountRawCollateral;
		require(!importsOpen, 'Commitment imports are open');
		return _creditEligible(amountRawCollateral, demandRawCollateral, liquidationPrices.repairPrice(latestObservationEpoch));
	}

	// Reduction requests and execution

	function requestReduction(uint96 id, uint256 targetCommitment, uint256 minimumCommitment) external onlyUnderwriterLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(position.batch == ACTIVE_BATCH && leaf.commitment != 0, 'Position is not active');
		require(targetCommitment < leaf.commitment, 'Reduction must lower commitment');
		require(targetCommitment == 0 || (targetCommitment >= minimumCommitment && leaf.commitment - targetCommitment >= minimumCommitment), 'Reduction below economic minimum');
		_detach(ACTIVE_BATCH, position.node);
		position.batch = nextBatch;
		_assignReductionOrder(id);
		leaf.targetCommitment = targetCommitment;
		_insert(nextBatch, position.node);
		_syncReservation(id, leaf.commitment - targetCommitment);
	}

	/// @notice Reduces only the requested position when ready. A position without
	/// a pending request, including zero, is left unchanged.
	/// @dev A requested position may finish without processing earlier owners,
	/// provided their queued reductions remain fully reserved. Targeted
	/// execution is all-or-nothing: partial rekeying could otherwise jump the same
	/// earlier requests on a subsequent call without adding any collateral.
	function tryExecuteReduction(uint256 conservativePrice, uint256 demand, uint96 id, uint256 reducedMaxPrice) external onlyUnderwriterLedger operational returns (Reduction memory result) {
		ReductionPreview memory preview = previewReduction(id, conservativePrice, demand);
		if (preview.status == ReductionStatus.NoRequest) return result;
		_touch(id);
		_promote();
		if (preview.status != ReductionStatus.Ready) return result;
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		_detach(position.batch, position.node);
		result.commitment = preview.commitmentReduction;

		_syncReservation(id, 0);
		if (leaf.targetCommitment == 0) {
			result.rep = leaf.rep;
			// Detached above, so the closed leaf has no ancestors.
			leaf.released = true;
		} else {
			// Reprice once while detached, before moving into the active tree.
			leaf.commitment = leaf.targetCommitment;
			leaf.lowestMaxHealthyPrice = reducedMaxPrice;
			_resolveAt(id);
			_reinsert(position);
		}
	}

	/// @notice Exact current-state readiness for executing a specific reduction in full.
	/// @dev The ledger may checkpoint matured demand before execution. Price
	/// freshness and ledger freeze/import authorization remain its responsibility.
	/// Requested amounts are populated even when readiness is blocked. An executed
	/// reduction is read from the position's own leaf without mutating claims.
	function previewReduction(uint96 id, uint256 conservativePrice, uint256 demand) public view returns (ReductionPreview memory result) {
		result.effectiveCurrentBatch = currentBatch;
		if (_currentRoot() == 0) result.effectiveCurrentBatch = roots[nextBatch] == 0 ? 0 : nextBatch;
		Account memory account = accountOf(id);
		if (account.batch == ACTIVE_BATCH || account.commitment == 0) return result;
		result.commitmentReduction = account.commitment - account.targetCommitment;
		if (account.targetCommitment == 0) result.releasedRep = account.rep;
		result.healthyCommitment = healthyCommitment(conservativePrice);
		result.spareCommitment = Math.saturatingSub(result.healthyCommitment, demand);
		result.queuedAheadCommitment = _queuedAhead(id);
		// Earlier requests keep their full nominal priority. An underbacked
		// position costs only the backing that its target no longer retains.
		uint256 loss = result.commitmentReduction;
		if (account.maxHealthyPrice < conservativePrice) {
			uint256 backed = Math.mulDiv(nodes[positions[id].node].backingUnits, 1e18, conservativePrice);
			loss = Math.saturatingSub(backed, account.targetCommitment);
		}
		bool smallExit = account.targetCommitment == 0 && loss < minimumPosition && result.healthyCommitment >= demand;
		result.status = smallExit || _distressObservation(id) == 0 ? _reductionStatus(result, demand, loss) : ReductionStatus.Liquidating;
		if (result.status == ReductionStatus.Ready && demand != 0 && reservePrice > conservativePrice) {
			uint256 supported = Math.min(account.commitment, CapitalMath.repBackedAmount(account.rep, backingMultiplierBps, reservePrice));
			if (supported > account.targetCommitment && Math.saturatingSub(healthyCommitment(reservePrice), demand + result.queuedAheadCommitment) < supported - account.targetCommitment) result.status = ReductionStatus.InsufficientSpare;
		}
	}

	/// @notice Minimum pledged REP that preserves the reserve and outstanding exit priority.
	/// @dev The lens can preview an immediately executable reduction by passing its target.
	/// Remove the old leaf from the aggregate, then invert the same conservative rounding
	/// used by _backed, including the extra member if withdrawal crosses the health boundary.
	function reservePrincipal(uint96 id, uint256 commitment, uint256 demand) external view returns (uint256) {
		uint256 price = reservePrice;
		if (demand == 0 || commitment == 0 || price == 0) return 0;
		Node storage leaf = nodes[positions[id].node];
		Coverage memory group = _poolCoverage(price);
		uint256 queued = reservedByOrderTree[REDUCTION_TREE_ROOT];
		if (leaf.commitment != commitment) {
			queued -= reservedReduction[id];
			group.total -= leaf.commitment - commitment;
		}
		if (leaf.lowestMaxHealthyPrice >= price) {
			group.fullBacking -= leaf.commitment;
		} else {
			group.units -= leaf.backingUnits;
			--group.members;
		}
		bool full = CapitalMath.maximumHealthyPriceOf(leaf.rep, commitment, backingMultiplierBps) >= price;
		if (full) {
			group.fullBacking += commitment;
		} else {
			group.units += leaf.backingUnits;
			++group.members;
		}
		uint256 required = Math.min(_backed(group, price), demand + queued);
		if (full) {
			group.fullBacking -= commitment;
			++group.members;
		} else {
			group.units -= leaf.backingUnits;
		}
		if (required <= group.fullBacking) return 0;
		uint256 units = Math.saturatingSub(Math.mulDiv(required - group.fullBacking + group.members - 1, price, 1e18, Math.Rounding.Ceil), group.units);
		if (full) units = Math.min(units, Math.mulDiv(commitment, price, 1e18, Math.Rounding.Ceil));
		return Math.mulDiv(units, backingMultiplierBps, 10_000, Math.Rounding.Ceil);
	}

	function _reductionStatus(ReductionPreview memory preview, uint256 demand, uint256 loss) private view returns (ReductionStatus) {
		if (importsOpen) return ReductionStatus.ImportsOpen;
		if (preview.healthyCommitment < demand) return ReductionStatus.DemandExceedsHealthy;
		if (preview.spareCommitment < preview.queuedAheadCommitment) return ReductionStatus.EarlierRequests;
		uint256 available = preview.spareCommitment - preview.queuedAheadCommitment;
		if (available < loss || preview.commitmentReduction > Math.saturatingSub(_spare(demand), preview.queuedAheadCommitment)) return ReductionStatus.InsufficientSpare;
		return ReductionStatus.Ready;
	}

	// Reduction priority is global across both batches. Keep the reservation
	// at the original order until the position exits or explicitly requeues.
	/// @dev Imports preserve the source order. Fresh requests follow every
	/// imported order, even when imports arrive out of sequence.
	function _registerReduction(uint96 id, uint64 order, uint256 reduction) private {
		if (order == 0) {
			_assignReductionOrder(id);
		} else {
			reductionOrder[id] = order;
			if (lastReductionOrder < order) lastReductionOrder = order;
		}
		_syncReservation(id, reduction);
	}

	/// @dev A uint64 Fenwick tree bounds both updates and reads to 65 slots,
	/// independent of queue length, health rekeys, and the number of earlier owners.
	/// Reserve every earlier requested reduction conservatively, even if unhealthy.
	function _queuedAhead(uint96 id) private view returns (uint256 ahead) {
		uint256 cursor = reductionOrder[id];
		if (cursor == 0) return 0;
		// Query the strict prefix, excluding this position’s own reduction.
		--cursor;
		while (cursor != 0) {
			ahead += reservedByOrderTree[cursor];
			cursor &= cursor - 1;
		}
	}

	/// @dev A transfer into a queued receiver moves its request to the tail.
	/// Remove the old reservation before changing the key. _reinsert records
	/// the new reduction after the receiver has inherited its share of the target.
	function _requeueReduction(uint96 id) private {
		_syncReservation(id, 0);
		_assignReductionOrder(id);
	}

	function _assignReductionOrder(uint96 id) private {
		require(lastReductionOrder != type(uint64).max, 'Reduction order exhausted');
		reductionOrder[id] = ++lastReductionOrder;
	}

	function _syncReservation(uint96 id, uint256 newReduction) private {
		uint256 previousReduction = reservedReduction[id];
		if (previousReduction == newReduction) return;
		uint256 cursor = reductionOrder[id];
		require(cursor != 0, 'Reduction order missing');
		reservedReduction[id] = newReduction;
		while (cursor <= REDUCTION_TREE_ROOT) {
			if (newReduction > previousReduction) {
				reservedByOrderTree[cursor] += newReduction - previousReduction;
			} else {
				reservedByOrderTree[cursor] -= previousReduction - newReduction;
			}
			cursor += cursor & (~cursor + 1);
		}
	}

	// Claims and position updates

	/// @dev Also returns the live commitment after settling lazy reduction, so the
	/// caller can tell a released position apart without a second fee preview.
	function claim(uint96 id) external onlyUnderwriterLedger operational returns (uint256 releasedRep, uint256 feesRawCollateral, uint256 commitment) {
		return _claim(id);
	}

	/// @dev A position queued for reduction takes `order` when it is nonzero, which keeps an imported
	/// position's place in the reduction queue, and the next order otherwise.
	function _create(address owner, uint96 batch, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment, uint64 order) private returns (uint96 id) {
		require(owner != address(0) && commitment != 0, 'Invalid commitment position');
		require(lastPositionId != type(uint96).max, 'Commitment IDs exhausted');
		id = ++lastPositionId;
		uint256 node = ++lastNode;
		Node storage leaf = nodes[node];
		leaf.rep = rep;
		leaf.commitment = commitment;
		leaf.lowestMaxHealthyPrice = price;
		leaf.highestMaxHealthyPrice = price;
		leaf.positionId = id;
		leaf.targetCommitment = targetCommitment;
		_refreshBacking(leaf);
		positions[id] = Position({ owner: owner, batch: batch, node: node, releasedRepClaimed: false, pinnedEpoch: 0, lastRestoredHealthyEpoch: latestObservationEpoch });
		_insert(batch, node);
		if (batch != ACTIVE_BATCH) _registerReduction(id, order, commitment - targetCommitment);
	}

	/// @dev The leaf must be detached before changing its active membership.
	/// Forced reductions can also fulfill a pending voluntary residual goal.
	/// The ledger must exclude open auctions from ordinary mutations. Liquidation
	/// paths pin the remaining allowance before changing principal or commitment.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.targetCommitment != 0 && leaf.commitment <= leaf.targetCommitment) {
			leaf.targetCommitment = 0;
			position.batch = ACTIVE_BATCH;
		}
		if (leaf.commitment != 0) {
			_refreshBacking(leaf);
			_insert(position.batch, position.node);
		}
		_syncReservation(leaf.positionId, position.batch == ACTIVE_BATCH || leaf.commitment == 0 ? 0 : leaf.commitment - leaf.targetCommitment);
	}
}
