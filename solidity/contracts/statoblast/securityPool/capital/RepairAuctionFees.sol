// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev The lens previews the same accrual that the ledger applies before removing filled lots.
library RepairAuctionFees {
	uint256 private constant SCALE = 1e18;

	/// @dev Carry division dust only into a new accrual. Claims alone must never reprice other bids.
	function accrue(
		uint256 feesPerLot,
		uint256 remainder,
		uint256 addedFees,
		uint256 remainingLots
	) internal pure returns (uint256, uint256) {
		if (addedFees == 0) return (feesPerLot, remainder);
		uint256 scaled = addedFees * SCALE + remainder;
		return (feesPerLot + scaled / remainingLots, scaled % remainingLots);
	}

	function earned(uint256 filledLots, uint256 feesPerLot) internal pure returns (uint256) {
		return (filledLots * feesPerLot) / SCALE;
	}
}
