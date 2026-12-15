// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolCapitalModule } from '../capital/SecurityPoolCapitalModule.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';

/// @notice Security pool-owned collateral, commitment, fee and retirement accounting.
/// @dev The controller settles time and prices before mutations and owns token
/// custody. Keys are exact uint256 health thresholds followed by unique uint96
/// position IDs. Balanced paths depend on live positions, never price-key entropy.
/// Batch zero holds active positions. The current retirement cohort is closed to
/// new requests, which enter the next cohort. A reservation tracks the reduction
/// requested when a position retires to its remaining commitment target.
contract SecurityPoolCommitmentIndex is SecurityPoolCommitmentTree, SecurityPoolCapitalModule {
	// The same position has three independent orderings:
	// - Price trees route fees and measure capacity across active, current and next batches.
	// - Queue order reserves reductions across both retirement batches, even after a price rekey.
	// - Health epochs date distress from the first observation after the last recovery.
	// Detach before changing a leaf. _reinsert reconciles its batch and queue reservation.
	bool private constant FULL_COMMITMENT = false;
	bool private constant RETAINED_ONLY = true;

	uint96 private constant ACTIVE_BATCH = 0;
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

	struct Account {
		address owner;
		uint96 batch;
		uint256 rep;
		uint256 commitment;
		uint256 maxHealthyPrice;
		uint256 releasedRep;
		uint256 ethFees;
		uint256 remainingCommitment;
	}

	struct Cure {
		uint256 removed;
		uint256 freedRep;
		address owner;
	}

	struct Retirement {
		uint256 rep;
		uint256 commitment;
		uint96 boundaryPositionId;
	}

	enum RetirementStatus {
		NotRetiring,
		ImportsOpen,
		DemandExceedsHealthy,
		EarlierRequests,
		InsufficientSpare,
		Ready
	}

	struct RetirementPreview {
		RetirementStatus status;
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

	/// @dev An index clone binds only its capital ledger.
	function _bindingWords() internal pure override returns (uint256) {
		return 1;
	}

	/// @dev The bound capital ledger initializes its fresh clone once, in the transaction that creates it.
	function initialize() external onlyCapitalLedger {
		require(nextBatch == 0, 'Commitment index initialized');
		nextBatch = 1;
	}

	/// @dev Only a newly created child ledger can initialize imported cohorts.
	/// Opening the child requires sealImports; sealed cohorts cannot reopen.
	function initCohorts(uint96 currentId, uint96 nextId) external onlyCapitalLedger {
		require(nextBatch == 1 && lastPositionId == 0, 'Commitment imports already initialized');
		require(currentId != 0 && currentId < nextId, 'Invalid imported cohorts');
		currentBatch = currentId;
		nextBatch = nextId;
		importsOpen = true;
	}

	function importPosition(
		address owner,
		uint256 rep,
		uint256 commitment,
		uint256 maxHealthyPrice,
		uint96 batch,
		uint256 remainingCommitment,
		uint64 order
	) external onlyCapitalLedger returns (uint96) {
		require(importsOpen, 'Commitment imports are sealed');
		require(batch == ACTIVE_BATCH || batch == currentBatch || batch == nextBatch, 'Unknown imported cohort');
		require(
			remainingCommitment < commitment && (batch != ACTIVE_BATCH || remainingCommitment == 0),
			'Invalid imported retirement target'
		);
		return _create(owner, batch, rep, commitment, maxHealthyPrice, remainingCommitment, order);
	}

	function sealImports() external onlyCapitalLedger {
		require(importsOpen, 'Commitment imports are sealed');
		importsOpen = false;
	}

	/// @dev New commitments always start active. The controller limits the live
	/// slots per owner and checks collateral and desired health.
	function create(
		address owner,
		uint256 rep,
		uint256 commitment,
		uint256 maxHealthyPrice
	) external onlyCapitalLedger operational returns (uint96) {
		return _create(owner, ACTIVE_BATCH, rep, commitment, maxHealthyPrice, 0, 0);
	}

	/// @dev A closed retirement cohort may shrink or gain collateral, never gain commitment, preserving retirement priority.
	function replace(
		uint96 id,
		uint256 rep,
		uint256 commitment,
		uint256 maxHealthyPrice
	) public onlyCapitalLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(!leaf.retired && leaf.commitment != 0, 'Position is not live');
		if (position.batch == currentBatch && currentBatch != 0) {
			require(commitment <= leaf.commitment, 'Closed retirement commitment cannot increase');
		}
		_detach(position.batch, position.node);
		leaf.rep = rep;
		leaf.commitment = commitment;
		leaf.price = maxHealthyPrice;
		if (commitment == 0) {
			require(rep == 0, 'Uncommitted REP must leave index');
		}
		_reinsert(position);
	}

	/// @dev Fees remain attached to the old owner. The receiver gets a fresh ID
	/// in precisely the source cohort; its insertion is balanced by source removal.
	/// Each position uses its supplied post-split health price. The receiver can inherit
	/// the portion of the target above the source's new commitment, subject to the minimum.
	function split(
		uint96 id,
		address receiver,
		uint256 rep,
		uint256 commitment,
		uint256 remainingMaxPrice,
		uint256 receiverMaxPrice,
		uint256 minimumCommitment
	) external onlyCapitalLedger operational returns (uint96 receiverId) {
		_touch(id);
		Position storage source = positions[id];
		Node storage leaf = nodes[source.node];
		require(
			!leaf.retired && commitment != 0 && commitment <= leaf.commitment && rep <= leaf.rep,
			'Invalid commitment transfer'
		);
		require(commitment != leaf.commitment || rep == leaf.rep, 'Residual REP has no commitment');
		uint96 batch = source.batch;
		_detach(source.batch, source.node);
		_debitSource(leaf, rep, commitment, remainingMaxPrice);
		uint256 receiverTarget = _takeExcessTarget(leaf);
		// A residual target below the economic minimum becomes a full exit (#1563).
		if (receiverTarget < minimumCommitment) {
			receiverTarget = 0;
		}
		_reinsert(source);
		receiverId = _create(receiver, batch, rep, commitment, receiverMaxPrice, receiverTarget, 0);
	}

	/// @notice Move an exact active auction-cohort share into a new or existing owner position; the controller handles custody and past fees.
	/// A split inherits the cohort's liquidation clock. A merge keeps the receiver's clock and paid penalty, never the lots' age (#1810):
	/// permissionless bid claims must not create immediately vested takeovers of previously healthy principal.
	/// If merged lots make a healthy receiver distressed, its auction starts at the merge; the controller clears healthy merges only at a fresh price.
	/// A queued receiver retains its requested reduction, excluding the added commitment.
	function moveRepairAuctionShare(
		uint96 id,
		address owner,
		uint96 receiverId,
		uint256 rep,
		uint256 commitment,
		uint256 receiverMaxPrice
	) external onlyCapitalLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		// Touch first: the latest healthy observation may exist only on an
		// ancestor. Mutation epochs are independent and must also survive.
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(
			source.batch == ACTIVE_BATCH && !from.retired && from.commitment != 0,
			'Auction position is not active'
		);
		require(
			rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment,
			'Invalid auction commitment split'
		);
		require(
			Math.mulDiv(from.rep, commitment, from.commitment) == rep &&
				mulmod(from.rep, commitment, from.commitment) == 0,
			'Auction split must be proportional'
		);
		(uint64 observed, uint64 mutation) = (from.healthEpoch, source.healthyMutationEpoch);
		_detach(ACTIVE_BATCH, source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source);
		if (receiverId == 0) {
			receiverId = _create(owner, ACTIVE_BATCH, rep, commitment, from.price, 0, 0);
		} else {
			observed = _mergeAuctionShare(receiverId, rep, commitment, receiverMaxPrice);
			mutation = observed;
		}
		// Reinsertion may propagate tree history. Restore the split's two
		// original epochs or the merged position's single healthy boundary last.
		nodes[positions[receiverId].node].healthEpoch = observed;
		positions[receiverId].healthyMutationEpoch = mutation;
		return receiverId;
	}

	/// @dev A merge keeps the receiver's history, independent of the cohort.
	/// A queued receiver keeps the same reduction by retaining all new lots.
	function _mergeAuctionShare(
		uint96 receiverId,
		uint256 rep,
		uint256 commitment,
		uint256 receiverMaxPrice
	) private returns (uint64 lastHealthy) {
		_touch(receiverId);
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		require(!to.retired && to.commitment != 0, 'Position is not live');
		lastHealthy = _mergeHealthBoundary(receiverId, receiverMaxPrice);
		_detach(receiver.batch, receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.price = receiverMaxPrice;
		if (receiver.batch != ACTIVE_BATCH) {
			to.retainedCommitment += commitment;
		}
		_reinsert(receiver);
	}

	/// @dev Supports an existing receiver slot without refreshing retirement
	/// priority for the source. Both old fee entitlements stay with their respective
	/// owners. The positions use post-transfer health prices. A queued receiver can
	/// inherit the portion of the target above the source's new commitment.
	function transferTo(
		uint96 sourceId,
		uint96 receiverId,
		uint256 rep,
		uint256 commitment,
		uint256 sourceMaxPrice,
		uint256 receiverMaxPrice,
		uint256 minimumCommitment
	) external onlyCapitalLedger operational {
		require(sourceId != receiverId, 'Same commitment position');
		_touch(sourceId);
		_touch(receiverId);
		Position storage source = positions[sourceId];
		Position storage receiver = positions[receiverId];
		Node storage from = nodes[source.node];
		Node storage to = nodes[receiver.node];
		require(receiver.batch == ACTIVE_BATCH || source.batch == receiver.batch, 'Commitment cohorts differ');
		require(!from.retired && !to.retired && to.commitment != 0, 'Position is not live');
		require(commitment != 0 && commitment <= from.commitment && rep <= from.rep, 'Invalid commitment transfer');
		require(commitment != from.commitment || rep == from.rep, 'Residual REP has no commitment');
		_detach(source.batch, source.node);
		_detach(receiver.batch, receiver.node);
		if (receiver.batch != ACTIVE_BATCH) {
			_requeueRetirement(receiverId);
		}
		_debitSource(from, rep, commitment, sourceMaxPrice);
		to.rep += rep;
		to.commitment += commitment;
		to.price = receiverMaxPrice;
		uint256 inheritedTarget = _takeExcessTarget(from);
		// Never leave the receiver a residual target below the economic minimum (#1563).
		if (receiver.batch != ACTIVE_BATCH && to.retainedCommitment + inheritedTarget >= minimumCommitment) {
			to.retainedCommitment += inheritedTarget;
		}
		_reinsert(source);
		_reinsert(receiver);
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
	function _distressObservation(uint96 id) private view returns (uint64) {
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

	/// @dev The controller calls only after an actual healthy mutation at a fresh
	/// price, or full retirement. A stale-price deposit must not reset distress.
	function clearLiquidation(uint96 id) external onlyCapitalLedger {
		positions[id].healthyMutationEpoch = healthObservationEpoch;
	}

	/// @dev A newly distressed receiver starts earning a penalty at the merge.
	/// The caller touches the leaf first so its epoch already includes lazy tags.
	function _mergeHealthBoundary(uint96 receiverId, uint256 receiverMaxPrice) private returns (uint64 lastHealthy) {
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

	function _penaltyPaid(uint96 id, uint64 observation) private view returns (uint256) {
		return
			liquidationPenalties[id].started == observationTimes[observation]
				? liquidationPenalties[id].paidAttoRep
				: 0;
	}

	function _recordPenalty(uint96 id, uint64 observation, uint256 paidAttoRep) private {
		liquidationPenalties[id] = LiquidationPenalty(observationTimes[observation], paidAttoRep);
	}

	// Cures and takeovers

	/// @dev Remove unbacked nominal K, down to `target`, under exactly the ordinary
	/// collateral floor. Custody remains with the controller. The cut uses only
	/// unhealthy K, so it never consumes the healthy spare that retirements wait
	/// for. Any reduction left between the result and `target` must be at least
	/// the economic minimum: a smaller rest is cut at once when spare allows, and
	/// otherwise grows to that minimum. `ownerExit` waives this for an owner
	/// leaving entirely, whose rest is queued for retirement whatever its size.
	/// An owner's own reduction (`ownerExit` or a nonzero target) whose deficit is
	/// below the minimum cuts nothing and queues instead; only a takeover cures it.
	function cure(
		uint96 id,
		uint256 price,
		uint256 multiplier,
		uint256 minimumCommitment,
		uint256 demand,
		uint256 target,
		bool ownerExit
	) public onlyCapitalLedger operational returns (Cure memory result) {
		return
			_cure({
				id: id,
				price: price,
				multiplier: multiplier,
				minimumCommitment: minimumCommitment,
				demand: demand,
				target: target,
				ownerExit: ownerExit,
				priceValid: true
			});
	}

	// Owner cures require a fresh price at the ledger. Takeovers may use an expired
	// price to reduce commitment, but cannot certify a recovery from that price.
	function _cure(
		uint96 id,
		uint256 price,
		uint256 multiplier,
		uint256 minimumCommitment,
		uint256 demand,
		uint256 target,
		bool ownerExit,
		bool priceValid
	) private returns (Cure memory result) {
		Account memory account = accountOf(id);
		require(account.owner != address(0) && account.commitment > target, 'Position is not live');
		uint256 supported = CapitalMath.repBackedAmount(account.rep, multiplier, price);
		result.owner = account.owner;
		if (supported >= account.commitment) {
			if (priceValid) {
				positions[id].healthyMutationEpoch = healthObservationEpoch;
			}
			return result;
		}
		(, uint256 totalCommitment) = totals();
		uint256 spare = totalCommitment > demand ? totalCommitment - demand : 0;
		uint256 removed = CapitalMath.curableCommitment(
			account.commitment,
			account.rep,
			supported,
			target,
			minimumCommitment,
			spare,
			ownerExit
		);
		uint256 remaining = account.commitment - removed;
		result.removed = removed;
		if (removed != 0) {
			if (remaining == 0) {
				replace(id, 0, 0, 0);
				result.freedRep = account.rep;
			} else {
				replace(id, account.rep, remaining, CapitalMath.repBackedAmount(account.rep, multiplier, remaining));
			}
		}
		if (priceValid && remaining <= supported) {
			positions[id].healthyMutationEpoch = healthObservationEpoch;
		}
	}

	/// @notice Cure at the conservative price, then quote a repair funded by the takeover reward.
	/// The pre-cure observation retains liquidation auction age even if a spare-limited cure
	/// temporarily brings the source between the liquidation and repair prices.
	function takeover(
		uint96 id,
		uint96 cohort,
		address receiver,
		uint256 requested,
		uint256 minimumCommitment,
		uint256 demand,
		uint256 price,
		uint256 repairPrice,
		uint256 multiplier,
		bool priceValid
	)
		external
		onlyCapitalLedger
		operational
		returns (Cure memory cured, Account memory source, uint256 commitment, uint256 takeoverReward, uint256 debit)
	{
		uint64 observation = _distressObservation(id);
		require(observation != 0, 'Adverse observation missing');
		uint256 elapsed = block.timestamp - _auctionStart(id, observation);
		uint256 penaltyPaid = _penaltyPaid(id, observation);
		{
			// An adverse observation implies a live, unretired leaf.
			Node storage leaf = nodes[positions[id].node];
			require(positions[id].owner != receiver && leaf.price < price, 'Position does not need takeover');
			require(requested > 0 && requested <= leaf.commitment, 'Invalid takeover commitment');
		}
		require(id != cohort, 'Claim an individual repair auction bid');
		cured = _cure({
			id: id,
			price: repairPrice,
			multiplier: multiplier,
			minimumCommitment: minimumCommitment,
			demand: demand,
			target: 0,
			ownerExit: false,
			priceValid: priceValid
		});
		source = accountOf(id);
		// Minimum-size commitments can be replaced: REP not paid as a takeover reward returns to
		// the source owner's free principal rather than transferred to the receiver.
		// A cut that alone repairs the position leaves nothing to take over.
		if (cured.removed != 0 && (source.commitment == 0 || source.maxHealthyPrice >= repairPrice))
			return (cured, source, 0, 0, 0);
		uint256 availableTakeoverReward = _unpaidPenalty(source.rep, penaltyPaid, elapsed);
		CapitalMath.TakeoverTerms memory terms = CapitalMath.TakeoverTerms({
			minimumCommitment: minimumCommitment,
			multiplierBps: multiplier,
			liquidationPrice: price,
			repairPrice: repairPrice
		});
		(commitment, takeoverReward, debit) = CapitalMath.quoteTakeover(
			source.rep,
			source.commitment,
			requested,
			availableTakeoverReward,
			terms
		);
		_recordPenalty(id, observation, penaltyPaid + takeoverReward);
	}

	/// @dev Restore earlier payouts to the penalty basis before applying elapsed
	/// time. Repeated takeovers can collect only the unpaid part of that total.
	function _unpaidPenalty(uint256 remainingRep, uint256 paid, uint256 elapsed) private pure returns (uint256) {
		uint256 vested = Math.mulDiv(
			remainingRep + paid,
			Math.min(elapsed, LIQUIDATION_AUCTION_DURATION),
			LIQUIDATION_AUCTION_DURATION
		);
		return vested > paid ? vested - paid : 0;
	}

	// Capacity and fee distribution

	/// @notice Returns required backing in attoREP for a commitment in raw collateral token units.
	/// @param commitment Underwritten amount in raw collateral token units.
	/// @param price AttoREP per raw collateral token unit, scaled by SecurityPoolUtils.PRICE_PRECISION.
	/// @param multiplier Security multiplier in basis points.
	/// @param health Target health factor in basis points; 10,000 is 100%.
	/// @dev Each conversion rounds up separately to avoid understating required backing.
	function requiredRep(
		uint256 commitment,
		uint256 price,
		uint256 multiplier,
		uint256 health
	) external pure returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, price, multiplier, health);
	}

	/// @notice Existing demand and fee allocation count all healthy commitment until exit.
	function eligibleCommitment(uint256 acceptedPrice) public view returns (uint256) {
		return
			_eligibleAmount(roots[ACTIVE_BATCH], acceptedPrice, FULL_COMMITMENT) +
			_eligibleAmount(_currentRoot(), acceptedPrice, FULL_COMMITMENT) +
			_eligibleAmount(roots[nextBatch], acceptedPrice, FULL_COMMITMENT);
	}

	/// @notice New demand may use only the amount each retiring owner explicitly retains.
	function eligibleActiveCommitment(uint256 acceptedPrice) external view returns (uint256) {
		return
			_eligibleAmount(roots[ACTIVE_BATCH], acceptedPrice, FULL_COMMITMENT) +
			_eligibleAmount(_currentRoot(), acceptedPrice, RETAINED_ONLY) +
			_eligibleAmount(roots[nextBatch], acceptedPrice, RETAINED_ONLY);
	}

	function totals() public view returns (uint256 rep, uint256 commitment) {
		Node storage active = nodes[roots[ACTIVE_BATCH]];
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		return (active.rep + current.rep + next.rep, active.commitment + current.commitment + next.commitment);
	}

	/// @dev Each batch takes a floored share of the remaining fees. The last
	/// eligible batch gets the balance. Root order affects rounding.
	function _creditFees(uint256 acceptedPrice, uint256 remainingCommitment, uint256 remainingFees) internal {
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		for (uint256 i; i < 3; i++) {
			uint256 root = batchRoots[i];
			uint256 eligible = _eligibleAmount(root, acceptedPrice, FULL_COMMITMENT);
			if (eligible == 0) {
				continue;
			}
			uint256 batchFees = Math.mulDiv(remainingFees, eligible, remainingCommitment);
			_credit(root, acceptedPrice, eligible, batchFees);
			remainingCommitment -= eligible;
			remainingFees -= batchFees;
		}
	}

	/// @notice Unhealthy commitment remains in the earnings denominator. The
	/// controller handles the unassigned funds without scanning their owners.
	function creditProportionalFees(
		uint256 acceptedPrice,
		uint256 ethAmount
	) external onlyCapitalLedger returns (uint256 unassignedEth) {
		(, uint256 total) = totals();
		uint256 eligible = acceptedPrice == 0 ? 0 : eligibleCommitment(acceptedPrice);
		uint256 assignedFees = total == 0 ? 0 : Math.mulDiv(ethAmount, eligible, total);
		if (eligible != 0) {
			require(!importsOpen, 'Commitment imports are open');
			_creditFees(acceptedPrice, eligible, assignedFees);
		}
		return ethAmount - assignedFees;
	}

	// Retirement requests and service

	function requestRetirement(
		uint96 id,
		uint256 remainingCommitment,
		uint256 minimumCommitment
	) external onlyCapitalLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(position.batch == ACTIVE_BATCH && leaf.commitment != 0, 'Position is not active');
		require(remainingCommitment < leaf.commitment, 'Retirement must reduce commitment');
		require(
			remainingCommitment == 0 ||
				(remainingCommitment >= minimumCommitment &&
					leaf.commitment - remainingCommitment >= minimumCommitment),
			'Retirement below economic minimum'
		);
		_detach(ACTIVE_BATCH, position.node);
		position.batch = nextBatch;
		_assignRetirementOrder(id);
		leaf.retainedCommitment = remainingCommitment;
		_insert(nextBatch, position.node);
		_syncReservation(id, leaf.commitment - remainingCommitment);
	}

	/// @notice Serves exactly the requested position when ready. A position without
	/// a pending request, including zero, is left unchanged.
	/// @dev A requested position may finish without processing earlier owners,
	/// provided their queued reductions remain fully reserved. Targeted
	/// service is all-or-nothing: partial rekeying could otherwise jump the same
	/// earlier requests on a subsequent call without adding any collateral.
	function retire(
		uint256 acceptedPrice,
		uint256 demand,
		uint96 id
	) external onlyCapitalLedger operational returns (Retirement memory result) {
		RetirementPreview memory preview = previewRetirement(id, acceptedPrice, demand);
		if (preview.status == RetirementStatus.NotRetiring) return result;
		_touch(id);
		_promote();
		if (preview.status != RetirementStatus.Ready) return result;
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		_detach(position.batch, position.node);
		result.commitment = preview.commitmentReduction;
		_syncReservation(id, 0);
		if (leaf.retainedCommitment == 0) {
			result.rep = leaf.rep;
			// Detached above, so the closed leaf has no ancestors.
			leaf.retired = true;
		} else {
			leaf.commitment = leaf.retainedCommitment;
			_reinsert(position);
			// Only the capital ledger knows the multiplier. It must reprice this
			// leaf with the reduced commitment before serving another request.
			result.boundaryPositionId = id;
		}
	}

	/// @notice Exact current-state readiness for all-or-nothing targeted service.
	/// @dev The ledger may checkpoint matured demand before execution. Price
	/// freshness and ledger freeze/import authorization remain its responsibility.
	/// Requested amounts are populated even when readiness is blocked. A served
	/// retirement is read from the position's own leaf without mutating claims.
	function previewRetirement(
		uint96 id,
		uint256 acceptedPrice,
		uint256 demand
	) public view returns (RetirementPreview memory result) {
		result.effectiveCurrentBatch = currentBatch;
		if (_currentRoot() == 0) {
			result.effectiveCurrentBatch = roots[nextBatch] == 0 ? 0 : nextBatch;
		}
		Account memory account = accountOf(id);
		if (account.batch == ACTIVE_BATCH || account.commitment == 0) return result;
		result.commitmentReduction = account.commitment - account.remainingCommitment;
		if (account.remainingCommitment == 0) {
			result.releasedRep = account.rep;
		}
		result.healthyCommitment = eligibleCommitment(acceptedPrice);
		result.spareCommitment = result.healthyCommitment > demand ? result.healthyCommitment - demand : 0;
		result.queuedAheadCommitment = _queuedAhead(id);
		result.status = _retirementStatus(result, demand, account.maxHealthyPrice >= acceptedPrice);
	}

	/// @dev Earlier requests reserve spare first. Removing unhealthy commitment
	/// costs no healthy capacity, but still respects that queue.
	function _retirementStatus(
		RetirementPreview memory preview,
		uint256 demand,
		bool healthy
	) private view returns (RetirementStatus) {
		if (importsOpen) return RetirementStatus.ImportsOpen;
		if (preview.healthyCommitment < demand) return RetirementStatus.DemandExceedsHealthy;
		if (preview.spareCommitment < preview.queuedAheadCommitment) return RetirementStatus.EarlierRequests;
		uint256 available = preview.spareCommitment - preview.queuedAheadCommitment;
		if (healthy && available < preview.commitmentReduction) return RetirementStatus.InsufficientSpare;
		return RetirementStatus.Ready;
	}

	// Retirement priority is global across both cohorts. Keep the reservation
	// at the original order until the position exits or explicitly requeues.
	/// @dev The closed retirement cohort's root, or zero when no cohort is current.
	function _currentRoot() private view returns (uint256) {
		return currentBatch == 0 ? 0 : roots[currentBatch];
	}

	function _promote() private {
		if (_currentRoot() != 0) return;
		currentBatch = 0;
		if (roots[nextBatch] == 0) return;
		currentBatch = nextBatch;
		require(nextBatch != type(uint96).max, 'Retirement batch IDs exhausted');
		++nextBatch;
	}

	/// @dev Imports preserve the source order. Fresh requests follow every
	/// imported order, even when imports arrive out of sequence.
	function _registerRetirement(uint96 id, uint64 order, uint256 reduction) private {
		if (order == 0) {
			_assignRetirementOrder(id);
		} else {
			retirementOrder[id] = order;
			if (lastRetirementOrder < order) {
				lastRetirementOrder = order;
			}
		}
		_syncReservation(id, reduction);
	}

	/// @dev A uint64 Fenwick tree bounds both updates and reads to 65 slots,
	/// independent of queue length, health rekeys, and the number of earlier owners.
	/// Reserve every earlier requested reduction conservatively, even if unhealthy.
	function _queuedAhead(uint96 id) private view returns (uint256 ahead) {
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
	function _requeueRetirement(uint96 id) private {
		_syncReservation(id, 0);
		_assignRetirementOrder(id);
	}

	function _assignRetirementOrder(uint96 id) private {
		require(lastRetirementOrder != type(uint64).max, 'Retirement order exhausted');
		retirementOrder[id] = ++lastRetirementOrder;
	}

	function _syncReservation(uint96 id, uint256 newReduction) private {
		uint256 previousReduction = reservedReduction[id];
		if (previousReduction == newReduction) return;
		uint256 cursor = retirementOrder[id];
		require(cursor != 0, 'Retirement order missing');
		reservedReduction[id] = newReduction;
		while (cursor <= RETIREMENT_TREE_ROOT) {
			if (newReduction > previousReduction) {
				reservedByOrderTree[cursor] += newReduction - previousReduction;
			} else {
				reservedByOrderTree[cursor] -= previousReduction - newReduction;
			}
			cursor += cursor & (~cursor + 1);
		}
	}

	// Claims and position updates

	/// @dev Also returns the live commitment after settling lazy retirement, so the
	/// caller can tell a retired position apart without a second fee preview.
	function claim(
		uint96 id
	) external onlyCapitalLedger operational returns (uint256 releasedRep, uint256 ethFees, uint256 commitment) {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		if (leaf.retired && !position.retiredRepClaimed) {
			releasedRep = leaf.rep;
			position.retiredRepClaimed = true;
		}
		ethFees = leaf.collateralFees;
		leaf.collateralFees = 0;
		if (!leaf.retired) {
			commitment = leaf.commitment;
		}
	}

	function accountOf(uint96 id) public view returns (Account memory account) {
		Position storage position = positions[id];
		if (position.node == 0) return account;
		Node storage leaf = nodes[position.node];
		account.owner = position.owner;
		account.batch = position.batch;
		account.maxHealthyPrice = leaf.price;
		account.remainingCommitment = leaf.retainedCommitment;
		(bool retired, uint256 collateralFees) = _preview(position.node);
		account.ethFees = collateralFees;
		if (retired) {
			if (!position.retiredRepClaimed) {
				account.releasedRep = leaf.rep;
			}
		} else {
			account.rep = leaf.rep;
			account.commitment = leaf.commitment;
		}
	}

	/// @dev A retiring position takes `order` when it is nonzero, which keeps an imported
	/// position's place in the retirement queue, and the next order otherwise.
	function _create(
		address owner,
		uint96 batch,
		uint256 rep,
		uint256 commitment,
		uint256 price,
		uint256 remainingCommitment,
		uint64 order
	) private returns (uint96 id) {
		require(owner != address(0) && commitment != 0, 'Invalid commitment position');
		require(lastPositionId != type(uint96).max, 'Commitment IDs exhausted');
		id = ++lastPositionId;
		uint256 node = ++lastNode;
		nodes[node] = Node({
			parent: 0,
			left: 0,
			right: 0,
			rep: rep,
			commitment: commitment,
			collateralFees: 0,
			price: price,
			maximumPrice: price,
			positionId: id,
			height: 0,
			retired: false,
			healthEpoch: 0,
			retainedCommitment: remainingCommitment
		});
		positions[id] = Position({
			owner: owner,
			batch: batch,
			node: node,
			retiredRepClaimed: false,
			healthyMutationEpoch: healthObservationEpoch
		});
		_insert(batch, node);
		if (batch != ACTIVE_BATCH) {
			_registerRetirement(id, order, commitment - remainingCommitment);
		}
	}

	/// @dev Split and merge both debit a detached source at its post-transfer price.
	/// Proportional auction claims keep their price and liquidation history separately.
	function _debitSource(Node storage source, uint256 rep, uint256 commitment, uint256 remainingMaxPrice) private {
		source.rep -= rep;
		source.commitment -= commitment;
		source.price = remainingMaxPrice;
	}

	/// @dev After a debit the source keeps as much of its retirement target as
	/// it can still cover. Only the excess can follow the commitment to the receiver.
	/// For example, transferring 60 from 100 with a target of 70 leaves a target
	/// of 40 here and passes 30 to the receiver before the minimum-size check.
	function _takeExcessTarget(Node storage source) private returns (uint256 excess) {
		if (source.retainedCommitment > source.commitment) {
			excess = source.retainedCommitment - source.commitment;
			source.retainedCommitment = source.commitment;
		}
	}

	/// @dev The leaf must be detached before changing its active membership.
	/// Forced reductions can also fulfill a pending voluntary residual goal.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.retainedCommitment != 0 && leaf.commitment <= leaf.retainedCommitment) {
			leaf.retainedCommitment = 0;
			position.batch = ACTIVE_BATCH;
		}
		if (leaf.commitment != 0) {
			_insert(position.batch, position.node);
		}
		_syncReservation(
			leaf.positionId,
			position.batch == ACTIVE_BATCH || leaf.commitment == 0 ? 0 : leaf.commitment - leaf.retainedCommitment
		);
	}
}
