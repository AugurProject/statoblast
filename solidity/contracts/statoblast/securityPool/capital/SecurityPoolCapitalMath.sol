// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @dev Commitment that `rep` backs at price `divisor`, or equivalently the
/// highest price at which it backs commitment `divisor`. Both divisions round
/// down; preserve the intermediate rounding when changing the expression.
function repBackedAmount(uint256 rep, uint256 multiplier, uint256 divisor) pure returns (uint256) {
	return
		Math.mulDiv(Math.mulDiv(rep, SecurityPoolUtils.BPS_DENOMINATOR, multiplier), SecurityPoolUtils.PRICE_PRECISION, divisor);
}

/// @dev Zero commitment returns the uint256 maximum sentinel.
function maximumHealthyPriceOf(uint256 rep, uint256 commitment, uint256 multiplier) pure returns (uint256) {
	if (commitment == 0) return type(uint256).max;
	return repBackedAmount(rep, multiplier, commitment);
}

/// @dev Required backing in attoREP for `commitment` raw collateral token units at `price`
/// (attoREP per unit, scaled by SecurityPoolUtils.PRICE_PRECISION), security multiplier
/// `multiplier` and target health `health`, both in basis points. Each conversion rounds up
/// separately to avoid understating required backing; preserve these intermediate rounding
/// steps when changing the expression.
function requiredRepOf(uint256 commitment, uint256 price, uint256 multiplier, uint256 health) pure returns (uint256) {
	require(health >= SecurityPoolUtils.BPS_DENOMINATOR && price > 0, 'Invalid health or price');
	uint256 base = Math.mulDiv(commitment, price, SecurityPoolUtils.PRICE_PRECISION, Math.Rounding.Ceil);
	base = Math.mulDiv(base, multiplier, SecurityPoolUtils.BPS_DENOMINATOR, Math.Rounding.Ceil);
	return Math.mulDiv(base, health, SecurityPoolUtils.BPS_DENOMINATOR, Math.Rounding.Ceil);
}
