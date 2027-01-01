// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

library CheckedCast {
	function toUint48(uint256 value) internal pure returns (uint48) {
		require(value <= type(uint48).max, 'Timestamp exceeds uint48');
		return uint48(value);
	}

	function toUint128(uint256 value) internal pure returns (uint128) {
		require(value <= type(uint128).max, 'Amount exceeds uint128');
		return uint128(value);
	}
}
