// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ScaledNetCash } from '../../statoblast/securityPool/settlement/SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath } from '../../statoblast/securityPool/settlement/SecurityPoolSettlementMath.sol';
import { OraclePriceMath } from '../../statoblast/oracle/OraclePriceMath.sol';
import { SecurityPoolForkSplitMath } from '../../statoblast/securityPool/fork/SecurityPoolForkSplitMath.sol';
import { TwoWayConstantProductMath } from '../../trading/TwoWayConstantProductMath.sol';

contract InvariantMathHarness {
	function conditionalYesBps(uint256 yesReserve, uint256 noReserve) external pure returns (uint256) {
		return TwoWayConstantProductMath.conditionalYesBps(yesReserve, noReserve);
	}

	function mintUnits(uint256 deposit, uint256 units, uint256 netCash) external pure returns (uint256) {
		return SecurityPoolSettlementMath.mintUnits(deposit, units, ScaledNetCash.wrap(netCash));
	}

	function mintCapacity(uint256 cash, uint256 units, uint256 remainder) external pure returns (uint256) {
		return SecurityPoolSettlementMath.mintCapacity(SecurityPoolSettlementMath.Backing({ cash: cash, units: units, remainder: remainder }));
	}

	function checkedMintUnits(uint256 deposit, uint256 cash, uint256 units, uint256 remainder) external pure returns (uint256) {
		return SecurityPoolSettlementMath.checkedMintUnits(deposit, SecurityPoolSettlementMath.Backing({ cash: cash, units: units, remainder: remainder }));
	}

	function cashForUnits(uint256 cash, uint256 units, uint256 remainder, uint256 burned) external pure returns (uint256) {
		return SecurityPoolSettlementMath.cashForUnits(cash, units, remainder, burned);
	}

	function feeBudget(uint256 questionUnits, uint256 supply, uint256 minimumRate, uint256 netCash, uint256 units) external pure returns (uint256) {
		return SecurityPoolSettlementMath.feeBudget(questionUnits, supply, minimumRate, ScaledNetCash.wrap(netCash), units);
	}

	function requiredCash(uint256 units, uint256 numerator, uint256 denominator, uint256 remainder) external pure returns (uint256) {
		return SecurityPoolSettlementMath.requiredCash(units, numerator, denominator, remainder);
	}

	function conservativePrice(uint256 price, uint256 uncertainty) external pure returns (uint256) {
		return OraclePriceMath.conservativePrice(price, uncertainty);
	}

	/// @notice Collateral each branch carries. `confirmed` is an index into `chosen`, or its length for no confirmation.
	function forkSplit(uint256 cash, uint256 commitment, uint256 securityMultiplierBps, uint256[] calldata chosen, uint256 confirmed) external pure returns (uint256[] memory carried) {
		SecurityPoolForkSplitMath.Fork memory fork = SecurityPoolForkSplitMath.Fork({ cash: cash, commitment: commitment, chosen: 0, securityMultiplierBps: securityMultiplierBps });
		for (uint256 i; i < chosen.length; i++) fork.chosen += chosen[i];
		carried = new uint256[](chosen.length);
		for (uint256 i; i < chosen.length; i++) {
			if (confirmed == chosen.length) carried[i] = SecurityPoolForkSplitMath.unconfirmedCash(fork, chosen[i]);
			else if (i == confirmed) carried[i] = SecurityPoolForkSplitMath.confirmedCash(fork, chosen[i]);
			else carried[i] = SecurityPoolForkSplitMath.opposingCash(fork, chosen[i], chosen[confirmed]);
		}
	}
}
