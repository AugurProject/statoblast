// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from './SecurityPoolCommitmentTree.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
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
	// The same position has two independent orderings:
	// - Price trees route fees and measure capacity across active, current and next batches.
	// - Queue order reserves reductions across both reduction batches, even after a price rekey.
	// Detach before changing a leaf. _reinsert reconciles its batch and queue reservation.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SECURITY_MULTIPLIER_BINDING_INDEX = 1;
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

	struct Account {
		address owner;
		uint96 batch;
		uint256 rep;
		uint256 commitment;
		uint256 maxHealthyPrice;
		uint256 releasedRep;
		uint256 feesRawCollateral;
		uint256 targetCommitment;
	}

	struct Reduction {
		uint256 rep;
		uint256 commitment;
	}

	enum ReductionStatus {
		NoRequest,
		ImportsOpen,
		DemandExceedsCoverage,
		EarlierRequests,
		InsufficientSpare,
		Ready
	}

	struct ReductionPreview {
		ReductionStatus status;
		uint96 effectiveCurrentBatch;
		uint256 coveredCommitment;
		uint256 spareCommitment;
		uint256 queuedAheadCommitment;
		uint256 commitmentReduction;
		/// Covered commitment that leaves the pool. The uncovered part of a reduction costs no capacity.
		uint256 coverageReduction;
		uint256 releasedRep;
	}

	modifier operational() {
		require(!importsOpen, 'Commitment imports are open');
		_;
	}

	/// @dev An index clone binds its underwriter ledger and the pool's security multiplier.
	function _bindingWords() internal pure override returns (uint256) {
		return BINDING_WORDS;
	}

	function securityMultiplierBps() public view returns (uint256) {
		return SecurityPoolBoundClones.word(SECURITY_MULTIPLIER_BINDING_INDEX, BINDING_WORDS);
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

	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 maxHealthyPrice, uint96 batch, uint256 targetCommitment, uint64 order) external onlyUnderwriterLedger returns (uint96) {
		require(importsOpen, 'Commitment imports are sealed');
		require(batch == ACTIVE_BATCH || batch == currentBatch || batch == nextBatch, 'Unknown imported batch');
		require(targetCommitment < commitment && (batch != ACTIVE_BATCH || targetCommitment == 0), 'Invalid imported reduction target');
		return _create(owner, batch, rep, commitment, maxHealthyPrice, targetCommitment, order);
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

	/// @notice Move an exact share of the active unclaimed auction position into a new or existing owner position; the controller handles custody and past fees.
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
		} else {
			_mergeAuctionShare(receiverId, rep, commitment, receiverMaxPrice);
		}
		return receiverId;
	}

	/// @dev A queued receiver keeps the same reduction by retaining all new lots.
	function _mergeAuctionShare(uint96 receiverId, uint256 rep, uint256 commitment, uint256 receiverMaxPrice) private {
		_touch(receiverId);
		Position storage receiver = positions[receiverId];
		Node storage to = nodes[receiver.node];
		require(!to.released && to.commitment != 0, 'Position is not live');
		_detach(receiver.batch, receiver.node);
		to.rep += rep;
		to.commitment += commitment;
		to.lowestMaxHealthyPrice = receiverMaxPrice;
		if (receiver.batch != ACTIVE_BATCH) to.targetCommitment += commitment;
		_reinsert(receiver);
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

	/// @notice Commitment that REP backs at `price`: a position's whole commitment, or the part its REP supports.
	/// @dev REP of all partly backed positions is converted once, so the sum of each owner's own floor can be lower by
	/// less than one raw unit per position. A zero price means no price was ever accepted, and counts everything.
	function coveredCommitment(uint256 price) public view returns (uint256 covered) {
		uint256[3] memory batchRoots = _batchRoots();
		for (uint256 i; i < 3; i++) covered += _covered(_coverage(batchRoots[i], price), price);
	}

	/// @notice Covered commitment that new demand may use. A reducing owner offers only the commitment it retains.
	/// @dev A partly backed reduction is assumed to take its whole amount from the covered part, which can only understate capacity.
	function coveredCommitmentForNewDemand(uint256 price) external view returns (uint256 covered) {
		uint256[3] memory batchRoots = _batchRoots();
		covered = _covered(_coverage(batchRoots[0], price), price);
		for (uint256 i = 1; i < 3; i++) {
			Coverage memory batch = _coverage(batchRoots[i], price);
			covered += batch.fullyBackedTarget + Math.saturatingSub(_partlyCovered(batch, price), batch.partlyBackedCommitment - batch.partlyBackedTarget);
		}
	}

	function _covered(Coverage memory batch, uint256 price) private view returns (uint256) {
		return batch.fullyBacked + _partlyCovered(batch, price);
	}

	function _partlyCovered(Coverage memory batch, uint256 price) private view returns (uint256) {
		return batch.partlyBackedRep == 0 ? 0 : Math.min(batch.partlyBackedCommitment, CapitalMath.repBackedAmount(batch.partlyBackedRep, securityMultiplierBps(), price));
	}

	function _batchRoots() private view returns (uint256[3] memory) {
		return [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
	}

	function totals() public view returns (uint256 rep, uint256 commitment) {
		Node storage active = nodes[roots[ACTIVE_BATCH]];
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		return (active.rep + current.rep + next.rep, active.commitment + current.commitment + next.commitment);
	}

	/// @notice Pay fees on covered commitment at the price that applied while they accrued.
	/// @dev Below full coverage each covered unit earns up to 1.5 times the normal rate, which attracts backing, while
	/// total income still falls with coverage. Returns what nobody earned. Each batch takes a floored share of the
	/// remaining fees, so the last covered batch receives the balance.
	function creditFees(uint256 amountRawCollateral, uint256 demand, uint256 price) external onlyUnderwriterLedger returns (uint256 unearnedRawCollateral) {
		uint256[3] memory batchRoots = _batchRoots();
		Coverage[3] memory batches;
		uint256[3] memory covered;
		uint256 remaining;
		for (uint256 i; i < 3; i++) {
			batches[i] = _coverage(batchRoots[i], price);
			covered[i] = _covered(batches[i], price);
			remaining += covered[i];
		}
		if (remaining == 0) return amountRawCollateral;
		require(!importsOpen, 'Commitment imports are open');
		uint256 earned = CapitalMath.earnedFees(amountRawCollateral, remaining, demand);
		unearnedRawCollateral = amountRawCollateral - earned;
		for (uint256 i; i < 3; i++) {
			if (covered[i] == 0) continue;
			uint256 batchFees = Math.mulDiv(earned, covered[i], remaining);
			uint256 fullyBackedFees = Math.mulDiv(batchFees, batches[i].fullyBacked, covered[i]);
			_creditCoverage(batchRoots[i], price, batches[i], fullyBackedFees, batchFees - fullyBackedFees);
			remaining -= covered[i];
			earned -= batchFees;
		}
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
	function tryExecuteReduction(uint256 conservativePrice, uint256 demand, uint96 id) external onlyUnderwriterLedger operational returns (Reduction memory result) {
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
			leaf.commitment = leaf.targetCommitment;
			leaf.lowestMaxHealthyPrice = CapitalMath.maximumHealthyPriceOf(leaf.rep, leaf.commitment, securityMultiplierBps());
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
		result.coverageReduction = _coverageReduction(account, conservativePrice);
		result.coveredCommitment = coveredCommitment(conservativePrice);
		result.spareCommitment = Math.saturatingSub(result.coveredCommitment, demand);
		result.queuedAheadCommitment = _queuedAhead(id);
		result.status = _reductionStatus(result, demand);
	}

	/// @dev The remaining commitment keeps all REP unless the position closes, so uncovered commitment leaves first.
	function _coverageReduction(Account memory account, uint256 price) private view returns (uint256) {
		uint256 covered = account.commitment;
		if (account.maxHealthyPrice < price) covered = Math.min(covered, CapitalMath.repBackedAmount(account.rep, securityMultiplierBps(), price));
		return Math.saturatingSub(covered, account.targetCommitment);
	}

	/// @dev Nothing leaves while covered commitment falls short of demand. Otherwise a brief price fall would let owners
	/// shed obligations and leave after the recovery. Earlier requests reserve spare for their whole amount first.
	/// A reduction of only uncovered commitment uses no spare, so it needs no place in that queue.
	function _reductionStatus(ReductionPreview memory preview, uint256 demand) private view returns (ReductionStatus) {
		if (importsOpen) return ReductionStatus.ImportsOpen;
		if (preview.coveredCommitment < demand) return ReductionStatus.DemandExceedsCoverage;
		if (preview.coverageReduction == 0) return ReductionStatus.Ready;
		if (preview.spareCommitment < preview.queuedAheadCommitment) return ReductionStatus.EarlierRequests;
		if (preview.spareCommitment - preview.queuedAheadCommitment < preview.coverageReduction) return ReductionStatus.InsufficientSpare;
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
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		if (leaf.released && !position.releasedRepClaimed) {
			releasedRep = leaf.rep;
			position.releasedRepClaimed = true;
		}
		feesRawCollateral = uint256(leaf.collateralFees) + leaf.repFees;
		leaf.collateralFees = 0;
		leaf.repFees = 0;
		if (!leaf.released) commitment = leaf.commitment;
	}

	function accountOf(uint96 id) public view returns (Account memory account) {
		Position storage position = positions[id];
		if (position.node == 0) return account;
		Node storage leaf = nodes[position.node];
		account.owner = position.owner;
		account.batch = position.batch;
		account.maxHealthyPrice = leaf.lowestMaxHealthyPrice;
		account.targetCommitment = leaf.targetCommitment;
		(bool released, uint256 collateralFees) = _preview(position.node);
		account.feesRawCollateral = collateralFees;
		if (released) {
			if (!position.releasedRepClaimed) account.releasedRep = leaf.rep;
		} else {
			account.rep = leaf.rep;
			account.commitment = leaf.commitment;
		}
	}

	/// @dev A position queued for reduction takes `order` when it is nonzero, which keeps an imported
	/// position's place in the reduction queue, and the next order otherwise.
	function _create(address owner, uint96 batch, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment, uint64 order) private returns (uint96 id) {
		require(owner != address(0) && commitment != 0, 'Invalid commitment position');
		require(lastPositionId != type(uint96).max, 'Commitment IDs exhausted');
		id = ++lastPositionId;
		uint256 node = ++lastNode;
		nodes[node] = Node({ parent: 0, left: 0, right: 0, rep: rep, commitment: commitment, collateralFees: 0, repFees: 0, lowestMaxHealthyPrice: price, highestMaxHealthyPrice: price, positionId: id, height: 0, released: false, targetCommitment: targetCommitment });
		positions[id] = Position({ owner: owner, batch: batch, node: node, releasedRepClaimed: false });
		_insert(batch, node);
		if (batch != ACTIVE_BATCH) _registerReduction(id, order, commitment - targetCommitment);
	}

	/// @dev The leaf must be detached before changing its active membership.
	function _reinsert(Position storage position) private {
		Node storage leaf = nodes[position.node];
		if (leaf.targetCommitment != 0 && leaf.commitment <= leaf.targetCommitment) {
			leaf.targetCommitment = 0;
			position.batch = ACTIVE_BATCH;
		}
		if (leaf.commitment != 0) _insert(position.batch, position.node);
		_syncReservation(leaf.positionId, position.batch == ACTIVE_BATCH || leaf.commitment == 0 ? 0 : leaf.commitment - leaf.targetCommitment);
	}
}
