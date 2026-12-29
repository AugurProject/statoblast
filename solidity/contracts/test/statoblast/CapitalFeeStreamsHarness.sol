// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolCapitalFeeStreams } from '../../statoblast/securityPool/capital/SecurityPoolCapitalFeeStreams.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';

/// @dev Releases through a past second, which production checkpoints never do.
contract SteppedCapitalFeeStreams is SecurityPoolCapitalFeeStreams {
	function release(uint48 until) external onlyUnderwriterLedger returns (uint256) {
		require(until <= block.timestamp, 'Future fee checkpoint');
		return _releaseThrough(until);
	}
}

contract CapitalFeeStreamsHarness {
	SteppedCapitalFeeStreams public immutable streams;
	uint256 public releasedRawCollateral;
	constructor(uint48 purchaseDuration, uint48 resolutionDuration) {
		SteppedCapitalFeeStreams implementation = new SteppedCapitalFeeStreams();
		streams = SteppedCapitalFeeStreams(SecurityPoolBoundClones.create(address(implementation), abi.encode(address(this), purchaseDuration, resolutionDuration)));
		streams.initialize();
	}
	function add(uint256 amountRawCollateral) external {
		_release(uint48(block.timestamp));
		streams.addStream(streams.PURCHASE_FEES(), amountRawCollateral);
	}
	function addResolution(uint256 amountRawCollateral) external {
		_release(uint48(block.timestamp));
		streams.addStream(streams.RESOLUTION_FEES(), amountRawCollateral);
	}
	function addWithoutCheckpoint(uint256 amountRawCollateral) external {
		streams.addStream(streams.PURCHASE_FEES(), amountRawCollateral);
	}
	function addTwice(uint256 firstEth, uint256 secondEth) external {
		_release(uint48(block.timestamp));
		streams.addStream(streams.PURCHASE_FEES(), firstEth);
		streams.addStream(streams.PURCHASE_FEES(), secondEth);
	}
	function release(uint48 timestamp) external {
		_release(timestamp);
	}
	function _release(uint48 timestamp) private {
		releasedRawCollateral += streams.release(timestamp);
	}
}
