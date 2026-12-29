// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { SecurityPoolReporterLedger } from '../reporting/SecurityPoolReporterLedger.sol';
import { ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolFeePolicy } from './SecurityPoolFeePolicy.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolClaimLedger } from './SecurityPoolClaimLedger.sol';

/// @notice Shared read-only rules for purchases and holding fees.
/// @dev Settlement supplies its own bindings and collateral state ID on every call. No caller
/// can submit a computed quote or capacity to a settlement write.
contract SecurityPoolSettlementPolicy {
	function purchaseQuote(ISecurityPool poolRoot, SecurityPoolClaimLedger claimLedger, uint64 collateralStateId, uint256 questionId, uint256 cash) external view returns (uint256 fee, uint256 estimatedResolutionFee, bool available) {
		(uint256 principalCash, ClaimUnits principal, ClaimUnits budget) = claimLedger.quoteMintPrincipal(collateralStateId, questionId, cash);
		uint256 annualBps = poolRoot.annualFeeBps();
		fee = SecurityPoolFeePolicy.purchase(cash, principalCash, annualBps, poolRoot.purchaseFeePeriod(), poolRoot.minimumPurchaseFeeRawCollateral());
		if (annualBps == 0 || cash == 0) return (fee, 0, true);
		uint48 period = poolRoot.resolutionFeePeriod();
		estimatedResolutionFee = SecurityPoolFeePolicy.charge(principalCash, annualBps * period);
		(uint128 rate, uint256 spendable) = SecurityPoolFeePolicy.stream(principal, annualBps, period, budget);
		(rate, ) = claimLedger.normalizeFeeStream(rate, type(uint48).max, claimLedger.feeTimestamp(collateralStateId), spendable);
		available = rate != 0;
	}

	function availableMintCapacity(ISecurityPool poolRoot, SecurityPoolClaimLedger claimLedger, uint64 collateralStateId, uint256 universeId) external view returns (uint256) {
		ISecurityPoolForkCoordinator coordinator = poolRoot.forkController();
		if (address(coordinator) == address(0) || !coordinator.isReady(universeId)) return 0;
		if (poolRoot.zoltar().getUniverseTheoreticalSupplyAttoRep(universeId) < SecurityPoolUtils.MINIMUM_THEORETICAL_SUPPLY_ATTO_REP) return 0;
		uint256 capacity = poolRoot.underwriterLedger(universeId).remainingActiveCapacity();
		if (capacity == 0) return 0;
		require(collateralStateId != 0, 'Unknown settlement universe');
		return Math.min(capacity, claimLedger.mintCapacity(collateralStateId));
	}

	function feeStream(ISecurityPool poolRoot, SecurityPoolClaimLedger claimLedger, uint256 universeId, uint64 collateralStateId, IQuestionLedger questionLedger) external view returns (uint128 rate, uint48 stop) {
		uint256 questionId = questionLedger.questionId();
		if (address(questionLedger.escalationGame()) != address(0)) return (0, 0);
		(SecurityPoolReporterLedger.Question memory reporter, ) = poolRoot.reporters().question(universeId, questionId);
		if (reporter.sourceGame != address(0)) return (0, 0);
		require(collateralStateId != 0, 'Unknown settlement universe');
		uint48 feeTime = claimLedger.feeTimestamp(collateralStateId);
		(SecurityPoolClaimLedger.WeightedQuestion memory question, ) = claimLedger.scaledQuestion(collateralStateId, questionId);
		if (question.finalAfter != 0) return (0, 0);
		(uint128 perSecond, uint256 spendable) = SecurityPoolFeePolicy.stream(question.principalUnits, poolRoot.annualFeeBps(), poolRoot.resolutionFeePeriod(), claimLedger.scaledAvailableFeeBudget(collateralStateId, questionId));
		return claimLedger.normalizeFeeStream(perSecond, type(uint48).max, feeTime, spendable);
	}
}
