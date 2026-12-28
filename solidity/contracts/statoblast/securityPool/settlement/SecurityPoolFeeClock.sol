// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState, ClaimUnits, PoolTime, FeeTime } from './SecurityPoolSettlementState.sol';
import { SecurityPoolPersistentMap } from '../commitments/SecurityPoolPersistentMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';

/// @dev Two views of the same charge. The claim ledger burns the sum of stream weights
/// once per funded interval. Each question catches up lazily from the history
/// of funded seconds. Neither calculation transfers collateral or moves time.
///
/// Pool time orders checkpoints and finality. Adding feeTimeOffset maps it to
/// native time, where stream ends are fixed. A fork can increase the offset
/// while paused. Insufficient backing stops funded seconds,
/// but the calendar keeps advancing. Expired streams cannot charge on resume.
///
/// Example with an initial offset of zero. A cash shortfall pauses fees at 110.
/// A fork seals at 130. A fully funded child resumes with fee time 200 at pool
/// time 130. A stream running from 100 to 205 earns 10 + 5 seconds through
/// pool time 135. A finality deadline of 135 still waits until 136. Paying an
/// underfunded child's deficit resumes fees in the same way, without a fork.
///
/// Checkpoint before changing any rate or funding mode. That leaves exactly
/// one mode and one schedule to integrate between the old and new checkpoints.
abstract contract SecurityPoolFeeClock is SecurityPoolSettlementState {
	using SecurityPoolPersistentMap for SecurityPoolPersistentMap.Store;
	using SecurityPoolMaturityMap for SecurityPoolMaturityMap.Store;

	/// @notice Exclusive bound of every fee-stream end (about year 2242). Streams stop charging after it.
	uint48 public constant FEE_END_LIMIT = uint48(1) << 33;
	/// @notice Fee-stream ends round down to a multiple of this bucket duration in seconds.
	/// @dev The largest bucket number is (FEE_END_LIMIT - 1) / feeEndGranularity.
	/// The production daily cadence has at most 17 branch levels.
	uint48 public immutable feeEndGranularity;

	/// @dev One implementation serves every claim ledger clone; `endGranularity` is shared by all of them.
	constructor(uint48 endGranularity) {
		require(endGranularity != 0 && endGranularity <= FEE_END_LIMIT >> 1, 'Invalid fee end granularity');
		feeEndGranularity = endGranularity;
	}

	struct FeeWindow {
		FeeTime nativeEnd;
		bool funded;
		ClaimUnits aggregateCharge;
	}

	function _feeWindow(UniverseCollateralState storage collateralState, PoolTime throughPoolTime) internal view returns (FeeWindow memory window) {
		FeeTime start = _feeTimestamp(collateralState);
		window.nativeEnd = _feeTimeAt(collateralState, throughPoolTime);
		if (FeeTime.unwrap(window.nativeEnd) <= FeeTime.unwrap(start) || !_fundedAt(collateralState, start)) return window;
		window.funded = true;
		window.aggregateCharge = ClaimUnits.wrap(_feeIntegral(collateralState, window.nativeEnd) - _feeIntegral(collateralState, start));
	}

	function _fundedAt(UniverseCollateralState storage collateralState, FeeTime nativeTime) internal view returns (bool) {
		return feeModes[uint64(tree.floor(collateralState.feeModeRoot, FeeTime.unwrap(nativeTime)))].funded;
	}

	/// @dev Project the question’s share of aggregate fees. Only funded seconds consume weight.
	/// Reads and previews both update a memory copy through the requested native time.
	/// Aggregate fees belong to the collateral state, so this never debits backing again.
	function _materializeFees(UniverseCollateralState storage collateralState, WeightedQuestion memory state, FeeTime through) internal view {
		if (state.unitsPerSecond == 0) return;
		uint48 feeClockTimestamp = FeeTime.unwrap(through);
		uint48 end = feeClockTimestamp < state.feeEnd ? feeClockTimestamp : state.feeEnd;
		if (end > state.feeStart) state.units -= state.unitsPerSecond * (_fundedSeconds(collateralState, FeeTime.wrap(end)) - _fundedSeconds(collateralState, FeeTime.wrap(state.feeStart)));
		state.feeStart = feeClockTimestamp;
	}

	/// @dev Sum rate * min(timestamp, end) over scheduled streams. Subtract two readings
	/// on the same schedule to obtain the weight accrued between checkpoints.
	function _feeIntegral(UniverseCollateralState storage collateralState, FeeTime timestamp) private view returns (uint256) {
		uint48 nativeTimestamp = FeeTime.unwrap(timestamp);
		(uint256 endedRate, uint256 weightedEnds) = maturities.prefix(collateralState.feeRateRoot, nativeTimestamp / feeEndGranularity);
		return (maturities.total(collateralState.feeRateRoot) - endedRate) * nativeTimestamp + weightedEnds;
	}

	/// @dev Keys are bucket numbers; units are rates and corrections are rate * end in native seconds.
	/// Normalized ends are positive multiples of feeEndGranularity, so every key is nonzero and every
	/// stream in a bucket shares its end. Residues cannot wrap: each bucket rate and the rate total stay
	/// at most uint208.max, and every end is below 2^33, so the end-weighted total stays below 2^241.
	function _changeFeeRate(uint64 collateralStateId, uint48 end, uint256 rate, bool increase) internal {
		if (rate == 0) return;
		uint256 weighted = rate * end;
		unchecked {
			_addFeeRate(collateralStateId, end / feeEndGranularity, increase ? rate : 0 - rate, increase ? weighted : 0 - weighted);
		}
	}

	function _addFeeRate(uint64 collateralStateId, uint48 key, uint256 units, uint256 correction) private {
		UniverseCollateralState storage collateralState = collateralStates[collateralStateId];
		uint64 root = maturities.add(collateralState.feeRateRoot, key, units, correction);
		(uint256 bucketRate, ) = maturities.get(root, key);
		require(bucketRate <= type(uint208).max && maturities.total(root) <= type(uint208).max, 'Aggregate fee rate overflow');
		collateralState.feeRateRoot = root;
	}

	function _fundedSeconds(UniverseCollateralState storage collateralState, FeeTime timestamp) private view returns (uint256) {
		uint48 nativeTimestamp = FeeTime.unwrap(timestamp);
		uint64 modeId = uint64(tree.floor(collateralState.feeModeRoot, nativeTimestamp));
		// Creation seeds the history; inherited histories and monotonic clocks keep both callers within it.
		FeeMode storage mode = feeModes[modeId];
		return mode.fundedSeconds + (mode.funded ? nativeTimestamp - mode.nativeTimestamp : 0);
	}

	function _setFeeMode(UniverseCollateralState storage collateralState, bool funded) internal {
		FeeTime nowFeeTime = _feeTimestamp(collateralState);
		uint48 feeClockTimestamp = FeeTime.unwrap(nowFeeTime);
		uint256 elapsed = collateralState.feeModeRoot == 0 ? 0 : _fundedSeconds(collateralState, nowFeeTime);
		feeModes[++lastFeeModeId] = FeeMode(elapsed, feeClockTimestamp, funded);
		collateralState.feeModeRoot = tree.set(collateralState.feeModeRoot, feeClockTimestamp, lastFeeModeId);
	}

	function _feeTimestamp(UniverseCollateralState storage collateralState) internal view returns (FeeTime) {
		return _feeTimeAt(collateralState, PoolTime.wrap(collateralState.securityPoolTimestamp));
	}

	function _feeTimeAt(UniverseCollateralState storage collateralState, PoolTime timestamp) private view returns (FeeTime) {
		return FeeTime.wrap(PoolTime.unwrap(timestamp) + collateralState.feeTimeOffset);
	}
}
