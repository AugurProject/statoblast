// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Pure fee arithmetic. Settlement selects the book, clock and eligibility.
/// The principal and the result use the same units, including for scaled books.
library SecurityPoolFeePolicy {
	/// @dev Round once over the whole period. The reserve and final charge must agree.
	function charge(uint256 principal, uint256 annualBpsTimesSeconds) internal pure returns (uint256) {
		return
			Math.mulDiv(principal, annualBpsTimesSeconds, SecurityPoolUtils.BPS_DENOMINATOR * 365 days, Math.Rounding.Ceil);
	}

	function purchase(uint256 cash, uint256 principal, uint256 annualBps, uint48 period, uint256 minimum) internal pure returns (uint256) {
		return Math.max(minimum, charge(Math.min(cash, principal), annualBps * period));
	}

	function stream(uint256 principal, uint256 annualBps, uint48 resolutionPeriod, uint256 budget) internal pure returns (uint128 perSecond, uint256 spendable) {
		// The book bounds principal below 2^128 and pool configuration caps the annual rate at 100%.
		perSecond = uint128(charge(principal, annualBps));
		uint256 reserve = charge(principal, annualBps * resolutionPeriod);
		spendable = budget > reserve ? budget - reserve : 0;
	}
}
