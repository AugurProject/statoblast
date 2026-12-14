// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolFinality } from './SecurityPoolFinality.sol';
import { SecurityPoolFeeClock } from './SecurityPoolFeeClock.sol';
import { ScaledNetCash, ClaimUnits, PoolTime } from './SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath as SettlementMath } from './SecurityPoolSettlementMath.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';

/// @dev Read the book at its checkpoint or project it forward on memory copies.
/// Both execution and preview use the same mint and redemption calculations.
/// No external caller can supply a quote to a book mutation.
abstract contract SecurityPoolSettlementPricing is SecurityPoolFeeClock, SecurityPoolFinality {
	uint256 internal constant EXCHANGE_RATE_SCALE = 1e18;
	uint256 internal constant UNIT_SCALE = SettlementMath.SCALE;

	/// @dev Each book clone binds its authority and its minimum outcome exchange rate as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SETTLEMENT_BINDING_INDEX = 0;
	uint256 private constant MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX = 1;

	/// @notice The settlement contract that holds collateral and authorizes book mutations.
	/// @dev The pool root binds its settlement clone here, so only that clone can write.
	function settlementAuthority() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SETTLEMENT_BINDING_INDEX, BINDING_WORDS);
	}

	/// @notice The lowest cash value of one complete set, in units of EXCHANGE_RATE_SCALE.
	function minimumOutcomeExchangeRate() public view returns (uint256) {
		return SecurityPoolBoundClones.word(MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX, BINDING_WORDS);
	}

	/// @notice Full-precision claim weights. Principal and rate stay in the same
	/// units as the book, even when a fork changes the collateral backing each unit.
	/// @dev Return a memory copy with fees accrued through the book checkpoint.
	function scaledQuestion(uint64 bookId, uint256 questionId) public view returns (WeightedQuestion memory state, uint64 frozenBookId) {
		Book storage book = _book(bookId);
		StoredQuestionState storage stored = _snapshot(book, questionId);
		state = stored.question;
		_materializeFees(book, state, _feeTimestamp(book));
		frozenBookId = _frozenBookId(book, stored);
	}

	/// @notice Cash-facing view. Only this copy converts principal and rate from
	/// claim weights to cash equivalents. All mutations use scaledQuestion.
	function question(uint64 bookId, uint256 questionId) external view returns (Question memory state, uint64 frozenBookId) {
		WeightedQuestion memory weights;
		(weights, frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = _book(bookId);
		uint256 totalWeight = frozenBookId == 0 ? book.units : frozenBooks[frozenBookId].units;
		ScaledNetCash scaledNetCash =
			frozenBookId == 0
				? _netCash(bookId, book)
				: ScaledNetCash.wrap(frozenBooks[frozenBookId].rawCash * UNIT_SCALE);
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
		return _book(bookId).rawCash >= requiredCash(bookId);
	}

	function requiredForkCash(uint64 bookId) public view returns (uint256) {
		Book storage book = _book(bookId);
		FundingTarget memory target = _childTarget(bookId, book);
		return SettlementMath.requiredCash(book.units, target.numerator, target.denominator, 0);
	}

	function _childTarget(uint64 bookId, Book storage book) internal view returns (FundingTarget memory) {
		return
			book.units != 0 && isCashFunded(bookId)
				? FundingTarget(book.rawCash * UNIT_SCALE, book.units)
				: fundingTargets[bookId];
	}

	function quoteMint(uint64 bookId, uint256 questionId, uint256 rawCash) public view returns (uint256 outcomeShares) {
		return _quoteMint(bookId, questionId, rawCash).shares;
	}

	/// @dev The minted shares with the question state and the claim units the mint credits.
	/// An existing question credits only the units its whole minted shares are worth, rounded up for the
	/// incumbents. The purchased fraction of a share is not a gift to them: if it were, a sole holder could
	/// ratchet one share's value without bound by buying just under two shares and redeeming one (#1832).
	function _quoteMint(uint64 bookId, uint256 questionId, uint256 cash) internal view returns (SettlementMath.MintQuote memory quote) {
		Book storage book = _activeBook(bookId);
		require(isCashFunded(bookId), 'Settlement in runoff');
		uint64 frozenBookId;
		(quote.question, frozenBookId) = scaledQuestion(bookId, questionId);
		WeightedQuestion memory state = quote.question;
		require(frozenBookId == 0 && state.finalAfter == 0, 'Settlement mint closed');
		quote.rawCash = cash;
		quote.backing = _backing(bookId, book);
		uint256 addedUnits = SettlementMath.checkedMintUnits(cash, quote.backing);
		if (state.outcomeSupplyAttoShares == 0) {
			quote.shares = cash;
			quote.creditedUnits = ClaimUnits.wrap(addedUnits);
			return quote;
		}
		uint256 value = SettlementMath.scaledValue(state.units, _netCash(bookId, book), book.units);
		require(Math.mulDiv(value, EXCHANGE_RATE_SCALE / UNIT_SCALE, state.outcomeSupplyAttoShares) >= minimumOutcomeExchangeRate(), 'Outcome exchange below minimum');
		quote.shares = Math.mulDiv(addedUnits, state.outcomeSupplyAttoShares, state.units);
		// shares * units / supply <= addedUnits, so the ceiling never exceeds the purchased units.
		quote.creditedUnits = ClaimUnits.wrap(Math.mulDiv(quote.shares, state.units, state.outcomeSupplyAttoShares, Math.Rounding.Ceil));
	}

	function quoteMintPrincipal(uint64 bookId, uint256 questionId, uint256 rawCash) external view returns (uint256) {
		return SettlementMath.quoteMintPrincipal(_quoteMint(bookId, questionId, rawCash));
	}

	function _netCash(uint64 bookId, Book storage book) internal view returns (ScaledNetCash) {
		return SettlementMath.netCash(book.rawCash, feeRemainders[bookId]);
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

	function _backing(uint64 bookId, Book storage book) internal view returns (SettlementMath.Backing memory) {
		return SettlementMath.Backing({cash: book.rawCash, units: book.units, remainder: feeRemainders[bookId]});
	}

	struct Redemption {
		ClaimUnits burned;
		uint256 payout;
		SettlementMath.Release activeRelease;
	}

	/// @dev Both reads and writes price the same burn. Maturity first reserves
	/// the whole question, then prices the partial burn against that rounded cash.
	function _priceRedemption(ClaimSource source, uint64 frozenBookId, WeightedQuestion memory state, uint256 shares, SettlementMath.Backing memory backing) internal view returns (Redemption memory result) {
		result.burned = SettlementMath.redemptionUnits(state, shares);
		uint256 burned = ClaimUnits.unwrap(result.burned);
		if (source == ClaimSource.LocalReserve) {
			FrozenBook storage frozen = frozenBooks[frozenBookId];
			result.payout = SettlementMath.cashForUnits(frozen.rawCash, frozen.units, 0, burned);
		} else if (source == ClaimSource.Mature) {
			result.activeRelease = SettlementMath.release(backing, ClaimUnits.wrap(state.units));
			result.payout = SettlementMath.cashForUnits(result.activeRelease.cash, state.units, 0, burned);
		} else {
			result.activeRelease = SettlementMath.release(backing, result.burned);
			result.payout = result.activeRelease.cash;
		}
	}

	/// @notice Value at the checkpoint, including active claims in sealed sources.
	function redemptionValueAtCheckpoint(uint64 bookId, uint256 questionId, uint256 shares) external view returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = books[bookId];
		ClaimSource source = _resolveClaim(bookId, book, frozenBookId, state.finalAfter, book.securityPoolTimestamp);
		return _quote(source, frozenBookId, state, shares, _backing(bookId, book));
	}

	/// @notice A child carries no local supply or cash for an ancestor's reserve.
	function questionClaim(uint64 bookId, uint256 questionId) external view returns (uint256 supply, uint256 cash) {
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = books[bookId];
		ClaimSource source = _resolveClaim(bookId, book, frozenBookId, state.finalAfter, book.securityPoolTimestamp);
		if (source == ClaimSource.AncestorReserve) return (0, 0);
		supply = state.outcomeSupplyAttoShares;
		(cash, ) = _quote(source, frozenBookId, state, supply, _backing(bookId, book));
	}

	function _quote(ClaimSource source, uint64 frozenBookId, WeightedQuestion memory state, uint256 shares, SettlementMath.Backing memory backing) private view returns (uint256 cash, uint256 wholeUnitsBurned) {
		if (source == ClaimSource.AncestorReserve) {
			SettlementMath.redemptionUnits(state, shares);
			return (0, 0);
		}
		Redemption memory result = _priceRedemption(source, frozenBookId, state, shares, backing);
		return (result.payout, SettlementMath.wholeUnits(ClaimUnits.unwrap(result.burned)));
	}

	/// @notice Payable proceeds with fees capped by price validity. Both inputs use pool time.
	function previewRedemptionWithFeeCutoff(uint64 bookId, uint256 questionId, uint256 shares, uint48 securityPoolTimestamp, uint48 feeThrough) external view returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = books[bookId];
		ClaimSource source = _resolveClaim(bookId, book, frozenBookId, state.finalAfter, securityPoolTimestamp);
		SettlementMath.Backing memory backing = _backing(bookId, book);
		if (frozenBookId == 0) {
			if (book.isSealed) return (0, 0);
			PoolTime finality = _validateClock(book, securityPoolTimestamp);
			FeeWindow memory window = _feeWindow(book, _feeCutoff(book, finality, feeThrough));
			if (window.funded) {
				(backing, ) = SettlementMath.backingAfterFees(backing, window.aggregateCharge);
				_materializeFees(book, state, window.nativeEnd);
			}
		}
		return _quote(source, frozenBookId, state, shares, backing);
	}

	/// @dev Price expiry can cap the fee interval but cannot rewind the book
	/// or push accrual beyond the validated redemption time.
	function _feeCutoff(Book storage book, PoolTime finality, uint48 feeThrough) private view returns (PoolTime) {
		uint256 end = Math.min(PoolTime.unwrap(finality), feeThrough);
		return PoolTime.wrap(uint48(Math.max(book.securityPoolTimestamp, end)));
	}

	function _validateClock(Book storage book, uint48 timestamp) internal view returns (PoolTime) {
		require(timestamp >= book.securityPoolTimestamp && timestamp <= block.timestamp, 'Invalid settlement clock');
		return PoolTime.wrap(timestamp);
	}
}
