// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Append-only price history with logarithmic breach and recovery searches.
/// Epoch `e` occupies leaf `FIRST_LEAF + e - 1`. Each parent stores the highest liquidation
/// price and lowest conservative price in its interval. It is written once when its right
/// child completes. Searches use only intervals entirely within recorded history.
library SecurityPoolPriceHistory {
	struct History {
		mapping(uint256 node => uint256 price) highest;
		mapping(uint256 node => uint256 price) lowest;
	}

	uint256 private constant FIRST_LEAF = uint256(1) << 64;

	/// @dev The caller records consecutive epochs, starting at one.
	function record(History storage history, uint64 epoch, uint256 price) internal {
		record(history, epoch, price, price);
	}

	function record(History storage history, uint64 epoch, uint256 liquidationPrice, uint256 conservativePrice) internal {
		uint256 high = liquidationPrice;
		uint256 low = conservativePrice;
		uint256 node = FIRST_LEAF + epoch - 1;
		history.highest[node] = high;
		history.lowest[node] = low;
		// An odd node is a right child, so its parent interval is now complete.
		while (node & 1 != 0) {
			high = Math.max(high, history.highest[node - 1]);
			low = Math.min(low, history.lowest[node - 1]);
			node >>= 1;
			history.highest[node] = high;
			history.lowest[node] = low;
		}
	}

	/// @dev Read the same leaves used for range searches. Epoch zero is the
	/// empty pre-import history and has no price.
	function triggerPrice(History storage history, uint64 epoch) internal view returns (uint256) {
		return history.highest[FIRST_LEAF + epoch - 1];
	}

	function repairPrice(History storage history, uint64 epoch) internal view returns (uint256) {
		return epoch == 0 ? 0 : history.lowest[FIRST_LEAF + epoch - 1];
	}

	/// @notice Last epoch through `latestEpoch` whose conservative price is at most `threshold`, or zero.
	function latestAtOrBelow(History storage history, uint64 latestEpoch, uint256 threshold) internal view returns (uint64) {
		uint256 end = latestEpoch;
		while (end != 0) {
			// The lowest set bit gives the widest aligned interval ending here.
			uint256 width = end & (~end + 1);
			uint256 node = (FIRST_LEAF + end - width) / width;
			if (history.lowest[node] <= threshold) {
				// Prefer the right half whenever it contains a covering report.
				while (width > 1) {
					width >>= 1;
					node = node * 2 + 1;
					if (history.lowest[node] > threshold) {
						--node;
						end -= width;
					}
				}
				return uint64(end);
			}
			end -= width;
		}
		return 0;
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
