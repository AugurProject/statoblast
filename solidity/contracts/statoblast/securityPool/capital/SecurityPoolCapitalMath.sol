// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @dev Prices use PRICE_PRECISION. REP amounts use attoREP and commitments use raw collateral units.
library SecurityPoolCapitalMath {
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

	/// @dev Called for an underbacked position with target below commitment.
	/// A cure spends only spare capacity and, while any REP is pledged, never removes more than the
	/// deficit: a larger cut would free supported REP ahead of the retirement queue.
	/// Any unserved owner reduction enters that queue.
	function curableCommitment(uint256 commitment, uint256 amountAttoRep, uint256 supported, uint256 target, uint256 minimumCommitment, uint256 spare, bool ownerExit) internal pure returns (uint256 removed) {
		uint256 requested = commitment - target;
		// `supported` rounds down, so the deficit rounds up and removing it leaves
		// a residual that the remaining REP fully backs.
		uint256 reduction = commitment - supported;
		// Preserve supported commitment when an owner's reduction queues for retirement (#1364, #1449).
		if ((ownerExit || target != 0) && reduction < minimumCommitment) return 0;
		// A takeover cures a deficit below the minimum exactly (#2053). The cut must repair the position in
		// full and leave at least the minimum. Otherwise the position stays open to a paid takeover.
		// With zero support the deficit is the whole commitment, which the rules below remove or keep.
		if (supported != 0 && reduction < minimumCommitment) return supported >= minimumCommitment && spare >= reduction ? reduction : 0;
		removed = Math.min(requested, Math.min(reduction, spare));
		if (removed < minimumCommitment && removed != commitment) removed = 0;
		// A rest above the target must be at least the minimum: it is either queued
		// as a partial retirement request or, on a takeover with a zero target, left
		// as the owner's live commitment. An owner's full exit may queue any rest.
		// Cut less so the rest is the minimum, or nothing if that cut is below the minimum.
		uint256 residual = requested - removed;
		if (!ownerExit && residual != 0 && residual < minimumCommitment) {
			uint256 shortfall = minimumCommitment - residual;
			removed = removed >= minimumCommitment + shortfall ? removed - shortfall : 0;
		}
		// Removing the whole commitment would release all pledged REP outside the
		// queue, even when that REP supports none of it.
		if (amountAttoRep != 0 && removed == commitment) removed = 0;
	}

	struct TakeoverTerms {
		uint256 minimumCommitment;
		uint256 multiplierBps;
		uint256 liquidationPrice;
		uint256 repairPrice;
	}

	/// @dev Price the requested share of a post-cure deficit. A partial takeover
	/// pays only its pro-rata reward. Closing the position also releases the
	/// source owner's remaining REP, so the debit can exceed the reward.
	function quoteTakeover(uint256 principalAttoRep, uint256 outstanding, uint256 requested, uint256 availableTakeoverReward, TakeoverTerms memory terms) internal pure returns (uint256 commitment, uint256 takeoverReward, uint256 debit) {
		uint256 supported = repBackedAmount(principalAttoRep - availableTakeoverReward, terms.multiplierBps, terms.repairPrice);
		uint256 fullCommitment = outstanding - Math.min(outstanding, supported);
		if (outstanding - fullCommitment < terms.minimumCommitment) fullCommitment = outstanding;
		require(fullCommitment != 0, 'Position does not need takeover');

		commitment = Math.min(requested, fullCommitment);
		if (outstanding - commitment != 0 && outstanding - commitment < terms.minimumCommitment) commitment = outstanding - Math.min(outstanding, terms.minimumCommitment);
		require(commitment != 0, 'Takeover commitment below minimum');
		takeoverReward = Math.mulDiv(availableTakeoverReward, commitment, fullCommitment);

		uint256 remainingAttoRep = principalAttoRep - takeoverReward;
		// A partial takeover must leave the source either repaired or still
		// eligible for liquidation. A position between those prices is stranded.
		uint256 remainingCommitment = outstanding - commitment;
		bool validRemainder = commitment == fullCommitment || remainingCommitment <= repBackedAmount(remainingAttoRep, terms.multiplierBps, terms.repairPrice) || remainingCommitment > repBackedAmount(remainingAttoRep, terms.multiplierBps, terms.liquidationPrice);
		require(validRemainder, 'Takeover would strand source between prices');
		debit = commitment == outstanding ? principalAttoRep : takeoverReward;
	}
}
