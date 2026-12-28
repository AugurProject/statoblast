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
	uint256 internal backingMultiplierBps;
	uint256 internal minimumPosition;
	uint96 internal auctionId;
	uint256 internal lotSize;

	/// Leaves hold one position. An internal node defers fees owed to its whole
	/// subtree and splits them by commitment when the tree below it changes.
	struct Node {
		uint256 backingUnits;
		uint256 parent;
		uint256 left;
		uint256 right;
		uint256 rep;
		uint256 commitment;
		uint256 lowestMaxHealthyPrice;
		uint256 highestMaxHealthyPrice;
		uint128 collateralFees;
		uint96 positionId;
		uint16 height;
		bool released;
		uint96 members;
		uint256 targetCommitment;
	}
	struct Position {
		address owner;
		uint96 batch;
		uint256 node;
		bool releasedRepClaimed;
		uint64 lastRestoredHealthyEpoch;
		uint64 pinnedEpoch;
	}
	mapping(uint256 => Node) internal nodes;
	mapping(uint96 => Position) internal positions;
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
		node.backingUnits = left.backingUnits + right.backingUnits;
		node.members = left.members + right.members;
		node.rep = left.rep + right.rep;
		node.commitment = left.commitment + right.commitment;
		node.lowestMaxHealthyPrice = left.lowestMaxHealthyPrice;
		node.highestMaxHealthyPrice = right.highestMaxHealthyPrice;
		node.positionId = left.positionId;
		node.height = uint16(Math.max(left.height, right.height) + 1);
		node.targetCommitment = left.targetCommitment + right.targetCommitment;
	}

	/// @dev Apply the first floor independently, before summing across leaves.
	function _refreshBacking(Node storage leaf) internal virtual {
		leaf.backingUnits = Math.mulDiv(leaf.rep, 10_000, backingMultiplierBps);
		leaf.members = 1;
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

	/// @dev At one price the underbacked leaves form a prefix, the fully
	/// covered leaves a suffix. Only the path crossing this boundary needs
	/// to descend. The prefix shares a common second conversion divisor.
	struct Coverage {
		uint256 units;
		uint256 members;
		uint256 total;
		uint256 fullBacking;
	}

	function _coverage(uint256 cursor, uint256 price, Coverage memory result) private view {
		if (cursor == 0) return;
		result.total += nodes[cursor].commitment;
		if (cursor == roots[ACTIVE_BATCH] && auctionId != 0) {
			Node storage auction = nodes[positions[auctionId].node];
			// The multiplier conversion is exact for each installed lot. Allow
			// for rounding the second conversion separately on every claim.
			if (auction.commitment != 0 && auction.lowestMaxHealthyPrice < price) result.members += auction.commitment / lotSize - 1;
		}
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (node.lowestMaxHealthyPrice >= price) {
				result.fullBacking += node.commitment;
				break;
			}
			if (node.highestMaxHealthyPrice < price) {
				result.units += node.backingUnits;
				result.members += node.members;
				break;
			}
			Node storage right = nodes[node.right];
			if (right.lowestMaxHealthyPrice < price) {
				Node storage left = nodes[node.left];
				result.units += left.backingUnits;
				result.members += left.members;
				cursor = node.right;
			} else {
				result.fullBacking += right.commitment;
				cursor = node.left;
			}
		}
	}

	/// @dev The sum of n individual floors is at least the floor of their sum
	/// minus n - 1 raw collateral units, irrespective of the cut budget.
	function _backed(Coverage memory group, uint256 price) private pure returns (uint256) {
		if (group.members == 0) return group.fullBacking;
		uint256 support = Math.saturatingSub(Math.mulDiv(group.units, 1e18, price), group.members - 1);
		return group.fullBacking + Math.min(group.total - group.fullBacking, support);
	}

	/// @dev Move deferred fees before changing membership or commitments.
	function _push(uint256 id) private {
		Node storage node = nodes[id];
		uint256 fees = node.collateralFees;
		if (node.left == 0 || fees == 0) return;
		uint256 leftFees = _leftFees(node, fees);
		_addFees(nodes[node.left], leftFees);
		_addFees(nodes[node.right], fees - leftFees);
		node.collateralFees = 0;
	}

	function _leftFees(Node storage node, uint256 fees) private view returns (uint256) {
		return fees == 0 ? 0 : Math.mulDiv(fees, nodes[node.left].commitment, node.commitment);
	}

	/// @dev One fee rate per earning unit of commitment. Credit differences
	/// of cumulative floors so the final subtree receives all rounding dust.
	/// Persist only token amounts. Later reports cannot reprice earlier fees.
	struct FeeIndex {
		uint256 fees;
		uint256 weight;
		uint256 processed;
		uint256 credited;
	}

	/// @dev Positions that back their whole commitment at `price` share the whole amount by commitment.
	/// While none does, every live position shares it. The caller ensures there is a live commitment.
	function _creditEligible(uint256 amountRawCollateral, uint256 price) internal {
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		Coverage memory pool;
		for (uint256 i; i < 3; i++) _coverage(batchRoots[i], price, pool);
		// Every position covers its commitment at a price of zero.
		if (pool.fullBacking == 0) (price, pool.fullBacking) = (0, pool.total);
		FeeIndex memory index = FeeIndex(amountRawCollateral, pool.fullBacking, 0, 0);
		for (uint256 i; i < 3; i++) _creditFullyBacked(batchRoots[i], price, index);
		require(index.credited == amountRawCollateral, 'Fee allocation mismatch');
	}

	/// @dev Follow the health boundary down and credit every fully backed subtree beside it.
	function _creditFullyBacked(uint256 cursor, uint256 price, FeeIndex memory index) private {
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (node.lowestMaxHealthyPrice >= price) {
				_creditSubtree(node, index);
				break;
			}
			if (node.highestMaxHealthyPrice < price) break;
			Node storage right = nodes[node.right];
			if (right.lowestMaxHealthyPrice < price) {
				cursor = node.right;
			} else {
				_creditSubtree(right, index);
				cursor = node.left;
			}
		}
	}

	function _creditSubtree(Node storage node, FeeIndex memory index) private {
		index.processed += node.commitment;
		uint256 accrued = Math.mulDiv(index.fees, index.processed, index.weight);
		_addFees(node, accrued - index.credited);
		index.credited = accrued;
	}

	function _addFees(Node storage node, uint256 fees) private {
		if (fees == 0) return;
		require(uint256(node.collateralFees) + fees <= type(uint128).max, 'Fee budget exceeds token domain');
		node.collateralFees += uint128(fees);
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
			uint256 leftFees = _leftFees(node, collateralFees);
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

	/// @notice Existing demand counts the covered portion of each live
	/// commitment. Round once so joining the queue cannot change the result.
	function healthyCommitment(uint256 conservativePrice) public view returns (uint256) {
		Coverage memory group;
		_coverage(roots[ACTIVE_BATCH], conservativePrice, group);
		_coverage(_currentRoot(), conservativePrice, group);
		_coverage(roots[nextBatch], conservativePrice, group);
		return _backed(group, conservativePrice);
	}

	/// @notice Limit demand to backing that survives queued reductions at this price.
	/// @dev Each reduction costs at most its nominal amount, so this never overstates what remains.
	function healthyCommitmentForNewDemand(uint256 conservativePrice) external view returns (uint256) {
		Node storage current = nodes[_currentRoot()];
		Node storage next = nodes[roots[nextBatch]];
		uint256 queued = (current.commitment - current.targetCommitment) + (next.commitment - next.targetCommitment);
		return Math.saturatingSub(healthyCommitment(conservativePrice), queued);
	}

	function _spare(uint256 demand) internal view returns (uint256) {
		(, uint256 total) = totals();
		return Math.saturatingSub(total, demand);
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

	function _checkTransfer(Node storage source, uint256 rep, uint256 commitment) internal view {
		require(!source.released && commitment != 0 && commitment <= source.commitment && rep <= source.rep, 'Invalid commitment transfer');
		require(commitment != source.commitment || rep == source.rep, 'Residual REP has no commitment');
	}

	/// @dev Split and merge both debit a detached source at its post-transfer price.
	/// Proportional auction claims keep their price and liquidation history separately.
	function _debitSource(Node storage source, uint256 rep, uint256 commitment, uint256 remainingMaxPrice) internal returns (uint256) {
		source.rep -= rep;
		source.commitment -= commitment;
		source.lowestMaxHealthyPrice = remainingMaxPrice;
		return _takeExcessTarget(source);
	}

	/// @dev After a debit the source keeps as much of its reduction target as
	/// it can still cover. Only the excess can follow the commitment to the receiver.
	/// For example, transferring 60 from 100 with a target of 70 leaves a target
	/// of 40 here and passes 30 to the receiver before the minimum-size check.
	function _takeExcessTarget(Node storage source) private returns (uint256 excess) {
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
