// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { EXCESS_REWARD_WINDOW_DIVISOR, LN2_SCALED, MAX_ATANH_ITERATIONS, MAX_EXP_ITERATIONS, SCALE } from './EscalationGameTypes.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';
import { Constants } from '../../Constants.sol';

/// @dev Pure escalation math compiled into the game.
library EscalationGameMath {
	// Curve: startBond * exp(ln(threshold / startBond) * t / T), using a cached logarithm and SCALE=1e6.
	// Endpoints are exact; rounded interior values are nondecreasing and capped at the threshold.
	// The atanh and exponential series stop at a zero term or their configured iteration bounds.
	function computeIterativeAttritionCostAttoRep(uint256 startBondAttoRep, uint256 nonDecisionThresholdAttoRep, uint256 lnRatioScaled, uint256 timeSinceStart, uint256 escalationDuration) internal pure returns (uint256) {
		require(timeSinceStart <= escalationDuration, 'Time too high');
		if (timeSinceStart == 0) return startBondAttoRep;
		if (timeSinceStart == escalationDuration) return nonDecisionThresholdAttoRep;
		// When the positive log rounds to zero, interpolate the gap instead of jumping only at expiry.
		if (lnRatioScaled == 0) return startBondAttoRep + Math.mulDiv(nonDecisionThresholdAttoRep - startBondAttoRep, timeSinceStart, escalationDuration);
		uint256 exponent = (lnRatioScaled * timeSinceStart) / escalationDuration;
		uint256 exponentPow2 = exponent / LN2_SCALED;
		uint256 exponentRemainder = exponent - exponentPow2 * LN2_SCALED;
		uint256 expScaled = SCALE;
		uint256 term = exponentRemainder;
		expScaled += term;
		for (uint256 k = 2; k < MAX_EXP_ITERATIONS; ) {
			term = (term * exponentRemainder) / (k * SCALE);
			if (term == 0) break;
			expScaled += term;
			unchecked {
				++k;
			}
		}
		require(exponentPow2 < 235, 'Attrition exponent too large');
		expScaled <<= exponentPow2;
		uint256 cost = (startBondAttoRep * expScaled) / SCALE;
		return cost > nonDecisionThresholdAttoRep ? nonDecisionThresholdAttoRep : cost;
	}

	function computeAcceptedDepositAmount(uint256 outcomeIndex, uint256 requestedAmountAttoRep, uint256 nonDecisionThresholdAttoRep, uint256[3] memory balancesAttoRep) internal pure returns (uint256 acceptedAmountAttoRep, uint256 newBalanceAttoRep) {
		uint256 currentBalanceAttoRep = balancesAttoRep[outcomeIndex];
		uint256 roomAttoRep = nonDecisionThresholdAttoRep - currentBalanceAttoRep;
		acceptedAmountAttoRep = requestedAmountAttoRep > roomAttoRep ? roomAttoRep : requestedAmountAttoRep;
		newBalanceAttoRep = currentBalanceAttoRep + acceptedAmountAttoRep;
		// A deposit that would only tie the leader is trimmed by one attoREP, so a one-attoREP deposit that ties accepts nothing.
		uint256 maximumOtherBalanceAttoRep = _maxOtherOutcomeBalance(outcomeIndex, balancesAttoRep);
		if (newBalanceAttoRep == maximumOtherBalanceAttoRep && maximumOtherBalanceAttoRep < nonDecisionThresholdAttoRep) {
			acceptedAmountAttoRep -= 1;
			newBalanceAttoRep = currentBalanceAttoRep + acceptedAmountAttoRep;
		}
	}

	// Claims partition one immutable cumulative payout curve, so their payouts and burns add up to exactly the
	// whole winning balance's, however rewards round and however many deposits share it.
	function computeWinningWithdrawal(uint256 depositAmountAttoRep, uint256 cumulativeAmountAttoRep, uint256 bindingCapitalAttoRep, uint256 winningOutcomeBalanceAttoRep) internal pure returns (uint256 amountToWithdrawAttoRep, uint256 burnAmountAttoRep) {
		(uint256 payoutEnd, uint256 burnEnd) = computeCumulativeWinningWithdrawal(cumulativeAmountAttoRep, bindingCapitalAttoRep, winningOutcomeBalanceAttoRep);
		(uint256 payoutStart, uint256 burnStart) = computeCumulativeWinningWithdrawal(cumulativeAmountAttoRep - depositAmountAttoRep, bindingCapitalAttoRep, winningOutcomeBalanceAttoRep);
		return (payoutEnd - payoutStart, burnEnd - burnStart);
	}

	/// @dev Payout and burn owed to the first `cumulativeAmountAttoRep` of the winning outcome's principal. Both round down.
	function computeCumulativeWinningWithdrawal(uint256 cumulativeAmountAttoRep, uint256 bindingCapitalAttoRep, uint256 winningOutcomeBalanceAttoRep) internal pure returns (uint256 amountToWithdrawAttoRep, uint256 burnAmountAttoRep) {
		uint256 rewardEligibleCapAttoRep = bindingCapitalAttoRep + bindingCapitalAttoRep / EXCESS_REWARD_WINDOW_DIVISOR;
		uint256 rewardEligiblePrincipalAttoRep = Math.min(winningOutcomeBalanceAttoRep, rewardEligibleCapAttoRep);
		if (rewardEligiblePrincipalAttoRep == 0) return (cumulativeAmountAttoRep, 0);
		uint256 rewardEligibleAttoRep = Math.min(cumulativeAmountAttoRep, rewardEligibleCapAttoRep);
		uint256 rewardAttoRep = (rewardEligibleAttoRep * ((bindingCapitalAttoRep * Constants.ESCALATION_REWARD_NUMERATOR) / Constants.ESCALATION_PAYOUT_DENOMINATOR)) / rewardEligiblePrincipalAttoRep;
		burnAmountAttoRep = (rewardEligibleAttoRep * ((bindingCapitalAttoRep * Constants.ESCALATION_BURN_NUMERATOR) / Constants.ESCALATION_PAYOUT_DENOMINATOR)) / rewardEligiblePrincipalAttoRep;
		amountToWithdrawAttoRep = cumulativeAmountAttoRep + rewardAttoRep;
	}

	function resolveQuestion(uint256[3] memory balancesAttoRep, uint256 currentRequiredSupportAttoRep) internal pure returns (BinaryOutcomes.BinaryOutcome) {
		if (secondLargestBalanceAttoRep(balancesAttoRep) >= currentRequiredSupportAttoRep) return BinaryOutcomes.BinaryOutcome.None;
		if (balancesAttoRep[0] == 0 && balancesAttoRep[1] == 0 && balancesAttoRep[2] == 0) return BinaryOutcomes.BinaryOutcome.Invalid;
		return strictLeader(balancesAttoRep[0], balancesAttoRep[1], balancesAttoRep[2]);
	}

	function hasReachedNonDecision(uint256[3] memory balancesAttoRep, uint256 nonDecisionThresholdAttoRep) internal pure returns (bool) {
		return secondLargestBalanceAttoRep(balancesAttoRep) >= nonDecisionThresholdAttoRep;
	}

	/// @dev Binding capital. Tied leaders count separately, so a tie for the lead returns the leading balance.
	function secondLargestBalanceAttoRep(uint256[3] memory balancesAttoRep) internal pure returns (uint256) {
		(uint256 low, uint256 middle, uint256 high) = (balancesAttoRep[0], balancesAttoRep[1], balancesAttoRep[2]);
		if (low > middle) (low, middle) = (middle, low);
		if (middle > high) (middle, high) = (high, middle);
		return low > middle ? low : middle;
	}

	function computeLnRatioScaled(uint256 lowValue, uint256 highValue) internal pure returns (uint256) {
		// The only production caller, _initializeStartParams, requires highValue > lowValue > 0.
		uint256 normalizedLow = lowValue;
		uint256 log2Count = 0;
		while (normalizedLow <= highValue / 2) {
			unchecked {
				normalizedLow *= 2;
				++log2Count;
			}
		}

		uint256 diff = highValue - normalizedLow;
		uint256 sum;
		if (highValue > type(uint256).max - normalizedLow) {
			// Scale both sides before summing a full-width ratio.
			diff /= 2;
			sum = highValue / 2 + normalizedLow / 2;
		} else {
			sum = highValue + normalizedLow;
		}
		uint256 z = Math.mulDiv(diff, SCALE, sum);
		if (z == 0) return log2Count * LN2_SCALED;
		return log2Count * LN2_SCALED + 2 * _computeAtanhScaled(z);
	}

	function _computeAtanhScaled(uint256 z) private pure returns (uint256 atanhScaled) {
		uint256 z2 = (z * z) / SCALE;
		uint256 term = z;
		atanhScaled = term;

		for (uint256 k = 1; k < MAX_ATANH_ITERATIONS; ) {
			term = (term * z2 * (2 * k - 1)) / ((2 * k + 1) * SCALE);
			if (term == 0) break;
			atanhScaled += term;
			unchecked {
				++k;
			}
		}
	}

	function _maxOtherOutcomeBalance(uint256 outcomeIndex, uint256[3] memory balancesAttoRep) private pure returns (uint256) {
		if (outcomeIndex == 0) return Math.max(balancesAttoRep[1], balancesAttoRep[2]);
		if (outcomeIndex == 1) return Math.max(balancesAttoRep[0], balancesAttoRep[2]);
		return Math.max(balancesAttoRep[0], balancesAttoRep[1]);
	}

	function strictLeader(uint256 invalidBalanceAttoRep, uint256 yesBalanceAttoRep, uint256 noBalanceAttoRep) internal pure returns (BinaryOutcomes.BinaryOutcome) {
		if (invalidBalanceAttoRep > yesBalanceAttoRep && invalidBalanceAttoRep > noBalanceAttoRep) return BinaryOutcomes.BinaryOutcome.Invalid;
		if (yesBalanceAttoRep > invalidBalanceAttoRep && yesBalanceAttoRep > noBalanceAttoRep) return BinaryOutcomes.BinaryOutcome.Yes;
		if (noBalanceAttoRep > invalidBalanceAttoRep && noBalanceAttoRep > yesBalanceAttoRep) return BinaryOutcomes.BinaryOutcome.No;
		return BinaryOutcomes.BinaryOutcome.None;
	}
}
