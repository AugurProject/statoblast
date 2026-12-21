// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Dense one-based ranks of weak compositions. Answer zero assigns all ticks to Invalid.
/// @dev For k = N-1 bars, the i-th bar from the right is at position
/// i-1 + sum(last i weights), counting from zero. The combinatorial number
/// system ranks these strictly increasing positions by sum(C(position, i)).
/// One tick therefore ranks by label index, and two outcomes by the Upper weight + 1.
library ConstantSumOutcomes {
	/// @dev The number of compositions is also the largest answer, including
	/// the offset for Invalid. Check the full product before dividing so even
	/// a coefficient near uint256.max is accepted when the quotient fits.
	function maxAnswer(uint256 ticks, uint256 count) internal pure returns (uint256) {
		require(ticks > 0, 'Question numTicks must be positive');
		require(count >= 2, 'Question requires at least two outcomes');
		uint256 bars = count - 1;
		require(ticks <= type(uint256).max - bars, 'Answer count exceeds uint256');
		return _choose(ticks + bars, bars);
	}

	function _choose(uint256 n, uint256 k) private pure returns (uint256 result) {
		if (k > n) return 0;
		k = Math.min(k, n - k);
		result = 1;
		for (uint256 i = 1; i <= k; i++) {
			uint256 factor = n - k + i;
			(uint256 high, uint256 low) = Math.mul512(result, factor);
			require(high < i, 'Answer count exceeds uint256');
			result = high == 0 ? low / i : Math.mulDiv(result, factor, i);
		}
	}

	/// @dev Index zero is Invalid. Callers supply the registered shape.
	function encode(uint256 ticks, uint256 count, uint256[] calldata weights) internal pure returns (uint256 answer) {
		require(weights.length == count + 1, 'Wrong outcome weight count');
		uint256 suffix = 0;
		answer = 1;
		for (uint256 i = 1; i < count; i++) {
			uint256 weight = weights[count + 1 - i];
			require(weight <= ticks - suffix, 'Weights exceed numTicks');
			suffix += weight;
			answer += _choose(suffix + i - 1, i);
		}
		if (weights[0] != 0) {
			require(weights[0] == ticks && suffix == 0 && weights[1] == 0, 'Invalid must receive all ticks');
			return 0;
		}
		require(weights[1] == ticks - suffix, 'Weights must sum to numTicks');
	}

	/// @dev Callers check the rank against the registered maximum. Greedily
	/// remove the largest bar whose coefficient fits the residual rank.
	function decode(uint256 ticks, uint256 count, uint256 answer) internal pure returns (uint256[] memory weights) {
		weights = new uint256[](count + 1);
		if (answer == 0) {
			weights[0] = ticks;
			return weights;
		}
		if (ticks == 1) {
			weights[answer] = 1;
			return weights;
		}
		_walk(ticks, count, answer - 1, 0, weights);
	}

	/// @dev Caller checks answer and index. No weight vector is needed for a single lookup.
	function weightAt(uint256 ticks, uint256 count, uint256 answer, uint256 index) internal pure returns (uint256) {
		if (answer == 0) return index == 0 ? ticks : 0;
		if (index == 0) return 0;
		if (ticks == 1) return index == answer ? 1 : 0;
		uint256 rank = answer - 1;
		if (count == 2) return index == 1 ? ticks - rank : rank;
		return _walk(ticks, count, rank, index, new uint256[](0));
	}

	/// @dev Index zero requests the complete ordinary vector. Otherwise stop at the requested bar.
	function _walk(uint256 ticks, uint256 count, uint256 rank, uint256 index, uint256[] memory weights) private pure returns (uint256) {
		uint256 remaining = ticks;
		uint256 bars = count - 1;
		uint256 coefficient = bars > 1 ? _choose(ticks + bars - 1, bars) : 0;
		for (uint256 i = bars; i > 1; i--) {
			if (rank == 0) {
				if (index == 0) weights[count - i] = remaining;
				return index == count - i ? remaining : 0;
			}
			uint256 suffix = remaining;
			if (coefficient > rank) {
				if (suffix > 1024) {
					(suffix, coefficient) = _findSuffix(suffix, i, rank);
				} else {
					// Decreasing suffix by one moves from C(n,i) to C(n-1,i).
					// Across the whole vector this walk takes at most 1024 steps.
					while (coefficient > rank) {
						coefficient = Math.mulDiv(coefficient, suffix - 1, suffix + i - 1);
						suffix--;
					}
				}
			}
			if (index == count - i) return remaining - suffix;
			if (index == 0) weights[count - i] = remaining - suffix;
			remaining = suffix;
			rank -= coefficient;
			// Start the next bar at C(n-1,i-1) = C(n,i) * i / n.
			// This avoids rebuilding a binomial coefficient for every label.
			if (i > 2) coefficient = Math.mulDiv(coefficient, i, suffix + i - 1);
		}
		if (index != 0) return index == count ? rank : remaining - rank;
		weights[count - 1] = remaining - rank;
		weights[count] = rank;
		return 0;
	}

	function _findSuffix(uint256 upper, uint256 i, uint256 rank) private pure returns (uint256 suffix, uint256 coefficient) {
		while (suffix < upper) {
			uint256 mid = (suffix + upper + 1) / 2;
			uint256 candidate = _choose(mid + i - 1, i);
			if (candidate <= rank) {
				suffix = mid;
				coefficient = candidate;
			} else {
				upper = mid - 1;
			}
		}
	}
}
