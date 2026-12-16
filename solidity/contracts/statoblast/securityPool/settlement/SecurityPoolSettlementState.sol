// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolPersistentMap } from '../commitments/SecurityPoolPersistentMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { SecurityPoolFrozenHistory } from '../commitments/SecurityPoolFrozenHistory.sol';

/// @dev A weight in the collateral state's claim basket. Its cash value depends on the collateral state index.
type ClaimUnits is uint256;

/// @dev Raw collateral multiplied by 1e9, net of any fractional fees owed by the collateral state.
type ScaledNetCash is uint256;

/// @dev Finality and the collateral state cursor use pool time. Fee schedules use native
/// time. Only the collateral state's offset can translate a pool checkpoint to fee time.
type PoolTime is uint48;
type FeeTime is uint48;

/// @dev Shared settlement types and storage; accounting behavior remains in the collateral ledger.
abstract contract SecurityPoolSettlementState {
	uint64 public lastCollateralStateId;
	uint64 public lastFrozenStateId;
	uint64 internal lastQuestionStateId;
	uint64 internal lastFeeModeId;
	SecurityPoolPersistentMap.Store internal tree;
	SecurityPoolMaturityMap.Store internal maturities;
	SecurityPoolQuestionMap.Store internal questionMap;
	SecurityPoolFrozenHistory.Store internal frozenHistory;

	bool internal constant INCREASE_BALANCE = true;
	bool internal constant DECREASE_BALANCE = false;
	// rawCash is a liability backed by settlement custody; units allocate that cash.
	// Only a fully cash-backed collateral state accrues fees. Finality uses security pool time.
	struct UniverseCollateralState {
		uint256 rawCash;
		uint256 units;
		uint256 escrowedFees;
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

	// scaledQuestion() and all collateral state mutations use full-precision weights.
	// In both views feeStart and feeEnd use native time and finalAfter uses pool time.
	struct WeightedQuestion {
		uint256 units;
		uint256 outcomeSupplyAttoShares;
		uint48 finalAfter;
		bool resolutionFeeCharged;
		uint256 unitsPerSecond;
		uint48 feeStart;
		uint48 feeEnd;
		ClaimUnits principalUnits;
	}

	// question() rounds weight up to whole units. Principal is raw collateral
	// rounded up, while the rate is raw collateral * 1e9 per second rounded down.
	struct Question {
		uint256 wholeUnits;
		uint256 outcomeSupplyAttoShares;
		uint48 finalAfter;
		bool resolutionFeeCharged;
		uint256 scaledFeeCashPerSecond;
		uint48 feeStart;
		uint48 feeEnd;
		uint256 feePrincipalCash;
	}

	struct FundingTarget {
		uint256 numerator;
		uint256 denominator;
	}

	/// @dev The one reserve holding claims that matured while their collateral state was underfunded, with the
	/// par target they left at. A donation restores it together with the active basket.
	struct RepairableReserve {
		uint64 frozenStateId;
		FundingTarget target;
	}

	struct FrozenCollateralState {
		uint256 rawCash;
		uint256 units;
		uint64 sourceStateId;
	}

	struct FeeMode {
		uint256 fundedSeconds;
		uint48 nativeTimestamp;
		bool funded;
	}

	mapping(uint64 => UniverseCollateralState) public collateralStates;
	mapping(uint64 => FrozenCollateralState) public frozenStates;
	struct StoredQuestionState {
		WeightedQuestion question;
		uint64 frozenStateId;
	}
	mapping(uint64 => StoredQuestionState) internal questionStates;
	mapping(uint64 => FeeMode) internal feeModes;
	mapping(uint64 => uint256) internal feeRemainders;
	mapping(uint64 => FundingTarget) internal fundingTargets;
	mapping(uint64 => RepairableReserve) internal repairableReserves;
}
