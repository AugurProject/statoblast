// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolCommitmentIndex } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../../statoblast/securityPool/capital/SecurityPoolCapitalMath.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';

contract InspectableCommitmentIndex is SecurityPoolCommitmentIndex {
	/// @notice The maximum backing price; a zero commitment returns the uint256 maximum sentinel and
	/// overflow reverts rather than saturating.
	function maximumHealthyPrice(uint256 rep, uint256 commitment, uint256 multiplier) external pure returns (uint256) {
		return CapitalMath.maximumHealthyPriceOf(rep, commitment, multiplier);
	}
	struct Checked {
		uint256 rep;
		uint256 commitment;
		uint256 lowestMaxHealthyPrice;
		uint256 highestMaxHealthyPrice;
		uint96 firstId;
		uint96 lastId;
		uint16 height;
		uint256 leaves;
		uint256 targetCommitment;
	}
	function validate(uint96 batch) external view returns (uint256 leaves, uint16 height) {
		if (roots[batch] == 0) return (0, 0);
		Checked memory result = _check(roots[batch], 0);
		return (result.leaves, result.height);
	}
	function _check(uint256 id, uint256 parent) private view returns (Checked memory result) {
		Node storage node = nodes[id];
		require(node.parent == parent && !node.released, 'Invalid live parent');
		if (node.left == 0) {
			require(node.right == 0 && node.height == 0 && node.lowestMaxHealthyPrice == node.highestMaxHealthyPrice, 'Invalid leaf');
			require(positions[node.positionId].node == id && node.commitment != 0, 'Invalid leaf identity');
			Position storage position = positions[node.positionId];
			bool leafPartial = node.targetCommitment != 0;
			require(!leafPartial || (position.batch != 0 && node.targetCommitment < node.commitment), 'Invalid partial reduction goal');
			return Checked(node.rep, node.commitment, node.lowestMaxHealthyPrice, node.lowestMaxHealthyPrice, node.positionId, node.positionId, 0, 1, node.targetCommitment);
		}
		Checked memory left = _check(node.left, id);
		Checked memory right = _check(node.right, id);
		require(left.height <= right.height + 1 && right.height <= left.height + 1, 'Unbalanced commitment tree');
		require(left.highestMaxHealthyPrice < right.lowestMaxHealthyPrice || (left.highestMaxHealthyPrice == right.lowestMaxHealthyPrice && left.lastId < right.firstId), 'Unordered commitment tree');
		uint16 height = (left.height > right.height ? left.height : right.height) + 1;
		require(node.rep == left.rep + right.rep && node.commitment == left.commitment + right.commitment, 'Wrong commitment aggregates');
		require(node.height == height && node.lowestMaxHealthyPrice == left.lowestMaxHealthyPrice && node.highestMaxHealthyPrice == right.highestMaxHealthyPrice && node.positionId == left.firstId, 'Wrong commitment bounds');
		uint256 retained = left.targetCommitment + right.targetCommitment;
		require(node.targetCommitment == retained, 'Wrong partial reduction aggregate');
		return Checked(node.rep, node.commitment, node.lowestMaxHealthyPrice, node.highestMaxHealthyPrice, left.firstId, right.lastId, height, left.leaves + right.leaves, retained);
	}
}

contract CommitmentIndexHarness {
	InspectableCommitmentIndex public immutable index;
	uint256 public releasedRep;
	uint256 public reducedCommitment;
	uint96 public positionIdToReprice;
	uint256 public unassignedRawCollateral;
	mapping(uint96 => uint256) public paidRep;
	mapping(uint96 => uint256) public paidFeesRawCollateral;

	constructor() {
		InspectableCommitmentIndex implementation = new InspectableCommitmentIndex();
		index = InspectableCommitmentIndex(SecurityPoolBoundClones.create(address(implementation), abi.encode(address(this))));
		index.initialize();
	}
	struct PositionSnapshot {
		SecurityPoolCommitmentIndex.Account account;
		uint256 started;
		uint256 paidRep;
		uint256 paidEth;
	}

	function positionSnapshots(uint96 count) external view returns (PositionSnapshot[] memory snapshots) {
		snapshots = new PositionSnapshot[](count);
		for (uint96 id = 1; id <= count; ++id) {
			snapshots[id - 1] = PositionSnapshot(index.accountOf(id), index.liquidationStarted(id), paidRep[id], paidFeesRawCollateral[id]);
		}
	}

	function validateAll() external view {
		index.validate(0);
		uint96 current = index.currentBatch();
		if (current != 0) index.validate(current);
		index.validate(index.nextBatch());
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
		index.sealImports();
	}
	function create(address owner, uint256 rep, uint256 commitment, uint256 price) external returns (uint96) {
		return index.create(owner, rep, commitment, price);
	}
	function updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.updatePosition(id, rep, commitment, price);
	}
	function transferToNewPosition(uint96 id, address owner, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice, uint256 minimumCommitment) external returns (uint96) {
		return index.transferToNewPosition(id, owner, rep, commitment, oldPrice, newPrice, minimumCommitment);
	}
	function transferToExistingPosition(uint96 source, uint96 receiver, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice, uint256 minimumCommitment) external {
		index.transferToExistingPosition(source, receiver, rep, commitment, oldPrice, newPrice, minimumCommitment);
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
		index.recordObservation(price, price, 0);
	}
	function recordObservationTwice(uint256 first, uint256 second) external {
		index.recordObservation(first, first, 0);
		index.recordObservation(second, second, 0);
	}
	function recover(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.updatePosition(id, rep, commitment, price);
		index.clearLiquidation(id);
	}
	function removeUnbackedCommitment(uint96 id, uint256 price, uint256 multiplier, uint256 minimumCommitment, uint256 demand, uint256 target, bool ownerExit) external {
		index.removeUnbackedCommitment(id, price, multiplier, minimumCommitment, demand, target, ownerExit);
	}
	function credit(uint256 amountRawCollateral) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral);
	}
	function tryExecuteReduction(uint256 price, uint256 demand) external {
		_recordReduction(index.tryExecuteReduction(price, demand, 0));
	}
	function tryExecutePositionReduction(uint96 id, uint256 price, uint256 demand) external {
		_recordReduction(index.tryExecuteReduction(price, demand, id));
	}
	function _recordReduction(SecurityPoolCommitmentIndex.Reduction memory result) private {
		releasedRep += result.rep;
		reducedCommitment += result.commitment;
		positionIdToReprice = result.positionIdToReprice;
	}
	function claim(uint96 id) external {
		(uint256 rep, uint256 feesRawCollateral, ) = index.claim(id);
		paidRep[id] += rep;
		paidFeesRawCollateral[id] += feesRawCollateral;
	}
	function creditAndClaim(uint256 amountRawCollateral, uint96[3] calldata ids) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral);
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
