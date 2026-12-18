// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Leaf-oriented AVL tree. Unique uint96 position IDs bound the number of
/// live leaves below 2^96; AVL height is below 192 even at that numeric limit.
/// Health key width does not determine execution depth. Released leaves detach
/// before later rotations, preserving direct, bounded paths to historical claims.
abstract contract SecurityPoolCommitmentTree {
	uint256 private constant MAX_DEPTH = 192;
	uint256 internal lastNode;
	// Leaves hold one position; internal nodes aggregate principal and commitment.
	// Fee balances may remain lazy on internal nodes. Only a
	// detached leaf is ever marked released.
	/// Positions that have not yet been allocated spare in an open liquidation.
	/// A zero count clears the entire subtree lazily, like a deferred fee credit.
	struct Eligible {
		uint256 commitment;
		uint256 rep;
		uint256 count;
	}

	struct Node {
		Eligible eligible;
		uint256 parent;
		uint256 left;
		uint256 right;
		uint256 rep;
		uint256 commitment;
		uint128 collateralFees;
		uint256 lowestMaxHealthyPrice;
		uint256 highestMaxHealthyPrice;
		uint96 positionId;
		uint16 height;
		bool released;
		bool deferredExclusion;
		uint256 targetCommitment;
	}
	struct Position {
		address owner;
		uint96 batch;
		uint256 node;
		bool releasedRepClaimed;
		uint64 lastRestoredHealthyEpoch;
	}
	mapping(uint256 => Node) internal nodes;
	mapping(uint96 => Position) internal positions;
	// Real batches always fit uint96. A disjoint tree holds one leaf per
	// outstanding repair estimate, ordered by repair price and report epoch.
	uint256 private constant BACKING_TREE = 1 << 96;
	mapping(uint256 => uint256) internal roots;

	uint96 internal constant ACTIVE_BATCH = 0;
	uint96 public lastPositionId;
	uint96 public currentBatch;
	uint96 public nextBatch;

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

	function _before(Node storage a, Node storage b) private view returns (bool) {
		return a.lowestMaxHealthyPrice < b.lowestMaxHealthyPrice || (a.lowestMaxHealthyPrice == b.lowestMaxHealthyPrice && a.positionId < b.positionId);
	}

	function _refresh(uint256 nodeId) private {
		Node storage node = nodes[nodeId];
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		_sumEligible(node, left, right);
		node.rep = left.rep + right.rep;
		node.commitment = left.commitment + right.commitment;
		node.lowestMaxHealthyPrice = left.lowestMaxHealthyPrice;
		node.highestMaxHealthyPrice = right.highestMaxHealthyPrice;
		node.positionId = left.positionId;
		node.height = uint16(Math.max(left.height, right.height) + 1);
		node.targetCommitment = left.targetCommitment + right.targetCommitment;
	}

	function _sumEligible(Node storage node, Node storage left, Node storage right) private {
		node.eligible.commitment = left.eligible.commitment + right.eligible.commitment;
		node.eligible.rep = left.eligible.rep + right.eligible.rep;
		node.eligible.count = left.eligible.count + right.eligible.count;
	}

	/// @dev Only the path crossing the threshold needs to descend. Fully
	/// distressed subtrees contribute their aggregate once, across all reports.
	function _collectDistress(uint256 cursor, uint256 price, Eligible memory total) internal {
		if (cursor == 0) return;
		Node storage node = nodes[cursor];
		if (node.eligible.count == 0 || node.lowestMaxHealthyPrice >= price) return;
		if (node.highestMaxHealthyPrice < price) {
			total.rep += node.eligible.rep;
			total.commitment += node.eligible.commitment;
			total.count += node.eligible.count;
			_excludeSubtree(node);
			return;
		}
		// Allocate historical fees at their original weights before changing
		// only part of the subtree.
		_push(cursor);
		_collectDistress(node.left, price, total);
		_collectDistress(node.right, price, total);
		_sumEligible(node, nodes[node.left], nodes[node.right]);
	}

	function _excludeSubtree(Node storage node) private {
		if (node.eligible.count == 0) return;
		delete node.eligible;
		node.deferredExclusion = true;
	}

	function _exclude(uint256 cursor) internal {
		delete nodes[cursor].eligible;
		while (nodes[cursor].parent != 0) {
			cursor = nodes[cursor].parent;
			Node storage node = nodes[cursor];
			_sumEligible(node, nodes[node.left], nodes[node.right]);
		}
	}

	/// @dev The caller attaches the new branch to its parent.
	function _branch(uint256 id, uint256 left, uint256 right) private {
		Node storage node = nodes[id];
		node.left = left;
		node.right = right;
		nodes[left].parent = id;
		nodes[right].parent = id;
		_refresh(id);
	}

	function _insert(uint256 batch, uint256 leafId) internal {
		Node storage leaf = nodes[leafId];
		uint256 cursor = roots[batch];
		leaf.highestMaxHealthyPrice = leaf.lowestMaxHealthyPrice;
		if (cursor == 0) {
			roots[batch] = leafId;
			leaf.parent = 0;
			return;
		}
		while (nodes[cursor].left != 0) {
			_push(cursor);
			cursor = _before(leaf, nodes[nodes[cursor].right]) ? nodes[cursor].left : nodes[cursor].right;
		}
		uint256 parent = nodes[cursor].parent;
		uint256 branch = ++lastNode;
		if (_before(leaf, nodes[cursor])) {
			_branch(branch, leafId, cursor);
		} else {
			_branch(branch, cursor, leafId);
		}
		_attach(batch, parent, cursor, branch);
		_rebalance(batch, parent);
	}

	function _attach(uint256 batch, uint256 parent, uint256 oldChild, uint256 newChild) private {
		nodes[newChild].parent = parent;
		if (parent == 0) {
			roots[batch] = newChild;
		} else if (nodes[parent].left == oldChild) {
			nodes[parent].left = newChild;
		} else {
			nodes[parent].right = newChild;
		}
	}

	/// @dev The caller pushes the leaf path before removing its membership.
	function _detach(uint256 batch, uint256 leafId) internal {
		uint256 parent = nodes[leafId].parent;
		if (parent == 0) {
			roots[batch] = 0;
			return;
		}
		uint256 sibling = nodes[parent].left == leafId ? nodes[parent].right : nodes[parent].left;
		uint256 grandparent = nodes[parent].parent;
		_attach(batch, grandparent, parent, sibling);
		nodes[leafId].parent = 0;
		_rebalance(batch, grandparent);
	}

	function _rebalance(uint256 batch, uint256 cursor) private {
		while (cursor != 0) {
			uint256 parent = nodes[cursor].parent;
			_refresh(cursor);
			uint256 replacement = _balance(cursor);
			_attach(batch, parent, cursor, replacement);
			cursor = parent;
		}
	}

	function _balance(uint256 id) private returns (uint256) {
		Node storage node = nodes[id];
		if (nodes[node.left].height > nodes[node.right].height + 1) {
			uint256 left = node.left;
			// Each child's parent is `id`, so the rotation keeps that parent.
			if (nodes[nodes[left].right].height > nodes[nodes[left].left].height) node.left = _rotateLeft(left);
			return _rotateRight(id);
		}
		if (nodes[node.right].height > nodes[node.left].height + 1) {
			uint256 right = node.right;
			if (nodes[nodes[right].left].height > nodes[nodes[right].right].height) node.right = _rotateRight(right);
			return _rotateLeft(id);
		}
		return id;
	}

	function _rotateLeft(uint256 id) private returns (uint256 replacement) {
		_push(id);
		replacement = nodes[id].right;
		_push(replacement);
		uint256 middle = nodes[replacement].left;
		nodes[replacement].parent = nodes[id].parent;
		nodes[id].right = middle;
		nodes[middle].parent = id;
		nodes[replacement].left = id;
		nodes[id].parent = replacement;
		_refresh(id);
		_refresh(replacement);
	}

	function _rotateRight(uint256 id) private returns (uint256 replacement) {
		_push(id);
		replacement = nodes[id].left;
		_push(replacement);
		uint256 middle = nodes[replacement].right;
		nodes[replacement].parent = nodes[id].parent;
		nodes[id].left = middle;
		nodes[middle].parent = id;
		nodes[replacement].right = id;
		nodes[id].parent = replacement;
		_refresh(id);
		_refresh(replacement);
	}

	enum Capacity {
		Full,
		Retained,
		OutsideLiquidation
	}

	function _capacity(Node storage node, Capacity mode) private view returns (uint256) {
		if (mode == Capacity.Retained) return node.targetCommitment;
		if (mode == Capacity.OutsideLiquidation) return node.eligible.commitment;
		return node.commitment;
	}

	function _healthyAmount(uint256 cursor, uint256 price, Capacity mode) internal view returns (uint256 amount) {
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			// A cleared ancestor overrides any stale eligibility below it.
			if (_capacity(node, mode) == 0 || node.highestMaxHealthyPrice < price) return amount;
			if (node.lowestMaxHealthyPrice >= price) return amount + _capacity(node, mode);
			if (nodes[node.right].lowestMaxHealthyPrice < price) {
				cursor = node.right;
			} else {
				amount += _capacity(nodes[node.right], mode);
				cursor = node.left;
			}
		}
	}

	/// @dev Move exact fee balances one level down before changing a branch.
	/// The right child receives division remainders so both child credits sum to the parent.
	function _push(uint256 id) private {
		Node storage node = nodes[id];
		if (node.left == 0) return;
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		// Cleared children still carry the weights used for the last credit.
		// Split that credit before propagating the new exclusion.
		if (node.collateralFees != 0) {
			uint256 fees = _leftFees(left, right, node.collateralFees);
			_addFees(left, fees);
			_addFees(right, node.collateralFees - fees);
			node.collateralFees = 0;
		}
		if (node.deferredExclusion) {
			_excludeSubtree(left);
			_excludeSubtree(right);
			node.deferredExclusion = false;
		}
	}

	function _leftFees(Node storage left, Node storage right, uint256 fees) private view returns (uint256) {
		if (fees == 0) return 0;
		uint256 weight = left.eligible.commitment;
		return Math.mulDiv(fees, weight, weight + right.eligible.commitment);
	}

	/// Split the earned share using only commitments outside liquidation.
	function _creditEligible(uint256 amountRawCollateral, uint256 total) internal returns (uint256 unassignedRawCollateral) {
		uint256 remaining = _healthyTotal(0, Capacity.OutsideLiquidation);
		uint256 earned = Math.mulDiv(amountRawCollateral, remaining, total);
		unassignedRawCollateral = amountRawCollateral - earned;
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		for (uint256 i; i < 3; i++) {
			Node storage root = nodes[batchRoots[i]];
			uint256 commitment = root.eligible.commitment;
			if (commitment == 0) continue;
			uint256 batchFees = Math.mulDiv(earned, commitment, remaining);
			_addFees(root, batchFees);
			remaining -= commitment;
			earned -= batchFees;
		}
	}

	function _addFees(Node storage node, uint256 fees) private {
		if (fees == 0) return;
		uint256 totalFees = uint256(node.collateralFees) + fees;
		require(totalFees <= type(uint128).max, 'Fee budget exceeds token domain');
		node.collateralFees = uint128(totalFees);
	}

	/// @dev Push ancestors root-first so a position sees every pending credit.
	function _touch(uint96 id) internal {
		uint256 cursor = positions[id].node;
		require(cursor != 0, 'Unknown commitment position');
		uint256[MAX_DEPTH] memory path;
		uint256 depth;
		while (nodes[cursor].parent != 0) {
			cursor = nodes[cursor].parent;
			path[depth++] = cursor;
		}
		while (depth != 0) _push(path[--depth]);
	}

	function _preview(uint256 leafId) internal view returns (bool released, uint256 collateralFees) {
		released = nodes[leafId].released;
		uint256[MAX_DEPTH] memory path;
		uint256 depth;
		uint256 cursor = leafId;
		while (nodes[cursor].parent != 0) {
			path[depth++] = cursor;
			cursor = nodes[cursor].parent;
		}
		while (true) {
			Node storage node = nodes[cursor];
			collateralFees += node.collateralFees;
			if (depth == 0) break;
			uint256 child = path[--depth];
			uint256 leftFees = _leftFees(nodes[node.left], nodes[node.right], collateralFees);
			collateralFees = child == node.left ? leftFees : collateralFees - leftFees;
			cursor = child;
		}
	}

	// Batch roots, aggregate capacity and leaf accounting

	/// @dev The closed reduction batch's root, or zero when no batch is current.
	function _currentRoot() internal view returns (uint256) {
		return currentBatch == 0 ? 0 : roots[currentBatch];
	}

	function _promote() internal {
		if (_currentRoot() != 0) return;
		currentBatch = 0;
		if (roots[nextBatch] == 0) return;
		currentBatch = nextBatch;
		require(nextBatch != type(uint96).max, 'Reduction batch IDs exhausted');
		++nextBatch;
	}

	function totals() public view returns (uint256 rep, uint256 commitment) {
		Node storage active = nodes[roots[ACTIVE_BATCH]];
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		return (active.rep + current.rep + next.rep, active.commitment + current.commitment + next.commitment);
	}

	/// @notice Existing demand counts all healthy commitment until exit.
	function healthyCommitment(uint256 conservativePrice) public view returns (uint256) {
		uint256 full = _healthyTotal(conservativePrice, Capacity.Full);
		if (roots[BACKING_TREE] == 0) return full;
		return Math.max(full, _outsideWithBacking(conservativePrice));
	}

	/// Reserved cuts are never available to a purchase, exit or another report.
	uint256 public reservedSpareRawCollateral;
	uint256 internal minimumPosition;

	function _pendingBacking(uint256 price) internal view returns (uint256) {
		return _healthyAmount(roots[BACKING_TREE], price, Capacity.Full);
	}

	function _outsideWithBacking(uint256 price) internal view returns (uint256) {
		return _healthyTotal(price, Capacity.OutsideLiquidation) + _pendingBacking(price);
	}

	/// Only distressed queued positions can contribute to the estimate.
	/// Exclude their full commitment so a purchase cannot borrow an exit.
	function _activeBacking(uint256 price) internal view returns (uint256) {
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		uint256 queued = (current.commitment - current.eligible.commitment) + (next.commitment - next.eligible.commitment);
		return Math.saturatingSub(_pendingBacking(price), queued);
	}

	/// An estimate is at most the sum of max(supported - minimum, 0)
	/// across ordinary members. Subtract the virtual lots' backing first.
	/// Separate prices let each group count again on price recovery.
	function _includeBacking(uint64 epoch, uint256 price, uint256 supported, uint256 virtualBacking, uint256 count) internal returns (uint256 leafId) {
		uint256 amount = Math.saturatingSub(Math.saturatingSub(supported, virtualBacking), count * minimumPosition);
		if (amount == 0) return 0;
		leafId = ++lastNode;
		Node storage leaf = nodes[leafId];
		leaf.positionId = epoch;
		leaf.lowestMaxHealthyPrice = price;
		leaf.commitment = amount;
		_insert(BACKING_TREE, leafId);
	}

	/// This tree has no fees or deferred exclusions. Changing a balance
	/// preserves the key, so only sums on its path need updating.
	function _consumeBacking(uint256 cursor, uint256 amount) internal {
		uint256 balance = nodes[cursor].commitment;
		if (balance == 0 || amount == 0) return;
		if (amount >= balance) {
			_detach(BACKING_TREE, cursor);
			delete nodes[cursor];
			return;
		}
		while (cursor != 0) {
			nodes[cursor].commitment -= amount;
			cursor = nodes[cursor].parent;
		}
	}

	function _unreserved(uint256 demand) internal view returns (uint256) {
		return Math.saturatingSub(_spare(demand), reservedSpareRawCollateral);
	}

	/// A price recovery can make reserved commitment count as healthy again.
	/// Protect against every outstanding cut landing on healthy positions,
	/// without discounting healthy positions outside liquidation.
	function _afterCuts(uint256 price, uint256 healthy) internal view returns (uint256) {
		if (reservedSpareRawCollateral == 0) return healthy;
		return Math.max(Math.saturatingSub(healthy, reservedSpareRawCollateral), _outsideWithBacking(price));
	}

	/// @notice New demand may use only the amount each reducing owner explicitly retains.
	function healthyCommitmentForNewDemand(uint256 conservativePrice) external view returns (uint256) {
		uint256 active = _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, Capacity.Full) + _healthyAmount(_currentRoot(), conservativePrice, Capacity.Retained) + _healthyAmount(roots[nextBatch], conservativePrice, Capacity.Retained);
		if (reservedSpareRawCollateral == 0) return active;
		// An exiting position cannot cover a reservation against active capacity.
		// Count the unaffected active batch in full. Retained queued amounts
		// can contribute only after reserving the worst-case cut.
		uint256 unaffected = _healthyAmount(roots[ACTIVE_BATCH], conservativePrice, Capacity.OutsideLiquidation) + _activeBacking(conservativePrice);
		return Math.min(_unreserved(0), Math.max(unaffected, Math.saturatingSub(active, reservedSpareRawCollateral)));
	}

	function _spare(uint256 demand) internal view returns (uint256) {
		(, uint256 total) = totals();
		return Math.saturatingSub(total, demand);
	}

	function _healthyTotal(uint256 price, Capacity mode) internal view returns (uint256) {
		return _healthyAmount(roots[ACTIVE_BATCH], price, mode) + _healthyAmount(_currentRoot(), price, mode) + _healthyAmount(roots[nextBatch], price, mode);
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

	/// @dev Split and merge both debit a detached source at its post-transfer price.
	/// Proportional auction claims keep their price and liquidation history separately.
	function _debitSource(Node storage source, uint256 rep, uint256 commitment, uint256 remainingMaxPrice) internal {
		source.rep -= rep;
		source.commitment -= commitment;
		source.lowestMaxHealthyPrice = remainingMaxPrice;
	}

	/// @dev After a debit the source keeps as much of its reduction target as
	/// it can still cover. Only the excess can follow the commitment to the receiver.
	/// For example, transferring 60 from 100 with a target of 70 leaves a target
	/// of 40 here and passes 30 to the receiver before the minimum-size check.
	function _takeExcessTarget(Node storage source) internal returns (uint256 excess) {
		if (source.targetCommitment > source.commitment) {
			excess = source.targetCommitment - source.commitment;
			source.targetCommitment = source.commitment;
		}
	}

	function _claim(uint96 id) internal returns (uint256 releasedRep, uint256 feesRawCollateral, uint256 commitment) {
		_touch(id);
		Position storage position = positions[id];
		Node storage leaf = nodes[position.node];
		if (leaf.released && !position.releasedRepClaimed) {
			releasedRep = leaf.rep;
			position.releasedRepClaimed = true;
		}
		feesRawCollateral = leaf.collateralFees;
		leaf.collateralFees = 0;
		if (!leaf.released) commitment = leaf.commitment;
	}
}
