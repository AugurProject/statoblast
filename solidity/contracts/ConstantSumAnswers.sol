// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ConstantSumOutcomes } from './ConstantSumOutcomes.sol';
import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Dense one-based ranks of weak compositions. Answer zero assigns all ticks to Invalid.
/// @dev For k = N-1 bars, the i-th bar from the right is at position
/// i-1 + sum(last i weights), counting from zero. The combinatorial number
/// system ranks these strictly increasing positions by sum(C(position, i)).
/// One tick therefore ranks by label index, and two outcomes by the Upper weight + 1.
library ConstantSumAnswers {
	/// @dev Index zero is Invalid. Callers supply the registered shape.
	function encode(uint256 ticks, uint256 count, uint256[] calldata weights) internal pure returns (uint256 answer) {
		require(weights.length == count + 1, 'Wrong outcome weight count');
		uint256 suffix = 0;
		answer = 1;
		for (uint256 i = 1; i < count; i++) {
			uint256 weight = weights[count + 1 - i];
			require(weight <= ticks - suffix, 'Weights exceed numTicks');
			suffix += weight;
			answer += ConstantSumOutcomes.choose(suffix + i - 1, i);
		}
		if (weights[0] != 0) {
			require(weights[0] == ticks && suffix == 0 && weights[1] == 0, 'Invalid must receive all ticks');
			return 0;
		}
		require(weights[1] == ticks - suffix, 'Weights must sum to numTicks');
	}

	/// @dev Caller checks answer and index. No weight vector is needed for a single lookup.
	function weightAt(uint256 ticks, uint256 count, uint256 answer, uint256 index, uint256 maximum) internal pure returns (uint256) {
		if (answer == 0) return index == 0 ? ticks : 0;
		if (index == 0) return 0;
		if (ticks == 1) return index == answer ? 1 : 0;
		if (answer == 1) return index == 1 ? ticks : 0;
		if (answer == maximum) return index == count ? ticks : 0;
		uint256 rank = answer - 1;
		if (count == 2) return index == 1 ? ticks - rank : rank;
		if (count == 3) {
			(uint256 suffix, uint256 last) = _unrankPair(rank);
			if (index == 1) return ticks - suffix;
			return index == 2 ? suffix - last : last;
		}
		// Complementing the selected positions reverses rank order. In the
		// complement, each tick's suffix counts the bars to its right.
		if (ticks == 2) return _pairWeight(maximum - answer, count - index);
		// C(262,131) exceeds uint256, so the smaller dimension is at most 130.
		if (count - 1 > 130 || ticks <= (count - 1) / 4) return _weightFromTicks(ticks, count, maximum - answer, index);
		return _weightFromBars(ticks, count, rank, index);
	}

	/// @dev rank = s*(s+1)/2 + residual with 0 <= residual <= s.
	/// Avoid overflowing 8*rank+1. For q=floor(sqrt(rank/2)), s is one
	/// of 2q-1, 2q, 2q+1. Compare their triangular numbers relative to 2q^2.
	function _unrankPair(uint256 rank) private pure returns (uint256, uint256) {
		uint256 q = Math.sqrt(rank / 2);
		uint256 delta = rank - 2 * q * q;
		if (delta < q) return (2 * q - 1, delta + q);
		if (delta <= 3 * q) return (2 * q, delta - q);
		return (2 * q + 1, delta - 3 * q - 1);
	}

	function _pairWeight(uint256 rank, uint256 target) private pure returns (uint256) {
		(uint256 first, uint256 second) = _unrankPair(rank);
		return (target == first ? 1 : 0) + (target == second ? 1 : 0);
	}

	/// @dev Locate ticks in label order. Adjacent coefficients are cheap for
	/// clustered ticks. Binary search skips long gaps between them.
	function _weightFromTicks(uint256 ticks, uint256 count, uint256 rank, uint256 index) private pure returns (uint256 weight) {
		uint256 suffix = count - 1;
		uint256 target = count - index;
		uint256 coefficient = ConstantSumOutcomes.choose(suffix + ticks - 1, ticks);
		for (uint256 i = ticks; i > 2; i--) {
			if (rank == 0) return target == 0 ? weight + i : weight;
			(suffix, coefficient) = _locate(suffix, i, rank, coefficient, suffix > 16 ? suffix - 16 : 0);
			if (suffix < target) return weight;
			if (suffix == target) weight++;
			rank -= coefficient;
			if (i > 3) coefficient = Math.mulDiv(coefficient, i, suffix + i - 1);
		}
		return weight + _pairWeight(rank, target);
	}

	/// @dev For dense distributions stop at the requested bar.
	function _weightFromBars(uint256 ticks, uint256 count, uint256 rank, uint256 index) private pure returns (uint256) {
		uint256 remaining = ticks;
		uint256 bars = count - 1;
		uint256 coefficient = ConstantSumOutcomes.choose(ticks + bars - 1, bars);
		for (uint256 i = bars; i > 1; i--) {
			if (rank == 0) return index == count - i ? remaining : 0;
			uint256 suffix;
			// Across the whole distribution at most 1024 adjacent steps
			// are needed once the remaining tick count reaches this bound.
			(suffix, coefficient) = _locate(remaining, i, rank, coefficient, remaining <= 1024 ? 0 : remaining);
			if (index == count - i) return remaining - suffix;
			remaining = suffix;
			rank -= coefficient;
			// Start the next bar at C(n-1,i-1) = C(n,i) * i / n.
			// This avoids rebuilding a binomial coefficient for every label.
			if (i > 2) coefficient = Math.mulDiv(coefficient, i, suffix + i - 1);
		}
		return index == count ? rank : remaining - rank;
	}

	/// @dev Decreasing the suffix by one moves from C(n,i) to C(n-1,i).
	function _locate(uint256 upper, uint256 i, uint256 rank, uint256 candidate, uint256 lower) private pure returns (uint256 suffix, uint256 coefficient) {
		while (candidate > rank && upper > lower) {
			// upper > lower guarantees a positive suffix. Both dimensions
			// fit in their registered sum, so the denominator also fits.
			unchecked {
				candidate = Math.mulDiv(candidate, upper - 1, upper + i - 1);
				upper--;
			}
		}
		if (candidate <= rank) return (upper, candidate);
		while (suffix < upper) {
			uint256 mid = (suffix + upper + 1) / 2;
			candidate = ConstantSumOutcomes.choose(mid + i - 1, i);
			if (candidate <= rank) {
				suffix = mid;
				coefficient = candidate;
			} else {
				upper = mid - 1;
			}
		}
	}
}
