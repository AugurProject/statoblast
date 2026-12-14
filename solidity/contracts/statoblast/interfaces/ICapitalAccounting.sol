// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev These schedule IDs also select the durations in the fee stream clone bindings.
uint8 constant PURCHASE_FEE_SCHEDULE = 0;
uint8 constant RESOLUTION_FEE_SCHEDULE = 1;

interface ICapitalFeeStreams {
	function initialize() external;
	function addStream(uint8 kind, uint256 ethAmount) external;
	function checkpoint() external returns (uint256 ethAmount);
}

interface ICapitalPriceExposure {
	function validateExposure() external view;
	function acceptedRepExposureLimitAttoRep() external view returns (uint256);
	function reportAuthorization(uint256 reportId, uint256 newExposure) external view returns (uint256 conservativeReportPrice, uint256 epoch);
}

/// @dev Raw collateral reserved by settlement for the calling ledger.
/// A sealed book has no live demand update. Zero demand on an active book
/// must still release the last reservation.
struct HoldingFeeCheckpoint {
	bool active;
	uint256 earnedFees;
	uint256 demand;
}

interface ICapitalSettlementAccounting {
	/// @dev Reserve holding fees through price expiry. The ledger applies the
	/// returned credit and demand before changing underwriting weights.
	function checkpointCapitalFees(uint248 universeId, uint48 through) external returns (HoldingFeeCheckpoint memory);
	/// @dev Enable fee accrual, once the universe is ready, after its capital accepted a price.
	function activateFees(uint248 universeId) external;
}
