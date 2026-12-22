// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

library UniverseIds {
	function child(uint256 universeId, uint256 outcomeIndex) internal pure returns (uint256) {
		return uint256(keccak256(abi.encode(universeId, outcomeIndex)));
	}
}
