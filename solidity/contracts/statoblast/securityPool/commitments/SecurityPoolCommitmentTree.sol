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

	/// Leaves hold one position. Internal nodes defer fees in two independent
	/// balances because later price changes can move a subtree across the
	/// health boundary before either balance is distributed.
	struct Node {
		uint256 backingUnits;
		uint256 parent;
		uint256 left;
		uint256 right;
		uint256 rep;
		uint256 commitment;
		uint128 collateralFees;
		uint128 backingFees;
		uint256 lowestMaxHealthyPrice;
		uint256 highestMaxHealthyPrice;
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
		bool collectTargets;
	}

	function _coverage(uint256 cursor, uint256 price, Coverage memory result) private view returns (uint256 retained) {
		if (cursor == 0) return 0;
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
				if (result.collectTargets) retained += node.targetCommitment;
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
				if (result.collectTargets) retained += right.targetCommitment;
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

	enum Weight {
		Commitment,
		Backing
	}

	/// @dev Move both balances before changing membership or weights.
	function _push(uint256 id) private {
		Node storage node = nodes[id];
		if (node.left == 0) return;
		if (node.collateralFees != 0) {
			_splitFees(node, node.collateralFees, Weight.Commitment);
			node.collateralFees = 0;
		}
		if (node.backingFees != 0) {
			_splitFees(node, node.backingFees, Weight.Backing);
			node.backingFees = 0;
		}
	}

	function _splitFees(Node storage node, uint256 fees, Weight weight) private {
		uint256 leftFees = _leftFees(node, fees, weight);
		_addFees(nodes[node.left], leftFees, weight);
		_addFees(nodes[node.right], fees - leftFees, weight);
	}

	function _leftFees(Node storage node, uint256 fees, Weight weight) private view returns (uint256) {
		if (fees == 0) return 0;
		Node storage left = nodes[node.left];
		if (weight == Weight.Backing) return Math.mulDiv(fees, left.backingUnits, node.backingUnits);
		return Math.mulDiv(fees, left.commitment, node.commitment);
	}

	/// @dev Only the backed fraction earns fees. Floor once across the pool,
	/// then assign every earned unit to a batch and one of its two weights.
	function _creditEligible(uint256 amountRawCollateral, uint256 demand, uint256 price) internal returns (uint256 unassignedRawCollateral) {
		uint256[3] memory batchRoots = [roots[ACTIVE_BATCH], _currentRoot(), roots[nextBatch]];
		Coverage[3] memory batches;
		for (uint256 i; i < 3; i++) _coverage(batchRoots[i], price, batches[i]);
		(uint256 earned, uint256[3] memory backing, uint256 remaining) = _feeWeights(batches, price, amountRawCollateral, demand);
		if (earned == 0) return amountRawCollateral;
		unassignedRawCollateral = amountRawCollateral - earned;
		for (uint256 i; i < 3; i++) {
			uint256 backed = backing[i];
			if (backed == 0) continue;
			uint256 batchFees = Math.mulDiv(earned, backed, remaining);
			uint256 prefixFees = Math.mulDiv(batchFees, backed - batches[i].fullBacking, backed);
			_creditBatch(batchRoots[i], price, batches[i], prefixFees, batchFees - prefixFees);
			remaining -= backed;
			earned -= batchFees;
		}
	}

	function _feeWeights(Coverage[3] memory batches, uint256 price, uint256 amountRawCollateral, uint256 demand) private pure returns (uint256 earned, uint256[3] memory backing, uint256 remaining) {
		Coverage memory pool;
		for (uint256 i; i < 3; i++) {
			pool.total += batches[i].total;
			pool.fullBacking += batches[i].fullBacking;
			pool.units += batches[i].units;
			pool.members += batches[i].members;
			backing[i] = _backed(batches[i], price);
			remaining += backing[i];
		}
		// Apply the same rounding as healthyCommitment before splitting fees.
		// Separately rounded batch weights only divide the earned amount.
		uint256 covered = _backed(pool, price);
		if (covered != 0) earned = Math.mulDiv(amountRawCollateral, covered, Math.max(covered, demand));
	}

	/// @dev A checkpoint fixes two exact fee rates, one per backing unit in
	/// the prefix and one per committed unit in the suffix. Credit differences
	/// of cumulative floors so the final subtree receives all rounding dust.
	/// Persist only token amounts. Later reports cannot reprice earlier fees.
	struct FeeIndex {
		uint256 fees;
		uint256 weight;
		uint256 processed;
		uint256 credited;
	}

	function _creditSubtree(Node storage node, FeeIndex memory index, Weight weight) private {
		if (index.fees == 0) return;
		index.processed += weight == Weight.Backing ? node.backingUnits : node.commitment;
		uint256 accrued = Math.mulDiv(index.fees, index.processed, index.weight);
		_addFees(node, accrued - index.credited, weight);
		index.credited = accrued;
	}

	function _creditBatch(uint256 cursor, uint256 price, Coverage memory batch, uint256 prefixFees, uint256 suffixFees) private {
		FeeIndex memory prefix = FeeIndex(prefixFees, batch.units, 0, 0);
		FeeIndex memory suffix = FeeIndex(suffixFees, batch.fullBacking, 0, 0);
		while (true) {
			Node storage node = nodes[cursor];
			if (node.lowestMaxHealthyPrice >= price) {
				_creditSubtree(node, suffix, Weight.Commitment);
				break;
			}
			if (node.highestMaxHealthyPrice < price) {
				_creditSubtree(node, prefix, Weight.Backing);
				break;
			}
			Node storage right = nodes[node.right];
			if (right.lowestMaxHealthyPrice < price) {
				_creditSubtree(nodes[node.left], prefix, Weight.Backing);
				cursor = node.right;
			} else {
				_creditSubtree(right, suffix, Weight.Commitment);
				cursor = node.left;
			}
		}
		require(prefix.credited == prefixFees && suffix.credited == suffixFees, 'Fee allocation mismatch');
	}

	function _addFees(Node storage node, uint256 fees, Weight weight) private {
		if (fees == 0) return;
		require(uint256(node.collateralFees) + node.backingFees + fees <= type(uint128).max, 'Fee budget exceeds token domain');
		if (weight == Weight.Backing && node.left != 0) {
			node.backingFees += uint128(fees);
		} else {
			node.collateralFees += uint128(fees);
		}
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
		uint256 backingFees;
		while (true) {
			Node storage node = nodes[cursor];
			collateralFees += node.collateralFees;
			backingFees += node.backingFees;
			if (depth == 0) break;
			uint256 child = path[--depth];
			uint256 leftFees = _leftFees(node, collateralFees, Weight.Commitment);
			uint256 leftBackingFees = _leftFees(node, backingFees, Weight.Backing);
			collateralFees = child == node.left ? leftFees : collateralFees - leftFees;
			backingFees = child == node.left ? leftBackingFees : backingFees - leftBackingFees;
			cursor = child;
		}
		collateralFees += backingFees;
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
	/// @dev Each reduction costs at most its nominal amount, so pooled backing
	/// less all requests protects both batches even if no queued leaf is fully
	/// covered. When that is too conservative, count active backing and only
	/// fully covered targets. Each other queued leaf can add one raw unit to
	/// the pooled rounding deduction in _backed. Apply the whole deduction
	/// before flooring at zero so an exit never pays for active rounding.
	function healthyCommitmentForNewDemand(uint256 conservativePrice) external view returns (uint256) {
		Coverage memory group;
		_coverage(roots[ACTIVE_BATCH], conservativePrice, group);
		uint256 current = _currentRoot();
		uint256 next = roots[nextBatch];
		if (current == 0 && next == 0) return _backed(group, conservativePrice);

		uint256 activeMembers = group.members;
		uint256 active = group.fullBacking;
		if (activeMembers != 0) active += Math.mulDiv(group.units, 1e18, conservativePrice);
		// Only purchase capacity needs targets from the fully covered suffix.
		// A zero aggregate target means the whole batch requested full exits.
		group.collectTargets = nodes[current].targetCommitment != 0;
		uint256 retained = _coverage(current, conservativePrice, group);
		group.collectTargets = nodes[next].targetCommitment != 0;
		retained += _coverage(next, conservativePrice, group);
		uint256 queued = (nodes[current].commitment - nodes[current].targetCommitment) + (nodes[next].commitment - nodes[next].targetCommitment);
		uint256 afterRequests = Math.saturatingSub(_backed(group, conservativePrice), queued);
		// Without partially backed queued positions, afterRequests already
		// includes all retained targets and floors partial support separately.
		if (group.members == activeMembers) return afterRequests;
		uint256 rounding = group.members;
		if (activeMembers != 0) --rounding;
		return Math.max(afterRequests, Math.saturatingSub(active + retained, rounding));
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
