// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { PURCHASE_FEE_SCHEDULE, RESOLUTION_FEE_SCHEDULE } from '../../interfaces/ICapitalAccounting.sol';
import { CheckedCast } from '../../../CheckedCast.sol';

import { SecurityPoolCapitalModule } from './SecurityPoolCapitalModule.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';

/// @notice Exact vesting of independently funded collateral fee budgets.
/// @dev Tracks raw collateral without holding or transferring it. Purchase and resolution schedules each use a fixed
/// duration and retain exact rate/integral numerators until release. Both share one checkpoint time;
/// later funding cannot accelerate existing streams, and no operation scans individual streams.
contract SecurityPoolCapitalFeeStreams is SecurityPoolCapitalModule {
	uint256 private constant BINDING_WORDS = 3;
	uint8 private constant FEE_PERIODS_BINDING_INDEX = 1;
	uint8 public constant PURCHASE_FEES = PURCHASE_FEE_SCHEDULE;
	uint8 public constant RESOLUTION_FEES = RESOLUTION_FEE_SCHEDULE;
	uint256 private constant MAX_TIMESTAMP = type(uint48).max;
	uint256 private constant MAX_OUTSTANDING = type(uint128).max;
	uint48 public releasedThrough;

	// Each entry sums all deposits expiring at or before end. At time t,
	// expired deposits contribute amount * end and live ones amount * t.
	// Subtract accountedIntegral (starts plus prior payouts * duration)
	// before dividing by duration so fractional earnings survive checkpoints.
	struct Expiry {
		uint48 end;
		uint256 cumulativeFees;
		uint256 cumulativeFeesTimesEnd;
	}
	struct Schedule {
		uint48 lastExpiryId;
		uint48 releasedExpiryId;
		uint256 outstandingCollateral;
		uint256 accountedIntegral;
		mapping(uint48 => Expiry) expiries;
	}
	Schedule[2] private schedules;

	/// @dev A fee streams clone binds, as ABI words in this order: its capital ledger, the purchase-fee
	/// period and the resolution-fee period, which are the security pool's and are validated there.
	function _bindingWords() internal pure override returns (uint256) {
		return BINDING_WORDS;
	}

	/// @dev The bound capital ledger initializes its fresh clone once, in the transaction
	/// that creates it. Fees accrue from creation.
	function initialize() external onlyCapitalLedger {
		require(releasedThrough == 0, 'Fee streams initialized');
		(uint48 purchase, uint48 resolution) = _durations();
		require(purchase != 0 && resolution != 0, 'Invalid fee duration');
		releasedThrough = CheckedCast.toUint48(block.timestamp);
	}

	/// @notice The period over which every stream of schedule `kind` vests.
	function rewardDuration(uint8 kind) public view returns (uint48) {
		return uint48(SecurityPoolBoundClones.word(FEE_PERIODS_BINDING_INDEX + kind, BINDING_WORDS));
	}

	function _durations() private view returns (uint48, uint48) {
		(uint256 purchase, uint256 resolution) = SecurityPoolBoundClones.wordPair(FEE_PERIODS_BINDING_INDEX, BINDING_WORDS);
		return (uint48(purchase), uint48(resolution));
	}

	/// @notice Unvested and unclaimed raw collateral in this schedule.
	function outstandingEth(uint8 kind) external view returns (uint256) {
		return schedules[kind].outstandingCollateral;
	}

	/// @dev The caller must allocate all older income before it funds a new stream.
	/// One checkpoint per wall-clock second is sufficient, regardless of calls.
	/// Each funded amount is its stream's rate numerator over its schedule's duration.
	function addStream(uint8 kind, uint256 ethAmount) external onlyCapitalLedger {
		Schedule storage schedule = schedules[kind];
		uint48 duration = rewardDuration(kind);
		require(releasedThrough == block.timestamp, 'Checkpoint fees before funding');
		require(uint256(releasedThrough) + duration <= MAX_TIMESTAMP, 'Invalid fee duration');
		require(ethAmount != 0, 'Empty fee stream');
		schedule.outstandingCollateral += ethAmount;
		require(schedule.outstandingCollateral <= MAX_OUTSTANDING, 'Fee budget exceeds token domain');
		uint48 end = releasedThrough + duration;
		Expiry memory previous = schedule.expiries[schedule.lastExpiryId];
		if (previous.end != end) ++schedule.lastExpiryId;
		schedule.expiries[schedule.lastExpiryId] = Expiry({ end: end, cumulativeFees: previous.cumulativeFees + ethAmount, cumulativeFeesTimesEnd: previous.cumulativeFeesTimesEnd + ethAmount * end });
		schedule.accountedIntegral += ethAmount * releasedThrough;
	}

	/// @notice Return income both schedules earned since the previous checkpoint.
	function release(uint48 until) public onlyCapitalLedger returns (uint256 ethAmount) {
		require(until <= block.timestamp, 'Future fee checkpoint');
		(uint48 purchaseDuration, uint48 resolutionDuration) = _durations();
		ethAmount = _release(PURCHASE_FEES, purchaseDuration, until) + _release(RESOLUTION_FEES, resolutionDuration, until);
		releasedThrough = until;
	}

	/// @notice Checkpoint old eligibility before the authority changes it. Returns
	/// all income earned since the previous checkpoint for the authority to credit.
	function checkpoint() external onlyCapitalLedger returns (uint256 ethAmount) {
		if (block.timestamp > releasedThrough) return release(CheckedCast.toUint48(block.timestamp));
	}

	/// @dev Future quote times are permitted. They do not release any assets.
	function preview(uint48 until) external view returns (uint256 ethAmount) {
		(uint48 purchaseDuration, uint48 resolutionDuration) = _durations();
		(uint256 purchase, ) = _preview(PURCHASE_FEES, purchaseDuration, until);
		(uint256 resolution, ) = _preview(RESOLUTION_FEES, resolutionDuration, until);
		return purchase + resolution;
	}

	function _release(uint8 kind, uint48 duration, uint48 until) private returns (uint256 releasedFees) {
		Schedule storage schedule = schedules[kind];
		uint48 expiredId;
		(releasedFees, expiredId) = _preview(kind, duration, until);
		schedule.accountedIntegral += releasedFees * duration;
		schedule.outstandingCollateral -= releasedFees;
		schedule.releasedExpiryId = expiredId;
	}

	function _preview(uint8 kind, uint48 duration, uint48 until) private view returns (uint256 releasedFees, uint48 expiredId) {
		Schedule storage schedule = schedules[kind];
		require(until >= releasedThrough, 'Fee time moved backwards');
		expiredId = _expired(schedule, until);
		return ((_integral(schedule, until, expiredId) - schedule.accountedIntegral) / duration, expiredId);
	}

	/// @dev The uint128 outstanding domain and minimum one-second duration bound
	/// lifetime funded budgets below 2^176 and timestamp-weighted integral
	/// numerators below 2^224: at most one outstanding uint128 budget can be reused
	/// per second. The common duration denominator needs no extra scaling bits.
	function _integral(Schedule storage schedule, uint48 timestamp, uint48 expiredId) private view returns (uint256) {
		Expiry storage expired = schedule.expiries[expiredId];
		return (schedule.expiries[schedule.lastExpiryId].cumulativeFees - expired.cumulativeFees) * timestamp + expired.cumulativeFeesTimesEnd;
	}

	/// @dev Fixed durations order expiry checkpoints; strictly increasing nonzero uint48 ends
	/// allow at most 2^48-1 checkpoints and 48 binary-search probes. Skip settled history.
	function _expired(Schedule storage schedule, uint48 timestamp) private view returns (uint48) {
		uint48 high = schedule.lastExpiryId;
		if (high == 0 || schedule.expiries[high].end <= timestamp) return high;
		uint48 low = schedule.releasedExpiryId + 1;
		if (schedule.expiries[low].end > timestamp) return schedule.releasedExpiryId;
		while (low < high) {
			uint48 middle = low + (high - low + 1) / 2;
			if (schedule.expiries[middle].end <= timestamp) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		return low;
	}
}
