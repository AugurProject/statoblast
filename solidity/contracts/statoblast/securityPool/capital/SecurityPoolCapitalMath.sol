// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @dev Prices use PRICE_PRECISION. REP amounts use attoREP and commitments use raw collateral units.
library SecurityPoolCapitalMath {
	uint256 internal constant LIQUIDATION_AUCTION_DURATION = 2 hours;
	/// @dev Share of the full takeover reward available as soon as the clock starts, so a takeover
	/// attached to the triggering price report is paid.
	uint256 internal constant STARTING_REWARD_BPS = 1_000;

	/// @dev Commitment that `amountAttoRep` backs at price `divisor`, or equivalently the
	/// highest price at which it backs commitment `divisor`. Both divisions round
	/// down; preserve the intermediate rounding when changing the expression.
	function repBackedAmount(uint256 amountAttoRep, uint256 multiplierBps, uint256 divisor) internal pure returns (uint256) {
		return Math.mulDiv(Math.mulDiv(amountAttoRep, SecurityPoolUtils.BPS_DENOMINATOR, multiplierBps), SecurityPoolUtils.PRICE_PRECISION, divisor);
	}

	/// @dev Zero commitment returns the uint256 maximum sentinel.
	function maximumHealthyPriceOf(uint256 amountAttoRep, uint256 commitment, uint256 multiplierBps) internal pure returns (uint256) {
		if (commitment == 0) return type(uint256).max;
		return repBackedAmount(amountAttoRep, multiplierBps, commitment);
	}

	/// @dev Required backing in attoREP for `commitment` raw collateral token units at `price`
	/// (attoREP per unit, scaled by SecurityPoolUtils.PRICE_PRECISION), security multiplier
	/// `multiplierBps` and target health `healthBps`, both in basis points. Each conversion rounds up
	/// separately to avoid understating required backing; preserve these intermediate rounding
	/// steps when changing the expression.
	function requiredRepOf(uint256 commitment, uint256 price, uint256 multiplierBps, uint256 healthBps) internal pure returns (uint256) {
		require(healthBps >= SecurityPoolUtils.BPS_DENOMINATOR && price > 0, 'Invalid health or price');
		uint256 base = Math.mulDiv(commitment, price, SecurityPoolUtils.PRICE_PRECISION, Math.Rounding.Ceil);
		base = Math.mulDiv(base, multiplierBps, SecurityPoolUtils.BPS_DENOMINATOR, Math.Rounding.Ceil);
		return Math.mulDiv(base, healthBps, SecurityPoolUtils.BPS_DENOMINATOR, Math.Rounding.Ceil);
	}

	/// @dev An atomic repair can use a sub-minimum cut. Leave a live position
	/// unless the source has no REP and its entire commitment can be removed.
	function takeoverCut(uint256 commitment, uint256 rep, uint256 supported, uint256 minimum, uint256 spare) internal pure returns (uint256) {
		uint256 cut = Math.min(commitment - supported, spare);
		if (rep == 0 && cut == commitment) return cut;
		return Math.min(cut, Math.saturatingSub(commitment, minimum));
	}

	/// @dev Only unsupported commitment may be removed ahead of the queue.
	/// A full exit may queue any remainder, but cannot release pledged REP.
	function ownerCut(uint256 commitment, uint256 rep, uint256 supported, uint256 target, uint256 minimum, uint256 spare) internal pure returns (uint256 removed) {
		uint256 deficit = commitment - supported;
		uint256 requested = commitment - target;
		removed = Math.min(requested, Math.min(deficit, spare));
		if (removed < minimum) return 0;
		if (target == 0) return rep != 0 && removed == commitment ? 0 : removed;
		// Leave at least the minimum for a pending partial reduction (#1364, #1449).
		uint256 residual = requested - removed;
		if (residual != 0 && residual < minimum) {
			uint256 extra = minimum - residual;
			return removed >= minimum + extra ? removed - extra : 0;
		}
	}

	/// @dev An extreme price may make requiredRepOf overflow. Check whether twice
	/// the pledge could cover the position first. Pledges are bounded by REP supply.
	function repairShortfall(uint256 rep, uint256 commitment, uint256 price, uint256 multiplier) internal pure returns (uint256) {
		if (maximumHealthyPriceOf(rep * 2, commitment, multiplier) < price) return rep;
		return requiredRepOf(commitment, price, multiplier, SecurityPoolUtils.BPS_DENOMINATOR) - rep;
	}

	/// @dev Vest both ceilings linearly from the starting share to the full amount. Only the original pledge includes prior
	/// payments. The live shortfall already excludes the work of earlier fills.
	function vestedRewardRemaining(uint256 remainingRep, uint256 paid, uint256 elapsed, uint256 shortfall) internal pure returns (uint256) {
		uint256 full = SecurityPoolUtils.BPS_DENOMINATOR;
		uint256 scale = LIQUIDATION_AUCTION_DURATION * full;
		uint256 weight = LIQUIDATION_AUCTION_DURATION * STARTING_REWARD_BPS + Math.min(elapsed, LIQUIDATION_AUCTION_DURATION) * (full - STARTING_REWARD_BPS);
		uint256 vested = Math.mulDiv(remainingRep + paid, weight, scale);
		return Math.min(Math.saturatingSub(vested, paid), Math.mulDiv(2 * shortfall, weight, scale));
	}

	struct TakeoverTerms {
		uint256 minimumCommitment;
		uint256 multiplierBps;
		uint256 conservativePrice;
	}

	/// @dev Price the requested share of the deficit left after removing unbacked
	/// commitment. A partial takeover pays only its pro-rata reward. Closing the
	/// position also releases the source owner's remaining REP, so the debit can
	/// exceed the reward.
	function quoteTakeover(uint256 principalAttoRep, uint256 outstanding, uint256 requested, uint256 unpaidTakeoverReward, TakeoverTerms memory terms) internal pure returns (uint256 commitment, uint256 takeoverReward, uint256 debit, uint256 fullCommitment) {
		uint256 supported = repBackedAmount(principalAttoRep - unpaidTakeoverReward, terms.multiplierBps, terms.conservativePrice);
		fullCommitment = outstanding - Math.min(outstanding, supported);
		if (outstanding - fullCommitment < terms.minimumCommitment) fullCommitment = outstanding;
		require(fullCommitment != 0, 'Position does not need takeover');

		commitment = Math.min(requested, fullCommitment);
		if (outstanding - commitment != 0 && outstanding - commitment < terms.minimumCommitment) commitment = outstanding - Math.min(outstanding, terms.minimumCommitment);
		require(commitment != 0, 'Takeover commitment below minimum');
		takeoverReward = Math.mulDiv(unpaidTakeoverReward, commitment, fullCommitment);

		debit = commitment == outstanding ? principalAttoRep : takeoverReward;
	}
}
