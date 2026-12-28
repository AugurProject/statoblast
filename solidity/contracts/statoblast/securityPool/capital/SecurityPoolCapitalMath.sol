// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @dev Prices use PRICE_PRECISION. REP amounts use attoREP and commitments use raw collateral units.
library SecurityPoolCapitalMath {
	uint256 internal constant LIQUIDATION_AUCTION_DURATION = 2 hours;
	/// @dev Share of a source's maximum payout that repays whoever funded the price report behind its
	/// reward clock. It is due from the first takeover onwards and is part of the maximum, not an addition.
	uint256 internal constant REPORTER_FEE_BPS = 200;
	/// @dev Fall in REP's value that new sales, pledge withdrawals and queued exits must leave the pool able to
	/// absorb. Takeovers and free cuts use the accepted price, so an ordinary fall stops growth before it starts liquidation.
	uint256 internal constant SAFETY_BUFFER_BPS = 2_000;

	/// @dev Price of attoREP per collateral unit after REP loses the safety buffer's share of its value. Rounds against the caller.
	/// Accepted prices are far below the bound of four fifths of the uint256 maximum.
	function bufferedPrice(uint256 price) internal pure returns (uint256) {
		return Math.mulDiv(price, SecurityPoolUtils.BPS_DENOMINATOR, SecurityPoolUtils.BPS_DENOMINATOR - SAFETY_BUFFER_BPS, Math.Rounding.Ceil);
	}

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

	/// @dev REP a full repair may take from the source now, and the reporter's part of it. The receiver's
	/// reward vests linearly from zero to the full ceiling. The reporter's share is due at once while `reporterBudget`
	/// lasts. The index lowers that budget to what is left of the share this position owes. Both limits hold, and the sum never exceeds the ceiling. Only the original pledge includes prior payments. The live
	/// shortfall already excludes the work of earlier fills. `remainingRep` leaves out REP the owner added since the clock
	/// started, which lowers the shortfall but cannot raise the pledge ceiling.
	function payoutRemaining(uint256 remainingRep, uint256 paid, uint256 elapsed, uint256 shortfall, uint256 reporterBudget) internal pure returns (uint256 payout, uint256 reporterFee) {
		uint256 scale = LIQUIDATION_AUCTION_DURATION * SecurityPoolUtils.BPS_DENOMINATOR;
		uint256 rewardWeight = Math.min(elapsed, LIQUIDATION_AUCTION_DURATION) * SecurityPoolUtils.BPS_DENOMINATOR;
		uint256 feeWeight = reporterBudget == 0 ? 0 : LIQUIDATION_AUCTION_DURATION * REPORTER_FEE_BPS;
		uint256 weight = Math.min(scale, rewardWeight + feeWeight);
		if (weight == 0) return (0, 0);
		uint256 vested = Math.mulDiv(remainingRep + paid, weight, scale);
		uint256 available = Math.min(Math.saturatingSub(vested, paid), Math.mulDiv(2 * shortfall, weight, scale));
		reporterFee = Math.min(reporterBudget, Math.mulDiv(available, feeWeight, weight));
		payout = Math.min(available, Math.mulDiv(available, rewardWeight, weight) + reporterFee);
	}

	struct TakeoverTerms {
		uint256 minimumCommitment;
		uint256 multiplierBps;
		uint256 conservativePrice;
	}

	/// @dev Price the requested share of the deficit left after removing unbacked
	/// commitment. A partial takeover pays only its pro-rata share of `fullPayout`, which
	/// covers the receiver's reward and the reporter's fee. Closing the position also releases
	/// the source owner's remaining REP, so the debit can exceed the payout.
	function quoteTakeover(uint256 principalAttoRep, uint256 outstanding, uint256 requested, uint256 fullPayout, TakeoverTerms memory terms) internal pure returns (uint256 commitment, uint256 payout, uint256 debit, uint256 fullCommitment) {
		uint256 supported = repBackedAmount(principalAttoRep - fullPayout, terms.multiplierBps, terms.conservativePrice);
		fullCommitment = outstanding - Math.min(outstanding, supported);
		if (outstanding - fullCommitment < terms.minimumCommitment) fullCommitment = outstanding;
		require(fullCommitment != 0, 'Position does not need takeover');

		commitment = Math.min(requested, fullCommitment);
		if (outstanding - commitment != 0 && outstanding - commitment < terms.minimumCommitment) commitment = outstanding - Math.min(outstanding, terms.minimumCommitment);
		require(commitment != 0, 'Takeover commitment below minimum');
		payout = Math.mulDiv(fullPayout, commitment, fullCommitment);

		debit = commitment == outstanding ? principalAttoRep : payout;
	}
}
