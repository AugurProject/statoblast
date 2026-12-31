// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolCommitmentTree } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentTree.sol';
import { SecurityPoolCommitmentIndex } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../../statoblast/securityPool/capital/SecurityPoolCapitalMath.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';

interface ICommitmentTreeValidation {
	function validate() external view;
	function validateBacking() external view;
}

contract InspectableCommitmentIndex is SecurityPoolCommitmentIndex {
	CommitmentTreeValidator private immutable validator = new CommitmentTreeValidator();

	/// Inject arbitrary keys for tree ordering and liquidation start tests.
	function testUpdate(uint96 id, uint256 rep, uint256 commitment, uint256 price) external onlyUnderwriterLedger {
		updatePosition(id, rep, commitment, price);
		_resolve(positions[id]);
	}

	/// Reduction tests choose the conservative price directly. Production derives it from the latest report.
	function setRepairPrice(uint256 price) external onlyUnderwriterLedger {
		repairPrice = price;
	}

	/// Production fixes the error at initialization.
	function setPriceError(uint24 chosenError) external onlyUnderwriterLedger {
		priceError = chosenError;
	}

	/// Ordering tests intentionally supply arbitrary health keys unrelated to
	/// the collateral. Such keys still select the fully covered suffix but
	/// cannot imply any partial backing below the threshold. Consistent keys
	/// exercise the production conversion and rounding without modification.
	function _refreshBacking(Node storage leaf) internal override {
		super._refreshBacking(leaf);
		if (CapitalMath.maximumHealthyPriceOf(leaf.rep, leaf.commitment, backingMultiplierBps) != leaf.lowestMaxHealthyPrice) leaf.backingUnits = 0;
	}

	/// Test-only delegate reads the clone's tree through the same base layout and the same selectors.
	/// Forwarding both checks here keeps this contract under the code size limit.
	fallback() external {
		(bool valid, ) = address(validator).delegatecall(msg.data);
		assert(valid);
	}
}

contract CommitmentTreeValidator is SecurityPoolCommitmentTree {
	function validate() external view {
		if (root != 0) _check(root, 0);
	}

	/// Keep this distinct from the balance walk so the largest fixtures
	/// can validate each family of invariants within an RPC gas limit.
	function validateBacking() external view {
		if (root != 0) _checkBacking(root);
	}

	function _checkBacking(uint256 id) private view {
		Node storage node = nodes[id];
		if (node.left == 0) {
			assert(node.members == 1);
			uint256 units = Math.mulDiv(node.rep, 10_000, backingMultiplierBps);
			assert(node.backingUnits == (Math.mulDiv(units, 1e18, node.commitment) == node.lowestMaxHealthyPrice ? units : 0));
			return;
		}
		_checkBacking(node.left);
		_checkBacking(node.right);
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		assert(node.members == left.members + right.members && node.backingUnits == left.backingUnits + right.backingUnits);
	}

	/// Validate each subtree before relying on its stored aggregates. The only
	/// ordering key absent from the node itself is its rightmost health price.
	function _check(uint256 id, uint256 parent) private view returns (uint256 lastPrice) {
		Node storage node = nodes[id];
		assert(node.parent == parent);
		if (node.left == 0) {
			assert(node.right == 0 && node.height == 0);
			// A leaf's key is its position ID, below every branch key.
			assert(id <= type(uint96).max && node.commitment != 0);
			Position storage position = positions[uint96(id)];
			assert(position.owner != address(0));
			assert(node.targetCommitment == 0 || (position.queued && node.targetCommitment < node.commitment));
			return node.lowestMaxHealthyPrice;
		}
		assert(id > type(uint96).max);
		uint256 leftLast = _check(node.left, id);
		lastPrice = _check(node.right, id);
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		assert(left.height <= right.height + 1 && right.height <= left.height + 1);
		assert(leftLast <= right.lowestMaxHealthyPrice);
		assert(node.rep == left.rep + right.rep && node.commitment == left.commitment + right.commitment);
		assert(node.height == (left.height > right.height ? left.height : right.height) + 1);
		assert(node.lowestMaxHealthyPrice == left.lowestMaxHealthyPrice);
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
	uint256 public demandRawCollateral;
	uint256 public reducedCommitment;
	uint256 public unassignedRawCollateral;
	mapping(uint96 => uint256) public paidFeesRawCollateral;

	constructor() {
		InspectableCommitmentIndex implementation = new InspectableCommitmentIndex();
		index = InspectableCommitmentIndex(SecurityPoolBoundClones.create(address(implementation), abi.encode(address(this))));
		index.initialize(10_500, 1, 0);
	}
	struct PositionSnapshot {
		SecurityPoolCommitmentIndex.Account account;
		uint256 started;
		uint256 paidEth;
	}

	function positionSnapshots(uint96 count) external view returns (PositionSnapshot[] memory snapshots) {
		ICommitmentTreeValidation(address(index)).validateBacking();
		snapshots = new PositionSnapshot[](count);
		for (uint96 id = 1; id <= count; ++id) {
			snapshots[id - 1] = PositionSnapshot(index.accountOf(id), _started(id), paidFeesRawCollateral[id]);
		}
	}

	function _started(uint96 id) private view returns (uint48 started) {
		(, , , , , , , , started) = index.liquidationTerms(id);
	}

	function validateAll() external view {
		ICommitmentTreeValidation(address(index)).validate();
	}
	function beginImports() external {
		index.beginImports();
	}
	function importPosition(address owner, uint256 rep, uint256 commitment, uint256 price, uint64 order) external {
		index.importPosition(owner, rep, commitment, price, 0, order);
	}
	function importPartial(address owner, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment, uint64 order) external {
		index.importPosition(owner, rep, commitment, price, targetCommitment, order);
	}

	function shareLeftoverRep(uint256 amountAttoRep) external {
		index.shareLeftoverRep(amountAttoRep);
	}
	function sealImports() external {
		index.sealImports(0, 0);
	}
	function create(address owner, uint256 rep, uint256 commitment, uint256 price) external returns (uint96) {
		return index.create(owner, rep, commitment, price);
	}
	function updatePosition(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.updatePosition(id, rep, commitment, price);
	}
	function transferToNewPosition(uint96 id, address owner, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice) external returns (uint96) {
		return _takeOver(id, 0, owner, rep, commitment, oldPrice, newPrice);
	}
	function transferToExistingPosition(uint96 source, uint96 receiver, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice) external {
		_takeOver(source, receiver, address(0), rep, commitment, oldPrice, newPrice);
	}
	function _takeOver(uint96 source, uint96 receiverId, address receiver, uint256 rep, uint256 commitment, uint256 oldPrice, uint256 newPrice) private returns (uint96) {
		(, , , , , , , uint64 epoch, ) = index.liquidationTerms(source);
		return index.takeOver(SecurityPoolCommitmentIndex.Takeover({ sourceId: source, receiverId: receiverId, receiver: receiver, epoch: epoch, cut: 0, commitment: commitment, sourceDebitAttoRep: rep, sourceMaxPrice: oldPrice, receiverPrincipalAttoRep: index.accountOf(receiverId).rep + rep, receiverMaxPrice: newPrice, payoutAttoRep: 0, reporterFeeAttoRep: 0 }));
	}
	function request(uint96 id) external {
		index.requestReduction(id, 0);
	}
	function requestPartial(uint96 id, uint256 targetCommitment) external {
		index.requestReduction(id, targetCommitment);
	}
	function recordObservation(uint256 price) external {
		index.recordObservation(price, 0, address(0), 0);
	}
	function setPriceError(uint24 chosenError) external {
		index.setPriceError(chosenError);
	}
	function recordObservationWithDemand(uint256 price, uint256 demand) external {
		index.recordObservation(price, demand, address(0), 0);
	}
	function recordObservationTwice(uint256 first, uint256 second) external {
		index.recordObservation(first, 0, address(0), 0);
		index.recordObservation(second, 0, address(0), 0);
	}
	function recover(uint96 id, uint256 rep, uint256 commitment, uint256 price) external {
		index.testUpdate(id, rep, commitment, price);
	}
	function settleFreeCut(uint96 id, uint256 demand, uint256 target) external {
		demandRawCollateral = demand;
		index.settleFreeCut(id, target);
		demandRawCollateral = 0;
	}
	function credit(uint256 amountRawCollateral) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral);
	}
	/// @dev The index uses `price` as its conservative price for this call only.
	modifier atPrice(uint256 price) {
		uint256 recorded = index.repairPrice();
		index.setRepairPrice(price);
		_;
		index.setRepairPrice(recorded);
	}
	function previewReductionAt(uint96 id, uint256 price, uint256 demand) external atPrice(price) returns (SecurityPoolCommitmentIndex.ReductionPreview memory) {
		return index.previewReduction(id, demand);
	}
	function tryExecuteReduction(uint256 price, uint256 demand) external atPrice(price) {
		_recordReduction(index.tryExecuteReduction(demand, 0, 0));
	}
	function tryExecutePositionReduction(uint96 id, uint256 price, uint256 demand) external atPrice(price) {
		_recordReduction(index.tryExecuteReduction(demand, id, index.accountOf(id).maxHealthyPrice));
	}
	function _recordReduction(SecurityPoolCommitmentIndex.Reduction memory result) private {
		releasedRep += result.rep;
		reducedCommitment += result.commitment;
	}
	function claim(uint96 id) external {
		(uint256 feesRawCollateral, ) = index.claim(id);
		paidFeesRawCollateral[id] += feesRawCollateral;
	}
	function creditAndClaim(uint256 amountRawCollateral, uint96[3] calldata ids) external {
		unassignedRawCollateral += index.creditProportionalFees(amountRawCollateral);
		for (uint256 i; i < 3; i++) {
			(uint256 feesRawCollateral, ) = index.claim(ids[i]);
			paidFeesRawCollateral[ids[i]] += feesRawCollateral;
		}
	}
	function createIdentical(uint256 count, uint256 rep, uint256 commitment, uint256 price, bool retiring) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(i + 1)), rep, commitment, price);
			if (retiring) index.requestReduction(id, 0);
		}
	}
	function createPartial(uint256 count, uint256 rep, uint256 commitment, uint256 price, uint256 targetCommitment) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(i + 1)), rep, commitment, price);
			index.requestReduction(id, targetCommitment);
		}
	}
	function createSparse(uint256 start, uint256 count, bool retiring) external {
		for (uint256 i; i < count; i++) {
			uint96 id = index.create(address(uint160(start + i + 1)), 10, 1, uint256(1) << (start + i));
			if (retiring) index.requestReduction(id, 0);
		}
	}
}
