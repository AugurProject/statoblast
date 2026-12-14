// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState, ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath as SettlementMath } from './SecurityPoolSettlementMath.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { SecurityPoolFrozenHistory } from '../commitments/SecurityPoolFrozenHistory.sol';

/// @dev Owns question snapshots and the mapping from a deadline to a reserve.
/// The book moves backing. This index determines which claims it must move.
///
/// At pool time T past the child floor, newly mature weight equals
/// prefix(T - 1) minus finalizedUnitsPrefix. Equality is still pending.
/// An individual freeze removes its entry. A bulk freeze advances the watermark
/// and records the reserve covering that deadline range. Frozen burns leave
/// both indexes alone. Fork children inherit the roots and watermark together.
abstract contract SecurityPoolFinality is SecurityPoolSettlementState {
	using SecurityPoolMaturityMap for SecurityPoolMaturityMap.Store;
	using SecurityPoolQuestionMap for SecurityPoolQuestionMap.Store;
	using SecurityPoolFrozenHistory for SecurityPoolFrozenHistory.Store;

	function _isMature(Book storage book, uint48 deadline, uint48 securityPoolTimestamp) internal view returns (bool) {
		return deadline != 0 && deadline < securityPoolTimestamp && book.minimumFinalAfter < securityPoolTimestamp;
	}

	function _takeMaturedWeight(Book storage book, uint48 securityPoolTimestamp) internal returns (ClaimUnits) {
		if (securityPoolTimestamp <= book.minimumFinalAfter) return ClaimUnits.wrap(0);
		(uint256 prefix, ) = maturities.prefix(book.finalityRoot, securityPoolTimestamp - 1);
		uint256 units;
		// Only pending deadlines can change. All newly matured scheduled units
		// fit the live book, so a modular prefix difference is their exact amount.
		unchecked {
			units = prefix - book.finalizedUnitsPrefix;
		}
		book.finalizedUnitsPrefix = prefix;
		return ClaimUnits.wrap(units);
	}

	function _recordBulkFreeze(Book storage book, uint48 securityPoolTimestamp, uint64 frozenBookId) internal {
		book.frozenRoot = frozenHistory.append(book.frozenRoot, securityPoolTimestamp - 1, frozenBookId);
	}

	function _snapshot(Book storage book, uint256 questionId) internal view returns (StoredQuestionState storage) {
		return questionStates[uint64(questionMap.get(book.questionRoot, questionId))];
	}

	function _frozenBookId(Book storage book, StoredQuestionState storage stored) internal view returns (uint64) {
		uint64 frozenBookId = stored.frozenBookId;
		if (frozenBookId != 0 || stored.question.finalAfter == 0) return frozenBookId;
		return uint64(frozenHistory.ceiling(book.frozenRoot, stored.question.finalAfter));
	}

	/// @dev Scheduled questions no longer accrue fees, so stored units match
	/// the index. MaturityMap ignores deadline zero and accepts modular deltas.
	function _updateDeadline(uint64 root, WeightedQuestion storage previous, WeightedQuestion memory next, bool freezing) private returns (uint64) {
		unchecked {
			if (freezing) return maturities.add(root, previous.finalAfter, 0 - previous.units, 0);
			if (previous.finalAfter == next.finalAfter)
				return maturities.add(root, next.finalAfter, next.units - previous.units, 0);
			uint64 removed = maturities.add(root, previous.finalAfter, 0 - previous.units, 0);
			return maturities.add(removed, next.finalAfter, next.units, 0);
		}
	}

	/// @dev Publish a new immutable snapshot. Fork siblings keep the previous root.
	function _storeQuestion(uint64 bookId, uint256 questionId, WeightedQuestion memory state, uint64 frozenBookId) internal {
		Book storage book = books[bookId];
		StoredQuestionState storage stored = _snapshot(book, questionId);
		// Individual freezes remove the weight here. Bulk freezes leave it in
		// the tree and advance finalizedUnitsPrefix. Neither changes on later burns.
		if (_frozenBookId(book, stored) == 0)
			book.finalityRoot = _updateDeadline(book.finalityRoot, stored.question, state, frozenBookId != 0);
		uint64 stateId = ++lastQuestionStateId;
		questionStates[stateId] = StoredQuestionState({question: state, frozenBookId: frozenBookId == 0 ? stored.frozenBookId : frozenBookId});
		book.questionRoot = questionMap.set(book.questionRoot, questionId, stateId);
	}

	function _quoteFrozen(uint64 bookId, uint64 frozenBookId, WeightedQuestion memory state, uint256 outcomeShares) internal view returns (uint256 cash, uint256 unitsBurned) {
		uint256 burned = ClaimUnits.unwrap(SettlementMath.redemptionUnits(state, outcomeShares));
		FrozenBook storage frozen = frozenBooks[frozenBookId];
		if (frozen.sourceBookId != bookId) return (0, 0);
		cash = SettlementMath.cashForUnits(frozen.rawCash, frozen.units, 0, burned);
		unitsBurned = SettlementMath.wholeUnits(burned);
	}

	function _redeemFrozen(uint64 bookId, uint64 frozenBookId, ClaimUnits burned) internal returns (uint256 cash) {
		uint256 unitsBurned = ClaimUnits.unwrap(burned);
		FrozenBook storage frozen = frozenBooks[frozenBookId];
		require(frozen.sourceBookId == bookId, 'Use source final claim');
		cash = SettlementMath.cashForUnits(frozen.rawCash, frozen.units, 0, unitsBurned);
		frozen.rawCash -= cash;
		frozen.units -= unitsBurned;
	}
}
