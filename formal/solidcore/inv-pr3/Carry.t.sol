// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import {RepairAuctionFees} from './RepairAuctionFees.sol';

/// @dev The auction replay copies this test next to the library from the pinned main archive.
contract CarryTest {
	function testCarryAcrossClaims() public pure {
		(uint256 accumulator, uint256 remainder) = RepairAuctionFees.accrue(0, 0, 1e9, 1e9 + 1);
		uint256 first = RepairAuctionFees.earned(1e9, accumulator);
		require(first == 999999999, 'Unexpected first award');
		(uint256 same, uint256 left) = RepairAuctionFees.accrue(accumulator, remainder, 0, 1);
		require(same == accumulator && left == remainder, 'Claim repriced without new fees');
		(accumulator, remainder) = RepairAuctionFees.accrue(accumulator, remainder, 1, 1);
		uint256 last = RepairAuctionFees.earned(1, accumulator);
		require(last == 2 && remainder == 0 && first + last == 1e9 + 1, 'Carry or conservation failure');
	}

	function testFuzzTwoClaims(uint64 x, uint64 y, uint64 fees, uint64 extra) public pure {
		uint256 firstLots = uint256(x) + 1;
		uint256 lastLots = uint256(y) + 1;
		(uint256 accumulator, uint256 remainder) = RepairAuctionFees.accrue(0, 0, fees, firstLots + lastLots);
		uint256 first = RepairAuctionFees.earned(firstLots, accumulator);
		(accumulator, remainder) = RepairAuctionFees.accrue(accumulator, remainder, extra, lastLots);
		uint256 last = RepairAuctionFees.earned(lastLots, accumulator);
		uint256 scaledDust = (uint256(fees) + extra - first - last) * 1e18;
		require(scaledDust >= remainder && scaledDust - remainder < 2e18, 'Bid rounding bound');
	}
}
