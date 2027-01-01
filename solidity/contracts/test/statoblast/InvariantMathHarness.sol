// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ScaledNetCash } from '../../statoblast/securityPool/settlement/SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath } from '../../statoblast/securityPool/settlement/SecurityPoolSettlementMath.sol';
import { OraclePriceMath } from '../../statoblast/oracle/OraclePriceMath.sol';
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

	function requiredCollateral(uint256 units, uint256 numerator, uint256 denominator, uint256 remainder) external pure returns (uint256) {
		return SecurityPoolSettlementMath.requiredCollateral(units, numerator, denominator, remainder);
	}

	function conservativePrice(uint256 price, uint256 uncertainty) external pure returns (uint256) {
		return OraclePriceMath.conservativePrice(price, uncertainty);
	}

	function liquidationPrice(uint256 price, uint256 uncertainty) external pure returns (uint256) {
		return OraclePriceMath.liquidationPrice(price, uncertainty);
	}

	function bounds(uint256 price, uint256 uncertainty) external pure returns (uint256, uint256) {
		return (OraclePriceMath.liquidationPrice(price, uncertainty), OraclePriceMath.conservativePrice(price, uncertainty));
	}
}
