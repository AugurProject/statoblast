// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev These schedule IDs also select the durations in the fee stream clone bindings.
uint8 constant PURCHASE_FEE_SCHEDULE = 0;
uint8 constant RESOLUTION_FEE_SCHEDULE = 1;

interface ICapitalFeeStreams {
	function initialize() external;
	function addStream(uint8 kind, uint256 amountRawCollateral) external;
	function checkpoint(uint256 eligibleUntil) external returns (uint256 eligibleRawCollateral, uint256 lateRawCollateral);
}

/// @dev Raw collateral reserved by settlement for the calling ledger.
/// A sealed collateral state has no live demand update. Zero demand on an active collateral state
/// must still release the last reservation.
struct HoldingFeeCheckpoint {
	bool active;
	uint256 earnedFees;
	uint256 demand;
}

interface ICapitalSettlementAccounting {
	/// @dev First move all claims already final out of demand into a reserve, so they neither dilute coverage nor hold
	/// providers. One aggregate covers every matured claim, so the cost does not grow with the question count. Then
	/// reserve holding fees through fork-aware pool time. The ledger applies the returned credit and demand before
	/// changing underwriting weights.
	function checkpointCapitalFees(uint256 universeId) external returns (HoldingFeeCheckpoint memory);
}
