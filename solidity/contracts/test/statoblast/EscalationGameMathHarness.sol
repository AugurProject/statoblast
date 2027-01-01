// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { BinaryOutcomes } from '../../statoblast/libraries/BinaryOutcomes.sol';
import { EscalationGameMath } from '../../statoblast/escalation/EscalationGameMath.sol';

/// @dev Exposes the internal escalation math library so tests can call it directly.
contract EscalationGameMathHarness {
	function strictLeader(uint256[3] memory balances) external pure returns (BinaryOutcomes.BinaryOutcome) {
		return EscalationGameMath.strictLeader(balances[0], balances[1], balances[2]);
	}

	function computeIterativeAttritionCostAttoRep(uint256 startBondAttoRep, uint256 nonDecisionThresholdAttoRep, uint256 lnRatioScaled, uint256 timeSinceStart, uint256 escalationDuration) external pure returns (uint256) {
		return EscalationGameMath.computeIterativeAttritionCostAttoRep(startBondAttoRep, nonDecisionThresholdAttoRep, lnRatioScaled, timeSinceStart, escalationDuration);
	}

	function computeAcceptedDepositAmount(uint256 outcomeIndex, uint256 requestedAmountAttoRep, uint256 nonDecisionThresholdAttoRep, uint256[3] memory balancesAttoRep) external pure returns (uint256 acceptedAmountAttoRep, uint256 newBalanceAttoRep) {
		return EscalationGameMath.computeAcceptedDepositAmount(outcomeIndex, requestedAmountAttoRep, nonDecisionThresholdAttoRep, balancesAttoRep);
	}

	function computeWinningWithdrawal(uint256 depositAmountAttoRep, uint256 cumulativeAmountAttoRep, uint256 bindingCapitalAttoRep, uint256 winningOutcomeBalanceAttoRep) external pure returns (uint256 amountToWithdrawAttoRep, uint256 burnAmountAttoRep) {
		return EscalationGameMath.computeWinningWithdrawal(depositAmountAttoRep, cumulativeAmountAttoRep, bindingCapitalAttoRep, winningOutcomeBalanceAttoRep);
	}

	function computeCumulativeWinningWithdrawal(uint256 cumulativeAmountAttoRep, uint256 bindingCapitalAttoRep, uint256 winningOutcomeBalanceAttoRep) external pure returns (uint256 amountToWithdrawAttoRep, uint256 burnAmountAttoRep) {
		return EscalationGameMath.computeCumulativeWinningWithdrawal(cumulativeAmountAttoRep, bindingCapitalAttoRep, winningOutcomeBalanceAttoRep);
	}

	function resolveQuestion(uint256[3] memory balancesAttoRep, uint256 currentRequiredSupportAttoRep) external pure returns (BinaryOutcomes.BinaryOutcome) {
		return EscalationGameMath.resolveQuestion(balancesAttoRep, currentRequiredSupportAttoRep);
	}

	function hasReachedNonDecision(uint256[3] memory balancesAttoRep, uint256 nonDecisionThresholdAttoRep) external pure returns (bool) {
		return EscalationGameMath.hasReachedNonDecision(balancesAttoRep, nonDecisionThresholdAttoRep);
	}

	function secondLargestBalanceAttoRep(uint256[3] memory balancesAttoRep) external pure returns (uint256) {
		return EscalationGameMath.secondLargestBalanceAttoRep(balancesAttoRep);
	}

	function computeLnRatioScaled(uint256 lowValue, uint256 highValue) external pure returns (uint256) {
		return EscalationGameMath.computeLnRatioScaled(lowValue, highValue);
	}
}
