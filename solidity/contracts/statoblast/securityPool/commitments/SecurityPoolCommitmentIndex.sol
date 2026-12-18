// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolPriceHistory } from './SecurityPoolPriceHistory.sol';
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
	uint256 public constant LIQUIDATION_AUCTION_DURATION = CapitalMath.LIQUIDATION_AUCTION_DURATION;

	/// @dev Terms fixed when a price report is accepted. Prices are attoREP per raw collateral unit,
	/// scaled by SecurityPoolUtils.PRICE_PRECISION.
	struct Observation {
		uint48 timestamp;
		/// A position whose maximum healthy price is below this one becomes distressed.
		uint256 liquidationPrice;
		/// A distressed position must regain backing at this price.
		uint256 conservativePrice;
		/// Immutable numerator and denominator for this report's allocation.
		uint256 budget;
		uint256 deficitBound;
		/// Release integer rounding slack after all shares have been assigned.
		uint256 unassigned;
		uint256 count;
	}

	/// @dev A position's auction once a cut or fill has changed its threshold. Before that, the price
	/// history alone identifies the triggering observation. Deleting this state ends the auction.
	struct Liquidation {
		/// The triggering observation, or zero while the price history identifies it.
		uint64 epoch;
		/// When a funded repair opened this auction for its remainder, otherwise zero.
		uint48 remainderStarted;
		uint256 rewardPaidAttoRep;
		/// Fixed on the first transfer, even when it pays zero. Zero until then.
		uint256 firstHourAttoRep;
		uint256 spare;
	}

	mapping(uint64 epoch => Observation) private observations;
	/// @dev Accepted liquidation prices. The first one above a position's threshold triggers its auction.
	SecurityPoolPriceHistory.History private liquidationPrices;
	mapping(uint96 positionId => Liquidation) private liquidations;
	/// Reserved cuts are never available to a purchase, exit or another report.
	uint256 public reservedSpareRawCollateral;
	uint256 private backingMultiplierBps;
	uint96 private auctionId;
	uint256 private lotSize;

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
	function initialize(uint256 multiplier) external onlyUnderwriterLedger {
		require(nextBatch == 0, 'Commitment index initialized');
		backingMultiplierBps = multiplier;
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
	/// merges only outside liquidation or after the parent universe has forked.
	function moveRepairAuctionShare(uint96 id, address owner, uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) external onlyUnderwriterLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(source.batch == ACTIVE_BATCH && !from.released && from.commitment != 0, 'Auction position is not active');
		require(rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment, 'Invalid auction commitment split');
		require(Math.mulDiv(from.rep, commitment, from.commitment) == rep && mulmod(from.rep, commitment, from.commitment) == 0, 'Auction split must be proportional');
		_pin(id, _distressObservation(id));
		uint256 share = Math.mulDiv(liquidations[id].spare, commitment, from.commitment);
		liquidations[id].spare -= share;
		_detach(ACTIVE_BATCH, source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source);
		if (receiverId == 0) {
			receiverId = _create(owner, ACTIVE_BATCH, rep, commitment, from.lowestMaxHealthyPrice, 0, 0);
			positions[receiverId].lastRestoredHealthyEpoch = source.lastRestoredHealthyEpoch;
			if (liquidations[id].epoch != 0) {
				liquidations[receiverId].epoch = liquidations[id].epoch;
				liquidations[receiverId].spare = share;
				_exclude(positions[receiverId].node);
			}
		} else {
			reservedSpareRawCollateral -= share;
			_mergeAuctionShare(receiverId, rep, commitment, receiverMaxPrice);
		}
		return receiverId;
	}

	/// @dev A merge keeps the receiver's history, independent of the auction position.
	/// A queued receiver keeps the same reduction by retaining all new lots.
	function _mergeAuctionShare(uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) private {
		_touch(receiverId);
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		require(!to.released && to.commitment != 0, 'Position is not live');
		receiver.lastRestoredHealthyEpoch = latestObservationEpoch;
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

	/// @notice Reserve spare in proportion to newly distressed positions' deficits.
	/// @dev Each of the two rounded divisions in repBackedAmount can lose up to
	/// count - 1 units across the cohort compared to dividing once in aggregate.
	/// Subtract that bound after each division so the sum of individual deficits
	/// cannot exceed the denominator. One position gets the exact deficit.
	function recordObservation(uint256 liquidationPrice, uint256 conservativePrice, uint256 demandRawCollateral) external onlyUnderwriterLedger operational {
		uint64 epoch = ++latestObservationEpoch;
		Observation storage observation = observations[epoch];
		observation.timestamp = CheckedCast.toUint48(block.timestamp);
		observation.liquidationPrice = liquidationPrice;
		observation.conservativePrice = conservativePrice;
		liquidationPrices.record(epoch, liquidationPrice);
		Eligible memory group;
		_collectDistress(roots[ACTIVE_BATCH], liquidationPrice, group);
		_collectDistress(_currentRoot(), liquidationPrice, group);
		_collectDistress(roots[nextBatch], liquidationPrice, group);
		if (group.count == 0) return;
		uint256 rounding = group.count - 1;
		uint256 backing = Math.saturatingSub(Math.mulDiv(group.rep, 10_000, backingMultiplierBps), rounding);
		uint256 supported = Math.saturatingSub(Math.mulDiv(backing, 1e18, conservativePrice), rounding);
		uint256 bound = Math.saturatingSub(group.commitment, supported);
		// Auction lots divide exactly at the multiplier. Account for the
		// second floor per lot so splitting a bid never creates a rounding debt.
		if (auctionId != 0 && _distressObservation(auctionId) == epoch) {
			uint256 lots = nodes[positions[auctionId].node].commitment / lotSize;
			bound = Math.min(group.commitment, bound + lots - 1);
		}
		uint256 budget = Math.min(bound, _unreserved(demandRawCollateral));
		if (budget == 0) return;
		observation.budget = budget;
		observation.deficitBound = bound;
		observation.unassigned = budget;
		observation.count = group.count;
		reservedSpareRawCollateral += budget;
	}

	/// @dev A position's first mutation moves its share from the report to
	/// the position. It cannot change the fraction for any other position.
	function _pin(uint96 id, uint64 epoch) private {
		Liquidation storage auction = liquidations[id];
		if (auction.epoch != 0 || epoch == 0) return;
		Observation storage observation = observations[epoch];
		if (observation.budget != 0) {
			(, , uint256 share) = _termsAt(id, epoch);
			auction.spare = share;
			observation.unassigned -= share;
			if (--observation.count == 0) reservedSpareRawCollateral -= observation.unassigned;
		}
		auction.epoch = epoch;
	}

	/// @dev The observation that triggered the position's open auction, or zero without one.
	/// Only observations after the position's last resolved epoch can trigger it.
	function _distressObservation(uint96 id) private view returns (uint64) {
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		if (leaf.commitment == 0 || leaf.released) return 0;
		uint64 pinned = liquidations[id].epoch;
		if (pinned != 0) return pinned;
		return liquidationPrices.firstAbove(position.lastRestoredHealthyEpoch, latestObservationEpoch, leaf.lowestMaxHealthyPrice);
	}

	/// @notice Prices and remaining free cut of the position's open auction, or zeros without one.
	function liquidationTerms(uint96 id) public view returns (uint256 liquidation, uint256 conservative, uint256 spare, uint256 firstHourAttoRep) {
		(liquidation, conservative, spare) = _termsAt(id, _distressObservation(id));
		Liquidation storage auction = liquidations[id];
		return (liquidation, conservative, spare, auction.firstHourAttoRep);
	}

	function _termsAt(uint96 id, uint64 epoch) private view returns (uint256 liquidationPrice, uint256 conservativePrice, uint256 spareRawCollateral) {
		Observation storage observation = observations[epoch];
		if (liquidations[id].epoch != 0) {
			spareRawCollateral = liquidations[id].spare;
		} else if (observation.budget != 0) {
			Node storage leaf = nodes[positions[id].node];
			uint256 lots = id == auctionId ? leaf.commitment / lotSize : 1;
			uint256 supported = CapitalMath.repBackedAmount(leaf.rep / lots, backingMultiplierBps, observation.conservativePrice);
			spareRawCollateral = lots * Math.mulDiv(Math.saturatingSub(leaf.commitment / lots, supported), observation.budget, observation.deficitBound);
		}
		return (observation.liquidationPrice, observation.conservativePrice, spareRawCollateral);
	}

	function _startedAt(uint96 id, uint64 epoch) private view returns (uint48) {
		return epoch == 0 ? 0 : uint48(Math.max(observations[epoch].timestamp, liquidations[id].remainderStarted));
	}

	function liquidationStarted(uint96 id) public view returns (uint48) {
		return _startedAt(id, _distressObservation(id));
	}

	function liquidationElapsed(uint96 id) public view returns (uint256) {
		uint48 started = liquidationStarted(id);
		return started == 0 ? 0 : block.timestamp - started;
	}

	/// @notice REP already paid as takeover rewards in the position's open auction.
	function takeoverRewardPaidAttoRep(uint96 id) external view returns (uint256) {
		return liquidations[id].rewardPaidAttoRep;
	}

	/// @dev The caller has ruled out an open auction. Later lookups start after the latest observation.
	function clearLiquidation(uint96 id) external onlyUnderwriterLedger {
		positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
	}

	/// @dev Only a deposit may restore an open auction. The ledger supplies the fresh
	/// owner floor, and the original repair floor applies even after price recovery.
	/// A partial fill is final, but cannot veto recovery of the remaining exposure.
	function pledgeDeposit(uint96 id, uint256 rep, uint256 maxPrice, uint256 freshOwnerFloor) external onlyUnderwriterLedger {
		uint64 epoch = _distressObservation(id);
		if (epoch != 0) require(freshOwnerFloor != 0 && maxPrice >= Math.max(freshOwnerFloor, observations[epoch].conservativePrice), 'Liquidation active');
		_pin(id, epoch);
		_resolveAt(id, latestObservationEpoch);
		updatePosition(id, rep, nodes[positions[id].node].commitment, maxPrice);
	}

	// Unbacked commitment removal and takeovers

	/// @dev Remove unbacked nominal K, down to `targetCommitment`, under exactly the ordinary
	/// collateral floor. Custody remains with the controller. A locked cut is
	/// bounded by spare at acceptance and by spare still available today.
	/// Any reduction left between the result and that target must be at least
	/// the economic minimum: a smaller rest grows to that minimum by cutting less.
	/// Outside liquidation, `ownerExit` may queue any remainder. During an
	/// auction the remaining live position must still be large enough to take.
	/// An owner's own reduction (`ownerExit` or a nonzero target) whose deficit is
	/// below the minimum cuts nothing and queues instead; only a takeover removes
	/// it, by cutting exactly that deficit.
	function removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 targetCommitment, bool ownerExit) public onlyUnderwriterLedger operational returns (UnbackedRemoval memory result) {
		uint64 epoch = _distressObservation(id);
		uint256 spare = _unreserved(demand);
		if (epoch != 0) {
			(, uint256 conservative, uint256 allowance) = _termsAt(id, epoch);
			price = conservative;
			spare = Math.min(allowance, _spare(demand));
			// A voluntary exit must not leave dust that a takeover would have
			// had to replace. Preserve its minimum-sized live remainder.
			uint256 commitment = nodes[positions[id].node].commitment;
			if (ownerExit) spare = Math.min(spare, Math.saturatingSub(commitment, minimumCommitment));
		}
		result = _removeUnbackedCommitment({ id: id, price: price, multiplier: multiplier, minimumCommitment: minimumCommitment, spare: spare, targetCommitment: targetCommitment, ownerExit: ownerExit });
	}

	/// @dev End the auction. Later lookups search only observations after `epoch`.
	function _resolveAt(uint96 id, uint64 epoch) private {
		reservedSpareRawCollateral -= liquidations[id].spare;
		delete liquidations[id];
		positions[id].lastRestoredHealthyEpoch = epoch;
	}

	function _unreserved(uint256 demand) private view returns (uint256) {
		return Math.saturatingSub(_spare(demand), reservedSpareRawCollateral);
	}

	function _spare(uint256 demand) private view returns (uint256) {
		(, uint256 total) = totals();
		return Math.saturatingSub(total, demand);
	}

	// An owner's own removal requires a fresh price. A takeover's removal requires an existing adverse observation.
	function _removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 spare, uint256 targetCommitment, bool ownerExit) private returns (UnbackedRemoval memory result) {
		Account memory account = accountOf(id);
		require(account.owner != address(0) && account.commitment > targetCommitment, 'Position is not live');
		uint256 supported = CapitalMath.repBackedAmount(account.rep, multiplier, price);
		result.owner = account.owner;
		if (supported >= account.commitment) {
			positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
			return result;
		}
		uint256 removed = CapitalMath.removableUnbackedCommitment(account.commitment, account.rep, supported, targetCommitment, minimumCommitment, spare, ownerExit);
		uint256 remaining = account.commitment - removed;
		result.removed = removed;
		if (removed != 0) {
			uint64 epoch = _distressObservation(id);
			if (epoch == 0 && remaining <= supported) positions[id].lastRestoredHealthyEpoch = latestObservationEpoch;
			if (epoch != 0) {
				_pin(id, epoch);
				liquidations[id].spare -= removed;
				reservedSpareRawCollateral -= removed;
				if (remaining <= supported) {
					_resolveAt(id, epoch);
					// The position was already in liquidation during intervening
					// reports. Preserve their clock but never claim a second allocation.
					liquidations[id].epoch = liquidationPrices.firstAbove(epoch, latestObservationEpoch, CapitalMath.maximumHealthyPriceOf(account.rep, remaining, multiplier));
				}
			}
			if (remaining == 0) {
				updatePosition(id, 0, 0, 0);
				result.freedRep = account.rep;
			} else {
				updatePosition(id, account.rep, remaining, CapitalMath.repBackedAmount(account.rep, multiplier, remaining));
			}
		}
	}

	/// @notice Remove unbacked commitment at the conservative price, then quote a repair funded by the takeover reward.
	/// The observation read before the removal keeps the original auction open until the source meets its conservative price.
	function takeover(uint96 id, uint96 auctionPositionId, address receiver, uint256 requested, uint256 minimumCommitment, uint256 multiplier) external onlyUnderwriterLedger operational returns (UnbackedRemoval memory removal, Account memory source, uint256 commitment, uint256 takeoverReward, uint256 debit) {
		uint64 observation = _distressObservation(id);
		require(observation != 0, 'Adverse observation missing');
		_pin(id, observation);
		(, uint256 conservativePrice, uint256 spare) = _termsAt(id, observation);
		uint256 elapsed = block.timestamp - _startedAt(id, observation);
		uint256 rewardPaid = liquidations[id].rewardPaidAttoRep;
		{
			// An adverse observation implies a live, unreleased leaf.
			Node storage leaf = nodes[positions[id].node];
			require(requested > 0 && requested <= leaf.commitment, 'Invalid takeover commitment');
		}
		require(id != auctionPositionId, 'Claim an individual repair auction bid');
		removal = _removeUnbackedCommitment({ id: id, price: conservativePrice, multiplier: multiplier, minimumCommitment: minimumCommitment, spare: spare, targetCommitment: 0, ownerExit: false });
		source = accountOf(id);
		// Minimum-size commitments can be replaced: REP not paid as a takeover reward returns to
		// the source owner's free principal rather than transferred to the receiver.
		// A cut that alone repairs the position leaves nothing to take over.
		if (removal.removed != 0 && (source.commitment == 0 || source.maxHealthyPrice >= conservativePrice)) return (removal, source, 0, 0, 0);
		require(source.owner != receiver, 'Cannot take over own position');
		reservedSpareRawCollateral -= liquidations[id].spare;
		liquidations[id].spare = 0;
		uint256 firstHour = liquidations[id].firstHourAttoRep;
		if (firstHour == 0) firstHour = CapitalMath.repairShortfall(source.rep, source.commitment, conservativePrice, multiplier);
		uint256 unpaidTakeoverReward = CapitalMath.vestedRewardRemaining(source.rep, rewardPaid, elapsed, firstHour);
		CapitalMath.TakeoverTerms memory terms = CapitalMath.TakeoverTerms({ minimumCommitment: minimumCommitment, multiplierBps: multiplier, conservativePrice: conservativePrice });
		(commitment, takeoverReward, debit) = CapitalMath.quoteTakeover(source.rep, source.commitment, requested, unpaidTakeoverReward, terms);
		uint256 remaining = source.commitment - commitment;
		uint256 threshold = CapitalMath.maximumHealthyPriceOf(source.rep - debit, remaining, multiplier);
		if (threshold < conservativePrice) {
			Liquidation storage auction = liquidations[id];
			auction.epoch = observation;
			auction.rewardPaidAttoRep = rewardPaid + takeoverReward;
			auction.firstHourAttoRep = firstHour;
		} else {
			// A funded repair creates a new remainder now. If the current
			// price is worse it needs a separate auction, never a backdated one.
			uint64 latest = latestObservationEpoch;
			_resolveAt(id, latest);
			if (threshold < observations[latest].liquidationPrice) liquidations[id] = Liquidation({ epoch: latest, remainderStarted: CheckedCast.toUint48(block.timestamp), rewardPaidAttoRep: 0, firstHourAttoRep: 0, spare: 0 });
		}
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

	/// A price recovery can make reserved commitment count as healthy again.
	/// Protect against every outstanding cut landing on healthy positions,
	/// without discounting healthy positions outside liquidation.
	function _afterCuts(uint256 price, uint256 healthy) private view returns (uint256) {
		if (reservedSpareRawCollateral == 0) return healthy;
		return Math.max(Math.saturatingSub(healthy, reservedSpareRawCollateral), _healthyTotal(price, Capacity.OutsideLiquidation));
	}

	/// @notice New demand may use only the amount each reducing owner explicitly retains.
	function healthyCommitmentForNewDemand(uint256 conservativePrice) external view returns (uint256) {
		uint256 active = _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, Capacity.Full) + _healthyAmount(_currentRoot(), conservativePrice, Capacity.Retained) + _healthyAmount(roots[nextBatch], conservativePrice, Capacity.Retained);
		if (reservedSpareRawCollateral == 0) return active;
		// An exiting position cannot cover a reservation against active capacity.
		// Count the unaffected active batch in full. Retained queued amounts
		// can contribute only after reserving the worst-case cut.
		uint256 unaffected = _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, Capacity.OutsideLiquidation);
		return Math.min(_unreserved(0), Math.max(unaffected, Math.saturatingSub(active, reservedSpareRawCollateral)));
	}

	/// @notice Every outstanding commitment earns its share until it leaves the index.
	/// @dev Credit each batch root before lazy propagation to its owners. Each batch
	/// takes a floored share of the remaining fees, so the last nonempty batch
	/// receives the balance. Only an empty index leaves fees unassigned.
	function creditProportionalFees(uint256 amountRawCollateral) external onlyUnderwriterLedger returns (uint256 unassignedRawCollateral) {
		(, uint256 remainingCommitment) = totals();
		if (remainingCommitment == 0) return amountRawCollateral;
		require(!importsOpen, 'Commitment imports are open');
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		for (uint256 i; i < 3; i++) {
			Node storage root = nodes[batchRoots[i]];
			uint256 commitment = root.commitment;
			if (commitment == 0) continue;
			uint256 batchFees = Math.mulDiv(amountRawCollateral, commitment, remainingCommitment);
			_addFees(root, batchFees);
			remainingCommitment -= commitment;
			amountRawCollateral -= batchFees;
		}
		return 0;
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
			position.lastRestoredHealthyEpoch = latestObservationEpoch;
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
		result.spareCommitment = Math.saturatingSub(_afterCuts(conservativePrice, result.healthyCommitment), demand);
		result.queuedAheadCommitment = _queuedAhead(id);
		result.status = _distressObservation(id) == 0 ? _reductionStatus(result, demand, account.maxHealthyPrice >= conservativePrice) : ReductionStatus.Liquidating;
		// Even an exit that costs no healthy capacity must preserve allocated cuts.
		if (result.status == ReductionStatus.Ready && result.commitmentReduction > Math.saturatingSub(_unreserved(demand), result.queuedAheadCommitment)) result.status = ReductionStatus.InsufficientSpare;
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
		nodes[node] = Node({ eligible: Eligible(commitment, rep, 1), parent: 0, left: 0, right: 0, rep: rep, commitment: commitment, collateralFees: 0, lowestMaxHealthyPrice: price, highestMaxHealthyPrice: price, positionId: id, height: 0, released: false, targetCommitment: targetCommitment });
		positions[id] = Position({ owner: owner, batch: batch, node: node, releasedRepClaimed: false, lastRestoredHealthyEpoch: latestObservationEpoch });
		_insert(batch, node);
		if (batch != ACTIVE_BATCH) _registerReduction(id, order, commitment - targetCommitment);
	}

	/// @dev The leaf must be detached before changing its active membership.
	/// Forced reductions can also fulfill a pending voluntary residual goal.
	/// The ledger must exclude open auctions from ordinary mutations. Liquidation
	/// paths pin the original allocation before changing either principal or commitment.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.targetCommitment != 0 && leaf.commitment <= leaf.targetCommitment) {
			leaf.targetCommitment = 0;
			position.batch = ACTIVE_BATCH;
		}
		if (leaf.commitment != 0) {
			if (liquidations[leaf.positionId].epoch == 0) {
				leaf.eligible = Eligible(leaf.commitment, leaf.rep, 1);
			} else {
				delete leaf.eligible;
			}
			_insert(position.batch, position.node);
		}
		_syncReservation(leaf.positionId, position.batch == ACTIVE_BATCH || leaf.commitment == 0 ? 0 : leaf.commitment - leaf.targetCommitment);
	}
}
