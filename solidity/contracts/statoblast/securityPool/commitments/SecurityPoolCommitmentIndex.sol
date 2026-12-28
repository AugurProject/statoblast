// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolCapitalModule } from '../capital/SecurityPoolCapitalModule.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';

interface IUnderwriterDemand {
	function demandRawCollateral() external view returns (uint256);
}

/// @notice Security pool-owned collateral, commitment, fee and reduction accounting.
/// @dev The controller settles time and prices before mutations and owns token
/// custody. Keys are exact uint256 health thresholds followed by unique uint96
/// position IDs. Balanced paths depend on live positions, never price-key entropy.
/// One tree holds every live position. A queued position also has a place in the
/// reduction order and a reservation for the reduction it requested.
contract SecurityPoolCommitmentIndex is SecurityPoolCommitmentTree, SecurityPoolCapitalModule {
	// The same position has two independent orderings:
	// - The price tree routes fees and measures capacity across all live positions.
	// - Queue order reserves requested reductions, even after a price rekey.
	// Detach before changing a leaf. _reinsert reconciles its queue reservation.

	uint256 private constant REDUCTION_TREE_ROOT = uint256(1) << 64;

	uint64 private lastReductionOrder;
	mapping(uint96 => uint64) public reductionOrder;
	mapping(uint96 positionId => uint256 reduction) private reservedReduction;
	mapping(uint256 order => uint256 total) private reservedByOrderTree;
	bool public importsOpen;
	bool private importsStarted;
	uint64 public latestObservationEpoch;
	uint64 private shortageStart;
	uint256 public constant LIQUIDATION_AUCTION_DURATION = CapitalMath.LIQUIDATION_AUCTION_DURATION;

	struct Observation {
		uint256 liquidationPrice;
		uint48 timestamp;
	}

	/// @notice Every accepted report, numbered from one. A takeover names the one that started its liquidation.
	mapping(uint64 epoch => Observation) public observations;
	/// @dev Conservative price of the latest observation, which decides how much commitment REP backs.
	uint256 internal repairPrice;
	// Keyed by the observation that started the reward clock. A later breach or a restarted
	// clock uses a later observation, so neither inherits past payments.
	mapping(uint96 positionId => mapping(uint64 clockEpoch => uint256 amountAttoRep)) private rewardsPaid;
	// The reporter's part of those payments, so repeated partial fills cannot pay its share twice.
	mapping(uint96 positionId => mapping(uint64 clockEpoch => uint256 amountAttoRep)) private reporterFeesPaid;

	struct ReporterBudget {
		address reporter;
		uint96 remainingAttoRep;
	}
	// The sponsor of a report accepted during a shortage earns a fee from the positions whose clock
	// that observation started. One budget covers all of them.
	mapping(uint64 clockEpoch => ReporterBudget) private reporterBudgets;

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
		Ready
	}

	struct ReductionPreview {
		ReductionStatus status;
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
		require(backingMultiplierBps == 0, 'Commitment index initialized');
		backingMultiplierBps = multiplier;
		minimumPosition = minimum;
	}

	/// @dev Only a newly created child ledger can import positions. Opening the child
	/// requires sealImports; sealed imports cannot reopen.
	function beginImports() external onlyUnderwriterLedger {
		require(!importsStarted && lastPositionId == 0, 'Commitment imports already started');
		importsStarted = true;
		importsOpen = true;
	}

	/// @dev A nonzero order queues the position at its place in the source's reduction order.
	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 maxHealthyPrice, uint256 targetCommitment, uint64 order) external onlyUnderwriterLedger returns (uint96) {
		require(importsOpen, 'Commitment imports are sealed');
		require(targetCommitment < commitment && (order != 0 || targetCommitment == 0), 'Invalid imported reduction target');
		return _create(owner, order != 0, rep, commitment, maxHealthyPrice, targetCommitment, order);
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
		return _create(owner, false, rep, commitment, maxHealthyPrice, 0, 0);
	}

	/// @dev A queued position may shrink or gain collateral, never gain commitment, preserving reduction priority.
	function _updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 maxHealthyPrice) internal onlyUnderwriterLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(!leaf.released && leaf.commitment != 0, 'Position is not live');
		require(!position.queued || commitment <= leaf.commitment, 'Queued commitment cannot increase');
		_detach(position.node);
		leaf.rep = rep;
		leaf.commitment = commitment;
		leaf.lowestMaxHealthyPrice = maxHealthyPrice;
		if (commitment == 0) require(rep == 0, 'Uncommitted REP must leave index');
		_reinsert(position);
	}

	/// @dev Fees remain attached to the old owner. The receiver gets a fresh ID
	/// and joins the reduction queue if the source is queued. The ledger supplies final receiver principal separately
	/// from the debit because it also settles idle REP and the source's refund.
	/// Each position uses its supplied post-split health price. The receiver can inherit
	/// the portion of the target above the source's new commitment, subject to the minimum.
	function transferToNewPosition(uint96 id, address receiver, uint256 sourceDebitAttoRep, uint256 commitment, uint256 remainingMaxPrice, uint256 receiverMaxPrice, uint256 minimumCommitment, uint256 receiverPrincipalAttoRep) external onlyUnderwriterLedger operational returns (uint96 receiverId) {
		_touch(id);
		Position storage source = positions[id];
		Node storage leaf = nodes[source.node];
		_checkTransfer(leaf, sourceDebitAttoRep, commitment);
		bool queued = source.queued;
		_detach(source.node);
		uint256 receiverTarget = _debitSource(leaf, sourceDebitAttoRep, commitment, remainingMaxPrice);
		// A residual target below the economic minimum becomes a full exit (#1563).
		if (receiverTarget < minimumCommitment) receiverTarget = 0;
		_reinsert(source);
		receiverId = _create(receiver, queued, receiverPrincipalAttoRep, commitment, receiverMaxPrice, receiverTarget, 0);
	}

	/// @notice Move an exact share of the active unclaimed auction position into a new or existing owner position; the controller handles custody and past fees.
	/// A split inherits the bid's observation boundary. The ledger admits
	/// merges after recovery, on a fully backed bidder cure, or after a fork.
	function moveRepairAuctionShare(uint96 id, address owner, uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) external onlyUnderwriterLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(!source.queued && !from.released && from.commitment != 0, 'Auction position is not active');
		require(rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment, 'Invalid auction commitment split');
		require(Math.mulDiv(from.rep, commitment, from.commitment) == rep && mulmod(from.rep, commitment, from.commitment) == 0, 'Auction split must be proportional');
		_detach(source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source);
		if (receiverId == 0) {
			receiverId = _create(owner, false, rep, commitment, from.lowestMaxHealthyPrice, 0, 0);
			positions[receiverId].lastResolvedEpoch = source.lastResolvedEpoch;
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
		_detach(receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		if (receiver.queued) to.targetCommitment += commitment;
		_reinsert(receiver);
	}

	/// @dev Supports an existing receiver slot without refreshing reduction
	/// priority for the source. Both old fee entitlements stay with their respective
	/// owners. The positions use post-transfer health prices. A queued receiver can
	/// inherit the portion of the target above the source's new commitment.
	function transferToExistingPosition(uint96 sourceId, uint96 receiverId, uint256 sourceDebitAttoRep, uint256 commitment, uint256 sourceMaxPrice, uint256 receiverMaxPrice, uint256 minimumCommitment, uint256 receiverPrincipalAttoRep) external onlyUnderwriterLedger operational {
		require(sourceId != receiverId, 'Same commitment position');
		_touch(sourceId);
		_touch(receiverId);
		Position storage source = positions[sourceId];
		Position storage receiver = positions[receiverId];
		Node storage from = nodes[source.node];
		Node storage to = nodes[receiver.node];
		require(!receiver.queued || source.queued, 'Receiver reduction differs');
		require(!from.released && !to.released && to.commitment != 0, 'Position is not live');
		_checkTransfer(from, sourceDebitAttoRep, commitment);
		_detach(source.node);
		_detach(receiver.node);
		if (receiver.queued) _requeueReduction(receiverId);
		uint256 inheritedTarget = _debitSource(from, sourceDebitAttoRep, commitment, sourceMaxPrice);
		// Includes the existing pledge, idle REP and reward, not the source refund.
		to.rep = receiverPrincipalAttoRep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		// Never leave the receiver a residual target below the economic minimum (#1563).
		if (receiver.queued && to.targetCommitment + inheritedTarget >= minimumCommitment) to.targetCommitment += inheritedTarget;
		_reinsert(source);
		_reinsert(receiver);
		// The ledger checked the receiver was healthy. Its new threshold applies prospectively.
		_resolveAt(receiverId);
	}

	// Price observations and liquidation auctions

	/// @notice Record the price and the start of a new shortage. No spare is withheld
	/// from the pool. Purchases and exits are limited by actual REP backing.
	function recordObservation(uint256 liquidationPrice, uint256 conservativePrice, uint256 demandRawCollateral, address reporter, uint256 reporterBudgetAttoRep) external onlyUnderwriterLedger operational {
		uint64 epoch = ++latestObservationEpoch;
		observations[epoch] = Observation(liquidationPrice, CheckedCast.toUint48(block.timestamp));
		uint256 previousPrice = repairPrice;
		repairPrice = conservativePrice;
		// Time during which the whole pool could repair without a paid fill
		// must not vest a reward for a subsequent shortfall.
		if (healthyCommitment(conservativePrice) >= demandRawCollateral) return;
		if (healthyCommitment(previousPrice) >= demandRawCollateral) shortageStart = epoch;
		if (reporterBudgetAttoRep != 0) reporterBudgets[epoch] = ReporterBudget(reporter, uint96(Math.min(reporterBudgetAttoRep, type(uint96).max)));
	}

	/// @dev Round each unclaimed lot independently so a split cannot lose backing.
	/// An ordinary position is a single lot.
	function _lotBacking(uint96 id, Node storage leaf, uint256 price) private view returns (uint256 lots, uint256 supported) {
		lots = id == auctionId ? leaf.commitment / lotSize : 1;
		supported = CapitalMath.repBackedAmount(leaf.rep / lots, backingMultiplierBps, price);
	}

	/// @notice Cut one liquidating position to its supported commitment while the pool covers demand.
	/// Does nothing if its REP backs less than the minimum; the reduction queue can still release it.
	/// @dev The ledger admits only the position's owner.
	function settleFreeCut(uint96 id) external onlyUnderwriterLedger returns (uint256 removed) {
		if (!isShort(id)) return 0;
		Node storage leaf = nodes[positions[id].node];
		uint256 supported = CapitalMath.repBackedAmount(leaf.rep, backingMultiplierBps, repairPrice);
		if (supported < minimumPosition || healthyCommitment(repairPrice) < IUnderwriterDemand(underwriterLedger()).demandRawCollateral()) return 0;
		removed = leaf.commitment - supported;
		_resolveAt(id);
		_applyCut(id, supported);
	}

	/// @notice Whether a live position's REP backs less than its commitment at the latest price.
	/// @dev A takeover also needs a report whose lower liquidation price started the liquidation.
	function isShort(uint96 id) public view returns (bool) {
		Node storage leaf = nodes[positions[id].node];
		return leaf.commitment != 0 && !leaf.released && repairPrice > leaf.lowestMaxHealthyPrice;
	}

	/// @dev Check the report that a caller names as the start of a liquidation, or return zero. The position
	/// must be short at that report but not at the one before it, unless the position was resolved in between.
	/// This keeps a caller from naming a later report of the same shortage to redirect the reporter fee.
	/// A position that recovered and fell short again without being resolved has one valid start per shortage.
	/// The first paid fill pins its start for every later one. Zero names the latest report, for a takeover
	/// attached to a report whose number is not known yet.
	function _liquidationEpoch(uint96 id, uint64 named) private view returns (uint64) {
		if (!isShort(id)) return 0;
		Position storage position = positions[id];
		if (position.pinnedEpoch != 0) return position.pinnedEpoch;
		if (named == 0) named = latestObservationEpoch;
		uint256 threshold = nodes[position.node].lowestMaxHealthyPrice;
		if (named <= position.lastResolvedEpoch || observations[named].liquidationPrice <= threshold) return 0;
		if (named - 1 != position.lastResolvedEpoch && observations[named - 1].liquidationPrice > threshold) return 0;
		return named;
	}

	/// @dev Find the start that vests the most, for clients to name in a takeover. Only the views below
	/// use this scan. No transaction may depend on it, because it reads every report since the last resolution.
	function _findLiquidationEpoch(uint96 id) private view returns (uint64) {
		if (!isShort(id)) return 0;
		Position storage position = positions[id];
		if (position.pinnedEpoch != 0) return position.pinnedEpoch;
		uint256 threshold = nodes[position.node].lowestMaxHealthyPrice;
		for (uint64 epoch = position.lastResolvedEpoch + 1; epoch <= latestObservationEpoch; epoch++) {
			if (observations[epoch].liquidationPrice > threshold) return epoch;
		}
		return 0;
	}

	struct RepairSource {
		address owner;
		uint64 epoch;
		uint256 rep;
		uint256 commitment;
		uint256 price;
		uint256 supported;
		uint256 spare;
		uint256 elapsed;
		uint256 paidAttoRep;
		address reporter;
		uint256 reporterBudgetAttoRep;
	}

	/// @notice Price, relief, clock, past payments, the most this position can still pay the reporter and the start to name, for one quote.
	/// @dev For clients only; see `_findLiquidationEpoch`.
	function liquidationTerms(uint96 id) external view returns (uint256 liquidation, uint256 conservative, uint256 spare, uint256 elapsed, uint256 paidAttoRep, address reporter, uint256 reporterBudgetAttoRep, uint64 liquidationEpoch) {
		RepairSource memory source = repairSource(id, _findLiquidationEpoch(id));
		if (source.epoch == 0) return (0, 0, 0, 0, 0, address(0), 0, 0);
		return (observations[source.epoch].liquidationPrice, source.price, source.spare, source.elapsed, source.paidAttoRep, source.reporter, source.reporterBudgetAttoRep, source.epoch);
	}

	/// @dev The ledger quotes and applies each repair without intervening writes. An invalid `named` start returns no epoch.
	/// Unclaimed bids share a price but must each round down independently.
	function repairSource(uint96 id, uint64 named) public view returns (RepairSource memory source) {
		source.epoch = _liquidationEpoch(id, named);
		if (source.epoch == 0) return source;
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		source.owner = position.owner;
		source.rep = leaf.rep;
		source.commitment = leaf.commitment;
		source.price = repairPrice;
		(uint256 lots, uint256 supported) = _lotBacking(id, leaf, source.price);
		source.supported = supported * lots;
		source.spare = _allowance(Math.saturatingSub(leaf.commitment / lots, supported), lots, source.price, IUnderwriterDemand(underwriterLedger()).demandRawCollateral());
		uint64 clockEpoch = _clockEpoch(source.epoch);
		source.elapsed = block.timestamp - observations[clockEpoch].timestamp;
		source.paidAttoRep = rewardsPaid[id][clockEpoch];
		ReporterBudget storage budget = reporterBudgets[clockEpoch];
		source.reporter = budget.reporter;
		source.reporterBudgetAttoRep = Math.min(budget.remainingAttoRep, Math.saturatingSub(Math.mulDiv(source.rep + source.paidAttoRep, CapitalMath.REPORTER_FEE_BPS, SecurityPoolUtils.BPS_DENOMINATOR), reporterFeesPaid[id][clockEpoch]));
	}

	/// Once backing covers demand every unsupported unit can be removed.
	/// During a shortage each completed repair can remove only its current
	/// fraction of spare. Repeating an observation cannot renew a budget.
	function _allowance(uint256 deficit, uint256 lots, uint256 price, uint256 demand) internal view returns (uint256) {
		uint256 backed = healthyCommitment(price);
		if (backed >= demand) return lots * deficit;
		(, uint256 total) = totals();
		return lots * Math.mulDiv(deficit, Math.saturatingSub(total, demand), total - backed);
	}

	/// @notice When the reward clock of an open liquidation started, or zero.
	/// @dev For clients only; see `_findLiquidationEpoch`.
	function liquidationStarted(uint96 id) external view returns (uint48) {
		uint64 epoch = _findLiquidationEpoch(id);
		return epoch == 0 ? 0 : observations[_clockEpoch(epoch)].timestamp;
	}

	/// @dev A new pool shortage restarts the reward clock of every liquidation already open.
	function _clockEpoch(uint64 trigger) private view returns (uint64) {
		return trigger > shortageStart ? trigger : shortageStart;
	}

	/// @dev Check the old threshold before applying the new one. Only a covered
	/// replacement or a closed position resets the price history boundary.
	function replaceOwnerPosition(uint96 id, uint256 rep, uint256 commitment, uint256 maxPrice, uint256 liquidationPrice) external onlyUnderwriterLedger {
		require(!isShort(id), 'Liquidation active');
		_updatePosition(id, rep, commitment, maxPrice);
		if (commitment == 0 || maxPrice >= liquidationPrice) _resolveAt(id);
	}

	/// @dev A deposit that restores full backing at the last repair price ends liquidation. A smaller one
	/// shrinks the shortfall and joins the pledge that can be lost. The start must then be a report that
	/// left the larger pledge short, unless a paid fill already pinned it.
	function pledgeDeposit(uint96 id, uint256 rep, uint256 maxPrice) external onlyUnderwriterLedger {
		if (maxPrice >= repairPrice) _resolveAt(id);
		_updatePosition(id, rep, nodes[positions[id].node].commitment, maxPrice);
	}

	// Unbacked commitment removal and takeovers

	/// @dev Only an owner's own position can use this path. During a shortage
	/// the entire request queues. A full exit must leave a live minimum until
	/// the queue releases it. Partial requests cannot leave a dust reduction.
	function removeUnbackedCommitment(uint96 id, uint256 demand, uint256 targetCommitment) external onlyUnderwriterLedger operational returns (uint256 removed) {
		Node storage leaf = nodes[positions[id].node];
		uint256 commitment = leaf.commitment;
		require(!leaf.released && commitment > targetCommitment, 'Position is not live');
		if (!isShort(id)) {
			_resolveAt(id);
			return 0;
		}
		if (healthyCommitment(repairPrice) < demand) return 0;
		uint256 supported = CapitalMath.repBackedAmount(leaf.rep, backingMultiplierBps, repairPrice);
		uint256 maximum = targetCommitment == 0 ? Math.saturatingSub(commitment, minimumPosition) : commitment;
		removed = CapitalMath.ownerCut(commitment, leaf.rep, supported, targetCommitment, minimumPosition, maximum);
		if (removed == 0) return 0;
		if (commitment - removed <= supported) _resolveAt(id);
		_applyCut(id, commitment - removed);
	}

	function _resolveAt(uint96 id) internal {
		positions[id].pinnedEpoch = 0;
		positions[id].lastResolvedEpoch = latestObservationEpoch;
	}

	function _applyCut(uint96 id, uint256 remaining) private {
		uint256 rep = nodes[positions[id].node].rep;
		_updatePosition(id, rep, remaining, CapitalMath.maximumHealthyPriceOf(rep, remaining, backingMultiplierBps));
	}

	/// @dev Only the bound ledger can commit its immediately preceding repair quote.
	/// The threshold describes the source after both the cut and transfer.
	/// A failed receiver check reverts this entire operation.
	function recordTakeover(uint96 id, uint64 epoch, uint256 cut, uint256 threshold, uint256 payout, uint256 reporterFee) external onlyUnderwriterLedger operational returns (bool) {
		Position storage position = positions[id];
		uint64 clockEpoch = _clockEpoch(epoch);
		// The quote bounds the fee by the remaining uint96 budget.
		if (reporterFee != 0) reporterBudgets[clockEpoch].remainingAttoRep -= uint96(reporterFee);
		if (threshold < repairPrice) {
			positions[id].pinnedEpoch = epoch;
			rewardsPaid[id][clockEpoch] += payout;
			if (reporterFee != 0) reporterFeesPaid[id][clockEpoch] += reporterFee;
		} else {
			_resolveAt(id);
		}
		if (cut != 0) _applyCut(id, nodes[position.node].commitment - cut);
		// The cut may satisfy the queued reduction.
		return position.queued;
	}

	/// @notice Allocate fees to positions fully backed at `conservativePrice`, the ledger's last accepted price, or to all while none is.
	/// @dev A price that expired while a child pool imported has no observation here, so the ledger supplies it.
	function creditProportionalFees(uint256 amountRawCollateral, uint256 conservativePrice) external onlyUnderwriterLedger returns (uint256 unassignedRawCollateral) {
		(, uint256 total) = totals();
		if (total == 0) return amountRawCollateral;
		require(!importsOpen, 'Commitment imports are open');
		_creditEligible(amountRawCollateral, conservativePrice);
	}

	// Reduction requests and execution

	function requestReduction(uint96 id, uint256 targetCommitment, uint256 minimumCommitment) external onlyUnderwriterLedger operational {
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(!position.queued && leaf.commitment != 0, 'Position is not active');
		require(targetCommitment < leaf.commitment, 'Reduction must lower commitment');
		require(targetCommitment == 0 || (targetCommitment >= minimumCommitment && leaf.commitment - targetCommitment >= minimumCommitment), 'Reduction below economic minimum');
		position.queued = true;
		_assignReductionOrder(id);
		leaf.targetCommitment = targetCommitment;
		_syncReservation(id, leaf.commitment - targetCommitment);
	}

	/// @notice Reduces only the requested position when ready. A position without
	/// a pending request, including zero, is left unchanged.
	/// @dev A requested position may finish without processing earlier owners,
	/// provided their queued reductions remain fully reserved. Targeted
	/// execution is all-or-nothing: partial rekeying could otherwise jump the same
	/// earlier requests on a subsequent call without adding any collateral. Liquidation does not
	/// block it, because a ready reduction leaves the pool covering demand and its safety buffer.
	function tryExecuteReduction(uint256 conservativePrice, uint256 demand, uint96 id, uint256 reducedMaxPrice) external onlyUnderwriterLedger operational returns (Reduction memory result) {
		ReductionPreview memory preview = previewReduction(id, conservativePrice, demand);
		if (preview.status != ReductionStatus.Ready) return result;
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		_detach(position.node);
		result.commitment = preview.commitmentReduction;

		_syncReservation(id, 0);
		if (leaf.targetCommitment == 0) {
			result.rep = leaf.rep;
			// Detached above, so the closed leaf has no ancestors.
			leaf.released = true;
		} else {
			// Reprice once while detached.
			leaf.commitment = leaf.targetCommitment;
			leaf.lowestMaxHealthyPrice = reducedMaxPrice;
			// A position that is still short stays in liquidation.
			if (reducedMaxPrice >= repairPrice) _resolveAt(id);
			_reinsert(position);
		}
	}

	/// @notice Exact current-state readiness for executing a specific reduction in full.
	/// @dev The ledger may checkpoint matured demand before execution. Price
	/// freshness and ledger freeze/import authorization remain its responsibility.
	/// Exits must leave the safety buffer, so coverage is measured one buffer beyond `conservativePrice`.
	/// Requested amounts are populated even when readiness is blocked. An executed
	/// reduction is read from the position's own leaf without mutating claims.
	function previewReduction(uint96 id, uint256 conservativePrice, uint256 demand) public view returns (ReductionPreview memory result) {
		Account memory account = accountOf(id);
		if (!account.queued || account.commitment == 0) return result;
		result.commitmentReduction = account.commitment - account.targetCommitment;
		if (account.targetCommitment == 0) result.releasedRep = account.rep;
		uint256 bufferedPrice = CapitalMath.bufferedPrice(conservativePrice);
		result.healthyCommitment = healthyCommitment(bufferedPrice);
		result.spareCommitment = Math.saturatingSub(result.healthyCommitment, demand);
		result.queuedAheadCommitment = _queuedAhead(id);
		// Earlier requests keep their full nominal priority. An underbacked
		// position costs only the backing that its target no longer retains.
		result.status = _reductionStatus(result, demand, _reductionLoss(id, account, bufferedPrice));
	}

	function _reductionLoss(uint96 id, Account memory account, uint256 price) private view returns (uint256) {
		if (account.maxHealthyPrice >= price) return account.commitment - account.targetCommitment;
		return Math.saturatingSub(Math.mulDiv(nodes[positions[id].node].backingUnits, 1e18, price), account.targetCommitment);
	}

	function _reductionStatus(ReductionPreview memory preview, uint256 demand, uint256 loss) private view returns (ReductionStatus) {
		if (importsOpen) return ReductionStatus.ImportsOpen;
		if (preview.healthyCommitment < demand) return ReductionStatus.DemandExceedsHealthy;
		if (preview.spareCommitment < preview.queuedAheadCommitment) return ReductionStatus.EarlierRequests;
		// The nominal reduction needs no check of its own: commitment beyond `loss` is unbacked, so it never covered demand.
		if (preview.spareCommitment - preview.queuedAheadCommitment < loss) return ReductionStatus.InsufficientSpare;
		return ReductionStatus.Ready;
	}

	// Reduction priority is global. Keep the reservation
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

	/// @notice Limit demand to backing that survives queued reductions at this price.
	/// @dev Each reduction costs at most its nominal amount, so this never overstates what remains.
	/// The top slot of the order tree holds the sum of all reservations.
	function healthyCommitmentForNewDemand(uint256 conservativePrice) external view returns (uint256) {
		return Math.saturatingSub(healthyCommitment(conservativePrice), reservedByOrderTree[REDUCTION_TREE_ROOT]);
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
	function _create(address owner, bool queued, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment, uint64 order) private returns (uint96 id) {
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
		positions[id] = Position({ owner: owner, queued: queued, releasedRepClaimed: false, node: node, pinnedEpoch: 0, lastResolvedEpoch: latestObservationEpoch });
		_insert(node);
		if (queued) _registerReduction(id, order, commitment - targetCommitment);
	}

	/// @dev The leaf must be detached before changing its health key or amounts.
	/// Forced reductions can also fulfill a pending voluntary residual goal.
	/// The ledger must exclude open auctions from ordinary mutations. A paid fill
	/// pins the report that started the clock before changing principal or commitment.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.targetCommitment != 0 && leaf.commitment <= leaf.targetCommitment) {
			leaf.targetCommitment = 0;
			position.queued = false;
		}
		if (leaf.commitment != 0) {
			_refreshBacking(leaf);
			_insert(position.node);
		}
		_syncReservation(leaf.positionId, position.queued && leaf.commitment != 0 ? leaf.commitment - leaf.targetCommitment : 0);
	}
}
