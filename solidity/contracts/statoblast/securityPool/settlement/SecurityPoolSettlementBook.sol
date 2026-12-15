// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolFinality } from './SecurityPoolFinality.sol';
import { SecurityPoolFeeClock } from './SecurityPoolFeeClock.sol';
import { ScaledNetCash, ClaimUnits, FeeTime, PoolTime } from './SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath as SettlementMath } from './SecurityPoolSettlementMath.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
/// @notice Records claims on the ERC-20 held by the settlement authority.
/// @dev Per source book, reconcile raw collateral after each transaction:
///   mints + initial funding + top-ups - payouts - collections
///     = active cash + fee escrow + cash left in this source's frozen reserves.
/// Fractional fee carry is still inside active cash. Never add it a second time.
///
/// Follow one claim through the book:
/// 1. Mint increases active cash and weight. SettlementMath prices the shares.
/// 2. SecurityPoolFeeClock measures funded time. Accrual burns active weight
///    and moves earned cash to escrow. A question catches up on its next read.
/// 3. Scheduling stops its stream. The deadline can change through equality.
///    At pool time strictly past the deadline and child floor, either freeze
///    path moves its weight and backing out of the active basket exactly once.
/// 4. A redemption spends one basket. Its last burn takes the cash residue.
/// 5. Sealing bulk-freezes mature claims and closes active redemptions. Each
///    child inherits active weights with independent cash. Frozen claims and
///    escrow stay payable only at the source, even through nested forks.
///
/// The authority authenticates burns and funds all cash changes atomically.
/// See securityPoolSettlementBook.test.ts for mixed freezes and fork rounding,
/// and securityPoolSettlementSnapshot.test.ts for token custody reconciliation.
contract SecurityPoolSettlementBook is SecurityPoolFeeClock, SecurityPoolFinality {
	uint256 internal constant EXCHANGE_RATE_SCALE = 1e18;
	uint256 internal constant UNIT_SCALE = SettlementMath.SCALE;

	/// @dev Each book clone binds its authority and its minimum outcome exchange rate as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SETTLEMENT_BINDING_INDEX = 0;
	uint256 private constant MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX = 1;

	event AggregateFeesAccrued(uint64 indexed bookId, uint48 securityPoolTimestamp, uint256 rawCash);
	event SettlementBookRepaired(uint64 indexed bookId, uint256 rawCash);
	event BookCreated(uint64 indexed bookId, uint64 indexed sourceBookId, uint256 rawCash, uint256 wholeUnits);
	event SettlementMinted(uint64 indexed bookId, uint256 indexed questionId, uint256 rawCash, uint256 outcomeShares);
	event SettlementRedeemed(uint64 indexed bookId, uint256 indexed questionId, uint256 outcomeShares, uint256 wholeUnits, uint256 rawCash);
	event FinalityScheduled(uint64 indexed bookId, uint256 indexed questionId, uint48 finalAfter);
	event FinalClaimsFrozen(uint64 indexed bookId, uint64 indexed frozenBookId, uint48 securityPoolTimestamp, uint256 wholeUnits, uint256 rawCash);
	/// @dev The stream consumes claim weight even when fork backing is below par.
	event FeeStreamReplaced(uint64 indexed bookId, uint256 indexed questionId, uint128 claimUnitsPerSecond, uint48 end);

	constructor(uint48 endGranularity) SecurityPoolFeeClock(endGranularity) {}

	/// @notice The settlement contract that holds collateral and authorizes book mutations.
	/// @dev The pool root binds its settlement clone here, so only that clone can write.
	function settlementAuthority() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SETTLEMENT_BINDING_INDEX, BINDING_WORDS);
	}

	/// @notice The lowest cash value of one complete set, in units of EXCHANGE_RATE_SCALE.
	function minimumOutcomeExchangeRate() public view returns (uint256) {
		return SecurityPoolBoundClones.word(MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX, BINDING_WORDS);
	}

	modifier onlySettlement() {
		require(msg.sender == settlementAuthority(), 'Only settlement authority');
		_;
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
		ScaledNetCash scaledNetCash = frozenBookId == 0 ? _netCash(bookId, book) : ScaledNetCash.wrap(frozenBooks[frozenBookId].rawCash * UNIT_SCALE);
		state = SettlementMath.cashView(weights, scaledNetCash, totalWeight);
	}

	/// @dev I-MIN-CASH: target allocation is at most (SettlementMath.LIMIT - 1) * UNIT_SCALE.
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

	/// @notice Raw collateral that fits the active book's cash and claim-unit bounds.
	/// Individual questions can impose tighter share and fee-principal limits.
	function mintCapacity(uint64 bookId) external view returns (uint256) {
		Book storage book = _book(bookId);
		if (book.isSealed || !isCashFunded(bookId)) return 0;
		return SettlementMath.mintCapacity(_backing(bookId, book));
	}

	function requiredForkCash(uint64 bookId) public view returns (uint256) {
		Book storage book = _book(bookId);
		FundingTarget memory target = _childTarget(bookId, book);
		return SettlementMath.requiredCash(book.units, target.numerator, target.denominator, 0);
	}

	function _childTarget(uint64 bookId, Book storage book) internal view returns (FundingTarget memory) {
		return book.units != 0 && isCashFunded(bookId) ? FundingTarget(book.rawCash * UNIT_SCALE, book.units) : fundingTargets[bookId];
	}

	function quoteMint(uint64 bookId, uint256 questionId, uint256 rawCash) public view returns (uint256 outcomeShares) {
		return _quoteMint(bookId, questionId, rawCash).shares;
	}

	/// @dev The minted shares with the question state and the claim units the mint credits.
	/// An existing question credits only the units its whole minted shares are worth, rounded up for the
	/// incumbents. The purchased fraction of a share is not a gift to them: if it were, a sole holder could
	/// ratchet one share's value without bound by buying just under two shares and redeeming one (#1832).
	function _quoteMint(uint64 bookId, uint256 questionId, uint256 cash) private view returns (SettlementMath.MintQuote memory quote) {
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
		return SettlementMath.feeBudget(state.units, state.outcomeSupplyAttoShares, minimumOutcomeExchangeRate(), _netCash(bookId, book), book.units);
	}

	function _book(uint64 bookId) internal view returns (Book storage book) {
		require(bookId != 0 && bookId <= lastBookId, 'Unknown settlement book');
		return books[bookId];
	}

	function _activeBook(uint64 bookId) internal view returns (Book storage book) {
		book = _book(bookId);
		require(!book.isSealed, 'Settlement book sealed');
	}

	function _backing(uint64 bookId, Book storage book) private view returns (SettlementMath.Backing memory) {
		return SettlementMath.Backing({ cash: book.rawCash, units: book.units, remainder: feeRemainders[bookId] });
	}

	/// @dev Commit the balances calculated by the same transition used for quotes.
	function _chargeFees(uint64 bookId, Book storage book, ClaimUnits units) private returns (uint256 cash) {
		SettlementMath.Backing memory backing;
		(backing, cash) = SettlementMath.backingAfterFees(_backing(bookId, book), units);
		book.units = backing.units;
		feeRemainders[bookId] = backing.remainder;
		if (cash != 0) {
			book.rawCash = backing.cash;
			_creditEscrow(bookId, book, cash);
		}
	}

	/// @dev Unallocated scaled cash joins fee carry, which moves each whole raw unit to escrow. Otherwise repeated dust
	/// could compound a dust-only book's index until purchases lose precision. A mint's purchased share fraction can exceed one raw unit.
	/// Escrow also arises while accrual is disabled. The settlement authority must collect it in the same transaction
	/// for every funded-book caller, or the next fork seal reverts on uncollected fees.
	function _carryDust(uint64 bookId, Book storage book, uint256 dust) internal {
		uint256 carry = feeRemainders[bookId] + dust;
		// Every caller accrues fees first, so the book clock is the current one.
		uint256 cash = carry / UNIT_SCALE;
		if (cash != 0) {
			book.rawCash -= cash;
			_creditEscrow(bookId, book, cash);
		}
		feeRemainders[bookId] = carry % UNIT_SCALE;
	}

	/// @dev The caller has already debited this cash from active backing.
	function _creditEscrow(uint64 bookId, Book storage book, uint256 cash) private {
		book.escrowedFees += cash;
		emit AggregateFeesAccrued(bookId, book.securityPoolTimestamp, cash);
	}

	/// @notice New books start with fee accrual disabled; the security pool enables it once prices are valid.
	function createBook(uint48 securityPoolTimestamp) external onlySettlement returns (uint64 bookId) {
		bookId = ++lastBookId;
		fundingTargets[bookId] = FundingTarget(1, 1);
		books[bookId].securityPoolTimestamp = securityPoolTimestamp;
		_setFeeMode({ book: books[bookId], funded: false });
		emit BookCreated(bookId, 0, 0, 0);
	}

	/// @notice Seal a source at fork time after protecting claims already final strictly before it.
	/// @dev Sealed sources allow frozen claims and fee collection, but no active-unit redemptions.
	function sealForFork(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		// Keep finality dust with live units: fork-time fee collection bypasses the
		// ordinary settlement path, so sealing must not create fee escrow.
		_freezeMatured(bookId, book, securityPoolTimestamp, DustPolicy.RetainAsBacking);
		book.isSealed = true;
	}

	/// @notice Create a child with independently supplied collateral and every source outcome liability.
	/// @dev Source fee escrow and finalized claims remain source obligations and are not duplicated.
	/// Inherit claim weights and snapshot roots from the sealed source book.
	/// The child starts with fee accrual disabled.
	function createChildBook(uint64 sourceBookId, uint256 fundedCash) external onlySettlement returns (uint64 bookId) {
		Book storage source = _book(sourceBookId);
		require(source.isSealed, 'Settlement source not sealed');
		require(fundedCash <= requiredForkCash(sourceBookId), 'Child cash exceeds liabilities');
		bookId = ++lastBookId;
		Book storage child = books[bookId];
		fundingTargets[bookId] = _childTarget(sourceBookId, source);
		child.rawCash = fundedCash;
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
		_setFeeMode({ book: child, funded: false });
		emit BookCreated(bookId, sourceBookId, fundedCash, SettlementMath.wholeUnits(source.units));
	}

	/// @notice Full-precision claim weights for fork recovery and conservation checks.
	function scaledUnits(uint64 bookId) external view returns (uint256) {
		return _book(bookId).units;
	}

	/// @notice Whether sealing at the fork clock preserves this question as a live source liability.
	function hasLiveForkRecoveryRight(uint64 bookId, uint256 questionId, uint48 forkTimestamp) external view returns (bool) {
		(uint256 supply, ) = forkRecoveryTerms(bookId, questionId, forkTimestamp);
		return supply != 0;
	}

	/// @dev Only live source shares participate. Their units can be zero, so supply determines eligibility.
	function forkRecoveryTerms(uint64 bookId, uint256 questionId, uint48 forkTimestamp) public view returns (uint256 supply, uint256 units) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		ClaimSource source = _resolveClaim(bookId, book, frozenBookId, state.finalAfter, forkTimestamp);
		if (state.outcomeSupplyAttoShares == 0 || (source != ClaimSource.Active && source != ClaimSource.Sealed)) return (0, 0);
		return (state.outcomeSupplyAttoShares, state.units);
	}

	function feeTimestamp(uint64 bookId) external view returns (uint48) {
		return FeeTime.unwrap(_feeTimestamp(_book(bookId)));
	}

	/// @notice Skip an inactive fork window without extending any question's calendar deadline.
	/// @dev The child is prepared before its activation date, so this clock may be in the future
	/// while fees are disabled. Its security pool finality clock and inherited claims do not advance.
	function setFeeClock(uint64 bookId, uint48 nativeTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		require(!book.feesEnabled, 'Pause fees before clock change');
		require(nativeTimestamp >= FeeTime.unwrap(_feeTimestamp(book)), 'Fee clock cannot go backwards');
		book.feeTimeOffset = nativeTimestamp - book.securityPoolTimestamp;
		_setFeeMode({ book: book, funded: false });
	}

	/// @notice Display totals round claim weight up once across the active book.
	/// Use scaledUnits for exact accounting and never sum rounded question values.
	function totals(uint64 bookId) external view returns (uint256 rawCash, uint256 wholeUnits, uint256 escrowedFees, uint48 securityPoolTimestamp, bool isSealed, bool feesEnabled) {
		Book storage book = _book(bookId);
		return (book.rawCash, SettlementMath.wholeUnits(book.units), book.escrowedFees, book.securityPoolTimestamp, book.isSealed, book.feesEnabled);
	}

	/// @notice Donate the active cash deficit.
	/// @dev Settlement passes the book's whole nonzero deficit, computed in the same call.
	function topUp(uint64 bookId, uint256 rawCash) external onlySettlement {
		Book storage book = _activeBook(bookId);
		book.rawCash += rawCash;
		_syncFeeMode(bookId, book);
		emit SettlementBookRepaired(bookId, rawCash);
	}

	/// @notice Mint outcome shares for funded cash.
	function mint(uint64 bookId, uint256 questionId, uint256 rawCash, uint48 securityPoolTimestamp) external onlySettlement returns (uint256 outcomeShares) {
		Book storage book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		require(rawCash > 0, 'Zero settlement funding');
		SettlementMath.MintQuote memory quote = _quoteMint(bookId, questionId, rawCash);
		outcomeShares = quote.shares;
		require(outcomeShares > 0, 'Insufficient outcome shares');
		uint256 dust = SettlementMath.mintDust(quote);
		SettlementMath.applyMint(quote);
		book.rawCash += rawCash;
		book.units += ClaimUnits.unwrap(quote.creditedUnits);
		// Carry after booking the deposit. Dust can exceed the old book's entire cash balance.
		_carryDust(bookId, book, dust);
		_storeQuestion(bookId, questionId, quote.question, 0);
		emit SettlementMinted(bookId, questionId, rawCash, outcomeShares);
	}

	enum DustPolicy {
		CreditToFees,
		RetainAsBacking
	}

	struct Redemption {
		ClaimUnits burned;
		uint256 payout;
		SettlementMath.Release activeRelease;
	}

	/// @dev During runoff, pay only the shares actually burned. Keep the rest eligible
	/// for repair until the donation or a fork seal reserves all mature claims.
	function _redemptionSource(uint64 bookId, Book storage book, uint64 frozenBookId, uint48 deadline, uint48 timestamp) private view returns (ClaimSource) {
		ClaimSource source = _resolveClaim(bookId, book, frozenBookId, deadline, timestamp);
		if (source == ClaimSource.Mature && !book.isSealed && !isCashFunded(bookId)) return ClaimSource.Active;
		return source;
	}

	/// @dev Both reads and writes price the same burn. Funded maturity first reserves
	/// the whole question, then prices the partial burn against that rounded cash.
	function _priceRedemption(ClaimSource source, uint64 frozenBookId, WeightedQuestion memory state, uint256 shares, SettlementMath.Backing memory backing) private view returns (Redemption memory result) {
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

	/// @notice Burn authenticated complete sets or winning outcomes and return their funded cash.
	function redeem(uint64 bookId, uint256 questionId, uint256 outcomeShares, uint48 securityPoolTimestamp) external onlySettlement returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		Book storage book = _book(bookId);
		if (!book.isSealed) _accrueFees(bookId, book, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		require(outcomeShares > 0 && state.outcomeSupplyAttoShares != 0, 'Invalid outcome burn');
		ClaimSource source = _redemptionSource(bookId, book, frozenBookId, state.finalAfter, securityPoolTimestamp);
		require(source != ClaimSource.AncestorReserve, 'Use source final claim');
		require(frozenBookId != 0 || !book.isSealed, 'Use child settlement book');
		Redemption memory result = _priceRedemption(source, frozenBookId, state, outcomeShares, _backing(bookId, book));
		if (source == ClaimSource.Mature && state.units != 0) {
			frozenBookId = _reserveClaim(bookId, book, result.activeRelease, DustPolicy.CreditToFees);
			_storeQuestion(bookId, questionId, state, frozenBookId);
		}
		if (frozenBookId == 0) {
			_applyRelease(bookId, book, result.activeRelease, DustPolicy.CreditToFees);
		} else {
			FrozenBook storage frozen = frozenBooks[frozenBookId];
			frozen.rawCash -= result.payout;
			frozen.units -= ClaimUnits.unwrap(result.burned);
		}
		_reduceQuestionAndFeeRate(bookId, state, outcomeShares, result.burned);
		_storeQuestion(bookId, questionId, state, 0);
		_syncFeeMode(bookId, book);
		rawCash = result.payout;
		wholeUnitsBurned = SettlementMath.wholeUnits(ClaimUnits.unwrap(result.burned));
		emit SettlementRedeemed(bookId, questionId, outcomeShares, wholeUnitsBurned, rawCash);
	}

	/// @dev Update the aggregate fee-rate tree in storage and reduce the question
	/// in memory. The caller persists that question after the tree update.
	function _reduceQuestionAndFeeRate(uint64 bookId, WeightedQuestion memory state, uint256 outcomeShares, ClaimUnits unitsBurned) private {
		uint256 oldRate = state.unitsPerSecond;
		SettlementMath.applyRedemption(state, outcomeShares, unitsBurned);
		// The end stays fixed, so the aggregate tree needs just one net decrease.
		if (oldRate != 0) _changeFeeRate(bookId, state.feeEnd, oldRate - state.unitsPerSecond, DECREASE_BALANCE);
	}

	/// @notice Effective stream after applying the shared horizon, budget and end grid.
	function normalizeFeeStream(uint128 unitsPerSecond, uint48 end, uint48 clock, uint256 budgetUnits) public view returns (uint128, uint48) {
		return SettlementMath.normalizeFeeStream(unitsPerSecond, end, clock, budgetUnits, feeEndGranularity, FEE_END_LIMIT);
	}

	/// @notice Set the claim units charged per second after checkpointing the old streams.
	/// @dev Clamp the end to the fee budget above the backing floor and FEE_END_LIMIT, then round it
	/// down to feeEndGranularity. Runoff and stale prices pause accrual globally, so skipped intervals
	/// are never charged after recap. The budget bound counts from the current fee clock, so a
	/// replacement after a pause can end later than the stream it replaces, at the same rate; its
	/// charges stay within the fee budget above the backing floor.
	function replaceFeeStream(uint64 bookId, uint256 questionId, uint128 unitsPerSecond, uint48 end, uint48 securityPoolTimestamp) external onlySettlement {
		(Book storage book, WeightedQuestion memory state) = _liveQuestion(bookId, questionId, securityPoolTimestamp);
		_replaceFeeStream(bookId, book, questionId, state, unitsPerSecond, end);
		_storeQuestion(bookId, questionId, state, 0);
	}

	/// @dev Checkpoint fees, then load a question whose claim is not yet frozen.
	function _liveQuestion(uint64 bookId, uint256 questionId, uint48 securityPoolTimestamp) private returns (Book storage book, WeightedQuestion memory state) {
		book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		uint64 frozenBookId;
		(state, frozenBookId) = scaledQuestion(bookId, questionId);
		require(frozenBookId == 0, 'Final claim fees closed');
	}

	/// @dev Install the normalized stream in `state` and the aggregate fee-rate index; the caller writes `state`.
	function _replaceFeeStream(uint64 bookId, Book storage book, uint256 questionId, WeightedQuestion memory state, uint128 unitsPerSecond, uint48 end) private {
		uint48 feeClockTimestamp = FeeTime.unwrap(_feeTimestamp(book));
		require(unitsPerSecond == 0 || (state.finalAfter == 0 && end > feeClockTimestamp), 'Invalid question fee interval');
		(unitsPerSecond, end) = normalizeFeeStream(unitsPerSecond, end, feeClockTimestamp, _feeBudget(bookId, book, state));
		uint48 nextEnd = unitsPerSecond == 0 ? 0 : end;
		uint256 previousRate = state.unitsPerSecond;
		// An unchanged end receives one net write; only a moved stream is removed and re-added.
		if (state.feeEnd == nextEnd) {
			bool increasing = unitsPerSecond > previousRate;
			uint256 delta = increasing ? unitsPerSecond - previousRate : previousRate - unitsPerSecond;
			_changeFeeRate(bookId, nextEnd, delta, increasing);
		} else {
			_changeFeeRate(bookId, state.feeEnd, previousRate, DECREASE_BALANCE);
			_changeFeeRate(bookId, nextEnd, unitsPerSecond, INCREASE_BALANCE);
		}
		state.unitsPerSecond = unitsPerSecond;
		state.feeStart = feeClockTimestamp;
		state.feeEnd = nextEnd;
		emit FeeStreamReplaced(bookId, questionId, unitsPerSecond, nextEnd);
	}

	function collectFees(uint64 bookId, uint256 rawCash) external onlySettlement {
		Book storage book = _book(bookId);
		require(rawCash <= book.escrowedFees, 'Fee escrow insufficient');
		book.escrowedFees -= rawCash;
	}

	/// @notice Stop at the last valid price security pool timestamp before advancing through a stale-price period.
	function setFeeAccrualEnabled(uint64 bookId, bool enabled, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _activeBook(bookId);
		_accrueFees(bookId, book, securityPoolTimestamp);
		require(!enabled || FeeTime.unwrap(_feeTimestamp(book)) <= block.timestamp, 'Fee activation is in the future');
		book.feesEnabled = enabled;
		_syncFeeMode(bookId, book);
	}

	/// @notice Stop holding fees and set or cancel finality. A deadline becomes immutable only after maturity.
	/// @dev The authority must replace/cancel this schedule atomically whenever reporting changes it.
	/// Nonzero `resolutionFeeUnits` charge the question's one resolution fee the first time reporting
	/// schedules it while the book is funded, at most the fee budget above the backing floor; a book in
	/// runoff skips the charge and leaves the question uncharged.
	/// The fee joins the fee escrow and is returned so the authority can vest it instead of crediting
	/// it as time-weighted income.
	function scheduleFinality(uint64 bookId, uint256 questionId, uint48 finalAfter, uint48 securityPoolTimestamp, ClaimUnits resolutionFeeUnits) external onlySettlement returns (uint256 resolutionFeeCash) {
		(Book storage book, WeightedQuestion memory state) = _liveQuestion(bookId, questionId, securityPoolTimestamp);
		_replaceFeeStream(bookId, book, questionId, state, 0, 0);
		require(!_isMature(book, state.finalAfter, book.securityPoolTimestamp), 'Final claim immutable');
		require(finalAfter == 0 || finalAfter >= securityPoolTimestamp, 'Finality already elapsed');
		state.finalAfter = finalAfter;
		// A book in runoff skips the charge without recording it, so a schedule after recapitalization collects it.
		if (ClaimUnits.unwrap(resolutionFeeUnits) != 0 && !state.resolutionFeeCharged && isCashFunded(bookId)) {
			state.resolutionFeeCharged = true;
			resolutionFeeUnits = ClaimUnits.wrap(Math.min(ClaimUnits.unwrap(resolutionFeeUnits), _feeBudget(bookId, book, state)));
			resolutionFeeCash = _chargeFees(bookId, book, resolutionFeeUnits);
			state.units -= ClaimUnits.unwrap(resolutionFeeUnits);
		}
		_storeQuestion(bookId, questionId, state, 0);
		emit FinalityScheduled(bookId, questionId, finalAfter);
	}

	/// @notice Checkpoint time fees only. Unrelated maturities stay pending. A sealed book is left unchanged.
	function checkpointFees(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _book(bookId);
		if (!book.isSealed) _accrueFees(bookId, book, securityPoolTimestamp);
	}

	/// @notice Checkpoint fees and reserve a mature claim only if the book is fully funded.
	/// Impaired books keep unpaid shares eligible for repair. Sealed books stay unchanged.
	function finalizeQuestion(uint64 bookId, uint256 questionId, uint48 securityPoolTimestamp) external onlySettlement {
		Book storage book = _book(bookId);
		if (book.isSealed) return;
		_accrueFees(bookId, book, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		if (frozenBookId == 0 && isCashFunded(bookId)) _finalizeQuestion(bookId, book, questionId, state);
	}

	function freezeMatured(uint64 bookId, uint48 securityPoolTimestamp) external onlySettlement returns (uint64 frozenBookId) {
		Book storage book = _activeBook(bookId);
		return _freezeMatured(bookId, book, securityPoolTimestamp, DustPolicy.CreditToFees);
	}

	/// @notice Value at the checkpoint, including active claims in sealed sources.
	function redemptionValueAtCheckpoint(uint64 bookId, uint256 questionId, uint256 shares) external view returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = books[bookId];
		ClaimSource source = _redemptionSource(bookId, book, frozenBookId, state.finalAfter, book.securityPoolTimestamp);
		return _quote(source, frozenBookId, state, shares, _backing(bookId, book));
	}

	/// @notice A child carries no local supply or cash for an ancestor's reserve.
	function questionClaim(uint64 bookId, uint256 questionId) external view returns (uint256 supply, uint256 cash) {
		(WeightedQuestion memory state, uint64 frozenBookId) = scaledQuestion(bookId, questionId);
		Book storage book = books[bookId];
		ClaimSource source = _redemptionSource(bookId, book, frozenBookId, state.finalAfter, book.securityPoolTimestamp);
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
		ClaimSource source = _redemptionSource(bookId, book, frozenBookId, state.finalAfter, securityPoolTimestamp);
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

	function _validateClock(Book storage book, uint48 timestamp) private view returns (PoolTime) {
		require(timestamp >= book.securityPoolTimestamp && timestamp <= block.timestamp, 'Invalid settlement clock');
		return PoolTime.wrap(timestamp);
	}

	function _accrueFees(uint64 bookId, Book storage book, uint48 securityPoolTimestamp) private {
		PoolTime through = _validateClock(book, securityPoolTimestamp);
		FeeWindow memory window = _feeWindow(book, through);
		// The escrow reports at the book clock, so advance it before charging.
		book.securityPoolTimestamp = securityPoolTimestamp;
		if (window.funded) _chargeFees(bookId, book, window.aggregateCharge);
	}

	function _finalizeQuestion(uint64 bookId, Book storage book, uint256 questionId, WeightedQuestion memory state) private returns (uint64 frozenBookId) {
		if (!_isMature(book, state.finalAfter, book.securityPoolTimestamp) || state.units == 0) return 0;
		frozenBookId = _reserveClaim(bookId, book, SettlementMath.release(_backing(bookId, book), ClaimUnits.wrap(state.units)), DustPolicy.CreditToFees);
		_storeQuestion(bookId, questionId, state, frozenBookId);
	}

	function _freezeMatured(uint64 bookId, Book storage book, uint48 securityPoolTimestamp, DustPolicy policy) private returns (uint64 frozenBookId) {
		_accrueFees(bookId, book, securityPoolTimestamp);
		ClaimUnits units = _takeMaturedWeight(book, securityPoolTimestamp);
		if (ClaimUnits.unwrap(units) == 0) return 0;
		frozenBookId = _reserveClaim(bookId, book, SettlementMath.release(_backing(bookId, book), units), policy);
		_recordBulkFreeze(book, securityPoolTimestamp, frozenBookId);
	}

	function _reserveClaim(uint64 bookId, Book storage book, SettlementMath.Release memory amount, DustPolicy policy) private returns (uint64 frozenBookId) {
		_applyRelease(bookId, book, amount, policy);
		uint256 rawCash = amount.cash;
		ClaimUnits units = amount.weight;
		frozenBookId = ++lastFrozenBookId;
		frozenBooks[frozenBookId] = FrozenBook(rawCash, ClaimUnits.unwrap(units), bookId);
		_syncFeeMode(bookId, book);
		emit FinalClaimsFrozen(bookId, frozenBookId, book.securityPoolTimestamp, SettlementMath.wholeUnits(ClaimUnits.unwrap(units)), rawCash);
	}

	/// @notice Claim units available to pay fees after reserving the rounded-up backing floor.
	function scaledAvailableFeeBudget(uint64 bookId, uint256 questionId) public view returns (ClaimUnits) {
		Book storage book = _book(bookId);
		(WeightedQuestion memory state, ) = scaledQuestion(bookId, questionId);
		return ClaimUnits.wrap(_feeBudget(bookId, book, state));
	}

	/// @dev Remove active units for a redemption or a finality reservation at the floored net index.
	/// Only the final removal takes every remaining raw unit. A partial removal from a funded book carries
	/// its sub-unit rounding dust into the fee remainder under CreditToFees, so neither redemptions
	/// nor repeated finality can raise the remaining units' cash index above their target. In runoff the
	/// dust stays as backing for the underfunded units; mints are closed there.
	function _applyRelease(uint64 bookId, Book storage book, SettlementMath.Release memory amount, DustPolicy policy) private {
		uint256 units = ClaimUnits.unwrap(amount.weight);
		if (units != book.units && policy == DustPolicy.CreditToFees && isCashFunded(bookId)) _carryDust(bookId, book, amount.dust);
		book.rawCash -= amount.cash;
		book.units -= units;
		_clearEmptyBook(bookId, book);
	}

	function _clearEmptyBook(uint64 bookId, Book storage book) private {
		if (book.units != 0) return;
		feeRemainders[bookId] = 0;
		fundingTargets[bookId] = FundingTarget(1, 1);
	}

	function _syncFeeMode(uint64 bookId, Book storage book) private {
		bool funded = isCashFunded(bookId) && book.feesEnabled;
		if (_fundedAt(book, _feeTimestamp(book)) != funded) _setFeeMode(book, funded);
	}
}
