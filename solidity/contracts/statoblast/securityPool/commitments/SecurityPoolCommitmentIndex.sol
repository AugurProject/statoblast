// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolCapitalModule } from '../capital/SecurityPoolCapitalModule.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';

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
	// - Health epochs date distress from the first observation after the last recovery.
	// Detach before changing a leaf. _reinsert reconciles its batch and queue reservation.
	bool private constant FULL_COMMITMENT = false;
	bool private constant RETAINED_ONLY = true;

	uint96 private constant ACTIVE_BATCH = 0;
	uint256 private constant REDUCTION_TREE_ROOT = uint256(1) << 64;

	uint96 public lastPositionId;
	uint96 public currentBatch;
	uint96 public nextBatch;
	uint64 private lastReductionOrder;
	mapping(uint96 => uint64) public reductionOrder;
	mapping(uint96 positionId => uint256 reduction) private reservedReduction;
	mapping(uint256 order => uint256 total) private reservedByOrderTree;
	bool public importsOpen;
	uint64 public latestObservationEpoch;
	uint48 private distressRestart;
	uint256 private observedPrice;
	mapping(uint64 epoch => uint48 timestamp) private observationTimes;
	/// Merge time of a receiver a repair-auction merge made distressed; its auction cannot start before it.
	mapping(uint96 positionId => uint48 timestamp) private auctionStartFloors;

	struct PaidTakeoverReward {
		uint48 started;
		uint256 paidAttoRep;
	}

	mapping(uint96 => PaidTakeoverReward) private paidTakeoverRewards;
	uint256 public constant LIQUIDATION_AUCTION_DURATION = 1 hours;

	struct Account {
		address owner;
		uint96 batch;
		uint256 rep;
		uint256 commitment;
		uint256 maxHealthyPrice;
		uint256 releasedRep;
		uint256 ethFees;
		uint256 reductionTargetCommitment;
	}

	struct UnbackedRemoval {
		uint256 removed;
		uint256 freedRep;
		address owner;
	}

	struct Reduction {
		uint256 rep;
		uint256 commitment;
		uint96 positionIdToReprice;
	}

	enum ReductionStatus {
		NoRequest,
		ImportsOpen,
		DemandExceedsHealthy,
		EarlierRequests,
		InsufficientSpare,
		Ready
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
	function initialize() external onlyUnderwriterLedger {
		require(nextBatch == 0, 'Commitment index initialized');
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

	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 maxHealthyPrice, uint96 batch, uint256 reductionTargetCommitment, uint64 order) external onlyUnderwriterLedger returns (uint96) {
		require(importsOpen, 'Commitment imports are sealed');
		require(batch == ACTIVE_BATCH || batch == currentBatch || batch == nextBatch, 'Unknown imported batch');
		require(reductionTargetCommitment < commitment && (batch != ACTIVE_BATCH || reductionTargetCommitment == 0), 'Invalid imported reduction target');
		return _create(owner, batch, rep, commitment, maxHealthyPrice, reductionTargetCommitment, order);
	}

	function sealImports() external onlyUnderwriterLedger {
		require(importsOpen, 'Commitment imports are sealed');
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
	/// A split inherits the auction position's liquidation clock. A merge keeps the receiver's clock and paid takeover reward, never the lots' age (#1810):
	/// permissionless bid claims must not create immediately vested takeovers of previously healthy principal.
	/// If merged lots make a healthy receiver distressed, its auction starts at the merge; the controller clears healthy merges only at a fresh price.
	/// A queued receiver retains its requested reduction, excluding the added commitment.
	function moveRepairAuctionShare(uint96 id, address owner, uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) external onlyUnderwriterLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		// Touch first: the latest healthy observation may exist only on an
		// ancestor. Mutation epochs are independent and must also survive.
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(source.batch == ACTIVE_BATCH && !from.released && from.commitment != 0, 'Auction position is not active');
		require(rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment, 'Invalid auction commitment split');
		require(Math.mulDiv(from.rep, commitment, from.commitment) == rep && mulmod(from.rep, commitment, from.commitment) == 0, 'Auction split must be proportional');
		(uint64 observed, uint64 mutation) = (from.lastObservedHealthyEpoch, source.lastRestoredHealthyEpoch);
		_detach(ACTIVE_BATCH, source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source);
		if (receiverId == 0) {
			receiverId = _create(owner, ACTIVE_BATCH, rep, commitment, from.lowestMaxHealthyPrice, 0, 0);
		} else {
			observed = _mergeAuctionShare(receiverId, rep, commitment, receiverMaxPrice);
			mutation = observed;
		}
		// Reinsertion may propagate tree history. Restore the split's two
		// original epochs or the merged position's single healthy boundary last.
		nodes[positions[receiverId].node].lastObservedHealthyEpoch = observed;
		positions[receiverId].lastRestoredHealthyEpoch = mutation;
		return receiverId;
	}

	/// @dev A merge keeps the receiver's history, independent of the auction position.
	/// A queued receiver keeps the same reduction by retaining all new lots.
	function _mergeAuctionShare(uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) private returns (uint64 lastHealthy) {
		_touch(receiverId);
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		require(!to.released && to.commitment != 0, 'Position is not live');
		lastHealthy = _mergeHealthBoundary(receiverId, receiverMaxPrice);
		_detach(receiver.batch, receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		if (receiver.batch != ACTIVE_BATCH) to.reductionTargetCommitment += commitment;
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
		if (receiver.batch != ACTIVE_BATCH && to.reductionTargetCommitment + inheritedTarget >= minimumCommitment) to.reductionTargetCommitment += inheritedTarget;
		_reinsert(source);
		_reinsert(receiver);
	}

	// Health observations are independent of queue order and wall-clock restarts.
	/// @notice Record a fresh-price lower bound for the reported liquidation start.
	/// @dev Compensation elapsed time retains the original adverse observation.
	function restartLiquidationClock() external onlyUnderwriterLedger {
		distressRestart = CheckedCast.toUint48(block.timestamp);
	}

	/// @notice Record which existing live positions are healthy at a fresh price.
	/// @dev Epochs distinguish recovery and relapse even within the same block.
	function observeHealthy(uint256 price) external onlyUnderwriterLedger operational {
		require(block.timestamp <= type(uint48).max, 'Commitment clock exhausted');
		uint64 epoch = ++latestObservationEpoch;
		observationTimes[epoch] = uint48(block.timestamp);
		observedPrice = price;
		_observeHealthy(roots[ACTIVE_BATCH], price, epoch);
		_observeHealthy(_currentRoot(), price, epoch);
		_observeHealthy(roots[nextBatch], price, epoch);
	}

	/// @notice Distress begins at the first adverse oracle observation after the
	/// position's latest recovery. No keeper transaction starts or resets a clock;
	/// only a repair-auction merge can move the auction start later (`_auctionStart`).
	/// One tree path combines lazy healthy observations; reduction marks only the detached leaf.
	function _distressObservation(uint96 id) private view returns (uint64) {
		uint256 cursor = positions[id].node;
		Node storage leaf = nodes[cursor];
		if (cursor == 0 || leaf.commitment == 0 || leaf.released || leaf.lowestMaxHealthyPrice >= observedPrice) return 0;
		uint64 lastHealthyEpoch = uint64(Math.max(lastObservedHealthyEpoch(id), positions[id].lastRestoredHealthyEpoch));
		if (lastHealthyEpoch == latestObservationEpoch) return 0;
		return lastHealthyEpoch + 1;
	}

	/// @dev The auction starts at the adverse observation, or later when an
	/// auction merge made a healthy receiver distressed. A merge floor never outlives
	/// its liquidation: any later observation is newer than the merge.
	function _auctionStart(uint96 id, uint64 observation) private view returns (uint48) {
		return uint48(Math.max(observationTimes[observation], auctionStartFloors[id]));
	}

	/// @notice A restart delays the reported start but preserves accrued auction compensation.
	function liquidationStarted(uint96 id) public view returns (uint48) {
		uint64 observation = _distressObservation(id);
		return observation == 0 ? 0 : uint48(Math.max(_auctionStart(id, observation), distressRestart));
	}

	/// @notice Wall-clock time advances compensation; an existing auction survives price expiry.
	function liquidationElapsed(uint96 id) public view returns (uint256) {
		uint64 observation = _distressObservation(id);
		return observation == 0 ? 0 : block.timestamp - _auctionStart(id, observation);
	}

	/// @dev The controller calls after full reduction or a mutation that restores
	/// health at the last accepted price. The next adverse epoch starts a new auction.
	function clearLiquidation(uint96 id) external onlyUnderwriterLedger {
		positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
	}

	/// @dev A newly distressed receiver starts accruing a takeover reward at the merge.
	/// The caller touches the leaf first so its epoch already includes lazy tags.
	function _mergeHealthBoundary(uint96 receiverId, uint256 receiverMaxPrice) private returns (uint64 lastHealthy) {
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		lastHealthy = uint64(Math.max(to.lastObservedHealthyEpoch, receiver.lastRestoredHealthyEpoch));
		if (lastHealthy == latestObservationEpoch && receiverMaxPrice < observedPrice) {
			// The merge caused distress. Treat the latest observation as the
			// first adverse one, with no takeover reward accrued before this transaction.
			lastHealthy = latestObservationEpoch - 1;
			auctionStartFloors[receiverId] = CheckedCast.toUint48(block.timestamp);
			delete paidTakeoverRewards[receiverId];
		}
	}

	function takeoverRewardPaid(uint96 id) public view returns (uint256) {
		return _takeoverRewardPaid(id, _distressObservation(id));
	}

	function _takeoverRewardPaid(uint96 id, uint64 observation) private view returns (uint256) {
		return paidTakeoverRewards[id].started == observationTimes[observation] ? paidTakeoverRewards[id].paidAttoRep : 0;
	}

	function _recordTakeoverReward(uint96 id, uint64 observation, uint256 paidAttoRep) private {
		paidTakeoverRewards[id] = PaidTakeoverReward(observationTimes[observation], paidAttoRep);
	}

	// Unbacked commitment removal and takeovers

	/// @dev Remove unbacked nominal K, down to `reductionTargetCommitment`, under exactly the ordinary
	/// collateral floor. Custody remains with the controller. The cut uses only
	/// unhealthy K, so it never consumes the healthy spare that reductions wait
	/// for. Any reduction left between the result and that target must be at least
	/// the economic minimum: a smaller rest grows to that minimum by cutting less.
	/// `ownerExit` waives this for an owner leaving entirely, whose rest is queued
	/// for reduction whatever its size.
	/// An owner's own reduction (`ownerExit` or a nonzero target) whose deficit is
	/// below the minimum cuts nothing and queues instead; only a takeover removes
	/// it, by cutting exactly that deficit.
	function removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 reductionTargetCommitment, bool ownerExit) public onlyUnderwriterLedger operational returns (UnbackedRemoval memory result) {
		return _removeUnbackedCommitment({ id: id, price: price, multiplier: multiplier, minimumCommitment: minimumCommitment, demand: demand, reductionTargetCommitment: reductionTargetCommitment, ownerExit: ownerExit });
	}

	// An owner's own removal requires a fresh price. A takeover's removal requires an existing adverse observation.
	function _removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 reductionTargetCommitment, bool ownerExit) private returns (UnbackedRemoval memory result) {
		Account memory account = accountOf(id);
		require(account.owner != address(0) && account.commitment > reductionTargetCommitment, 'Position is not live');
		uint256 supported = CapitalMath.repBackedAmount(account.rep, multiplier, price);
		result.owner = account.owner;
		if (supported >= account.commitment) {
			positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
			return result;
		}
		(, uint256 totalCommitment) = totals();
		uint256 spare = totalCommitment > demand ? totalCommitment - demand : 0;
		uint256 removed = CapitalMath.removableUnbackedCommitment(account.commitment, account.rep, supported, reductionTargetCommitment, minimumCommitment, spare, ownerExit);
		uint256 remaining = account.commitment - removed;
		result.removed = removed;
		if (removed != 0) {
			if (remaining == 0) {
				updatePosition(id, 0, 0, 0);
				result.freedRep = account.rep;
			} else {
				updatePosition(id, account.rep, remaining, CapitalMath.repBackedAmount(account.rep, multiplier, remaining));
			}
		}
		if (remaining <= supported) positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
	}

	/// @notice Remove unbacked commitment at the conservative price, then quote a repair funded by the takeover reward.
	/// The observation read before the removal retains liquidation auction age even if a spare-limited removal
	/// temporarily brings the source between the liquidation and conservative prices.
	function takeover(uint96 id, uint96 auctionPositionId, address receiver, uint256 requested, uint256 minimumCommitment, uint256 demand, uint256 liquidationPrice, uint256 conservativePrice, uint256 multiplier) external onlyUnderwriterLedger operational returns (UnbackedRemoval memory removal, Account memory source, uint256 commitment, uint256 takeoverReward, uint256 debit) {
		uint64 observation = _distressObservation(id);
		require(observation != 0, 'Adverse observation missing');
		uint256 elapsed = block.timestamp - _auctionStart(id, observation);
		uint256 rewardPaid = _takeoverRewardPaid(id, observation);
		{
			// An adverse observation implies a live, unreleased leaf.
			Node storage leaf = nodes[positions[id].node];
			require(positions[id].owner != receiver && leaf.lowestMaxHealthyPrice < liquidationPrice, 'Position does not need takeover');
			require(requested > 0 && requested <= leaf.commitment, 'Invalid takeover commitment');
		}
		require(id != auctionPositionId, 'Claim an individual repair auction bid');
		removal = _removeUnbackedCommitment({ id: id, price: conservativePrice, multiplier: multiplier, minimumCommitment: minimumCommitment, demand: demand, reductionTargetCommitment: 0, ownerExit: false });
		source = accountOf(id);
		// Minimum-size commitments can be replaced: REP not paid as a takeover reward returns to
		// the source owner's free principal rather than transferred to the receiver.
		// A cut that alone repairs the position leaves nothing to take over.
		if (removal.removed != 0 && (source.commitment == 0 || source.maxHealthyPrice >= conservativePrice)) return (removal, source, 0, 0, 0);
		uint256 unpaidTakeoverReward = _unpaidTakeoverReward(source.rep, rewardPaid, elapsed);
		CapitalMath.TakeoverTerms memory terms = CapitalMath.TakeoverTerms({ minimumCommitment: minimumCommitment, multiplierBps: multiplier, liquidationPrice: liquidationPrice, conservativePrice: conservativePrice });
		(commitment, takeoverReward, debit) = CapitalMath.quoteTakeover(source.rep, source.commitment, requested, unpaidTakeoverReward, terms);
		_recordTakeoverReward(id, observation, rewardPaid + takeoverReward);
	}

	/// @dev Restore earlier payouts to the reward basis before applying elapsed
	/// time. Repeated takeovers can collect only the unpaid part of that total.
	function _unpaidTakeoverReward(uint256 remainingRep, uint256 paid, uint256 elapsed) private pure returns (uint256) {
		uint256 vested = Math.mulDiv(remainingRep + paid, Math.min(elapsed, LIQUIDATION_AUCTION_DURATION), LIQUIDATION_AUCTION_DURATION);
		return vested > paid ? vested - paid : 0;
	}

	// Capacity and fee distribution

	/// @notice Returns required backing in attoREP for a commitment in raw collateral token units.
	/// @param commitment Underwritten amount in raw collateral token units.
	/// @param price AttoREP per raw collateral token unit, scaled by SecurityPoolUtils.PRICE_PRECISION.
	/// @param multiplier Security multiplier in basis points.
	/// @param health Target health factor in basis points; 10,000 is 100%.
	/// @dev Each conversion rounds up separately to avoid understating required backing.
	function requiredRep(uint256 commitment, uint256 price, uint256 multiplier, uint256 health) external pure returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, price, multiplier, health);
	}

	/// @notice Existing demand counts all healthy commitment until exit.
	function healthyCommitment(uint256 conservativePrice) public view returns (uint256) {
		return _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, FULL_COMMITMENT) + _healthyAmount(_currentRoot(), conservativePrice, FULL_COMMITMENT) + _healthyAmount(roots[nextBatch], conservativePrice, FULL_COMMITMENT);
	}

	/// @notice New demand may use only the amount each reducing owner explicitly retains.
	function healthyActiveCommitment(uint256 conservativePrice) external view returns (uint256) {
		return _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, FULL_COMMITMENT) + _healthyAmount(_currentRoot(), conservativePrice, RETAINED_ONLY) + _healthyAmount(roots[nextBatch], conservativePrice, RETAINED_ONLY);
	}

	function totals() public view returns (uint256 rep, uint256 commitment) {
		Node storage active = nodes[roots[ACTIVE_BATCH]];
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		return (active.rep + current.rep + next.rep, active.commitment + current.commitment + next.commitment);
	}

	/// @notice Every outstanding commitment earns its share until it leaves the index.
	/// @dev Credit each batch root before lazy propagation to its owners. Each batch
	/// takes a floored share of the remaining fees, so the last nonempty batch
	/// receives the balance. Only an empty index leaves fees unassigned.
	function creditProportionalFees(uint256 ethAmount) external onlyUnderwriterLedger returns (uint256 unassignedEth) {
		(, uint256 remainingCommitment) = totals();
		if (remainingCommitment == 0) return ethAmount;
		require(!importsOpen, 'Commitment imports are open');
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		for (uint256 i; i < 3; i++) {
			Node storage root = nodes[batchRoots[i]];
			uint256 commitment = root.commitment;
			if (commitment == 0) continue;
			uint256 batchFees = Math.mulDiv(ethAmount, commitment, remainingCommitment);
			_addFees(root, batchFees);
			remainingCommitment -= commitment;
			ethAmount -= batchFees;
		}
		return 0;
	}

	// Reduction requests and service

	function requestReduction(uint96 id, uint256 reductionTargetCommitment, uint256 minimumCommitment) external onlyUnderwriterLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(position.batch == ACTIVE_BATCH && leaf.commitment != 0, 'Position is not active');
		require(reductionTargetCommitment < leaf.commitment, 'Reduction must lower commitment');
		require(reductionTargetCommitment == 0 || (reductionTargetCommitment >= minimumCommitment && leaf.commitment - reductionTargetCommitment >= minimumCommitment), 'Reduction below economic minimum');
		_detach(ACTIVE_BATCH, position.node);
		position.batch = nextBatch;
		_assignReductionOrder(id);
		leaf.reductionTargetCommitment = reductionTargetCommitment;
		_insert(nextBatch, position.node);
		_syncReservation(id, leaf.commitment - reductionTargetCommitment);
	}

	/// @notice Serves exactly the requested position when ready. A position without
	/// a pending request, including zero, is left unchanged.
	/// @dev A requested position may finish without processing earlier owners,
	/// provided their queued reductions remain fully reserved. Targeted
	/// service is all-or-nothing: partial rekeying could otherwise jump the same
	/// earlier requests on a subsequent call without adding any collateral.
	function executeReduction(uint256 conservativePrice, uint256 demand, uint96 id) external onlyUnderwriterLedger operational returns (Reduction memory result) {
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
		if (leaf.reductionTargetCommitment == 0) {
			result.rep = leaf.rep;
			// Detached above, so the closed leaf has no ancestors.
			leaf.released = true;
		} else {
			leaf.commitment = leaf.reductionTargetCommitment;
			_reinsert(position);
			// Only the underwriter ledger knows the multiplier. It must reprice this
			// leaf with the reduced commitment before serving another request.
			result.positionIdToReprice = id;
		}
	}

	/// @notice Exact current-state readiness for all-or-nothing targeted service.
	/// @dev The ledger may checkpoint matured demand before execution. Price
	/// freshness and ledger freeze/import authorization remain its responsibility.
	/// Requested amounts are populated even when readiness is blocked. A served
	/// reduction is read from the position's own leaf without mutating claims.
	function previewReduction(uint96 id, uint256 conservativePrice, uint256 demand) public view returns (ReductionPreview memory result) {
		result.effectiveCurrentBatch = currentBatch;
		if (_currentRoot() == 0) result.effectiveCurrentBatch = roots[nextBatch] == 0 ? 0 : nextBatch;
		Account memory account = accountOf(id);
		if (account.batch == ACTIVE_BATCH || account.commitment == 0) return result;
		result.commitmentReduction = account.commitment - account.reductionTargetCommitment;
		if (account.reductionTargetCommitment == 0) result.releasedRep = account.rep;
		result.healthyCommitment = healthyCommitment(conservativePrice);
		result.spareCommitment = result.healthyCommitment > demand ? result.healthyCommitment - demand : 0;
		result.queuedAheadCommitment = _queuedAhead(id);
		result.status = _reductionStatus(result, demand, account.maxHealthyPrice >= conservativePrice);
	}

	/// @dev Earlier requests reserve spare first. Removing unhealthy commitment
	/// costs no healthy capacity, but still respects that queue.
	function _reductionStatus(ReductionPreview memory preview, uint256 demand, bool healthy) private view returns (ReductionStatus) {
		if (importsOpen) return ReductionStatus.ImportsOpen;
		if (preview.healthyCommitment < demand) return ReductionStatus.DemandExceedsHealthy;
		if (preview.spareCommitment < preview.queuedAheadCommitment) return ReductionStatus.EarlierRequests;
		uint256 available = preview.spareCommitment - preview.queuedAheadCommitment;
		if (healthy && available < preview.commitmentReduction) return ReductionStatus.InsufficientSpare;
		return ReductionStatus.Ready;
	}

	// Reduction priority is global across both batches. Keep the reservation
	// at the original order until the position exits or explicitly requeues.
	/// @dev The closed reduction batch's root, or zero when no batch is current.
	function _currentRoot() private view returns (uint256) {
		return currentBatch == 0 ? 0 : roots[currentBatch];
	}

	function _promote() private {
		if (_currentRoot() != 0) return;
		currentBatch = 0;
		if (roots[nextBatch] == 0) return;
		currentBatch = nextBatch;
		require(nextBatch != type(uint96).max, 'Reduction batch IDs exhausted');
		++nextBatch;
	}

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
	function claim(uint96 id) external onlyUnderwriterLedger operational returns (uint256 releasedRep, uint256 ethFees, uint256 commitment) {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		if (leaf.released && !position.releasedRepClaimed) {
			releasedRep = leaf.rep;
			position.releasedRepClaimed = true;
		}
		ethFees = leaf.collateralFees;
		leaf.collateralFees = 0;
		if (!leaf.released) commitment = leaf.commitment;
	}

	function accountOf(uint96 id) public view returns (Account memory account) {
		Position storage position = positions[id];
		if (position.node == 0) return account;
		Node storage leaf = nodes[position.node];
		account.owner = position.owner;
		account.batch = position.batch;
		account.maxHealthyPrice = leaf.lowestMaxHealthyPrice;
		account.reductionTargetCommitment = leaf.reductionTargetCommitment;
		(bool released, uint256 collateralFees) = _preview(position.node);
		account.ethFees = collateralFees;
		if (released) {
			if (!position.releasedRepClaimed) account.releasedRep = leaf.rep;
		} else {
			account.rep = leaf.rep;
			account.commitment = leaf.commitment;
		}
	}

	/// @dev A position queued for reduction takes `order` when it is nonzero, which keeps an imported
	/// position's place in the reduction queue, and the next order otherwise.
	function _create(address owner, uint96 batch, uint256 rep, uint256 commitment, uint256 price, uint256 reductionTargetCommitment, uint64 order) private returns (uint96 id) {
		require(owner != address(0) && commitment != 0, 'Invalid commitment position');
		require(lastPositionId != type(uint96).max, 'Commitment IDs exhausted');
		id = ++lastPositionId;
		uint256 node = ++lastNode;
		nodes[node] = Node({ parent: 0, left: 0, right: 0, rep: rep, commitment: commitment, collateralFees: 0, lowestMaxHealthyPrice: price, highestMaxHealthyPrice: price, positionId: id, height: 0, released: false, lastObservedHealthyEpoch: 0, reductionTargetCommitment: reductionTargetCommitment });
		positions[id] = Position({ owner: owner, batch: batch, node: node, releasedRepClaimed: false, lastRestoredHealthyEpoch: latestObservationEpoch });
		_insert(batch, node);
		if (batch != ACTIVE_BATCH) _registerReduction(id, order, commitment - reductionTargetCommitment);
	}

	/// @dev Split and merge both debit a detached source at its post-transfer price.
	/// Proportional auction claims keep their price and liquidation history separately.
	function _debitSource(Node storage source, uint256 rep, uint256 commitment, uint256 remainingMaxPrice) private {
		source.rep -= rep;
		source.commitment -= commitment;
		source.lowestMaxHealthyPrice = remainingMaxPrice;
	}

	/// @dev After a debit the source keeps as much of its reduction target as
	/// it can still cover. Only the excess can follow the commitment to the receiver.
	/// For example, transferring 60 from 100 with a target of 70 leaves a target
	/// of 40 here and passes 30 to the receiver before the minimum-size check.
	function _takeExcessTarget(Node storage source) private returns (uint256 excess) {
		if (source.reductionTargetCommitment > source.commitment) {
			excess = source.reductionTargetCommitment - source.commitment;
			source.reductionTargetCommitment = source.commitment;
		}
	}

	/// @dev The leaf must be detached before changing its active membership.
	/// Forced reductions can also fulfill a pending voluntary residual goal.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.reductionTargetCommitment != 0 && leaf.commitment <= leaf.reductionTargetCommitment) {
			leaf.reductionTargetCommitment = 0;
			position.batch = ACTIVE_BATCH;
		}
		if (leaf.commitment != 0) _insert(position.batch, position.node);
		_syncReservation(leaf.positionId, position.batch == ACTIVE_BATCH || leaf.commitment == 0 ? 0 : leaf.commitment - leaf.reductionTargetCommitment);
	}
}
