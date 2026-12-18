// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Append-only price history that finds the first price above a threshold in logarithmic time.
/// Epochs start at one. Epoch `e` occupies leaf `FIRST_LEAF + e - 1` of a binary tree, and each
/// parent holds the higher price of its two children. A parent is written once, when its right
/// child completes, so a search reads only intervals that lie entirely within recorded history.
library SecurityPoolPriceHistory {
	struct History {
		mapping(uint256 node => uint256 price) highest;
	}

	uint256 private constant FIRST_LEAF = uint256(1) << 64;

	/// @dev The caller records consecutive epochs, starting at one.
	function record(History storage history, uint64 epoch, uint256 price) internal {
		uint256 node = FIRST_LEAF + epoch - 1;
		uint256 high = price;
		history.highest[node] = high;
		// An odd node is a right child, so its parent interval is now complete.
		while (node & 1 != 0) {
			high = Math.max(high, history.highest[node - 1]);
			node >>= 1;
			history.highest[node] = high;
		}
	}

	/// @notice The first epoch after `afterEpoch`, up to `latestEpoch`, whose price exceeds `threshold`, or zero.
	function firstAbove(History storage history, uint64 afterEpoch, uint64 latestEpoch, uint256 threshold) internal view returns (uint64) {
		// Zero-based leaf offsets: `start` is the leaf of the first epoch after `afterEpoch`.
		uint256 start = afterEpoch;
		while (start < latestEpoch) {
			// Take the widest aligned interval that starts here and has been completed.
			uint256 width = uint256(1) << Math.log2(latestEpoch - start);
			if (start != 0) width = Math.min(width, start & (~start + 1));
			uint256 node = (FIRST_LEAF + start) / width;
			if (history.highest[node] > threshold) return _firstAboveWithin(history, node, start, width, threshold);
			start += width;
		}
		return 0;
	}

	/// @dev Descend to the first leaf above the threshold. The caller found one within this interval.
	function _firstAboveWithin(History storage history, uint256 node, uint256 start, uint256 width, uint256 threshold) private view returns (uint64) {
		while (width > 1) {
			width >>= 1;
			node <<= 1;
			if (history.highest[node] <= threshold) {
				++node;
				start += width;
			}
		}
		return uint64(start + 1);
	}
}
