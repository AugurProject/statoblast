// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolReporterLedger } from '../reporting/SecurityPoolReporterLedger.sol';
import { ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolFeePolicy } from './SecurityPoolFeePolicy.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolCollateralLedger } from './SecurityPoolCollateralLedger.sol';

/// @notice Shared read-only rules for purchases and holding fees.
/// @dev Settlement supplies its own bindings and collateral state ID on every call. No caller
/// can submit a computed quote or capacity to a settlement write.
contract SecurityPoolSettlementPolicy {
	function purchaseQuote(ISecurityPool poolRoot, SecurityPoolCollateralLedger collateralLedger, uint64 collateralStateId, uint256 questionId, uint256 cash) external view returns (uint256 fee, uint256 estimatedResolutionFee, bool available) {
		(uint256 principalCash, ClaimUnits principal, ClaimUnits budget) = collateralLedger.quoteMintPrincipal(collateralStateId, questionId, cash);
		uint256 annualBps = poolRoot.annualFeeBps();
		fee = SecurityPoolFeePolicy.purchase(cash, principalCash, annualBps, poolRoot.purchaseFeePeriod(), poolRoot.minimumPurchaseFeeAttoEth());
		if (annualBps == 0 || cash == 0) return (fee, 0, true);
		uint48 period = poolRoot.resolutionFeePeriod();
		estimatedResolutionFee = SecurityPoolFeePolicy.charge(principalCash, annualBps * period);
		(uint128 rate, uint256 spendable) = SecurityPoolFeePolicy.stream(principal, annualBps, period, budget);
		(rate, ) = collateralLedger.normalizeFeeStream(rate, type(uint48).max, collateralLedger.feeTimestamp(collateralStateId), spendable);
		available = rate != 0;
	}

	function availableMintCapacity(ISecurityPool poolRoot, SecurityPoolCollateralLedger collateralLedger, uint64 collateralStateId, uint248 universeId) external view returns (uint256) {
		ISecurityPoolForkCoordinator coordinator = poolRoot.forkController();
		if (address(coordinator) == address(0) || !coordinator.isReady(universeId)) return 0;
		uint256 capacity = poolRoot.capitalLedger(universeId).remainingActiveCapacity();
		if (capacity == 0) return 0;
		require(collateralStateId != 0, 'Unknown settlement universe');
		return Math.min(capacity, collateralLedger.mintCapacity(collateralStateId));
	}

	function feeStream(ISecurityPool poolRoot, SecurityPoolCollateralLedger collateralLedger, uint248 universeId, uint64 collateralStateId, IQuestionLedger pool) external view returns (uint128 rate, uint48 stop) {
		uint256 questionId = pool.questionId();
		if (address(pool.escalationGame()) != address(0)) return (0, 0);
		(SecurityPoolReporterLedger.Question memory reporter, ) = poolRoot.reporters().question(universeId, questionId);
		if (reporter.sourceGame != address(0)) return (0, 0);
		require(collateralStateId != 0, 'Unknown settlement universe');
		uint48 feeTime = collateralLedger.feeTimestamp(collateralStateId);
		(SecurityPoolCollateralLedger.WeightedQuestion memory question, ) = collateralLedger.scaledQuestion(collateralStateId, questionId);
		if (question.finalAfter != 0) return (0, 0);
		(uint128 perSecond, uint256 spendable) = SecurityPoolFeePolicy.stream(question.principalUnits, poolRoot.annualFeeBps(), poolRoot.resolutionFeePeriod(), collateralLedger.scaledAvailableFeeBudget(collateralStateId, questionId));
		return collateralLedger.normalizeFeeStream(perSecond, type(uint48).max, feeTime, spendable);
	}
}
