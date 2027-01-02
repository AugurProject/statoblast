// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Counts the answers of a question that splits its ticks among its outcomes.
/// @dev ConstantSumAnswers defines which answer number stands for which split.
library ConstantSumOutcomes {
	/// @dev The number of compositions is also the largest answer, including
	/// the offset for Invalid. Check the full product before dividing so even
	/// a coefficient near uint256.max is accepted when the quotient fits.
	function maxAnswer(uint256 ticks, uint256 count) internal pure returns (uint256) {
		require(ticks > 0, 'Question numTicks must be positive');
		require(count >= 2, 'Question requires at least two outcomes');
		uint256 bars = count - 1;
		require(ticks <= type(uint256).max - bars, 'Answer count exceeds uint256');
		return choose(ticks + bars, bars);
	}

	/// @dev C(n,k). Reverts when the result exceeds uint256.
	function choose(uint256 n, uint256 k) internal pure returns (uint256 result) {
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
}
