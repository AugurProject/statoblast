// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SharedPoolPriceFeed } from '../../oracle/SharedPoolPriceFeed.sol';
import { SecurityPoolReporterLedger } from '../reporting/SecurityPoolReporterLedger.sol';
import { SecurityPoolFeePolicy } from './SecurityPoolFeePolicy.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { SecurityPoolCapitalLedger } from '../capital/SecurityPoolCapitalLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolSettlementBook } from './SecurityPoolSettlementBook.sol';

/// @notice Shared read-only rules for purchases and holding fees.
/// @dev Settlement supplies its own bindings and book ID on every call. No caller
/// can submit a computed quote or capacity to a settlement write.
contract SecurityPoolSettlementPolicy {
	function purchaseQuote(ISecurityPool poolRoot, SecurityPoolSettlementBook ledger, uint64 bookId, uint256 questionId, uint256 cash) external view returns (uint256 fee) {
		uint256 principalCash = ledger.quoteMintPrincipal(bookId, questionId, cash);
		fee = SecurityPoolFeePolicy.purchase(cash, principalCash, poolRoot.annualFeeBps(), poolRoot.purchaseFeePeriod(), poolRoot.minimumPurchaseFeeAttoEth());
	}

	function availableMintCapacity(ISecurityPool poolRoot, SecurityPoolSettlementBook book, uint64 bookId, uint248 universeId) external view returns (uint256) {
		ISecurityPoolForkCoordinator coordinator = poolRoot.forkController();
		if (address(coordinator) == address(0) || !coordinator.isReady(universeId)) return 0;
		SecurityPoolCapitalLedger capital = poolRoot.capitalLedger(universeId);
		if (capital.zoltar().getForkTime(universeId) != 0 || !capital.isPriceValid()) return 0;
		require(bookId != 0, 'Unknown settlement universe');
		if (!book.isCashFunded(bookId)) return 0;
		uint256 price = SharedPoolPriceFeed(poolRoot.priceFeed(universeId)).mintPrice();
		if (price == 0) return 0;
		uint256 active = capital.commitmentIndex().eligibleActiveCommitment(price);
		uint256 demand = capital.demandAttoEth();
		return active > demand ? active - demand : 0;
	}

	function feeStream(ISecurityPool poolRoot, SecurityPoolSettlementBook book, uint248 universeId, uint64 bookId, IQuestionLedger pool) external view returns (uint128 rate, uint48 stop) {
		uint256 questionId = pool.questionId();
		if (address(pool.escalationGame()) != address(0)) return (0, 0);
		(SecurityPoolReporterLedger.Question memory reporter, ) = poolRoot.reporters().question(universeId, questionId);
		if (reporter.sourceGame != address(0)) return (0, 0);
		require(bookId != 0, 'Unknown settlement universe');
		uint48 feeTime = book.feeTimestamp(bookId);
		(SecurityPoolSettlementBook.WeightedQuestion memory question, ) = book.scaledQuestion(bookId, questionId);
		if (question.finalAfter != 0) return (0, 0);
		(uint128 perSecond, uint256 spendable) = SecurityPoolFeePolicy.stream(question.principalUnits, poolRoot.annualFeeBps(), poolRoot.resolutionFeePeriod(), book.scaledAvailableFeeBudget(bookId, questionId));
		return book.normalizeFeeStream(perSecond, type(uint48).max, feeTime, spendable);
	}
}
