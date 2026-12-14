// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolCapitalModule } from '../capital/SecurityPoolCapitalModule.sol';

/// @dev Persistent history for the commitment index. A change to a position's
/// health price must not reorder its exit or reset its liquidation clock.
/// The index owns balances and tree membership. This layer owns queue reservations,
/// observation times and penalties. It adds no external contract or delegate call.
abstract contract SecurityPoolCommitmentHistory is SecurityPoolCommitmentTree, SecurityPoolCapitalModule {
	uint96 internal constant ACTIVE_BATCH = 0;
	uint256 private constant RETIREMENT_TREE_ROOT = uint256(1) << 64;

	uint96 public lastPositionId;
	uint96 public currentBatch;
	uint96 public nextBatch;
	uint64 private lastRetirementOrder;
	mapping(uint96 => uint64) public retirementOrder;
	mapping(uint96 positionId => uint256 reduction) private reservedReduction;
	mapping(uint256 order => uint256 total) private reservedByOrderTree;
	bool public importsOpen;
	uint64 public healthObservationEpoch;
	uint48 private distressRestart;
	uint256 private observedPrice;
	mapping(uint64 epoch => uint48 timestamp) private observationTimes;
	/// Merge time of a receiver a repair-auction merge made distressed; its auction cannot start before it.
	mapping(uint96 positionId => uint48 timestamp) private auctionStartFloors;

	struct LiquidationPenalty {
		uint48 started;
		uint256 paidAttoRep;
	}

	mapping(uint96 => LiquidationPenalty) private liquidationPenalties;
	uint256 public constant LIQUIDATION_AUCTION_DURATION = 1 hours;

	modifier operational() {
		require(!importsOpen, 'Commitment imports are open');
		_;
	}

	// Retirement priority is global across both cohorts. Keep the reservation
	// at the original order until the position exits or explicitly requeues.
	/// @dev The closed retirement cohort's root, or zero when no cohort is current.
	function _currentRoot() internal view returns (uint256) {
		return currentBatch == 0 ? 0 : roots[currentBatch];
	}

	function _promote() internal {
		if (_currentRoot() != 0) return;
		currentBatch = 0;
		if (roots[nextBatch] == 0) return;
		currentBatch = nextBatch;
		require(nextBatch != type(uint96).max, 'Retirement batch IDs exhausted');
		++nextBatch;
	}

	/// @dev Imports preserve the source order. Fresh requests follow every
	/// imported order, even when imports arrive out of sequence.
	function _registerRetirement(uint96 id, uint64 order, uint256 reduction) internal {
		if (order == 0) _assignRetirementOrder(id);
		else {
			retirementOrder[id] = order;
			if (lastRetirementOrder < order) lastRetirementOrder = order;
		}
		_syncReservation(id, reduction);
	}

	/// @dev A uint64 Fenwick tree bounds both updates and reads to 65 slots,
	/// independent of queue length, health rekeys, and the number of earlier owners.
	/// Reserve every earlier requested reduction conservatively, even if unhealthy.
	function _queuedAhead(uint96 id) internal view returns (uint256 ahead) {
		uint256 cursor = retirementOrder[id];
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
	function _requeueRetirement(uint96 id) internal {
		_syncReservation(id, 0);
		_assignRetirementOrder(id);
	}

	function _assignRetirementOrder(uint96 id) internal {
		require(lastRetirementOrder != type(uint64).max, 'Retirement order exhausted');
		retirementOrder[id] = ++lastRetirementOrder;
	}

	function _syncReservation(uint96 id, uint256 newReduction) internal {
		uint256 previousReduction = reservedReduction[id];
		if (previousReduction == newReduction) return;
		uint256 cursor = retirementOrder[id];
		require(cursor != 0, 'Retirement order missing');
		reservedReduction[id] = newReduction;
		while (cursor <= RETIREMENT_TREE_ROOT) {
			if (newReduction > previousReduction) reservedByOrderTree[cursor] += newReduction - previousReduction;
			else reservedByOrderTree[cursor] -= previousReduction - newReduction;
			cursor += cursor & (~cursor + 1);
		}
	}

	// Health observations are independent of queue order and wall-clock restarts.
	/// @notice Record a fresh-price lower bound for the reported liquidation start.
	/// @dev Compensation elapsed time retains the original adverse observation.
	function restartLiquidationClock() external onlyCapitalLedger {
		distressRestart = CheckedCast.toUint48(block.timestamp);
	}

	/// @notice Record which existing live positions are healthy at a fresh price.
	/// @dev Epochs distinguish recovery and relapse even within the same block.
	function observeHealthy(uint256 price) external onlyCapitalLedger operational {
		require(block.timestamp <= type(uint48).max, 'Commitment clock exhausted');
		uint64 epoch = ++healthObservationEpoch;
		observationTimes[epoch] = uint48(block.timestamp);
		observedPrice = price;
		_observeHealthy(roots[ACTIVE_BATCH], price, epoch);
		_observeHealthy(_currentRoot(), price, epoch);
		_observeHealthy(roots[nextBatch], price, epoch);
	}

	/// @notice Distress begins at the first adverse oracle observation after the
	/// position's latest recovery. No keeper transaction starts or resets a clock;
	/// only a repair-auction merge can move the auction start later (`_auctionStart`).
	/// One tree path combines lazy healthy observations; retirement marks only the detached leaf.
	function _distressObservation(uint96 id) internal view returns (uint64) {
		uint256 cursor = positions[id].node;
		Node storage leaf = nodes[cursor];
		if (cursor == 0 || leaf.commitment == 0 || leaf.retired || leaf.price >= observedPrice) return 0;
		uint64 lastHealthyEpoch = uint64(Math.max(healthEpoch(id), positions[id].healthyMutationEpoch));
		if (lastHealthyEpoch == healthObservationEpoch) return 0;
		return lastHealthyEpoch + 1;
	}

	/// @dev The auction starts at the adverse observation, or later when an
	/// auction merge made a healthy receiver distressed. A merge floor never outlives
	/// its liquidation: any later observation is newer than the merge.
	function _auctionStart(uint96 id, uint64 observation) internal view returns (uint48) {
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

	/// @dev The controller calls only after an actual healthy mutation at a fresh
	/// price, or full retirement. A stale-price deposit must not reset distress.
	function clearLiquidation(uint96 id) external onlyCapitalLedger {
		positions[id].healthyMutationEpoch = healthObservationEpoch;
	}

	/// @dev A newly distressed receiver starts earning a penalty at the merge.
	/// The caller touches the leaf first so its epoch already includes lazy tags.
	function _mergeHealthBoundary(uint96 receiverId, uint256 receiverMaxPrice) internal returns (uint64 lastHealthy) {
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		lastHealthy = uint64(Math.max(to.healthEpoch, receiver.healthyMutationEpoch));
		if (lastHealthy == healthObservationEpoch && receiverMaxPrice < observedPrice) {
			// The merge caused distress. Treat the latest observation as the
			// first adverse one, with no penalty earned before this transaction.
			lastHealthy = healthObservationEpoch - 1;
			auctionStartFloors[receiverId] = CheckedCast.toUint48(block.timestamp);
			delete liquidationPenalties[receiverId];
		}
	}

	function liquidationPenaltyPaid(uint96 id) public view returns (uint256) {
		return _penaltyPaid(id, _distressObservation(id));
	}

	function _penaltyPaid(uint96 id, uint64 observation) internal view returns (uint256) {
		return
			liquidationPenalties[id].started == observationTimes[observation]
				? liquidationPenalties[id].paidAttoRep
				: 0;
	}

	function _recordPenalty(uint96 id, uint64 observation, uint256 paidAttoRep) internal {
		liquidationPenalties[id] = LiquidationPenalty(observationTimes[observation], paidAttoRep);
	}
}
