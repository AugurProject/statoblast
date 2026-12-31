// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev These schedule IDs also select the durations in the fee stream clone bindings.
uint8 constant PURCHASE_FEE_SCHEDULE = 0;
uint8 constant RESOLUTION_FEE_SCHEDULE = 1;

interface ICapitalFeeStreams {
	function initialize() external;
	function addStream(uint8 kind, uint256 amountRawCollateral) external;
	function checkpoint() external returns (uint256 amountRawCollateral);
}

/// @dev Raw collateral reserved by settlement for the calling ledger.
/// A sealed collateral state has no live demand update. Zero demand on an active collateral state
/// must still release the last reservation.
struct HoldingFeeCheckpoint {
	bool active;
	uint256 earnedFees;
	uint256 demand;
}

/// @dev Whether a capital checkpoint leaves claims already final in demand, or first moves them all to a
/// reserve. One aggregate covers every matured claim, so the cost does not grow with the question count.
/// Price acceptance, fork-child activation, withdrawals, purchases, exit attempts, takeovers,
/// commitment changes and free cuts reserve all mature claims before comparing demand with backing. Other checkpoints may keep them pending.
enum MaturedClaims {
	KeepPending,
	Reserve
}

interface ICapitalSettlementAccounting {
	/// @dev Reserve holding fees through fork-aware pool time, first reserving matured claims when
	/// `maturedClaims` is `Reserve`. The ledger applies the returned credit and demand before
	/// changing underwriting weights.
	function checkpointCapitalFees(uint256 universeId, MaturedClaims maturedClaims) external returns (HoldingFeeCheckpoint memory);
	/// @dev Pay `recipient` from the fee cash owed to the calling ledger. Reverts above what is owed.
	function payCapitalFees(uint256 universeId, address recipient, uint256 amount) external;
}
