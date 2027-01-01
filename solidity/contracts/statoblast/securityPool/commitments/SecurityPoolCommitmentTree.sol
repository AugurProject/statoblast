// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { CheckedCast } from '../../../CheckedCast.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolCapitalMath as CapitalMath } from '../capital/SecurityPoolCapitalMath.sol';

/// @dev Leaf-oriented AVL tree. Unique uint96 position IDs bound the number of
/// live leaves below 2^96; AVL height is below 192 even at that numeric limit.
/// Health key width does not determine execution depth. A closed position's leaf leaves
/// the tree and keeps only the fees its owner has not claimed.
abstract contract SecurityPoolCommitmentTree {
	uint256 private constant MAX_DEPTH = 192;
	/// @dev A leaf's key is its position's ID. Inner nodes take keys above every ID.
	uint256 private constant FIRST_BRANCH = uint256(1) << 96;
	uint256 private lastBranch;
	uint256 internal backingMultiplierBps;
	uint256 internal minimumPosition;
	uint96 internal auctionId;
	bool internal leftoverShared;
	uint256 internal lotSize;
	/// @dev How much the leftover REP of the fork raises the price key of every position that shares it.
	uint256 internal leftoverPriceRise;

	/// Leaves hold one position. An internal node defers fees and leftover REP owed to its whole
	/// subtree and splits them by commitment when the tree below it changes.
	struct Node {
		uint256 backingUnits;
		uint256 parent;
		uint256 left;
		uint256 right;
		uint256 rep;
		uint256 commitment;
		uint256 lowestMaxHealthyPrice;
		uint128 collateralFees;
		uint16 height;
		uint96 members;
		/// @dev Leftover REP of the fork, in REP grid steps, that this node's own amounts include and its children's do not yet.
		uint128 leftoverSteps;
		/// @dev Set only on a queued position's leaf.
		uint256 targetCommitment;
	}
	struct Position {
		address owner;
		bool queued;
		uint64 lastResolvedEpoch;
		uint64 pinnedEpoch;
		/// @dev Latest report when a change last left the position short. The current health price applies only to later reports.
		uint64 lastChangeEpoch;
		/// @dev Health price before partial repairs raised it, while the liquidation they left open lasts. Zero otherwise.
		uint256 startThreshold;
	}
	mapping(uint256 => Node) internal nodes;
	mapping(uint96 => Position) internal positions;
	uint256 internal root;
	uint96 public lastPositionId;

	struct Account {
		address owner;
		bool queued;
		uint256 rep;
		uint256 commitment;
		uint256 maxHealthyPrice;
		uint256 feesRawCollateral;
		uint256 targetCommitment;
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
		node.height = uint16(Math.max(left.height, right.height) + 1);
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

	/// @dev Leaves with equal keys keep their insertion order.
	function _insert(uint256 leafId) internal {
		Node storage leaf = nodes[leafId];
		uint256 cursor = root;
		if (cursor == 0) {
			root = leafId;
			leaf.parent = 0;
			return;
		}
		while (nodes[cursor].left != 0) {
			_push(cursor);
			cursor = leaf.lowestMaxHealthyPrice < nodes[nodes[cursor].right].lowestMaxHealthyPrice ? nodes[cursor].left : nodes[cursor].right;
		}
		uint256 parent = nodes[cursor].parent;
		uint256 branch = FIRST_BRANCH + ++lastBranch;
		if (leaf.lowestMaxHealthyPrice < nodes[cursor].lowestMaxHealthyPrice) {
			_branch(branch, leafId, cursor);
		} else {
			_branch(branch, cursor, leafId);
		}
		_attach(parent, cursor, branch);
		_rebalance(parent);
	}

	function _attach(uint256 parent, uint256 oldChild, uint256 newChild) private {
		nodes[newChild].parent = parent;
		if (parent == 0) {
			root = newChild;
		} else if (nodes[parent].left == oldChild) {
			nodes[parent].left = newChild;
		} else {
			nodes[parent].right = newChild;
		}
	}

	/// @dev The caller pushes the leaf path before removing its membership.
	function _detach(uint256 leafId) internal {
		uint256 parent = nodes[leafId].parent;
		if (parent == 0) {
			root = 0;
			return;
		}
		uint256 sibling = nodes[parent].left == leafId ? nodes[parent].right : nodes[parent].left;
		uint256 grandparent = nodes[parent].parent;
		_attach(grandparent, parent, sibling);
		nodes[leafId].parent = 0;
		_rebalance(grandparent);
	}

	function _rebalance(uint256 cursor) private {
		while (cursor != 0) {
			uint256 parent = nodes[cursor].parent;
			_refresh(cursor);
			uint256 replacement = _balance(cursor);
			_attach(parent, cursor, replacement);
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

	function _coverage(uint256 price) private view returns (Coverage memory result) {
		uint256 cursor = root;
		result.total = nodes[cursor].commitment;
		if (auctionId != 0) {
			Node storage auction = nodes[auctionId];
			// The multiplier conversion is exact for each installed lot. Allow
			// for rounding the second conversion separately on every claim.
			if (auction.commitment != 0 && auction.lowestMaxHealthyPrice < price) result.members += auction.commitment / lotSize - 1;
		}
		// Leftover steps that the ancestors owe to the subtree at the cursor.
		uint256 steps;
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (_priceWith(node, steps) >= price) {
				result.fullBacking += node.commitment;
				break;
			}
			if (node.left == 0) {
				result.units += node.backingUnits + _unitsOf(steps);
				result.members += node.members;
				break;
			}
			steps += node.leftoverSteps;
			uint256 leftSteps = _leftShare(node, steps);
			Node storage right = nodes[node.right];
			if (_priceWith(right, steps - leftSteps) < price) {
				Node storage left = nodes[node.left];
				result.units += left.backingUnits + _unitsOf(leftSteps);
				result.members += left.members;
				cursor = node.right;
				steps -= leftSteps;
			} else {
				result.fullBacking += right.commitment;
				cursor = node.left;
				steps = leftSteps;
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

	/// @dev Move deferred fees and leftover REP before changing membership or commitments.
	function _push(uint256 id) private {
		Node storage node = nodes[id];
		if (node.left == 0) return;
		uint256 fees = node.collateralFees;
		if (fees != 0) {
			uint256 leftFees = _leftShare(node, fees);
			_addFees(nodes[node.left], leftFees);
			_addFees(nodes[node.right], fees - leftFees);
			node.collateralFees = 0;
		}
		uint256 steps = node.leftoverSteps;
		if (steps != 0) {
			uint256 leftSteps = _leftShare(node, steps);
			_addLeftover(nodes[node.left], leftSteps);
			_addLeftover(nodes[node.right], steps - leftSteps);
			node.leftoverSteps = 0;
		}
	}

	/// @dev The left child's part by commitment, rounded down. The right child takes the rest, so nothing is lost.
	function _leftShare(Node storage node, uint256 amount) private view returns (uint256) {
		return amount == 0 ? 0 : Math.mulDiv(amount, nodes[node.left].commitment, node.commitment);
	}

	// Leftover REP of a fork

	/// @dev Share REP among all current positions by commitment, without visiting them. Every position gets the same REP
	/// per unit of commitment, so every price key rises equally and the order of the tree does not change.
	/// Whole REP grid steps convert to backing exactly. Less than one step stays unshared. Each level of the tree can round
	/// a position down by less than one step, so the common rise allows for that and never overstates a position's backing.
	/// Until a position next changes, its key can stay below its exact health price by about twice that allowance.
	function _shareLeftover(uint256 amountAttoRep) internal {
		Node storage pool = nodes[root];
		uint256 steps = amountAttoRep / _repOf(1);
		leftoverShared = true;
		leftoverPriceRise = Math.saturatingSub(Math.mulDiv(_unitsOf(steps), 1e18, pool.commitment), Math.ceilDiv(_unitsOf(pool.height) * 1e18, minimumPosition));
		_addLeftover(pool, steps);
	}

	function _repOf(uint256 steps) private view returns (uint256) {
		return steps == 0 ? 0 : steps * SecurityPoolUtils.repairRepGrid(backingMultiplierBps);
	}

	/// @dev Exact, because the REP of a whole grid step converts without rounding.
	function _unitsOf(uint256 steps) private view returns (uint256) {
		return steps == 0 ? 0 : (_repOf(steps) * 10_000) / backingMultiplierBps;
	}

	/// @dev A subtree without steps has no price rise either, because the rise allows for every rounding.
	function _addLeftover(Node storage node, uint256 steps) private {
		if (steps == 0) return;
		node.rep += _repOf(steps);
		node.backingUnits += _unitsOf(steps);
		node.lowestMaxHealthyPrice += leftoverPriceRise;
		if (node.left != 0) node.leftoverSteps += CheckedCast.toUint128(steps);
	}

	function _priceWith(Node storage node, uint256 owedSteps) private view returns (uint256) {
		return owedSteps == 0 ? node.lowestMaxHealthyPrice : node.lowestMaxHealthyPrice + leftoverPriceRise;
	}

	/// @dev A position's exact maximum healthy price, including leftover REP that its ancestors still hold.
	function _healthPrice(uint256 leafId) internal view returns (uint256) {
		if (!leftoverShared) return nodes[leafId].lowestMaxHealthyPrice;
		(, uint256 steps) = _preview(leafId);
		return _exactPrice(nodes[leafId], steps);
	}

	/// @dev The key is already exact in a pool that never shared leftover REP.
	function _exactPrice(Node storage leaf, uint256 owedSteps) private view returns (uint256) {
		return leftoverShared ? CapitalMath.maximumHealthyPriceOf(leaf.rep + _repOf(owedSteps), leaf.commitment, backingMultiplierBps) : leaf.lowestMaxHealthyPrice;
	}

	/// @dev Fees and commitment not yet credited. Each subtree takes its share of what is left, so the
	/// last one receives all rounding dust. Persist only token amounts. Later reports cannot reprice earlier fees.
	struct FeeShare {
		uint256 fees;
		uint256 commitment;
	}

	/// @dev Positions that back their whole commitment at `price` share the whole amount by commitment.
	/// While none does, every live position shares it. The caller ensures there is a live commitment.
	function _creditEligible(uint256 amountRawCollateral, uint256 price) internal {
		Coverage memory pool = _coverage(price);
		// Every position covers its commitment at a price of zero.
		if (pool.fullBacking == 0) (price, pool.fullBacking) = (0, pool.total);
		FeeShare memory remaining = FeeShare(amountRawCollateral, pool.fullBacking);
		_creditFullyBacked(price, remaining);
		require(remaining.fees == 0, 'Fee allocation mismatch');
	}

	/// @dev Follow the health boundary down and credit every fully backed subtree beside it.
	function _creditFullyBacked(uint256 price, FeeShare memory remaining) private {
		uint256 cursor = root;
		// Nonzero below any node that still holds leftover REP for its subtree.
		uint256 steps;
		while (cursor != 0) {
			Node storage node = nodes[cursor];
			if (_priceWith(node, steps) >= price) {
				_creditSubtree(node, remaining);
				break;
			}
			if (node.left == 0) break;
			steps += node.leftoverSteps;
			Node storage right = nodes[node.right];
			if (_priceWith(right, steps) < price) {
				cursor = node.right;
			} else {
				_creditSubtree(right, remaining);
				cursor = node.left;
			}
		}
	}

	function _creditSubtree(Node storage node, FeeShare memory remaining) private {
		uint256 fees = Math.mulDiv(remaining.fees, node.commitment, remaining.commitment);
		remaining.fees -= fees;
		remaining.commitment -= node.commitment;
		_addFees(node, fees);
	}

	function _addFees(Node storage node, uint256 fees) private {
		if (fees == 0) return;
		require(uint256(node.collateralFees) + fees <= type(uint128).max, 'Fee budget exceeds token domain');
		node.collateralFees += uint128(fees);
	}

	/// @dev Push ancestors root-first so a position sees every pending credit.
	function _touch(uint96 id) internal {
		require(positions[id].owner != address(0), 'Unknown commitment position');
		uint256 cursor = id;
		uint256[MAX_DEPTH] memory path;
		uint256 depth;
		while (nodes[cursor].parent != 0) {
			cursor = nodes[cursor].parent;
			path[depth++] = cursor;
		}
		while (depth != 0) _push(path[--depth]);
	}

	/// @dev Fees and leftover steps a leaf holds or is still owed by its ancestors.
	function _preview(uint256 leafId) private view returns (uint256 collateralFees, uint256 steps) {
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
			steps += node.leftoverSteps;
			if (depth == 0) break;
			uint256 child = path[--depth];
			uint256 leftFees = _leftShare(node, collateralFees);
			uint256 leftSteps = _leftShare(node, steps);
			(collateralFees, steps) = child == node.left ? (leftFees, leftSteps) : (collateralFees - leftFees, steps - leftSteps);
			cursor = child;
		}
	}

	// Aggregate capacity and leaf accounting

	function totals() public view returns (uint256 rep, uint256 commitment) {
		Node storage pool = nodes[root];
		return (pool.rep, pool.commitment);
	}

	/// @notice Existing demand counts the covered portion of each live
	/// commitment. Round once so joining the queue cannot change the result.
	function healthyCommitment(uint256 conservativePrice) public view returns (uint256) {
		return _backed(_coverage(conservativePrice), conservativePrice);
	}

	function accountOf(uint96 id) public view returns (Account memory account) {
		Position storage position = positions[id];
		if (position.owner == address(0)) return account;
		Node storage leaf = nodes[id];
		account.owner = position.owner;
		account.queued = position.queued;
		account.targetCommitment = leaf.targetCommitment;
		uint256 steps;
		(account.feesRawCollateral, steps) = _preview(id);
		account.rep = leaf.rep + _repOf(steps);
		account.maxHealthyPrice = _exactPrice(leaf, steps);
		account.commitment = leaf.commitment;
	}

	function _claim(uint96 id) internal returns (uint256 feesRawCollateral, uint256 commitment) {
		_touch(id);
		Node storage leaf = nodes[id];
		feesRawCollateral = leaf.collateralFees;
		leaf.collateralFees = 0;
		commitment = leaf.commitment;
	}
}
