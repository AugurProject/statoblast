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
	// Fee balances may remain lazy on internal nodes. `collateralFees` divides by
	// commitment and `repFees` by REP, because an underbacked position earns only on
	// the commitment its REP backs. Only a detached leaf is ever marked released.
	struct Node {
		uint256 parent;
		uint256 left;
		uint256 right;
		uint256 rep;
		uint256 commitment;
		uint128 collateralFees;
		uint128 repFees;
		uint256 lowestMaxHealthyPrice;
		uint256 highestMaxHealthyPrice;
		uint96 positionId;
		uint16 height;
		bool released;
		uint256 targetCommitment;
	}
	struct Position {
		address owner;
		uint96 batch;
		uint256 node;
		bool releasedRepClaimed;
	}
	mapping(uint256 => Node) internal nodes;
	mapping(uint96 => Position) internal positions;
	mapping(uint96 => uint256) internal roots;

	function _before(Node storage a, Node storage b) private view returns (bool) {
		return a.lowestMaxHealthyPrice < b.lowestMaxHealthyPrice || (a.lowestMaxHealthyPrice == b.lowestMaxHealthyPrice && a.positionId < b.positionId);
	}

	function _refresh(uint256 nodeId) private {
		Node storage node = nodes[nodeId];
		Node storage left = nodes[node.left];
		Node storage right = nodes[node.right];
		node.rep = left.rep + right.rep;
		node.commitment = left.commitment + right.commitment;
		node.lowestMaxHealthyPrice = left.lowestMaxHealthyPrice;
		node.highestMaxHealthyPrice = right.highestMaxHealthyPrice;
		node.positionId = left.positionId;
		node.height = uint16(Math.max(left.height, right.height) + 1);
		node.targetCommitment = left.targetCommitment + right.targetCommitment;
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

	function _insert(uint96 batch, uint256 leafId) internal {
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

	function _attach(uint96 batch, uint256 parent, uint256 oldChild, uint256 newChild) private {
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
	function _detach(uint96 batch, uint256 leafId) internal {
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

	function _rebalance(uint96 batch, uint256 cursor) private {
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

	/// @dev One tree split at a price. Fully backed leaves are a suffix of the price order and the others a prefix, so
	/// only the path that crosses the boundary descends.
	struct Coverage {
		uint256 fullyBacked;
		uint256 fullyBackedTarget;
		uint256 partlyBackedRep;
		uint256 partlyBackedCommitment;
		uint256 partlyBackedTarget;
	}

	function _coverage(uint256 cursor, uint256 price) internal view returns (Coverage memory result) {
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (node.lowestMaxHealthyPrice >= price) {
				_addFullyBacked(result, node);
				return result;
			}
			if (node.highestMaxHealthyPrice < price) {
				_addPartlyBacked(result, node);
				return result;
			}
			if (nodes[node.right].lowestMaxHealthyPrice < price) {
				_addPartlyBacked(result, nodes[node.left]);
				cursor = node.right;
			} else {
				_addFullyBacked(result, nodes[node.right]);
				cursor = node.left;
			}
		}
	}

	function _addFullyBacked(Coverage memory result, Node storage node) private view {
		result.fullyBacked += node.commitment;
		result.fullyBackedTarget += node.targetCommitment;
	}

	function _addPartlyBacked(Coverage memory result, Node storage node) private view {
		result.partlyBackedRep += node.rep;
		result.partlyBackedCommitment += node.commitment;
		result.partlyBackedTarget += node.targetCommitment;
	}

	/// @dev Credit one tree at the same price split as `_coverage`: `fullyBackedFees` by commitment above the boundary
	/// and `partlyBackedFees` by REP below it. Each running remainder goes to the last subtree, so nothing is lost.
	/// The balances are amounts, so a later price cannot reprice them.
	function _creditCoverage(uint256 cursor, uint256 price, Coverage memory weights, uint256 fullyBackedFees, uint256 partlyBackedFees) internal {
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (node.lowestMaxHealthyPrice >= price) {
				_addFees(node, fullyBackedFees);
				return;
			}
			if (node.highestMaxHealthyPrice < price) {
				_addRepFees(node, partlyBackedFees);
				return;
			}
			_push(cursor);
			if (nodes[node.right].lowestMaxHealthyPrice < price) {
				Node storage left = nodes[node.left];
				uint256 fees = left.rep == 0 ? 0 : Math.mulDiv(partlyBackedFees, left.rep, weights.partlyBackedRep);
				_addRepFees(left, fees);
				partlyBackedFees -= fees;
				weights.partlyBackedRep -= left.rep;
				cursor = node.right;
			} else {
				Node storage right = nodes[node.right];
				uint256 fees = Math.mulDiv(fullyBackedFees, right.commitment, weights.fullyBacked);
				_addFees(right, fees);
				fullyBackedFees -= fees;
				weights.fullyBacked -= right.commitment;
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
		if (node.collateralFees != 0) {
			uint256 fees = Math.mulDiv(node.collateralFees, left.commitment, node.commitment);
			_addFees(left, fees);
			_addFees(right, node.collateralFees - fees);
			node.collateralFees = 0;
		}
		if (node.repFees != 0) {
			uint256 fees = Math.mulDiv(node.repFees, left.rep, node.rep);
			_addRepFees(left, fees);
			_addRepFees(right, node.repFees - fees);
			node.repFees = 0;
		}
	}

	function _addRepFees(Node storage node, uint256 fees) private {
		uint256 totalFees = uint256(node.repFees) + fees;
		require(totalFees <= type(uint128).max, 'Fee budget exceeds token domain');
		node.repFees = uint128(totalFees);
	}

	function _addFees(Node storage node, uint256 fees) private {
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
		uint256 repFees;
		while (true) {
			Node storage node = nodes[cursor];
			collateralFees += node.collateralFees;
			repFees += node.repFees;
			if (depth == 0) break;
			uint256 child = path[--depth];
			Node storage left = nodes[node.left];
			uint256 leftFees = Math.mulDiv(collateralFees, left.commitment, node.commitment);
			uint256 leftRepFees = repFees == 0 ? 0 : Math.mulDiv(repFees, left.rep, node.rep);
			(collateralFees, repFees) = child == node.left ? (leftFees, leftRepFees) : (collateralFees - leftFees, repFees - leftRepFees);
			cursor = child;
		}
		collateralFees += repFees;
	}
}
