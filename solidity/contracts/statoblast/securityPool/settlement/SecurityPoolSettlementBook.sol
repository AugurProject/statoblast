// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState, ScaledNetCash } from './SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath as SettlementMath } from './SecurityPoolSettlementMath.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolPersistentMap } from '../commitments/SecurityPoolPersistentMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { SecurityPoolFrozenHistory } from '../commitments/SecurityPoolFrozenHistory.sol';

/// @notice Settlement book accounting, pricing, and fork snapshots.
/// @dev This contract records liabilities; its authority holds and transfers the configured ERC-20 collateral.
/// Every reported funding delta must be atomically backed by that custody. The authority also
/// authenticates complete-set or winning-outcome burns and supplies irreversible finality.
/// Finality uses a security pool clock paused during forks; fee deadlines retain native calendar time.
/// A fork copies immutable roots, including ALL inherited outcome liabilities, in constant work.
contract SecurityPoolSettlementBook is SecurityPoolSettlementState {
	using SecurityPoolPersistentMap for SecurityPoolPersistentMap.Store;
	using SecurityPoolMaturityMap for SecurityPoolMaturityMap.Store;
	using SecurityPoolQuestionMap for SecurityPoolQuestionMap.Store;
	using SecurityPoolFrozenHistory for SecurityPoolFrozenHistory.Store;

	uint256 internal constant EXCHANGE_RATE_SCALE = 1e18;
	uint256 internal constant UNIT_SCALE = SettlementMath.SCALE;

	/// @notice Exclusive bound of every fee-stream end (about year 2242). Streams stop charging after it.
	uint48 public constant FEE_END_LIMIT = uint48(1) << 33;
	/// @notice Fee-stream ends round down to a multiple of this bucket duration in seconds.
	/// @dev The largest bucket number is (FEE_END_LIMIT - 1) / feeEndGranularity.
	/// The production daily cadence has at most 17 branch levels.
	uint48 public immutable feeEndGranularity;
	/// @dev Each book clone binds its authority and its minimum outcome exchange rate as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SETTLEMENT_BINDING_INDEX = 0;
	uint256 private constant MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX = 1;

	event AggregateFeesAccrued(uint64 indexed bookId, uint48 securityPoolTimestamp, uint256 cashAttoEth);
	event SettlementBookRepaired(uint64 indexed bookId, uint256 cashAttoEth);
	event BookCreated(uint64 indexed bookId, uint64 indexed sourceBookId, uint256 cashAttoEth, uint256 units);
	event SettlementMinted(uint64 indexed bookId, uint256 indexed questionId, uint256 cashAttoEth, uint256 outcomeShares);
	event SettlementRedeemed(uint64 indexed bookId, uint256 indexed questionId, uint256 outcomeShares, uint256 units, uint256 cashAttoEth);
	event FinalityScheduled(uint64 indexed bookId, uint256 indexed questionId, uint48 finalAfter);
	event FinalClaimsFrozen(uint64 indexed bookId, uint64 indexed frozenBookId, uint48 securityPoolTimestamp, uint256 units, uint256 cashAttoEth);
	event FeeStreamReplaced(uint64 indexed bookId, uint256 indexed questionId, uint128 rateAttoEthPerSecond, uint48 end);

	/// @dev One implementation serves every book clone; `endGranularity` is shared by all of them.
	constructor(uint48 endGranularity) {
		require(endGranularity != 0 && endGranularity <= FEE_END_LIMIT >> 1, 'Invalid fee end granularity');
		feeEndGranularity = endGranularity;
	}

	/// @notice The settlement contract that holds collateral and authorizes book mutations.
	/// @dev The pool root binds its settlement clone here, so only that clone can write.
	function securityPool() public view returns (address) {
		return _settlementAuthority();
	}

	function _settlementAuthority() private view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SETTLEMENT_BINDING_INDEX, BINDING_WORDS);
	}

	/// @notice The lowest cash value of one complete set, in units of EXCHANGE_RATE_SCALE.
	function minimumOutcomeExchangeRate() public view returns (uint256) {
		return SecurityPoolBoundClones.word(MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX, BINDING_WORDS);
	}

	modifier onlySettlement() {
		require(msg.sender == _settlementAuthority(), 'Only security pool');
		_;
	}

	/// @notice Cash-facing view. Only this copy converts principal and rate from
	/// claim weights to cash equivalents. All mutations use _weightedQuestion.
	function question(uint64 bookId, uint256 questionId) external view returns (Question memory state, uint64 frozenBookId) {
		WeightedQuestion memory weights;
		(weights, frozenBookId) = _weightedQuestion(bookId, questionId);
		Book storage book = _book(bookId);
		uint256 totalWeight = frozenBookId == 0 ? book.units : frozenBooks[frozenBookId].units;
		ScaledNetCash scaledNetCash =
			frozenBookId == 0
				? _netCash(bookId, book)
				: ScaledNetCash.wrap(frozenBooks[frozenBookId].cashAttoEth * UNIT_SCALE);
		state = SettlementMath.cashView(weights, scaledNetCash, totalWeight);
	}

	/// @dev INV-04: target allocation is at most (SettlementMath.LIMIT - 1) * UNIT_SCALE.
	/// Targets start at 1:1 or snapshot funded cash/units. Underfunded forks inherit them.
	/// Funded mints round units down and cap cash; all other unit changes decrease units.
	/// Fee remainders stay below UNIT_SCALE, so the helper's scaled intermediate fits.
	function requiredCash(uint64 bookId) public view returns (uint256) {
		Book storage book = _book(bookId);
		FundingTarget storage target = fundingTargets[bookId];
		return SettlementMath.requiredCash(book.units, target.numerator, target.denominator, feeRemainders[bookId]);
	}

	function isCashFunded(uint64 bookId) public view returns (bool) {
		return _book(bookId).cashAttoEth >= requiredCash(bookId);
	}

	function requiredForkCash(uint64 bookId) public view returns (uint256) {
		Book storage book = _book(bookId);
		FundingTarget memory target = _childTarget(bookId, book);
		return SettlementMath.requiredCash(book.units, target.numerator, target.denominator, 0);
	}

	function _childTarget(uint64 bookId, Book storage book) internal view returns (FundingTarget memory) {
		return
			book.units != 0 && isCashFunded(bookId)
				? FundingTarget(book.cashAttoEth * UNIT_SCALE, book.units)
				: fundingTargets[bookId];
	}

	function quoteMint(uint64 bookId, uint256 questionId, uint256 cashAttoEth) public view returns (uint256 outcomeShares) {
		(outcomeShares, , ) = _quoteMint(bookId, questionId, cashAttoEth);
	}

	/// @dev The minted shares with the question state and the claim units the mint credits.
	/// An existing question credits only the units its whole minted shares are worth, rounded up for the
	/// incumbents. The purchased fraction of a share is not a gift to them: if it were, a sole holder could
	/// ratchet one share's value without bound by buying just under two shares and redeeming one (#1832).
	function _quoteMint(uint64 bookId, uint256 questionId, uint256 cash) internal view returns (uint256 outcomeShares, WeightedQuestion memory state, uint256 creditedUnits) {
		Book storage book = _activeBook(bookId);
		require(isCashFunded(bookId), 'Settlement in runoff');
		uint64 frozenBookId;
		(state, frozenBookId) = _weightedQuestion(bookId, questionId);
		require(frozenBookId == 0 && state.finalAfter == 0, 'Settlement mint closed');
		uint256 addedUnits = SettlementMath.checkedMintUnits(cash, book.cashAttoEth, book.units, feeRemainders[bookId]);
		if (state.outcomeSupplyAttoShares == 0) {
			// Only mints increase question units, and the final share redemption consumes all remaining units.
			return (cash, state, addedUnits);
		}
		uint256 value = SettlementMath.scaledValue(state.units, _netCash(bookId, book), book.units);
		require(Math.mulDiv(value, EXCHANGE_RATE_SCALE / UNIT_SCALE, state.outcomeSupplyAttoShares) >= minimumOutcomeExchangeRate(), 'Outcome exchange below minimum');
		outcomeShares = Math.mulDiv(addedUnits, state.outcomeSupplyAttoShares, state.units);
		// outcomeShares * units / supply <= addedUnits, so the ceiling never exceeds the purchased units.
		creditedUnits = Math.mulDiv(outcomeShares, state.units, state.outcomeSupplyAttoShares, Math.Rounding.Ceil);
	}

	function quoteMintPrincipal(uint64 bookId, uint256 questionId, uint256 cashAttoEth) external view returns (uint256) {
		(uint256 shares, WeightedQuestion memory state, uint256 creditedUnits) = _quoteMint(bookId, questionId, cashAttoEth);
		Book storage book = _book(bookId);
		return
			SettlementMath.quoteMintPrincipal(state, shares, creditedUnits, cashAttoEth, book.cashAttoEth, book.units, feeRemainders[bookId]);
	}

	function _netCash(uint64 bookId, Book storage book) internal view returns (ScaledNetCash) {
		return SettlementMath.netCash(book.cashAttoEth, feeRemainders[bookId]);
	}

	function _feeBudget(uint64 bookId, Book storage book, WeightedQuestion memory state) internal view returns (uint256) {
		return
			SettlementMath.feeBudget(state.units, state.outcomeSupplyAttoShares, minimumOutcomeExchangeRate(), _netCash(bookId, book), book.units);
	}

	function _book(uint64 bookId) internal view returns (Book storage book) {
		require(bookId != 0 && bookId <= lastBookId, 'Unknown settlement book');
		return books[bookId];
	}

	function _activeBook(uint64 bookId) internal view returns (Book storage book) {
		book = _book(bookId);
		require(!book.isSealed, 'Settlement book sealed');
	}

	/// @dev Both the redemption preview and the actual fee charge must price
	/// the same claim weight against pre-charge cash and carry the same fraction.
	function _quoteFeeCharge(uint64 bookId, Book storage book, uint256 feeUnits) private view returns (uint256 cash, uint256 remainder) {
		return SettlementMath.feeCash(feeUnits, _netCash(bookId, book), book.units, feeRemainders[bookId]);
	}

	/// @dev Move `units` of claim weight to the fee escrow at the net cash index.
	function _chargeFees(uint64 bookId, Book storage book, uint256 units) internal returns (uint256 cashAttoEth) {
		uint256 remainder;
		(cashAttoEth, remainder) = _quoteFeeCharge(bookId, book, units);
		book.units -= units;
		feeRemainders[bookId] = remainder;
		_escrowFees(bookId, book, cashAttoEth);
	}

	/// @dev Unallocated scaled cash joins fee carry, which moves each whole raw unit to escrow. Otherwise repeated dust
	/// could compound a dust-only book's index until purchases lose precision. A mint's purchased share fraction can exceed one raw unit.
	/// Escrow also arises while accrual is disabled. The settlement authority must collect it in the same transaction
	/// for every funded-book caller, or the next fork seal reverts on uncollected fees.
	function _carryDust(uint64 bookId, Book storage book, uint256 dust) internal {
		uint256 carry = feeRemainders[bookId] + dust;
		// Every caller accrues fees first, so the book clock is the current one.
		_escrowFees(bookId, book, carry / UNIT_SCALE);
		feeRemainders[bookId] = carry % UNIT_SCALE;
	}

	/// @dev Move raw cash from the book to fee escrow and report it at the book clock.
	function _escrowFees(uint64 bookId, Book storage book, uint256 cash) internal {
		if (cash == 0) return;
		book.cashAttoEth -= cash;
		book.feeCashAttoEth += cash;
		emit AggregateFeesAccrued(bookId, book.securityPoolTimestamp, cash);
	}

	/// @notice New books start with fee accrual disabled; the security pool enables it once prices are valid.
	function createBook(uint48 securityPoolTimestamp) external onlySettlement returns (uint64 bookId) {
		bookId = ++lastBookId;
		fundingTargets[bookId] = FundingTarget(1, 1);
		books[bookId].securityPoolTimestamp = securityPoolTimestamp;
		_setFeeMode(books[bookId], false);
		emit BookCreated(bookId, 0, 0, 0);
	}

	/// @notice Seal a source at fork time after protecting claims already final strictly before it.
	/// @dev Sealed sources allow frozen claims and fee collection, but no active-unit redemptions.
	function sealForFork(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		// Keep finality dust with live units: fork-time fee collection bypasses the
		// ordinary settlement path, so sealing must not create fee escrow.
		_freezeMatured(bookId, book, securityPoolTimestamp, false);
		book.isSealed = true;
	}

	/// @notice Create a child with independently supplied collateral and every source outcome liability.
	/// @dev Source fee escrow and finalized claims remain source obligations and are not duplicated.
	/// Inherit claim weights and snapshot roots from the sealed source book.
	/// The child starts with fee accrual disabled.
	function createChildBook(uint64 sourceBookId, uint256 fundedCashAttoEth) external onlySettlement returns (uint64 bookId) {
		Book storage source = _book(sourceBookId);
		require(source.isSealed, 'Settlement source not sealed');
		require(fundedCashAttoEth <= requiredForkCash(sourceBookId), 'Child cash exceeds liabilities');
		bookId = ++lastBookId;
		Book storage child = books[bookId];
		fundingTargets[bookId] = _childTarget(sourceBookId, source);
		child.cashAttoEth = fundedCashAttoEth;
		child.units = source.units;
		child.questionRoot = source.questionRoot;
		child.finalityRoot = source.finalityRoot;
		child.frozenRoot = source.frozenRoot;
		child.securityPoolTimestamp = source.securityPoolTimestamp;
		child.feeRateRoot = source.feeRateRoot;
		child.feeModeRoot = source.feeModeRoot;
		child.minimumFinalAfter = source.securityPoolTimestamp;
		child.feeTimeOffset = source.feeTimeOffset;
		child.finalizedUnitsPrefix = source.finalizedUnitsPrefix;
		_setFeeMode(child, false);
		emit BookCreated(bookId, sourceBookId, fundedCashAttoEth, SettlementMath.wholeUnits(source.units));
	}

	/// @notice Full-precision claim weights for fork recovery and conservation checks.
	function scaledUnits(uint64 bookId) external view returns (uint256) {
		return _book(bookId).units;
	}

	/// @notice Return claim weights without converting them to collateral.
	function scaledQuestion(uint64 bookId, uint256 questionId) public view returns (Question memory state, uint64 frozenBookId) {
		WeightedQuestion memory weights;
		(weights, frozenBookId) = _weightedQuestion(bookId, questionId);
		state = SettlementMath.weightView(weights);
	}

	function _weightedQuestion(uint64 bookId, uint256 questionId) private view returns (WeightedQuestion memory state, uint64 frozenBookId) {
		Book storage book = _book(bookId);
		StoredQuestionState storage stored = questionStates[uint64(questionMap.get(book.questionRoot, questionId))];
		return (_materializeFees(book, stored.question), _frozenBookId(book, stored));
	}

	/// @notice Whether sealing at the fork clock preserves this question as a live source liability.
	function hasLiveForkRecoveryRight(uint64 bookId, uint256 questionId, uint48 forkTimestamp) external view returns (bool) {
		(uint256 supply, ) = forkRecoveryTerms(bookId, questionId, forkTimestamp);
		return supply != 0;
	}

	/// @dev Only live source shares participate. Their units can be zero, so supply determines eligibility.
	function forkRecoveryTerms(uint64 bookId, uint256 questionId, uint48 forkTimestamp) public view returns (uint256 supply, uint256 units) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, uint64 frozenBookId) = _weightedQuestion(bookId, questionId);
		if (frozenBookId != 0 || state.outcomeSupplyAttoShares == 0) return (0, 0);
		// A zero-unit final question has no funded FrozenBook. Its cutoff still closes recovery.
		uint48 cutoff = book.isSealed ? book.securityPoolTimestamp : forkTimestamp;
		if (cutoff > book.minimumFinalAfter && state.finalAfter != 0 && state.finalAfter < cutoff) return (0, 0);
		return (state.outcomeSupplyAttoShares, state.units);
	}

	function feeTimestamp(uint64 bookId) external view returns (uint48) {
		return _feeTimestamp(_book(bookId));
	}

	/// @notice Skip an inactive fork window without extending any question's calendar deadline.
	/// @dev The child is prepared before its activation date, so this clock may be in the future
	/// while fees are disabled. Its security pool finality clock and inherited claims do not advance.
	function setFeeClock(uint64 bookId, uint48 nativeTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		require(!book.feesEnabled, 'Pause fees before clock change');
		require(nativeTimestamp >= _feeTimestamp(book), 'Fee clock cannot go backwards');
		book.feeTimeOffset = nativeTimestamp - book.securityPoolTimestamp;
		_setFeeMode(book, false);
	}

	function totals(uint64 bookId)
		external
		view
		returns (
			uint256 cashAttoEth,
			uint256 units,
			uint256 feeCashAttoEth,
			uint48 securityPoolTimestamp,
			bool isSealed,
			bool feesEnabled
		)
	{
		Book storage book = _book(bookId);
		return (
			book.cashAttoEth,
			SettlementMath.wholeUnits(book.units),
			book.feeCashAttoEth,
			book.securityPoolTimestamp,
			book.isSealed,
			book.feesEnabled
		);
	}

	/// @notice Donate the active cash deficit.
	/// @dev Settlement passes the book's whole nonzero deficit, computed in the same call.
	function topUp(uint64 bookId, uint256 cashAttoEth) external onlySettlement {
		Book storage book = _activeBook(bookId);
		book.cashAttoEth += cashAttoEth;
		_syncFeeMode(bookId, book);
		emit SettlementBookRepaired(bookId, cashAttoEth);
	}

	/// @notice Mint outcome shares for funded cash.
	function mint(uint64 bookId, uint256 questionId, uint256 cashAttoEth, uint48 securityPoolTimestamp) external onlySettlement returns (uint256 outcomeShares) {
		Book storage book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		require(cashAttoEth > 0, 'Zero settlement funding');
		WeightedQuestion memory state;
		uint256 creditedUnits;
		(outcomeShares, state, creditedUnits) = _quoteMint(bookId, questionId, cashAttoEth);
		require(outcomeShares > 0, 'Insufficient outcome shares');
		uint256 dust = SettlementMath.mintDust(cashAttoEth, creditedUnits, book.cashAttoEth, book.units, feeRemainders[bookId]);
		SettlementMath.applyMint(state, outcomeShares, creditedUnits);
		book.cashAttoEth += cashAttoEth;
		book.units += creditedUnits;
		// Carry only after the deposit is booked: the excess can be whole raw units, more than a tiny book held before.
		_carryDust(bookId, book, dust);
		_storeQuestion(bookId, questionId, state, 0);
		emit SettlementMinted(bookId, questionId, cashAttoEth, outcomeShares);
	}

	/// @notice Burn authenticated complete sets or winning outcomes and return their funded cash.
	function redeem(uint64 bookId, uint256 questionId, uint256 outcomeShares, uint48 securityPoolTimestamp) public onlySettlement returns (uint256 cashAttoEth, uint256 unitsBurned) {
		Book storage book = _book(bookId);
		if (!book.isSealed) _accrueFees(bookId, book, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenBookId) = _weightedQuestion(bookId, questionId);
		if (!book.isSealed && frozenBookId == 0) frozenBookId = _finalizeQuestion(bookId, book, questionId, state);
		require(outcomeShares > 0 && outcomeShares <= state.outcomeSupplyAttoShares, 'Invalid outcome burn');
		uint256 scaledUnitsBurned = SettlementMath.unitsForRedeemedShares(state.units, state.outcomeSupplyAttoShares, outcomeShares);
		cashAttoEth = _releaseClaim(bookId, book, frozenBookId, scaledUnitsBurned);
		_reduceQuestionAndFeeRate(bookId, state, outcomeShares, scaledUnitsBurned);
		_storeQuestion(bookId, questionId, state, 0);
		_syncFeeMode(bookId, book);
		unitsBurned = SettlementMath.wholeUnits(scaledUnitsBurned);
		emit SettlementRedeemed(bookId, questionId, outcomeShares, unitsBurned, cashAttoEth);
	}

	/// @dev A sealed parent can pay only claims frozen in its own book.
	function _releaseClaim(uint64 bookId, Book storage book, uint64 frozenBookId, uint256 unitsBurned) private returns (uint256 cash) {
		if (frozenBookId == 0) {
			require(!book.isSealed, 'Use child settlement book');
			return _releaseUnits(bookId, book, unitsBurned, true);
		}
		FrozenBook storage frozen = frozenBooks[frozenBookId];
		require(frozen.sourceBookId == bookId, 'Use source final claim');
		cash = SettlementMath.cashForUnits(frozen.cashAttoEth, frozen.units, 0, unitsBurned);
		frozen.cashAttoEth -= cash;
		frozen.units -= unitsBurned;
	}

	/// @dev Update the aggregate fee-rate tree in storage and reduce the question
	/// in memory. The caller persists that question after the tree update.
	function _reduceQuestionAndFeeRate(uint64 bookId, WeightedQuestion memory state, uint256 outcomeShares, uint256 unitsBurned) private {
		uint256 oldRate = state.unitsPerSecond;
		SettlementMath.applyRedemption(state, outcomeShares, unitsBurned);
		// The end stays fixed, so the aggregate tree needs just one net decrease.
		if (oldRate != 0) _changeFeeRate(bookId, state.feeEnd, oldRate - state.unitsPerSecond, DECREASE_BALANCE);
	}

	/// @notice Effective stream after applying the shared horizon, budget and end grid.
	function normalizeFeeStream(uint128 rate, uint48 end, uint48 clock, uint256 budget) public view returns (uint128, uint48) {
		return SettlementMath.normalizeFeeStream(rate, end, clock, budget, feeEndGranularity, FEE_END_LIMIT);
	}

	/// @notice Replace one prospective collateral fee stream after checkpointing every old stream.
	/// @dev Clamp the end to the fee budget above the backing floor and FEE_END_LIMIT, then round it
	/// down to feeEndGranularity. Runoff and stale prices pause accrual globally, so skipped intervals
	/// are never charged after recap. The budget bound counts from the current fee clock, so a
	/// replacement after a pause can end later than the stream it replaces, at the same rate; its
	/// charges stay within the fee budget above the backing floor.
	function replaceFeeStream(uint64 bookId, uint256 questionId, uint128 rateAttoEthPerSecond, uint48 end, uint48 securityPoolTimestamp) external onlySettlement {
		(Book storage book, WeightedQuestion memory state) = _liveQuestion(bookId, questionId, securityPoolTimestamp);
		_replaceFeeStream(bookId, book, questionId, state, rateAttoEthPerSecond, end);
		_storeQuestion(bookId, questionId, state, 0);
	}

	/// @dev Checkpoint fees, then load a question whose claim is not yet frozen.
	function _liveQuestion(uint64 bookId, uint256 questionId, uint48 securityPoolTimestamp) private returns (Book storage book, WeightedQuestion memory state) {
		book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		uint64 frozenBookId;
		(state, frozenBookId) = _weightedQuestion(bookId, questionId);
		require(frozenBookId == 0, 'Final claim fees closed');
	}

	/// @dev Install the normalized stream in `state` and the aggregate fee-rate index; the caller writes `state`.
	function _replaceFeeStream(uint64 bookId, Book storage book, uint256 questionId, WeightedQuestion memory state, uint128 unitsPerSecond, uint48 end) private {
		uint48 feeClockTimestamp = _feeTimestamp(book);
		require(unitsPerSecond == 0 || (state.finalAfter == 0 && end > feeClockTimestamp), 'Invalid question fee interval');
		(unitsPerSecond, end) = normalizeFeeStream(unitsPerSecond, end, feeClockTimestamp, _feeBudget(bookId, book, state));
		uint48 nextEnd = unitsPerSecond == 0 ? 0 : end;
		uint256 previousRate = state.unitsPerSecond;
		// An unchanged end receives one net write; only a moved stream is removed and re-added.
		if (state.feeEnd == nextEnd)
			_changeFeeRate(bookId, nextEnd, unitsPerSecond > previousRate ? unitsPerSecond - previousRate : previousRate - unitsPerSecond, unitsPerSecond > previousRate);
		else {
			_changeFeeRate(bookId, state.feeEnd, previousRate, DECREASE_BALANCE);
			_changeFeeRate(bookId, nextEnd, unitsPerSecond, INCREASE_BALANCE);
		}
		state.unitsPerSecond = unitsPerSecond;
		state.feeStart = feeClockTimestamp;
		state.feeEnd = nextEnd;
		emit FeeStreamReplaced(bookId, questionId, unitsPerSecond, nextEnd);
	}

	function collectFees(uint64 bookId, uint256 cashAttoEth) external onlySettlement {
		Book storage book = _book(bookId);
		require(cashAttoEth <= book.feeCashAttoEth, 'Fee escrow insufficient');
		book.feeCashAttoEth -= cashAttoEth;
	}

	/// @notice Stop at the last valid price security pool timestamp before advancing through a stale-price period.
	function setFeeAccrualEnabled(uint64 bookId, bool enabled, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		require(!enabled || _feeTimestamp(book) <= block.timestamp, 'Fee activation is in the future');
		book.feesEnabled = enabled;
		_syncFeeMode(bookId, book);
	}

	/// @notice Stop a bound outcome's holding-fee stream and schedule its irreversible deadline;
	/// ordinary question end is insufficient.
	/// @dev The authority must replace/cancel this schedule atomically whenever reporting changes it.
	/// Nonzero `resolutionFeeUnits` charge the question's one resolution fee the first time reporting
	/// schedules it while the book is funded, at most the fee budget above the backing floor; a book in
	/// runoff skips the charge and leaves the question uncharged.
	/// The fee joins the fee escrow and is returned so the authority can vest it instead of crediting
	/// it as time-weighted income.
	function scheduleFinality(uint64 bookId, uint256 questionId, uint48 finalAfter, uint48 securityPoolTimestamp, uint256 resolutionFeeUnits) external onlySettlement returns (uint256 resolutionFeeAttoEth) {
		(Book storage book, WeightedQuestion memory state) = _liveQuestion(bookId, questionId, securityPoolTimestamp);
		_replaceFeeStream(bookId, book, questionId, state, 0, 0);
		require(!_isMature(book, state.finalAfter, book.securityPoolTimestamp), 'Final claim immutable');
		require(finalAfter == 0 || finalAfter >= securityPoolTimestamp, 'Finality already elapsed');
		state.finalAfter = finalAfter;
		// A book in runoff skips the charge without recording it, so a schedule after recapitalization collects it.
		if (resolutionFeeUnits != 0 && !state.resolutionFeeCharged && isCashFunded(bookId)) {
			state.resolutionFeeCharged = true;
			resolutionFeeUnits = Math.min(resolutionFeeUnits, _feeBudget(bookId, book, state));
			resolutionFeeAttoEth = _chargeFees(bookId, book, resolutionFeeUnits);
			state.units -= resolutionFeeUnits;
		}
		_storeQuestion(bookId, questionId, state, 0);
		emit FinalityScheduled(bookId, questionId, finalAfter);
	}

	/// @notice Checkpoint time fees only. Unrelated maturities stay pending. A sealed book is left unchanged.
	function checkpointFees(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _book(bookId);
		if (!book.isSealed) _accrueFees(bookId, book, securityPoolTimestamp);
	}

	/// @notice Reserve one question's finalized claim without waiting for a redemption.
	/// A sealed book is left unchanged.
	function finalizeQuestion(uint64 bookId, uint256 questionId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _book(bookId);
		if (book.isSealed) return;
		_accrueFees(bookId, book, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenBookId) = _weightedQuestion(bookId, questionId);
		if (frozenBookId == 0) _finalizeQuestion(bookId, book, questionId, state);
	}

	function freezeMatured(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement returns (uint64 frozenBookId) {
		Book storage book = _activeBook(bookId);
		return _freezeMatured(bookId, book, securityPoolTimestamp, true);
	}

	function quoteRedemption(uint64 bookId, uint256 questionId, uint256 outcomeShares) public view returns (uint256 cashAttoEth, uint256 unitsBurned) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, uint64 frozenBookId) = _weightedQuestion(bookId, questionId);
		return _quoteRedemption(bookId, book, state, frozenBookId, outcomeShares, book.securityPoolTimestamp);
	}

	/// @notice Executable collateral proceeds after fees through the supplied redemption clock.
	function quoteRedemptionAt(uint64 bookId, uint256 questionId, uint256 outcomeShares, uint48 securityPoolTimestamp) external view returns (uint256, uint256) {
		return quoteRedemptionThrough(bookId, questionId, outcomeShares, securityPoolTimestamp, securityPoolTimestamp);
	}

	/// @notice Project fees only through the effective capital price checkpoint, retaining the current finality clock.
	/// @dev Maturity uses securityPoolTimestamp. Only the fee projection is limited by feeThrough.
	function quoteRedemptionThrough(uint64 bookId, uint256 questionId, uint256 outcomeShares, uint48 securityPoolTimestamp, uint48 feeThrough) public view returns (uint256, uint256) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, uint64 frozenBookId) = _weightedQuestion(bookId, questionId);
		if (book.isSealed && frozenBookId == 0) return (0, 0);
		if (frozenBookId != 0)
			return _quoteRedemption(bookId, book, state, frozenBookId, outcomeShares, securityPoolTimestamp);
		_validateClock(book, securityPoolTimestamp);
		// Simulate _accrueFees on local balances. The fee clock can stop at
		// price expiry while maturity still uses the full security pool time.
		uint256 cash = book.cashAttoEth;
		uint256 units = book.units;
		uint256 remainder = feeRemainders[bookId];
		uint48 previousFeeTime = _feeTimestamp(book);
		uint48 nextFeeTime =
			uint48(Math.max(book.securityPoolTimestamp, Math.min(securityPoolTimestamp, feeThrough))) +
				book.feeTimeOffset;
		(bool accruing, uint256 fees) = _feesThrough(book, previousFeeTime, nextFeeTime);
		if (accruing) {
			(uint256 cashFees, uint256 nextRemainder) = _quoteFeeCharge(bookId, book, fees);
			cash -= cashFees;
			units -= fees;
			remainder = nextRemainder;
			uint48 end = uint48(Math.min(nextFeeTime, state.feeEnd));
			if (end > previousFeeTime) state.units -= state.unitsPerSecond * (end - previousFeeTime);
		}
		return
			SettlementMath.quoteRedemption(cash, units, remainder, state, outcomeShares, _isMature(book, state.finalAfter, securityPoolTimestamp));
	}

	function _quoteRedemption(uint64 bookId, Book storage book, WeightedQuestion memory state, uint64 frozenBookId, uint256 outcomeShares, uint48 securityPoolTimestamp) private view returns (uint256 cash, uint256 unitsBurned) {
		if (frozenBookId == 0)
			return
				SettlementMath.quoteRedemption(book.cashAttoEth, book.units, feeRemainders[bookId], state, outcomeShares, !book.isSealed && _isMature(book, state.finalAfter, securityPoolTimestamp));
		uint256 burned = SettlementMath.redemptionUnits(state, outcomeShares);
		FrozenBook storage frozen = frozenBooks[frozenBookId];
		if (frozen.sourceBookId != bookId) return (0, 0);
		cash = SettlementMath.cashForUnits(frozen.cashAttoEth, frozen.units, 0, burned);
		unitsBurned = SettlementMath.wholeUnits(burned);
	}

	function _validateClock(Book storage book, uint48 timestamp) private view {
		require(timestamp >= book.securityPoolTimestamp && timestamp <= block.timestamp, 'Invalid settlement clock');
	}

	function _feesThrough(Book storage book, uint48 previousFeeTime, uint48 nextFeeTime) private view returns (bool accruing, uint256 fees) {
		if (nextFeeTime <= previousFeeTime || !feeModes[uint64(tree.floor(book.feeModeRoot, previousFeeTime))].funded)
			return (false, 0);
		return (true, _feeIntegral(book, nextFeeTime) - _feeIntegral(book, previousFeeTime));
	}

	function _accrueFees(uint64 bookId, Book storage book, uint48 securityPoolTimestamp) private {
		_validateClock(book, securityPoolTimestamp);
		(bool accruing, uint256 fees) = _feesThrough(book, _feeTimestamp(book), securityPoolTimestamp + book.feeTimeOffset);
		// The escrow reports at the book clock, so advance it before charging.
		book.securityPoolTimestamp = securityPoolTimestamp;
		if (accruing) _chargeFees(bookId, book, fees);
	}

	function _isMature(Book storage book, uint48 deadline, uint48 securityPoolTimestamp) private view returns (bool) {
		return deadline != 0 && deadline < securityPoolTimestamp && book.minimumFinalAfter < securityPoolTimestamp;
	}

	function _finalizeQuestion(uint64 bookId, Book storage book, uint256 questionId, WeightedQuestion memory state) private returns (uint64 frozenBookId) {
		if (!_isMature(book, state.finalAfter, book.securityPoolTimestamp) || state.units == 0) return 0;
		frozenBookId = _reserveClaim(bookId, book, state.units, true);
		_storeQuestion(bookId, questionId, state, frozenBookId);
	}

	function _freezeMatured(uint64 bookId, Book storage book, uint48 securityPoolTimestamp, bool carryDust) private returns (uint64 frozenBookId) {
		_accrueFees(bookId, book, securityPoolTimestamp);
		if (securityPoolTimestamp <= book.minimumFinalAfter) return 0;
		(uint256 prefix, ) = maturities.prefix(book.finalityRoot, securityPoolTimestamp - 1);
		uint256 units;
		// Only pending deadlines can change. All newly matured scheduled units
		// fit the live book, so a modular prefix difference is their exact amount.
		unchecked {
			units = prefix - book.finalizedUnitsPrefix;
		}
		book.finalizedUnitsPrefix = prefix;
		if (units == 0) return 0;
		frozenBookId = _reserveClaim(bookId, book, units, carryDust);
		book.frozenRoot = frozenHistory.append(book.frozenRoot, securityPoolTimestamp - 1, frozenBookId);
	}

	function _reserveClaim(uint64 bookId, Book storage book, uint256 units, bool carryDust) private returns (uint64 frozenBookId) {
		uint256 cashAttoEth = _releaseUnits(bookId, book, units, carryDust);
		frozenBookId = ++lastFrozenBookId;
		frozenBooks[frozenBookId] = FrozenBook(cashAttoEth, units, bookId);
		_syncFeeMode(bookId, book);
		emit FinalClaimsFrozen(bookId, frozenBookId, book.securityPoolTimestamp, SettlementMath.wholeUnits(units), cashAttoEth);
	}

	/// @notice Remaining collateral that may fund fees, excluding the rounded-up backing floor.
	function scaledAvailableFeeBudget(uint64 bookId, uint256 questionId) public view returns (uint256) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, ) = _weightedQuestion(bookId, questionId);
		return _feeBudget(bookId, book, state);
	}

	/// @dev Project the question’s share of aggregate fees. Only funded seconds consume weight.
	/// The book already accounts for those fees, so this projection never debits it again.
	function _materializeFees(Book storage book, WeightedQuestion memory state) private view returns (WeightedQuestion memory) {
		if (state.unitsPerSecond == 0) return state;
		uint48 feeClockTimestamp = _feeTimestamp(book);
		uint48 end = feeClockTimestamp < state.feeEnd ? feeClockTimestamp : state.feeEnd;
		if (end > state.feeStart)
			state.units -= state.unitsPerSecond * (_fundedSeconds(book, end) - _fundedSeconds(book, state.feeStart));
		state.feeStart = feeClockTimestamp;
		return state;
	}

	/// @dev Sum rate * min(timestamp, end) over scheduled streams. Subtract two readings
	/// on the same schedule to obtain the weight accrued between checkpoints.
	function _feeIntegral(Book storage book, uint48 nativeTimestamp) private view returns (uint256) {
		(uint256 endedRate, uint256 weightedEnds) = maturities.prefix(book.feeRateRoot, nativeTimestamp / feeEndGranularity);
		return (maturities.total(book.feeRateRoot) - endedRate) * nativeTimestamp + weightedEnds;
	}

	/// @dev Keys are bucket numbers; units are rates and corrections are rate * end in native seconds.
	/// Normalized ends are positive multiples of feeEndGranularity, so every key is nonzero and every
	/// stream in a bucket shares its end. Residues cannot wrap: each bucket rate and the rate total stay
	/// at most uint208.max, and every end is below 2^33, so the end-weighted total stays below 2^241.
	function _changeFeeRate(uint64 bookId, uint48 end, uint256 rate, bool increase) private {
		if (rate == 0) return;
		uint256 weighted = rate * end;
		unchecked {
			_addFeeRate(bookId, end / feeEndGranularity, increase ? rate : 0 - rate, increase ? weighted : 0 - weighted);
		}
	}

	function _addFeeRate(uint64 bookId, uint48 key, uint256 units, uint256 correction) private {
		Book storage book = books[bookId];
		uint64 root = maturities.add(book.feeRateRoot, key, units, correction);
		(uint256 bucketRate, ) = maturities.get(root, key);
		require(bucketRate <= type(uint208).max && maturities.total(root) <= type(uint208).max, 'Aggregate fee rate overflow');
		book.feeRateRoot = root;
	}

	function _fundedSeconds(Book storage book, uint48 nativeTimestamp) private view returns (uint256) {
		uint64 modeId = uint64(tree.floor(book.feeModeRoot, nativeTimestamp));
		// Creation seeds the history; inherited histories and monotonic clocks keep both callers within it.
		FeeMode storage mode = feeModes[modeId];
		return mode.fundedSeconds + (mode.funded ? nativeTimestamp - mode.nativeTimestamp : 0);
	}

	/// @dev Remove active units for a redemption or a finality reservation at the floored net index.
	/// Only the final removal takes every remaining raw unit. A partial removal from a funded book carries
	/// its sub-unit rounding dust into the fee remainder when `carryDust` is set, so neither redemptions
	/// nor repeated finality can raise the remaining units' cash index above their target. In runoff the
	/// dust stays as backing for the underfunded units; mints are closed there.
	function _releaseUnits(uint64 bookId, Book storage book, uint256 units, bool carryDust) private returns (uint256 cashAttoEth) {
		if (units == book.units) cashAttoEth = book.cashAttoEth;
		else {
			uint256 value = SettlementMath.scaledValue(units, _netCash(bookId, book), book.units);
			cashAttoEth = value / UNIT_SCALE;
			if (carryDust && isCashFunded(bookId)) _carryDust(bookId, book, value % UNIT_SCALE);
		}
		book.cashAttoEth -= cashAttoEth;
		book.units -= units;
		_clearEmptyBook(bookId, book);
	}

	function _clearEmptyBook(uint64 bookId, Book storage book) private {
		if (book.units != 0) return;
		feeRemainders[bookId] = 0;
		fundingTargets[bookId] = FundingTarget(1, 1);
	}

	function _syncFeeMode(uint64 bookId, Book storage book) private {
		FeeMode storage mode = feeModes[uint64(tree.floor(book.feeModeRoot, _feeTimestamp(book)))];
		bool funded = isCashFunded(bookId) && book.feesEnabled;
		if (mode.funded != funded) _setFeeMode(book, funded);
	}

	function _setFeeMode(Book storage book, bool funded) private {
		uint48 feeClockTimestamp = _feeTimestamp(book);
		uint256 elapsed = book.feeModeRoot == 0 ? 0 : _fundedSeconds(book, feeClockTimestamp);
		feeModes[++lastFeeModeId] = FeeMode(elapsed, feeClockTimestamp, funded);
		book.feeModeRoot = tree.set(book.feeModeRoot, feeClockTimestamp, lastFeeModeId);
	}

	function _feeTimestamp(Book storage book) private view returns (uint48) {
		return book.securityPoolTimestamp + book.feeTimeOffset;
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
	function _storeQuestion(uint64 bookId, uint256 questionId, WeightedQuestion memory state, uint64 frozenBookId) private {
		Book storage book = books[bookId];
		StoredQuestionState storage stored = questionStates[uint64(questionMap.get(book.questionRoot, questionId))];
		// Individual freezes remove the weight here. Bulk freezes leave it in
		// the tree and advance finalizedUnitsPrefix. Neither changes on later burns.
		if (_frozenBookId(book, stored) == 0)
			book.finalityRoot = _updateDeadline(book.finalityRoot, stored.question, state, frozenBookId != 0);
		uint64 stateId = ++lastQuestionStateId;
		questionStates[stateId] = StoredQuestionState({question: state, frozenBookId: frozenBookId == 0 ? stored.frozenBookId : frozenBookId});
		book.questionRoot = questionMap.set(book.questionRoot, questionId, stateId);
	}
}
