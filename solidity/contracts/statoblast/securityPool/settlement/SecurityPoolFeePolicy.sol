// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Only purchases use raw collateral. Holding and resolution fees consume
/// claim weights. Both domains share the same rounding rule in _charge.
library SecurityPoolFeePolicy {
	/// @dev Round once over the whole period. The reserve and final charge must agree.
	function _charge(uint256 principal, uint256 annualBpsTimesSeconds) private pure returns (uint256) {
		return
			Math.mulDiv(
				principal,
				annualBpsTimesSeconds,
				SecurityPoolUtils.BPS_DENOMINATOR * 365 days,
				Math.Rounding.Ceil
			);
	}

	function purchase(
		uint256 cash,
		uint256 principalCash,
		uint256 annualBps,
		uint48 period,
		uint256 minimum
	) internal pure returns (uint256) {
		return Math.max(minimum, _charge(Math.min(cash, principalCash), annualBps * period));
	}

	function resolution(ClaimUnits principal, uint256 annualBpsTimesSeconds) internal pure returns (ClaimUnits) {
		return ClaimUnits.wrap(_charge(ClaimUnits.unwrap(principal), annualBpsTimesSeconds));
	}

	function stream(
		ClaimUnits principal,
		uint256 annualBps,
		uint48 resolutionPeriod,
		ClaimUnits budget
	) internal pure returns (uint128 perSecond, uint256 spendable) {
		// The book bounds principal below 2^128 and pool configuration caps the annual rate at 100%.
		perSecond = uint128(_charge(ClaimUnits.unwrap(principal), annualBps));
		uint256 reserve = ClaimUnits.unwrap(resolution(principal, annualBps * resolutionPeriod));
		uint256 available = ClaimUnits.unwrap(budget);
		spendable = available > reserve ? available - reserve : 0;
	}
}
