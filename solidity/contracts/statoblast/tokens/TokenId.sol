// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';

/// @dev A full-width universe and a binary share outcome no longer fit side by side.
/// Recompute the opaque ERC-1155 ID from both fields when authorizing burns or migrations.
library TokenId {
	function getTokenId(uint256 universeId, BinaryOutcomes.BinaryOutcome outcome) internal pure returns (uint256) {
		require(outcome != BinaryOutcomes.BinaryOutcome.None, 'Invalid share outcome');
		return uint256(keccak256(abi.encode(universeId, outcome)));
	}
}
