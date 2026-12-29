// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

library SecurityPoolUtils {
	uint256 constant PRICE_PRECISION = 1e18;
	uint256 constant BPS_DENOMINATOR = 10_000;
	/// @dev At 1.3x a repair auction lot carries REP worth about 1.37 times its commitment. That leaves a bidder room for
	/// a 10% margin even when REP is worth about 19% less than reported. Without a cheap buyback, an owner who chooses a
	/// false branch and carries 80% of its commitment then loses money until REP has fallen by more than 40%.
	uint256 constant MINIMUM_SECURITY_MULTIPLIER_BPS = 13_000;

	/// @dev Gate new exposure only. Fork continuations and settlement must survive a supply drop.
	uint256 constant MINIMUM_THEORETICAL_SUPPLY_ATTO_REP = 100e18;

	function requireMinimumRepSupply(uint256 theoreticalSupplyAttoRep) internal pure {
		require(theoreticalSupplyAttoRep >= MINIMUM_THEORETICAL_SUPPLY_ATTO_REP, 'REP supply below minimum');
	}

	/// @dev User limits use native block time, including the deadline second.
	function checkDeadline(uint256 deadline) internal view {
		require(block.timestamp <= deadline, 'Execution deadline passed');
	}

	function calculateInitialEscalationDepositAttoRep(uint256 theoreticalSupplyAttoRep) internal pure returns (uint256) {
		uint256 supplyBasedDepositAttoRep = theoreticalSupplyAttoRep / 10_000_000;
		return supplyBasedDepositAttoRep < 1e18 ? 1e18 : supplyBasedDepositAttoRep;
	}

	/// @dev The escalation non-decision threshold: half of the universe's fork threshold, rounded up.
	function nonDecisionThresholdAttoRep(uint256 forkThresholdAttoRep) internal pure returns (uint256) {
		return forkThresholdAttoRep / 2 + (forkThresholdAttoRep % 2);
	}

	/// @dev The repair auction's REP price grid: the smallest REP amount per lot whose required
	/// collateral `rep * BPS_DENOMINATOR / multiplier` stays whole, i.e. `multiplier / gcd(multiplier, BPS_DENOMINATOR)`.
	function repairRepGrid(uint256 securityMultiplierBps) internal pure returns (uint256) {
		uint256 a = securityMultiplierBps;
		uint256 b = BPS_DENOMINATOR;
		while (b != 0) (a, b) = (b, a % b);
		return securityMultiplierBps / a;
	}
}
