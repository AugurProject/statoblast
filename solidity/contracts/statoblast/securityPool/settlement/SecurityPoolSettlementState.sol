// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolPersistentMap } from '../commitments/SecurityPoolPersistentMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { SecurityPoolFrozenHistory } from '../commitments/SecurityPoolFrozenHistory.sol';

/// @dev A weight in the book's claim basket. Its cash value depends on the book index.
type ClaimUnits is uint256;

/// @dev Raw collateral multiplied by 1e9, net of any fractional fees owed by the book.
type ScaledNetCash is uint256;

/// @dev Shared settlement types and storage; accounting behavior remains in the book.
abstract contract SecurityPoolSettlementState {
	using SecurityPoolFrozenHistory for SecurityPoolFrozenHistory.Store;
	uint64 public lastBookId;
	uint64 public lastFrozenBookId;
	uint64 internal lastQuestionStateId;
	uint64 internal lastFeeModeId;
	SecurityPoolPersistentMap.Store internal tree;
	SecurityPoolMaturityMap.Store internal maturities;
	SecurityPoolQuestionMap.Store internal questionMap;
	SecurityPoolFrozenHistory.Store internal frozenHistory;

	bool internal constant INCREASE_BALANCE = true;
	bool internal constant DECREASE_BALANCE = false;
	// cashAttoEth is a liability backed by settlement custody; units allocate that cash.
	// Only a fully cash-backed book accrues fees. Finality uses security pool time.
	struct Book {
		uint256 cashAttoEth;
		uint256 units;
		uint256 feeCashAttoEth;
		uint64 questionRoot;
		uint64 finalityRoot;
		uint64 frozenRoot;
		uint48 securityPoolTimestamp;
		bool isSealed;
		uint64 feeRateRoot;
		uint64 feeModeRoot;
		bool feesEnabled;
		uint48 minimumFinalAfter;
		uint48 feeTimeOffset;
		uint256 finalizedUnitsPrefix;
	}

	// Only this record can enter book mutations. Both principal and rate are
	// claim weights. No collateral conversion takes place on a storage write.
	struct WeightedQuestion {
		uint256 units;
		uint256 outcomeSupplyAttoShares;
		uint48 finalAfter;
		bool resolutionFeeCharged;
		uint256 unitsPerSecond;
		uint48 feeStart;
		uint48 feeEnd;
		ClaimUnits principal;
	}

	// Read-only ABI tuple. Neither view can be written back as a WeightedQuestion.
	// Field                    Storage / scaledQuestion     question() via cashView
	// units                    claim weight                ceil(weight / 1e9)
	// feePrincipalAttoEth      principal weight            raw collateral, rounded up
	// feeRateAttoEthPerSecond  weight per second           raw collateral * 1e9/s, rounded down
	// Supply stays in attoShares in both views. feeStart and feeEnd use native time.
	// finalAfter uses pool time. Children inherit the one-time resolution fee flag.
	struct Question {
		uint256 units;
		uint256 outcomeSupplyAttoShares;
		uint48 finalAfter;
		bool resolutionFeeCharged;
		uint256 feeRateAttoEthPerSecond;
		uint48 feeStart;
		uint48 feeEnd;
		uint256 feePrincipalAttoEth;
	}

	struct FundingTarget {
		uint256 numerator;
		uint256 denominator;
	}

	struct FrozenBook {
		uint256 cashAttoEth;
		uint256 units;
		uint64 sourceBookId;
	}

	struct FeeMode {
		uint256 fundedSeconds;
		uint48 nativeTimestamp;
		bool funded;
	}

	mapping(uint64 => Book) public books;
	mapping(uint64 => FrozenBook) public frozenBooks;
	struct StoredQuestionState {
		WeightedQuestion question;
		uint64 frozenBookId;
	}
	mapping(uint64 => StoredQuestionState) internal questionStates;
	mapping(uint64 => FeeMode) internal feeModes;
	mapping(uint64 => uint256) internal feeRemainders;
	mapping(uint64 => FundingTarget) internal fundingTargets;

	function _frozenBookId(Book storage book, StoredQuestionState storage stored) internal view returns (uint64) {
		uint64 frozenBookId = stored.frozenBookId;
		if (frozenBookId != 0 || stored.question.finalAfter == 0) return frozenBookId;
		return uint64(frozenHistory.ceiling(book.frozenRoot, stored.question.finalAfter));
	}
}
