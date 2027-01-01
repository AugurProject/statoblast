// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Share amounts stay below 2^138: settlement cash is below 2^128, and shares are minted only while a complete set is
/// worth at least a thousandth of a raw collateral unit per share unit. Larger quote amounts revert on overflow.
library TwoWayConstantProductMath {
	uint256 internal constant BPS_DENOMINATOR = 10_000;

	function quoteExactInput(uint256 reserveIn, uint256 reserveOut, uint256 amountIn, uint256 feeBps) internal pure returns (uint256 amountOut) {
		require(reserveIn > 0 && reserveOut > 0, 'Empty reserves');
		require(amountIn > 0, 'Input is zero');
		require(feeBps < BPS_DENOMINATOR, 'Invalid fee');
		uint256 adjusted = amountIn * (BPS_DENOMINATOR - feeBps);
		amountOut = Math.mulDiv(reserveOut, adjusted, reserveIn * BPS_DENOMINATOR + adjusted);
		require(amountOut > 0, 'Insufficient output');
	}

	function quoteExactOutput(uint256 reserveIn, uint256 reserveOut, uint256 amountOut, uint256 feeBps) internal pure returns (uint256 amountIn) {
		require(reserveIn > 0 && reserveOut > 0, 'Empty reserves');
		require(amountOut > 0 && amountOut < reserveOut, 'Invalid output');
		require(feeBps < BPS_DENOMINATOR, 'Invalid fee');
		return Math.mulDiv(reserveIn * BPS_DENOMINATOR, amountOut, (reserveOut - amountOut) * (BPS_DENOMINATOR - feeBps), Math.Rounding.Ceil);
	}

	function proportionalDeposit(uint256 yesReserve, uint256 noReserve, uint256 maxYes, uint256 maxNo) internal pure returns (uint256 yesUsed, uint256 noUsed) {
		require(yesReserve > 0 && noReserve > 0, 'Empty reserves');
		if (_productAtMost(maxYes, noReserve, maxNo, yesReserve)) {
			noUsed = Math.mulDiv(maxYes, noReserve, yesReserve);
			return (maxYes, noUsed);
		}
		yesUsed = Math.mulDiv(maxNo, yesReserve, noReserve);
		noUsed = maxNo;
	}

	function conditionalYesBps(uint256 yesReserve, uint256 noReserve) internal pure returns (uint256) {
		require(yesReserve > 0 || noReserve > 0, 'Empty reserves');
		return Math.mulDiv(BPS_DENOMINATOR, noReserve, yesReserve + noReserve);
	}

	function initialLiquidityAmounts(uint256 completeSets, uint256 conditionalYesBpsValue) internal pure returns (uint256 yesAmount, uint256 noAmount) {
		require(conditionalYesBpsValue > 0 && conditionalYesBpsValue < BPS_DENOMINATOR, 'Invalid initial price');
		if (conditionalYesBpsValue >= 5_000) {
			noAmount = completeSets;
			yesAmount = Math.mulDiv(completeSets, BPS_DENOMINATOR - conditionalYesBpsValue, conditionalYesBpsValue);
		} else {
			yesAmount = completeSets;
			noAmount = Math.mulDiv(completeSets, conditionalYesBpsValue, BPS_DENOMINATOR - conditionalYesBpsValue);
		}
		require(yesAmount > 0 && noAmount > 0, 'Initial reserves round to zero');
	}

	/// @dev Compares 512-bit products, because deposit maxima may be the largest uint256 for no limit.
	function _productAtMost(uint256 leftA, uint256 leftB, uint256 rightA, uint256 rightB) private pure returns (bool) {
		(uint256 leftHigh, uint256 leftLow) = Math.mul512(leftA, leftB);
		(uint256 rightHigh, uint256 rightLow) = Math.mul512(rightA, rightB);
		return leftHigh < rightHigh || (leftHigh == rightHigh && leftLow <= rightLow);
	}
}
