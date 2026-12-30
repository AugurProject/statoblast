// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { OraclePriceMath } from '../../oracle/OraclePriceMath.sol';
import { OPEN_ORACLE_PERCENTAGE_PRECISION, PRICE_HISTORY } from '../../oracle/OraclePriceTypes.sol';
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
	/// @dev The price feed's fixed targetPriceErrorForDispute, of OPEN_ORACLE_PERCENTAGE_PRECISION. Both bounds of every report follow from it.
	uint24 internal priceError;
	/// @dev Average age in seconds, at most the full duration, of shortage that a higher price caused before and the latest price does not.
	/// It carries no weight while the latest price is the highest of the shortage.
	uint24 private pausedShortageAge;
	/// @dev When the shortage's reward clock began. A report that raises the shortage moves it later, so it can lie after `shortageStart`.
	uint48 private shortageSince;
	uint256 public constant LIQUIDATION_AUCTION_DURATION = CapitalMath.LIQUIDATION_AUCTION_DURATION;

	struct Observation {
		/// @dev Accepted price in attoREP per raw collateral unit, scaled by PRICE_PRECISION. A funded report's price is at most uint128.max * 1e18, which fits.
		uint192 price;
		uint48 timestamp;
	}

	/// @dev The latest reports, numbered from one. Each new report replaces the one PRICE_HISTORY reports before it.
	/// They span at least LIQUIDATION_AUCTION_DURATION, so a clock that began before all of them has vested the full reward.
	Observation[PRICE_HISTORY] private observations;
	/// @dev Conservative price of the latest observation, which decides how much commitment REP backs.
	uint256 internal repairPrice;
	/// @dev Highest conservative price since `shortageStart`. A report above it adds shortage that no earlier report caused.
	uint256 private shortagePeakPrice;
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
	function initialize(uint256 multiplier, uint256 minimum, uint256 targetPriceError) external onlyUnderwriterLedger {
		require(backingMultiplierBps == 0, 'Commitment index initialized');
		require(targetPriceError < OPEN_ORACLE_PERCENTAGE_PRECISION, 'Invalid oracle uncertainty');
		backingMultiplierBps = multiplier;
		minimumPosition = minimum;
		priceError = uint24(targetPriceError);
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

	/// @notice Share the fork's leftover REP among the imported positions by commitment, once, before auction winners join them.
	/// @dev The ledger received the REP. Less than one REP grid step stays there unowned.
	function shareLeftoverRep(uint256 amountAttoRep) external onlyUnderwriterLedger {
		require(importsOpen && !leftoverShared, 'Leftover REP already shared');
		_shareLeftover(amountAttoRep);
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
		return _create({ owner: owner, queued: false, rep: rep, commitment: commitment, price: maxHealthyPrice, targetCommitment: 0, order: 0 });
	}

	/// @dev A queued position may shrink or gain collateral, never gain commitment, preserving reduction priority.
	/// The ledger moves the REP and supplies the health price of the new amounts.
	function updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 maxHealthyPrice) public onlyUnderwriterLedger operational {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(leaf.commitment != 0, 'Position is not live');
		_applyRecovery(position);
		require(!position.queued || commitment <= leaf.commitment, 'Queued commitment cannot increase');
		if (commitment == 0) require(rep == 0, 'Uncommitted REP must leave index');
		uint256 previousPrice = _healthPrice(position.node);
		_detach(position.node);
		leaf.rep = rep;
		leaf.commitment = commitment;
		leaf.lowestMaxHealthyPrice = maxHealthyPrice;
		_reinsert(position, previousPrice);
	}

	/// @notice Move an exact share of the active unclaimed auction position into a new or existing owner position; the controller handles custody and past fees.
	/// A split inherits the bid's observation boundary. The ledger admits
	/// merges after recovery, on a fully backed bidder cure, or after a fork.
	function moveRepairAuctionShare(uint96 id, address owner, uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) external onlyUnderwriterLedger operational returns (uint96) {
		require(id != receiverId, 'Same commitment position');
		_touch(id);
		Position storage source = positions[id];
		Node storage from = nodes[source.node];
		require(!source.queued && from.commitment != 0, 'Auction position is not active');
		require(rep != 0 && rep <= from.rep && commitment != 0 && commitment <= from.commitment, 'Invalid auction commitment split');
		require(Math.mulDiv(from.rep, commitment, from.commitment) == rep && mulmod(from.rep, commitment, from.commitment) == 0, 'Auction split must be proportional');
		_applyRecovery(source);
		_detach(source.node);
		from.rep -= rep;
		from.commitment -= commitment;
		_reinsert(source, from.lowestMaxHealthyPrice);
		if (receiverId == 0) {
			receiverId = _create({ owner: owner, queued: false, rep: rep, commitment: commitment, price: from.lowestMaxHealthyPrice, targetCommitment: 0, order: 0 });
			// Short lots keep the liquidation that the unclaimed position is in.
			if (isShort(receiverId)) positions[receiverId].lastResolvedEpoch = source.lastResolvedEpoch;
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
		require(to.commitment != 0, 'Position is not live');
		uint256 previousPrice = _healthPrice(receiver.node);
		_detach(receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		if (receiver.queued) to.targetCommitment += commitment;
		_reinsert(receiver, previousPrice);
		_resolve(receiver);
	}

	/// @dev `receiverId` is zero for a receiver without a position. Health prices and receiver principal
	/// describe the positions after the takeover. The ledger moves idle REP and the source's refund.
	struct Takeover {
		uint96 sourceId;
		uint96 receiverId;
		address receiver;
		uint64 epoch;
		uint256 cut;
		uint256 commitment;
		uint256 sourceDebitAttoRep;
		uint256 sourceMaxPrice;
		uint256 receiverPrincipalAttoRep;
		uint256 receiverMaxPrice;
		uint256 payoutAttoRep;
		uint256 reporterFeeAttoRep;
	}

	/// @notice Remove a cut from the source and move commitment to the receiver in one step.
	/// @dev Only the bound ledger can commit its immediately preceding repair quote. Fees stay with their old owners.
	/// The receiver's commitment is active. A queued source keeps its place and whatever reduction is still outstanding.
	function takeOver(Takeover calldata fill) external onlyUnderwriterLedger operational returns (uint96 receiverId) {
		receiverId = fill.receiverId;
		require(fill.sourceId != receiverId, 'Same commitment position');
		_touch(fill.sourceId);
		Position storage source = positions[fill.sourceId];
		Node storage from = nodes[source.node];
		uint256 outstanding = from.commitment - fill.cut;
		require(fill.commitment != 0 && fill.commitment <= outstanding && fill.sourceDebitAttoRep <= from.rep, 'Invalid commitment transfer');
		require(fill.commitment != outstanding || fill.sourceDebitAttoRep == from.rep, 'Residual REP has no commitment');
		uint256 previousPrice = _healthPrice(source.node);
		_applyRecovery(source);
		_detach(source.node);
		from.rep -= fill.sourceDebitAttoRep;
		from.commitment = outstanding - fill.commitment;
		from.lowestMaxHealthyPrice = fill.sourceMaxPrice;
		// Pin the start for later fills. Reinserting clears it if this one completes the repair.
		source.pinnedEpoch = fill.epoch;
		_reinsert(source, previousPrice);
		_recordPayout(fill);
		if (receiverId == 0) return _create({ owner: fill.receiver, queued: false, rep: fill.receiverPrincipalAttoRep, commitment: fill.commitment, price: fill.receiverMaxPrice, targetCommitment: 0, order: 0 });
		require(!positions[receiverId].queued, 'Receiver reduction pending');
		updatePosition(receiverId, fill.receiverPrincipalAttoRep, nodes[positions[receiverId].node].commitment + fill.commitment, fill.receiverMaxPrice);
	}

	/// @dev What a source that is still short has paid counts against later fills on the same clock.
	function _recordPayout(Takeover calldata fill) private {
		uint64 clockEpoch = _clockEpoch(fill.epoch);
		// The quote bounds the fee by the remaining uint96 budget.
		if (fill.reporterFeeAttoRep != 0) reporterBudgets[clockEpoch].remainingAttoRep -= uint96(fill.reporterFeeAttoRep);
		if (!isShort(fill.sourceId)) return;
		rewardsPaid[fill.sourceId][clockEpoch] += fill.payoutAttoRep;
		if (fill.reporterFeeAttoRep != 0) reporterFeesPaid[fill.sourceId][clockEpoch] += fill.reporterFeeAttoRep;
	}

	// Price observations and liquidation auctions

	/// @notice Record the price and the start or growth of a shortage. No spare is withheld
	/// from the pool. Purchases and exits are limited by actual REP backing.
	function recordObservation(uint256 price, uint256 demandRawCollateral, address reporter, uint256 reporterBudgetAttoRep) external onlyUnderwriterLedger operational {
		require(price <= type(uint192).max, 'Observation out of range');
		uint64 epoch = ++latestObservationEpoch;
		observations[epoch % PRICE_HISTORY] = Observation({ price: uint192(price), timestamp: uint48(block.timestamp) });
		uint256 previousPrice = repairPrice;
		uint256 conservativePrice = OraclePriceMath.conservativePrice(price, priceError);
		repairPrice = conservativePrice;
		uint256 backed = healthyCommitment(conservativePrice);
		if (backed >= demandRawCollateral) return;
		// Time during which the whole pool could repair without a paid fill
		// must not vest a reward for a subsequent shortfall.
		uint256 previouslyBacked = healthyCommitment(previousPrice);
		if (epoch == 1 || previouslyBacked >= demandRawCollateral) {
			shortageStart = epoch;
			shortageSince = uint48(block.timestamp);
			shortagePeakPrice = conservativePrice;
		} else if (conservativePrice != previousPrice) {
			_updateShortageAge(conservativePrice > previousPrice, demandRawCollateral, demandRawCollateral - backed, demandRawCollateral - previouslyBacked);
			if (conservativePrice > shortagePeakPrice) shortagePeakPrice = conservativePrice;
		}
		if (reporterBudgetAttoRep != 0) reporterBudgets[epoch] = ReporterBudget(reporter, uint96(Math.min(reporterBudgetAttoRep, type(uint96).max)));
	}

	/// @dev Shortage ages only while the latest price causes it, so a small aged shortage cannot carry its age to a large
	/// one (#2119). A lower price pauses the age of the part it removes. A higher price brings that part back at its paused
	/// age and adds the rest at age zero. The current and the paused part each keep one average, weighted by size.
	/// Every shortage uses the current demand and backing. Ages stop at the full duration, which fits a uint24, and round down.
	function _updateShortageAge(bool rising, uint256 demandRawCollateral, uint256 shortage, uint256 previousShortage) private {
		uint256 peakShortage = Math.max(previousShortage, Math.saturatingSub(demandRawCollateral, healthyCommitment(shortagePeakPrice)));
		uint256 age = Math.min(block.timestamp - shortageSince, LIQUIDATION_AUCTION_DURATION);
		uint256 remaining = Math.min(shortage, previousShortage);
		if (rising) {
			uint256 resumed = Math.min(shortage, peakShortage) - remaining;
			shortageSince = uint48(block.timestamp - (remaining * age + resumed * pausedShortageAge) / shortage);
		} else if (peakShortage > remaining) {
			pausedShortageAge = uint24(((previousShortage - remaining) * age + (peakShortage - previousShortage) * pausedShortageAge) / (peakShortage - remaining));
		}
	}

	/// @dev The oldest report still kept.
	function _oldestEpoch() private view returns (uint64) {
		return latestObservationEpoch > PRICE_HISTORY ? latestObservationEpoch - PRICE_HISTORY + 1 : 1;
	}

	/// @dev `epoch` must still be kept.
	function _liquidationPriceAt(uint64 epoch) private view returns (uint256) {
		return OraclePriceMath.liquidationPrice(observations[epoch % PRICE_HISTORY].price, priceError);
	}

	/// @dev When a report was accepted, or the oldest report still kept if that one is gone.
	function _timestampAt(uint64 epoch) private view returns (uint48) {
		uint64 oldest = _oldestEpoch();
		return observations[(epoch > oldest ? epoch : oldest) % PRICE_HISTORY].timestamp;
	}

	/// @dev The last kept report after `afterEpoch` whose conservative price is at most `healthPrice`, or zero.
	function _lastRecovery(uint64 afterEpoch, uint256 healthPrice) private view returns (uint64) {
		uint64 oldest = _oldestEpoch();
		for (uint64 epoch = latestObservationEpoch; epoch > afterEpoch && epoch >= oldest; epoch--) {
			if (OraclePriceMath.conservativePrice(observations[epoch % PRICE_HISTORY].price, priceError) <= healthPrice) return epoch;
		}
		return 0;
	}

	/// @dev The first kept report after `afterEpoch` whose liquidation price is above `healthPrice`, or zero.
	function _firstBreach(uint64 afterEpoch, uint256 healthPrice) private view returns (uint64) {
		uint64 oldest = _oldestEpoch();
		for (uint64 epoch = afterEpoch < oldest ? oldest : afterEpoch + 1; epoch <= latestObservationEpoch; epoch++) {
			if (_liquidationPriceAt(epoch) > healthPrice) return epoch;
		}
		return 0;
	}

	/// @dev Round each unclaimed lot independently so a split cannot lose backing.
	/// An ordinary position is a single lot.
	function _lotBacking(uint96 id, uint256 rep, uint256 commitment, uint256 price) private view returns (uint256 lots, uint256 supported) {
		lots = id == auctionId ? commitment / lotSize : 1;
		supported = CapitalMath.repBackedAmount(rep / lots, backingMultiplierBps, price);
	}

	/// @notice Cut a short position's unbacked commitment, down to `target` or the minimum at the lowest, while the pool covers demand.
	/// @dev The ledger admits only the position's owner. A position whose REP backs less than the minimum stays short.
	function settleFreeCut(uint96 id, uint256 target) external onlyUnderwriterLedger returns (uint256 removed) {
		if (!isShort(id) || healthyCommitment(repairPrice) < IUnderwriterDemand(underwriterLedger()).demandRawCollateral()) return 0;
		_touch(id);
		Node storage leaf = nodes[positions[id].node];
		uint256 rep = leaf.rep;
		uint256 commitment = leaf.commitment;
		uint256 remaining = Math.max(CapitalMath.repBackedAmount(rep, backingMultiplierBps, repairPrice), Math.max(target, minimumPosition));
		if (remaining >= commitment) return 0;
		updatePosition(id, rep, remaining, CapitalMath.maximumHealthyPriceOf(rep, remaining, backingMultiplierBps));
		return commitment - remaining;
	}

	/// @notice Whether a live position's REP backs less than its commitment at the latest price.
	/// @dev A takeover also needs a report whose lower liquidation price started the liquidation.
	function isShort(uint96 id) public view returns (bool) {
		uint256 leafId = positions[id].node;
		return nodes[leafId].commitment != 0 && repairPrice > _healthPrice(leafId);
	}

	/// @dev Check the report that a caller names as the start of a liquidation, or return zero. The position
	/// must be short at that report but not at the one before it, unless the position was resolved in between.
	/// This keeps a caller from naming a later report of the same shortage to redirect the reporter fee.
	/// A report that fully backed the position resolved it, so no start before that report is valid.
	/// If the named report is no longer kept, the first valid start takes its place,
	/// so dropping the report that a caller just read does not fail its takeover.
	/// The first paid fill pins its start for later ones, as long as every report since the latest change is kept. Zero names the latest report, for a takeover
	/// attached to a report whose number is not known yet. A partial repair does not change which reports qualify.
	function _liquidationEpoch(uint96 id, uint64 named) private view returns (uint64) {
		if (!isShort(id)) return 0;
		(uint64 pinnedEpoch, uint64 resolvedEpoch, uint256 threshold) = _startRule(positions[id]);
		if (pinnedEpoch != 0) return pinnedEpoch;
		if (named == 0) named = latestObservationEpoch;
		uint64 oldest = _oldestEpoch();
		if (named < oldest) return _firstBreach(resolvedEpoch, threshold);
		if (named <= resolvedEpoch || named > latestObservationEpoch) return 0;
		if (_liquidationPriceAt(named) <= threshold) return 0;
		if (named != oldest && named - 1 != resolvedEpoch && _liquidationPriceAt(named - 1) > threshold) return 0;
		return named;
	}

	/// @dev The pinned start, the last resolution and the health price that later reports are checked against.
	/// A recovery through price alone counts as a resolution here, and `_applyRecovery` stores it before the next change.
	function _startRule(Position storage position) private view returns (uint64 pinnedEpoch, uint64 resolvedEpoch, uint256 threshold) {
		uint256 healthPrice = _healthPrice(position.node);
		uint64 recovery = _recoverySinceChange(position);
		if (recovery != 0) return (0, recovery, healthPrice);
		return (position.pinnedEpoch, position.lastResolvedEpoch, position.startThreshold == 0 ? healthPrice : position.startThreshold);
	}

	/// @dev The last report since the latest change that fully backed the position, or zero. If some of those reports are no
	/// longer kept, any of them may have done so. The last dropped one then counts, so an ended liquidation can never reopen.
	function _recoverySinceChange(Position storage position) private view returns (uint64) {
		uint64 changed = position.lastChangeEpoch > position.lastResolvedEpoch ? position.lastChangeEpoch : position.lastResolvedEpoch;
		uint64 recovery = _lastRecovery(changed, _healthPrice(position.node));
		uint64 lastDropped = _oldestEpoch() - 1;
		return recovery == 0 && changed < lastDropped ? lastDropped : recovery;
	}

	/// @dev Called before a change to a live position's health price. An auction merge skips it, because it resolves its receiver anyway.
	function _applyRecovery(Position storage position) private {
		uint64 recovery = _recoverySinceChange(position);
		if (recovery != 0) _resolveAt(position, recovery);
	}

	/// @dev The start that vests the most, for clients to name in a takeover.
	function _findLiquidationEpoch(uint96 id) private view returns (uint64) {
		if (!isShort(id)) return 0;
		(uint64 pinnedEpoch, uint64 resolvedEpoch, uint256 threshold) = _startRule(positions[id]);
		return pinnedEpoch != 0 ? pinnedEpoch : _firstBreach(resolvedEpoch, threshold);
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

	/// @notice Price, relief, clock, past payments, the most this position can still pay the reporter, the start to name
	/// and when its clock began, for one quote. All zero while no liquidation is open. If a start is older than
	/// every kept report, its price is that of the oldest one, and the clock began no earlier than that one.
	/// @dev For clients only; see `_findLiquidationEpoch`.
	function liquidationTerms(uint96 id) external view returns (uint256 liquidation, uint256 conservative, uint256 spare, uint256 elapsed, uint256 paidAttoRep, address reporter, uint256 reporterBudgetAttoRep, uint64 liquidationEpoch, uint48 started) {
		RepairSource memory source = repairSource(id, _findLiquidationEpoch(id));
		if (source.epoch == 0) return (0, 0, 0, 0, 0, address(0), 0, 0, 0);
		uint64 oldest = _oldestEpoch();
		return (_liquidationPriceAt(source.epoch > oldest ? source.epoch : oldest), source.price, source.spare, source.elapsed, source.paidAttoRep, source.reporter, source.reporterBudgetAttoRep, source.epoch, _clockStart(source.epoch));
	}

	/// @dev The ledger quotes and applies each repair without intervening writes. An invalid `named` start returns no epoch.
	/// Unclaimed bids share a price but must each round down independently.
	function repairSource(uint96 id, uint64 named) public view returns (RepairSource memory source) {
		source.epoch = _liquidationEpoch(id, named);
		if (source.epoch == 0) return source;
		Account memory account = accountOf(id);
		source.owner = account.owner;
		source.rep = account.rep;
		source.commitment = account.commitment;
		source.price = repairPrice;
		(uint256 lots, uint256 supported) = _lotBacking(id, source.rep, source.commitment, source.price);
		source.supported = supported * lots;
		source.spare = _allowance(Math.saturatingSub(source.commitment / lots, supported), lots, source.price, IUnderwriterDemand(underwriterLedger()).demandRawCollateral());
		uint64 clockEpoch = _clockEpoch(source.epoch);
		source.elapsed = block.timestamp - _clockStart(source.epoch);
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
		// Nothing is spare. After leftover REP is shared, `backed` can also equal `total` while a position lacks a raw unit.
		if (total <= demand) return 0;
		return lots * Math.mulDiv(deficit, Math.saturatingSub(total, demand), total - backed);
	}

	/// @dev A new pool shortage restarts the reward clock and the payment totals of every liquidation already open.
	function _clockEpoch(uint64 trigger) private view returns (uint64) {
		return trigger > shortageStart ? trigger : shortageStart;
	}

	/// @dev When the reward clock of a liquidation began. A report that raises the shortage moves it later but keeps the payment totals.
	function _clockStart(uint64 trigger) private view returns (uint48) {
		uint48 triggered = _timestampAt(trigger);
		return triggered > shortageSince ? triggered : shortageSince;
	}

	function _resolve(Position storage position) internal {
		_resolveAt(position, latestObservationEpoch);
	}

	function _resolveAt(Position storage position, uint64 epoch) private {
		position.pinnedEpoch = 0;
		position.startThreshold = 0;
		position.lastResolvedEpoch = epoch;
	}

	/// @notice Allocate fees to positions fully backed at the latest repair price, or to all while none is.
	/// @dev Before the first observation every position counts as backed.
	function creditProportionalFees(uint256 amountRawCollateral) external onlyUnderwriterLedger returns (uint256 unassignedRawCollateral) {
		(, uint256 total) = totals();
		if (total == 0) return amountRawCollateral;
		require(!importsOpen, 'Commitment imports are open');
		_creditEligible(amountRawCollateral, repairPrice);
	}

	// Reduction requests and execution

	/// @dev The ledger has checked that the target is zero or at least the minimum.
	function requestReduction(uint96 id, uint256 targetCommitment) external onlyUnderwriterLedger operational {
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		require(!position.queued && leaf.commitment != 0, 'Position is not active');
		require(targetCommitment < leaf.commitment, 'Reduction must lower commitment');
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
		uint256 previousPrice = _healthPrice(position.node);
		_applyRecovery(position);
		_detach(position.node);
		result.commitment = preview.commitmentReduction;
		result.rep = preview.releasedRep;
		leaf.rep -= preview.releasedRep;
		leaf.commitment = leaf.targetCommitment;
		leaf.lowestMaxHealthyPrice = reducedMaxPrice;
		_reinsert(position, previousPrice);
	}

	/// @notice Exact current-state readiness for executing a specific reduction in full.
	/// @dev The ledger may checkpoint matured demand before execution. Price
	/// freshness and ledger freeze/import authorization remain its responsibility.
	/// Exits must leave the safety buffer, so coverage is measured one buffer beyond `conservativePrice`.
	/// Requested amounts are populated even when readiness is blocked. An executed
	/// reduction is read from the position's own leaf.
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
		// Leftover REP that ancestors still hold for this position converts to backing units exactly.
		Node storage leaf = nodes[positions[id].node];
		uint256 units = leaf.backingUnits + Math.mulDiv(account.rep - leaf.rep, 10_000, backingMultiplierBps);
		return Math.saturatingSub(Math.mulDiv(units, 1e18, price), account.targetCommitment);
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

	/// @dev Also returns the live commitment, so the caller can tell a closed position apart.
	function claim(uint96 id) external onlyUnderwriterLedger operational returns (uint256 feesRawCollateral, uint256 commitment) {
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
		leaf.positionId = id;
		leaf.targetCommitment = targetCommitment;
		_refreshBacking(leaf);
		positions[id] = Position({ owner: owner, queued: queued, node: node, lastResolvedEpoch: latestObservationEpoch, pinnedEpoch: 0, lastChangeEpoch: 0, startThreshold: 0 });
		_insert(node);
		if (queued) _registerReduction(id, order, commitment - targetCommitment);
	}

	/// @dev The leaf must be detached before changing its health key or amounts. Every change to a live position ends here:
	/// - A commitment at or below its reduction target has fulfilled the request.
	/// - Full backing at the latest repair price ends the liquidation.
	/// - Otherwise a change that raises the health price after a report started the liquidation keeps the old
	///   price for checking the start, so a partial repair cannot move the reward clock.
	///   A health price of zero, from an auction lot with dust of REP, is kept as one because zero means no kept price.
	function _reinsert(Position storage position, uint256 previousPrice) private {
		Node storage leaf = nodes[position.node];
		if (position.queued && leaf.commitment <= leaf.targetCommitment) {
			leaf.targetCommitment = 0;
			position.queued = false;
		}
		if (leaf.lowestMaxHealthyPrice >= repairPrice) {
			_resolve(position);
		} else {
			position.lastChangeEpoch = latestObservationEpoch;
			if (position.pinnedEpoch == 0 && position.startThreshold == 0 && leaf.lowestMaxHealthyPrice > previousPrice && _firstBreach(position.lastResolvedEpoch, previousPrice) != 0) position.startThreshold = Math.max(previousPrice, 1);
		}
		if (leaf.commitment != 0) {
			_refreshBacking(leaf);
			_insert(position.node);
		}
		_syncReservation(leaf.positionId, position.queued ? leaf.commitment - leaf.targetCommitment : 0);
	}
}
