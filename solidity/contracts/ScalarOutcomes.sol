// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

library ScalarOutcomes {
	/// @param tickIndex The Upper weight in ticks, from zero through numTicks.
	function valueAt(uint256 tickIndex, uint256 numTicks, int256 minValue, int256 maxValue) internal pure returns (int256) {
		// Callers pass a stored scalar question (`numTicks > 0`, `maxValue > minValue`) and a
		// valid tick index (`tickIndex <= numTicks`), so `minValue + scalarValueU` stays within
		// `[minValue, maxValue]` and two's-complement addition is exact.
		uint256 diffU;
		unchecked {
			diffU = uint256(maxValue) - uint256(minValue);
		}
		// Full-precision interpolation rounds down; tickIndex <= numTicks keeps the result within diffU.
		uint256 scalarValueU = Math.mulDiv(tickIndex, diffU, numTicks);
		unchecked {
			return int256(uint256(minValue) + scalarValueU);
		}
	}
}
