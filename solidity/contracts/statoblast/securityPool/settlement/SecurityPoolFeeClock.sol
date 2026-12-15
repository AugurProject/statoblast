// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState, ClaimUnits, PoolTime, FeeTime } from './SecurityPoolSettlementState.sol';
import { SecurityPoolPersistentMap } from '../commitments/SecurityPoolPersistentMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';

/// @dev Two views of the same charge. The book burns the sum of stream weights
/// once per funded interval. Each question catches up lazily from the history
/// of funded seconds. Neither calculation transfers collateral or moves time.
///
/// Pool time orders checkpoints and finality. Adding feeTimeOffset maps it to
/// native time, where stream ends are fixed. A fork can increase the offset
/// while paused. Insufficient backing stops funded seconds,
/// but the calendar keeps advancing. Expired streams cannot charge on resume.
///
/// Example with an initial offset of zero. A cash shortfall pauses fees at 110.
/// Funding returns at 120. A fork seals at 130. The child resumes with fee time 200
/// at pool time 130. A stream running from 100 to 205 earns 10 + 10 + 5 seconds
/// through pool time 135. A finality deadline of 135 still waits until 136.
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

	/// @dev One implementation serves every book clone; `endGranularity` is shared by all of them.
	constructor(uint48 endGranularity) {
		require(endGranularity != 0 && endGranularity <= FEE_END_LIMIT >> 1, 'Invalid fee end granularity');
		feeEndGranularity = endGranularity;
	}

	struct FeeWindow {
		FeeTime nativeEnd;
		bool funded;
		ClaimUnits aggregateCharge;
	}

	function _feeWindow(Book storage settlementLedger, PoolTime throughPoolTime) internal view returns (FeeWindow memory window) {
		FeeTime start = _feeTimestamp(settlementLedger);
		window.nativeEnd = _feeTimeAt(settlementLedger, throughPoolTime);
		if (FeeTime.unwrap(window.nativeEnd) <= FeeTime.unwrap(start) || !_fundedAt(settlementLedger, start)) return window;
		window.funded = true;
		window.aggregateCharge = ClaimUnits.wrap(_feeIntegral(settlementLedger, window.nativeEnd) - _feeIntegral(settlementLedger, start));
	}

	function _fundedAt(Book storage settlementLedger, FeeTime nativeTime) internal view returns (bool) {
		return feeModes[uint64(tree.floor(settlementLedger.feeModeRoot, FeeTime.unwrap(nativeTime)))].funded;
	}

	/// @dev Project the question’s share of aggregate fees. Only funded seconds consume weight.
	/// Reads and previews both update a memory copy through the requested native time.
	/// Aggregate fees belong to the book, so this never debits backing again.
	function _materializeFees(Book storage settlementLedger, WeightedQuestion memory state, FeeTime through) internal view {
		if (state.unitsPerSecond == 0) return;
		uint48 feeClockTimestamp = FeeTime.unwrap(through);
		uint48 end = feeClockTimestamp < state.feeEnd ? feeClockTimestamp : state.feeEnd;
		if (end > state.feeStart) state.units -= state.unitsPerSecond * (_fundedSeconds(settlementLedger, FeeTime.wrap(end)) - _fundedSeconds(settlementLedger, FeeTime.wrap(state.feeStart)));
		state.feeStart = feeClockTimestamp;
	}

	/// @dev Sum rate * min(timestamp, end) over scheduled streams. Subtract two readings
	/// on the same schedule to obtain the weight accrued between checkpoints.
	function _feeIntegral(Book storage settlementLedger, FeeTime timestamp) private view returns (uint256) {
		uint48 nativeTimestamp = FeeTime.unwrap(timestamp);
		(uint256 endedRate, uint256 weightedEnds) = maturities.prefix(settlementLedger.feeRateRoot, nativeTimestamp / feeEndGranularity);
		return (maturities.total(settlementLedger.feeRateRoot) - endedRate) * nativeTimestamp + weightedEnds;
	}

	/// @dev Keys are bucket numbers; units are rates and corrections are rate * end in native seconds.
	/// Normalized ends are positive multiples of feeEndGranularity, so every key is nonzero and every
	/// stream in a bucket shares its end. Residues cannot wrap: each bucket rate and the rate total stay
	/// at most uint208.max, and every end is below 2^33, so the end-weighted total stays below 2^241.
	function _changeFeeRate(uint64 settlementId, uint48 end, uint256 rate, bool increase) internal {
		if (rate == 0) return;
		uint256 weighted = rate * end;
		unchecked {
			_addFeeRate(settlementId, end / feeEndGranularity, increase ? rate : 0 - rate, increase ? weighted : 0 - weighted);
		}
	}

	function _addFeeRate(uint64 settlementId, uint48 key, uint256 units, uint256 correction) private {
		Book storage settlementLedger = books[settlementId];
		uint64 root = maturities.add(settlementLedger.feeRateRoot, key, units, correction);
		(uint256 bucketRate, ) = maturities.get(root, key);
		require(bucketRate <= type(uint208).max && maturities.total(root) <= type(uint208).max, 'Aggregate fee rate overflow');
		settlementLedger.feeRateRoot = root;
	}

	function _fundedSeconds(Book storage settlementLedger, FeeTime timestamp) private view returns (uint256) {
		uint48 nativeTimestamp = FeeTime.unwrap(timestamp);
		uint64 modeId = uint64(tree.floor(settlementLedger.feeModeRoot, nativeTimestamp));
		// Creation seeds the history; inherited histories and monotonic clocks keep both callers within it.
		FeeMode storage mode = feeModes[modeId];
		return mode.fundedSeconds + (mode.funded ? nativeTimestamp - mode.nativeTimestamp : 0);
	}

	function _setFeeMode(Book storage settlementLedger, bool funded) internal {
		FeeTime nowFeeTime = _feeTimestamp(settlementLedger);
		uint48 feeClockTimestamp = FeeTime.unwrap(nowFeeTime);
		uint256 elapsed = settlementLedger.feeModeRoot == 0 ? 0 : _fundedSeconds(settlementLedger, nowFeeTime);
		feeModes[++lastFeeModeId] = FeeMode(elapsed, feeClockTimestamp, funded);
		settlementLedger.feeModeRoot = tree.set(settlementLedger.feeModeRoot, feeClockTimestamp, lastFeeModeId);
	}

	function _feeTimestamp(Book storage settlementLedger) internal view returns (FeeTime) {
		return _feeTimeAt(settlementLedger, PoolTime.wrap(settlementLedger.securityPoolTimestamp));
	}

	function _feeTimeAt(Book storage settlementLedger, PoolTime timestamp) private view returns (FeeTime) {
		return FeeTime.wrap(PoolTime.unwrap(timestamp) + settlementLedger.feeTimeOffset);
	}
}
