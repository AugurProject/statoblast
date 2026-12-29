// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../openOracle/openzeppelin/contracts/utils/math/Math.sol';

// Each unit of report backing supports this many units of exposure, in collateral or REP.
uint256 constant REPORT_EXPOSURE_DIVISOR = 100;
uint256 constant PRICE_VALID_FOR_SECONDS = 5 minutes;
// Sepolia test deployments have sparse oracle activity, so their prices stay valid longer.
uint256 constant SEPOLIA_CHAIN_ID = 11155111;
uint256 constant SEPOLIA_PRICE_VALID_FOR_SECONDS = 1 hours;
uint256 constant OPEN_ORACLE_PERCENTAGE_PRECISION = 1e7;
/// @dev Accepted reports that liquidation starts are checked against. The feed requires them to span the full reward duration.
uint64 constant PRICE_HISTORY = 32;
// Settlement gas the shared feed reserves for its own OpenOracle callback.
uint256 constant FEED_SETTLEMENT_CALLBACK_GAS = 4_000_000;
// Keep these allowances aligned with the SDK bounty calculations in
// shared/statoblast/ts/initialReport/oracleInitialReport.ts and statoblast/securityPoolPrice.ts.
uint256 constant BASE_SETTLEMENT_GAS_ALLOWANCE = 310_000;
uint256 constant SETTLEMENT_GAS_BUFFER_BPS = 12_000;
uint256 constant REWARD_COLLECTION_GAS_ALLOWANCE = 20_000;
// The settlement payment grows from zero to the whole bounty over this time after a report becomes eligible.
// A price stays acceptable for at least this long, so the whole bounty is on offer before it expires.
uint256 constant SETTLEMENT_BOUNTY_RAMP_SECONDS = 5 minutes;
// A report's sponsor can earn at most this fraction of the minimum report collateral, paid in REP, as a reporter fee.
uint256 constant REPORTER_FEE_STAKE_DIVISOR = 10;
// Positive remainder added to the gas-funded public settlement reward.
uint256 constant REQUEST_BOUNTY_OFFSET_ATTO_ETH = 101;
uint8 constant OPEN_ORACLE_FLAG_TIME_TYPE = 1 << 0;
uint8 constant OPEN_ORACLE_FLAG_TRACK_DISPUTES = 1 << 1;
uint8 constant OPEN_ORACLE_FLAG_STORE_ALL = 1 << 2;

/// @notice Why the shared feed rejected a settled report; `None` means it was accepted.
/// Off-chain clients map each value to its display text.
enum PriceReportRejectionReason {
	None,
	ReportingClosed,
	CounterSaturated,
	Uneconomic,
	RepBudgetInsufficient,
	Stale,
	ZeroLiquidationPrice
}

interface IStoredOpenOracleGame {
	function storedGame(uint256 reportId) external view returns (uint128 currentAmount1, uint128 currentAmount2, address currentReporter, uint48 reportTimestamp, uint48 settlementTimestamp);
}

/// @dev Gas units a public settlement reward pays for: the callback, its EIP-150 slack,
/// the base settlement allowance with a buffer, and collecting the reward.
function settlementGasUnits(uint256 callbackGas) pure returns (uint256) {
	return Math.ceilDiv((callbackGas + callbackGas / 63 + BASE_SETTLEMENT_GAS_ALLOWANCE) * SETTLEMENT_GAS_BUFFER_BPS, 10_000) + REWARD_COLLECTION_GAS_ALLOWANCE;
}

/// @dev Sponsor-funded settlement reward at `feeAllowance` attoETH per gas, whatever collateral the pool uses.
function settlementBountyAttoEth(uint256 callbackGas, uint256 feeAllowance) pure returns (uint256) {
	return settlementGasUnits(callbackGas) * feeAllowance + REQUEST_BOUNTY_OFFSET_ATTO_ETH;
}

/// @dev Part of `bountyAttoEth` owed to whoever completes a report `elapsed` seconds after it became eligible.
/// The square keeps early steps small: one 12-second block earns 0.16% and five earn 4%. The first settler
/// whose gas is covered can act, and the sponsor gets the rest back.
function settlementPaymentAttoEth(uint256 bountyAttoEth, uint256 elapsed) pure returns (uint256) {
	uint256 vested = Math.min(elapsed, SETTLEMENT_BOUNTY_RAMP_SECONDS);
	return Math.mulDiv(bountyAttoEth, vested * vested, SETTLEMENT_BOUNTY_RAMP_SECONDS * SETTLEMENT_BOUNTY_RAMP_SECONDS);
}
