// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolPriceHistory } from '../../statoblast/securityPool/commitments/SecurityPoolPriceHistory.sol';
import { SecurityPoolCommitmentTree } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentTree.sol';
import { SecurityPoolCommitmentIndex } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../../statoblast/securityPool/capital/SecurityPoolCapitalMath.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';

interface ICommitmentTreeValidation {
	function validate(uint96 batch) external view;
	function validateBacking() external view;
}

contract InspectableCommitmentIndex is SecurityPoolCommitmentIndex {
	CommitmentTreeValidator private immutable validator = new CommitmentTreeValidator();

	/// Inject arbitrary keys for tree ordering and price history tests.
	function testUpdate(uint96 id, uint256 rep, uint256 commitment, uint256 price, bool recover) external onlyUnderwriterLedger {
		_updatePosition(id, rep, commitment, price);
		if (recover) _resolveAt(id);
	}

	/// Exercise synthetic cuts independently of a funded transfer, including
	/// arbitrary multipliers and minimums which a production ledger cannot supply.
	function testRemoval(uint96 id, uint256 price, uint256 multiplier, uint256 minimum, uint256 demand, uint256 target, bool ownerExit, uint256 maximumCut) external onlyUnderwriterLedger operational returns (uint256 removed, uint256 freedRep) {
		uint64 epoch = _distressObservation(id);
		Node storage leaf = nodes[positions[id].node];
		require(!leaf.released && leaf.commitment > target, 'Position is not live');
		uint256 rep = leaf.rep;
		uint256 current = SecurityPoolPriceHistory.repairPrice(liquidationPrices, latestObservationEpoch);
		uint256 spare = healthyCommitment(current) >= demand ? _spare(demand) : 0;
		if (epoch != 0) {
			price = current;
			uint256 deficit = Math.saturatingSub(leaf.commitment, CapitalMath.repBackedAmount(rep, backingMultiplierBps, price));
			if (!ownerExit && target == 0) {
				spare = _allowance(deficit, 1, price, demand);
			} else if (healthyCommitment(current) >= demand) {
				spare = ownerExit ? Math.min(deficit, Math.saturatingSub(leaf.commitment, minimum)) : deficit;
			}
		}
		uint256 supported = CapitalMath.repBackedAmount(rep, multiplier, price);
		spare = Math.min(spare, maximumCut);
		if (supported >= leaf.commitment) {
			_resolveAt(id);
			return (0, 0);
		}
		if (!ownerExit && target == 0) {
			if (epoch != 0 && supported < minimum) require(spare < leaf.commitment - supported, 'Backing already covers demand');
			removed = CapitalMath.takeoverCut(leaf.commitment, rep, supported, minimum, spare);
		} else {
			// Synthetic full exits may also supply a cap on the requested amount.
			if (ownerExit) spare = Math.min(spare, leaf.commitment - target);
			removed = CapitalMath.ownerCut(leaf.commitment, rep, supported, ownerExit ? 0 : target, minimum, spare);
		}
		_finishReduction(id, epoch, leaf.commitment, supported, removed, multiplier);
		freedRep = rep - leaf.rep;
	}

	/// Ordering tests intentionally supply arbitrary health keys unrelated to
	/// the collateral. Such keys still select the fully covered suffix but
	/// cannot imply any partial backing below the threshold. Consistent keys
	/// exercise the production conversion and rounding without modification.
	function _refreshBacking(Node storage leaf) internal override {
		super._refreshBacking(leaf);
		if (CapitalMath.maximumHealthyPriceOf(leaf.rep, leaf.commitment, backingMultiplierBps) != leaf.lowestMaxHealthyPrice) leaf.backingUnits = 0;
	}

	/// Test-only delegate reads the clone's tree through the same base layout.
	function validate(uint96 batch) external {
		(bool valid, ) = address(validator).delegatecall(abi.encodeCall(CommitmentTreeValidator.validate, (batch)));
		assert(valid);
	}

	function validateBacking() external {
		(bool valid, ) = address(validator).delegatecall(abi.encodeCall(CommitmentTreeValidator.validateBacking, ()));
		assert(valid);
	}
}

contract CommitmentTreeValidator is SecurityPoolCommitmentTree {
	function validate(uint96 batch) external view {
		if (roots[batch] != 0) _check(roots[batch], 0);
	}

	/// Keep this distinct from the balance walk so the largest fixtures
	/// can validate each family of invariants within an RPC gas limit.
	function validateBacking() external view {
		if (roots[ACTIVE_BATCH] != 0) _checkBacking(roots[ACTIVE_BATCH]);
		if (_currentRoot() != 0) _checkBacking(_currentRoot());
		if (roots[nextBatch] != 0) _checkBacking(roots[nextBatch]);
	}

	function _checkBacking(uint256 id) private view {
		Node storage node = nodes[id];
		if (node.left == 0) {
			assert(node.members == 1 && node.backingFees == 0);
			uint256 units = Math.mulDiv(node.rep, 10_000, backingMultiplierBps);
			assert(node.backingUnits == (Math.mulDiv(units, 1e18, node.commitment) == node.lowestMaxHealthyPrice ? units : 0));
			return;
		}
		_checkBacking(node.left);
		_checkBacking(node.right);
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		assert(node.members == left.members + right.members && node.backingUnits == left.backingUnits + right.backingUnits);
		assert(node.backingFees == 0 || node.backingUnits != 0);
	}

	/// Validate each subtree before relying on its stored aggregates. The only
	/// ordering key absent from the node itself is its rightmost position ID.
	function _check(uint256 id, uint256 parent) private view returns (uint96 lastId) {
		Node storage node = nodes[id];
		assert(node.parent == parent && !node.released);
		if (node.left == 0) {
			assert(node.right == 0 && node.height == 0 && node.lowestMaxHealthyPrice == node.highestMaxHealthyPrice);
			Position storage position = positions[node.positionId];
			assert(position.node == id && node.commitment != 0);
			assert(node.targetCommitment == 0 || (position.batch != 0 && node.targetCommitment < node.commitment));
			return node.positionId;
		}
		uint96 leftLast = _check(node.left, id);
		lastId = _check(node.right, id);
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		assert(left.height <= right.height + 1 && right.height <= left.height + 1);
		assert(left.highestMaxHealthyPrice < right.lowestMaxHealthyPrice || (left.highestMaxHealthyPrice == right.lowestMaxHealthyPrice && leftLast < right.positionId));
		assert(node.rep == left.rep + right.rep && node.commitment == left.commitment + right.commitment);
		assert(node.height == (left.height > right.height ? left.height : right.height) + 1);
		assert(node.lowestMaxHealthyPrice == left.lowestMaxHealthyPrice && node.highestMaxHealthyPrice == right.highestMaxHealthyPrice && node.positionId == left.positionId);
		assert(node.targetCommitment == left.targetCommitment + right.targetCommitment);
	}
}

contract CommitmentIndexHarness {
	/// @notice Returns required backing in attoREP for a commitment in raw collateral token units.
	/// @param commitment Underwritten amount in raw collateral token units.
	/// @param price AttoREP per raw collateral token unit, scaled by SecurityPoolUtils.PRICE_PRECISION.
	/// @param multiplier Security multiplier in basis points.
	/// @param health Target health factor in basis points; 10,000 is 100%.
	/// @dev Each conversion rounds up separately to avoid understating required backing.
	function requiredRep(uint256 commitment, uint256 price, uint256 multiplier, uint256 health) external pure returns (uint256) {
		return CapitalMath.requiredRepOf(commitment, price, multiplier, health);
	}

	/// @notice The maximum backing price; a zero commitment returns the uint256 maximum sentinel and
	/// overflow reverts rather than saturating.
	function maximumHealthyPrice(uint256 rep, uint256 commitment, uint256 multiplier) external pure returns (uint256) {
		return CapitalMath.maximumHealthyPriceOf(rep, commitment, multiplier);
	}

	InspectableCommitmentIndex public immutable index;
	uint256 public releasedRep;
	uint256 public constant demandRawCollateral = 0;
	uint256 public reducedCommitment;
	uint256 public unassignedRawCollateral;
	mapping(uint96 => uint256) public paidRep;
	mapping(uint96 => uint256) public paidFeesRawCollateral;

	constructor() {
		InspectableCommitmentIndex implementation = new InspectableCommitmentIndex();
		index = InspectableCommitmentIndex(SecurityPoolBoundClones.create(address(implementation), abi.encode(address(this))));
		index.initialize(10_500, 1);
	}
	struct PositionSnapshot {
		SecurityPoolCommitmentIndex.Account account;
		uint256 started;
		uint256 paidRep;
		uint256 paidEth;
	}

	function positionSnapshots(uint96 count) external view returns (PositionSnapshot[] memory snapshots) {
		ICommitmentTreeValidation(address(index)).validateBacking();
		snapshots = new PositionSnapshot[](count);
		for (uint96 id = 1; id <= count; ++id) {
			snapshots[id - 1] = PositionSnapshot(index.accountOf(id), index.liquidationStarted(id), paidRep[id], paidFeesRawCollateral[id]);
		}
	}

	function validateAll() external view {
		ICommitmentTreeValidation validator = ICommitmentTreeValidation(address(index));
		validator.validate(0);
		uint96 current = index.currentBatch();
		if (current != 0) validator.validate(current);
		validator.validate(index.nextBatch());
	}
	function initBatches(uint96 currentId, uint96 nextId) external {
		index.initBatches(currentId, nextId);
	}
	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 price, uint96 batch, uint64 order) external {
		index.importPosition(owner, rep, commitment, price, batch, 0, order);
	}
	function importPartial(address owner, uint256 rep, uint256 commitment, uint256 price, uint96 batch, uint256 targetCommitment, uint64 order) external {
		index.importPosition(owner, rep, commitment, price, batch, targetCommitment, order);
	}

	function sealImports() external {
		index.sealImports(0, 0);
	}
	function create(address owner, uint256 rep, uint256 commitment, uint256 price) external returns (uint96) {
		return index.create(owner, rep, commitment, price);
	}
	function updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.testUpdate(id, rep, commitment, price, false);
	}
	function transferToNewPosition(uint96 id, address owner, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice, uint256 minimumCommitment) external returns (uint96) {
		return index.transferToNewPosition(id, owner, rep, commitment, oldPrice, newPrice, minimumCommitment, rep);
	}
	function transferToExistingPosition(uint96 source, uint96 receiver, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice, uint256 minimumCommitment) external {
		index.transferToExistingPosition(source, receiver, rep, commitment, oldPrice, newPrice, minimumCommitment, index.accountOf(receiver).rep + rep);
	}
	function request(uint96 id) external {
		index.requestReduction(id, 0, 1);
	}
	function requestPartial(uint96 id, uint256 targetCommitment) external {
		index.requestReduction(id, targetCommitment, 1);
	}
	function requestWithMinimum(uint96 id, uint256 targetCommitment, uint256 minimumCommitment) external {
		index.requestReduction(id, targetCommitment, minimumCommitment);
	}
	function recordObservation(uint256 price) external {
		index.recordObservation(price, price, 0, address(0), 0);
	}
	function recordObservationTwice(uint256 first, uint256 second) external {
		index.recordObservation(first, first, 0, address(0), 0);
		index.recordObservation(second, second, 0, address(0), 0);
	}
	function recover(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.testUpdate(id, rep, commitment, price, true);
	}
	function removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 target, bool ownerExit) external {
		index.testRemoval(id, price, multiplier, minimumCommitment, demand, target, ownerExit, type(uint256).max);
	}
	function credit(uint256 amountRawCollateral) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral, demandRawCollateral);
	}
	function tryExecuteReduction(uint256 price, uint256 demand) external {
		_recordReduction(index.tryExecuteReduction(price, demand, 0, 0));
	}
	function tryExecutePositionReduction(uint96 id, uint256 price, uint256 demand) external {
		SecurityPoolCommitmentIndex.Account memory before = index.accountOf(id);
		SecurityPoolCommitmentIndex.Reduction memory result = index.tryExecuteReduction(price, demand, id, before.maxHealthyPrice);
		_recordReduction(result);
	}
	function _recordReduction(SecurityPoolCommitmentIndex.Reduction memory result) private {
		releasedRep += result.rep;
		reducedCommitment += result.commitment;
	}
	function claim(uint96 id) external {
		(uint256 rep, uint256 feesRawCollateral, ) = index.claim(id);
		paidRep[id] += rep;
		paidFeesRawCollateral[id] += feesRawCollateral;
	}
	function creditAndClaim(uint256 amountRawCollateral, uint96[3] calldata ids) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral, demandRawCollateral);
		for (uint256 i; i < 3; i++) {
			(uint256 rep, uint256 feesRawCollateral, ) = index.claim(ids[i]);
			paidRep[ids[i]] += rep;
			paidFeesRawCollateral[ids[i]] += feesRawCollateral;
		}
	}
	function createIdentical(uint256 count, uint256 rep, uint256 commitment, uint256 price, bool retiring) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(i + 1)), rep, commitment, price);
			if (retiring) index.requestReduction(id, 0, 1);
		}
	}
	function createPartial(uint256 count, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(i + 1)), rep, commitment, price);
			index.requestReduction(id, targetCommitment, 1);
		}
	}
	function createSparse(uint256 start, uint256 count, bool retiring) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(start + i + 1)), 10, 1, uint256(1) << (start + i));
			if (retiring) index.requestReduction(id, 0, 1);
		}
	}
}
