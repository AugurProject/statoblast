// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolPriceHistory } from '../../statoblast/securityPool/commitments/SecurityPoolPriceHistory.sol';

contract SecurityPoolPriceHistoryHarness {
	using SecurityPoolPriceHistory for SecurityPoolPriceHistory.History;

	SecurityPoolPriceHistory.History private history;
	uint64 public latestEpoch;

	function record(uint256[] calldata prices) external {
		for (uint256 i; i < prices.length; i++) history.record(++latestEpoch, prices[i]);
	}

	function recordPair(uint256 liquidationPrice, uint256 conservativePrice) external {
		history.record(++latestEpoch, liquidationPrice, conservativePrice);
	}

	/// @notice Last conservative recovery in every prefix, including the empty history.
	function recoveries(uint256 threshold) external view returns (uint64[] memory results) {
		results = new uint64[](latestEpoch + 1);
		for (uint64 throughEpoch; throughEpoch <= latestEpoch; throughEpoch++) results[throughEpoch] = history.latestAtOrBelow(throughEpoch, threshold);
	}

	/// @notice Search results after every epoch from zero through the latest.
	function search(uint256 threshold) external view returns (uint64[] memory results) {
		results = new uint64[](latestEpoch + 1);
		for (uint64 afterEpoch; afterEpoch <= latestEpoch; afterEpoch++) results[afterEpoch] = history.firstAbove(afterEpoch, latestEpoch, threshold);
	}
}
