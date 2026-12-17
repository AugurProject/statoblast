// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState, ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { SecurityPoolFrozenHistory } from '../commitments/SecurityPoolFrozenHistory.sol';

/// @dev Owns question snapshots and the mapping from a deadline to a reserve.
/// The claim ledger moves backing. This index determines which claims it must move.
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

	function _isMature(UniverseCollateralState storage collateralState, uint48 deadline, uint48 securityPoolTimestamp) internal view returns (bool) {
		return deadline != 0 && deadline < securityPoolTimestamp && collateralState.minimumFinalAfter < securityPoolTimestamp;
	}

	/// @dev Weight that is final but still active, and the watermark that would record its reservation.
	function _maturedWeight(UniverseCollateralState storage collateralState, uint48 securityPoolTimestamp) internal view returns (ClaimUnits, uint256 prefix) {
		if (securityPoolTimestamp <= collateralState.minimumFinalAfter) return (ClaimUnits.wrap(0), collateralState.finalizedUnitsPrefix);
		(prefix, ) = maturities.prefix(collateralState.finalityRoot, securityPoolTimestamp - 1);
		uint256 units;
		// Only pending deadlines can change. All newly matured scheduled units
		// fit the live collateral state, so a modular prefix difference is their exact amount.
		unchecked {
			units = prefix - collateralState.finalizedUnitsPrefix;
		}
		return (ClaimUnits.wrap(units), prefix);
	}

	function _takeMaturedWeight(UniverseCollateralState storage collateralState, uint48 securityPoolTimestamp) internal returns (ClaimUnits units) {
		(units, collateralState.finalizedUnitsPrefix) = _maturedWeight(collateralState, securityPoolTimestamp);
	}

	function _recordBulkFreeze(UniverseCollateralState storage collateralState, uint48 securityPoolTimestamp, uint64 frozenStateId) internal {
		collateralState.frozenRoot = frozenHistory.append(collateralState.frozenRoot, securityPoolTimestamp - 1, frozenStateId);
	}

	function _snapshot(UniverseCollateralState storage collateralState, uint256 questionId) internal view returns (StoredQuestionState storage) {
		return questionStates[uint64(questionMap.get(collateralState.questionRoot, questionId))];
	}

	function _frozenStateId(UniverseCollateralState storage collateralState, StoredQuestionState storage stored) internal view returns (uint64) {
		uint64 frozenStateId = stored.frozenStateId;
		if (frozenStateId != 0 || stored.question.finalAfter == 0) return frozenStateId;
		return uint64(frozenHistory.ceiling(collateralState.frozenRoot, stored.question.finalAfter));
	}

	/// @dev Scheduled questions no longer accrue fees, so stored units match
	/// the index. MaturityMap ignores deadline zero and accepts modular deltas.
	function _updateDeadline(uint64 root, WeightedQuestion storage previous, WeightedQuestion memory next, bool freezing) private returns (uint64) {
		unchecked {
			if (freezing) return maturities.add(root, previous.finalAfter, 0 - previous.units, 0);
			if (previous.finalAfter == next.finalAfter) return maturities.add(root, next.finalAfter, next.units - previous.units, 0);
			uint64 removed = maturities.add(root, previous.finalAfter, 0 - previous.units, 0);
			return maturities.add(removed, next.finalAfter, next.units, 0);
		}
	}

	/// @dev Publish a new immutable snapshot. Fork siblings keep the previous root.
	function _storeQuestion(uint64 collateralStateId, uint256 questionId, WeightedQuestion memory state, uint64 frozenStateId) internal {
		UniverseCollateralState storage collateralState = collateralStates[collateralStateId];
		StoredQuestionState storage stored = _snapshot(collateralState, questionId);
		// Individual freezes remove the weight here. Bulk freezes leave it in
		// the tree and advance finalizedUnitsPrefix. Neither changes on later burns.
		if (_frozenStateId(collateralState, stored) == 0) collateralState.finalityRoot = _updateDeadline(collateralState.finalityRoot, stored.question, state, frozenStateId != 0);
		uint64 stateId = ++lastQuestionStateId;
		questionStates[stateId] = StoredQuestionState({ question: state, frozenStateId: frozenStateId == 0 ? stored.frozenStateId : frozenStateId });
		collateralState.questionRoot = questionMap.set(collateralState.questionRoot, questionId, stateId);
	}

	enum ClaimSource {
		Active,
		Mature,
		LocalReserve,
		AncestorReserve,
		Sealed
	}

	/// @dev Resolve ownership before pricing. A seal closes only active claims.
	/// A zero-weight mature question has no reserve but still loses fork migration.
	function _resolveClaim(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint64 frozenStateId, uint48 deadline, uint48 timestamp) internal view returns (ClaimSource) {
		if (frozenStateId != 0) return frozenStates[frozenStateId].sourceStateId == collateralStateId ? ClaimSource.LocalReserve : ClaimSource.AncestorReserve;
		if (_isMature(collateralState, deadline, collateralState.isSealed ? collateralState.securityPoolTimestamp : timestamp)) return ClaimSource.Mature;
		return collateralState.isSealed ? ClaimSource.Sealed : ClaimSource.Active;
	}
}
