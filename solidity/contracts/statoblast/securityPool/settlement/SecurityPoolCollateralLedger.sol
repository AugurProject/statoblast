// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolFinality } from './SecurityPoolFinality.sol';
import { SecurityPoolFeeClock } from './SecurityPoolFeeClock.sol';
import { ScaledNetCash, ClaimUnits, FeeTime, PoolTime } from './SecurityPoolSettlementState.sol';
import { SecurityPoolSettlementMath as SettlementMath } from './SecurityPoolSettlementMath.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
/// @notice Records claims on the ERC-20 held by the settlement authority.
/// @dev Per source collateral state, reconcile raw collateral after each transaction:
///   mints + initial funding + top-ups - payouts - collections
///     = active cash + fee escrow + cash left in this source's frozen reserves.
/// Fractional fee carry is still inside active cash. Never add it a second time.
///
/// Follow one claim through the collateral state:
/// 1. Mint increases active cash and weight. SettlementMath prices the shares.
/// 2. SecurityPoolFeeClock measures funded time. Accrual burns active weight
///    and moves earned cash to escrow. A question catches up on its next read.
/// 3. Scheduling stops its stream. The deadline can change through equality.
///    At pool time strictly past the deadline and child floor, either freeze
///    path moves its weight and backing out of the active basket exactly once.
///    An underfunded collateral state pools those claims in one repairable
///    reserve at the current rate, so they need no more underwriting.
/// 4. A redemption spends one basket. Its last burn takes the cash residue.
/// 5. Sealing bulk-freezes mature claims and closes active redemptions. Each
///    child inherits active weights with independent cash. Frozen claims and
///    escrow stay payable only at the source, even through nested forks.
///
/// The authority authenticates burns and funds all cash changes atomically.
/// See securityPoolCollateralLedger.test.ts for mixed freezes and fork rounding,
/// and securityPoolSettlementSnapshot.test.ts for token custody reconciliation.
contract SecurityPoolCollateralLedger is SecurityPoolFeeClock, SecurityPoolFinality {
	uint256 internal constant EXCHANGE_RATE_SCALE = 1e18;
	uint256 internal constant UNIT_SCALE = SettlementMath.SCALE;

	/// @dev Each collateral ledger clone binds its authority and its minimum outcome exchange rate as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SETTLEMENT_BINDING_INDEX = 0;
	uint256 private constant MINIMUM_OUTCOME_EXCHANGE_RATE_BINDING_INDEX = 1;

	event AggregateFeesAccrued(uint64 indexed collateralStateId, uint48 securityPoolTimestamp, uint256 rawCash);
	/// @dev rawCash is the whole donation. reserveRawCash is the part that restored the repairable reserve.
	event CollateralStateRepaired(uint64 indexed collateralStateId, uint256 rawCash, uint256 reserveRawCash);
	event CollateralStateCreated(uint64 indexed collateralStateId, uint64 indexed sourceStateId, uint256 rawCash, uint256 wholeUnits);
	event SettlementMinted(uint64 indexed collateralStateId, uint256 indexed questionId, uint256 rawCash, uint256 outcomeShares);
	event SettlementRedeemed(uint64 indexed collateralStateId, uint256 indexed questionId, uint256 outcomeShares, uint256 wholeUnits, uint256 rawCash);
	event FinalityScheduled(uint64 indexed collateralStateId, uint256 indexed questionId, uint48 finalAfter);
	event FinalClaimsFrozen(uint64 indexed collateralStateId, uint64 indexed frozenStateId, uint48 securityPoolTimestamp, uint256 wholeUnits, uint256 rawCash);
	/// @dev The stream consumes claim weight even when fork backing is below par.
	event FeeStreamReplaced(uint64 indexed collateralStateId, uint256 indexed questionId, uint128 claimUnitsPerSecond, uint48 end);

	constructor(uint48 endGranularity) SecurityPoolFeeClock(endGranularity) {}

	/// @notice The settlement contract that holds collateral and authorizes collateral state mutations.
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
	/// units as the collateral state, even when a fork changes the collateral backing each unit.
	/// @dev Return a memory copy with fees accrued through the collateral state checkpoint.
	function scaledQuestion(uint64 collateralStateId, uint256 questionId) public view returns (WeightedQuestion memory state, uint64 frozenStateId) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		StoredQuestionState storage stored = _snapshot(collateralState, questionId);
		state = stored.question;
		_materializeFees(collateralState, state, _feeTimestamp(collateralState));
		frozenStateId = _frozenStateId(collateralState, stored);
	}

	/// @notice Cash-facing view. Only this copy converts principal and rate from
	/// claim weights to cash equivalents. All mutations use scaledQuestion.
	function question(uint64 collateralStateId, uint256 questionId) external view returns (Question memory state, uint64 frozenStateId) {
		WeightedQuestion memory weights;
		(weights, frozenStateId) = scaledQuestion(collateralStateId, questionId);
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		uint256 totalWeight = frozenStateId == 0 ? collateralState.units : frozenStates[frozenStateId].units;
		ScaledNetCash scaledNetCash = frozenStateId == 0 ? _netCash(collateralStateId, collateralState) : ScaledNetCash.wrap(frozenStates[frozenStateId].rawCash * UNIT_SCALE);
		state = SettlementMath.cashView(weights, scaledNetCash, totalWeight);
	}

	/// @dev I-MIN-CASH: target allocation is at most (SettlementMath.LIMIT - 1) * UNIT_SCALE.
	/// Targets start at 1:1 or snapshot funded cash/units. Underfunded forks inherit them.
	/// Funded mints round units down and cap cash; all other unit changes decrease units.
	/// Fee remainders stay below UNIT_SCALE, so the helper's scaled intermediate fits.
	function requiredCash(uint64 collateralStateId) public view returns (uint256) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		FundingTarget storage target = fundingTargets[collateralStateId];
		return SettlementMath.requiredCash(collateralState.units, target.numerator, target.denominator, feeRemainders[collateralStateId]);
	}

	function isCashFunded(uint64 collateralStateId) public view returns (bool) {
		return _collateralState(collateralStateId).rawCash >= requiredCash(collateralStateId);
	}

	/// @notice Cash that restores the active basket and the repairable reserve to their funding targets.
	function repairDeficit(uint64 collateralStateId) external view returns (uint256) {
		uint256 cash = _collateralState(collateralStateId).rawCash;
		uint256 required = requiredCash(collateralStateId);
		return Math.saturatingSub(required, cash) + _reserveDeficit(repairableReserves[collateralStateId]);
	}

	/// @dev Fees never accrue on reserved claims, so their target carries no fee remainder.
	function _reserveDeficit(RepairableReserve storage reserve) private view returns (uint256) {
		if (reserve.frozenStateId == 0) return 0;
		FrozenCollateralState storage frozen = frozenStates[reserve.frozenStateId];
		return Math.saturatingSub(SettlementMath.requiredCash(frozen.units, reserve.target.numerator, reserve.target.denominator, 0), frozen.rawCash);
	}

	/// @dev The existing reserve a claim maturing now would join, or zero when it needs a new one.
	/// Only an underfunded collateral state shares a reserve. Pricing and reserving both decide here.
	function _joinableReserve(uint64 collateralStateId) private view returns (uint64 frozenStateId, bool funded) {
		funded = isCashFunded(collateralStateId);
		if (!funded) frozenStateId = repairableReserves[collateralStateId].frozenStateId;
	}

	/// @notice Raw collateral that fits the active collateral state's cash and claim-unit bounds.
	/// Individual questions can impose tighter share and fee-principal limits.
	function mintCapacity(uint64 collateralStateId) external view returns (uint256) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		if (collateralState.isSealed || !isCashFunded(collateralStateId)) return 0;
		return SettlementMath.mintCapacity(_backing(collateralStateId, collateralState));
	}

	function requiredForkCash(uint64 collateralStateId) public view returns (uint256) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		FundingTarget memory target = _childTarget(collateralStateId, collateralState);
		return SettlementMath.requiredCash(collateralState.units, target.numerator, target.denominator, 0);
	}

	function _childTarget(uint64 collateralStateId, UniverseCollateralState storage collateralState) internal view returns (FundingTarget memory) {
		return collateralState.units != 0 && isCashFunded(collateralStateId) ? FundingTarget(collateralState.rawCash * UNIT_SCALE, collateralState.units) : fundingTargets[collateralStateId];
	}

	function quoteMint(uint64 collateralStateId, uint256 questionId, uint256 rawCash) public view returns (uint256 outcomeShares) {
		return _quoteMint(collateralStateId, questionId, rawCash).shares;
	}

	/// @dev The minted shares with the question state and the claim units the mint credits.
	/// An existing question credits only the units its whole minted shares are worth, rounded up for the
	/// incumbents. The purchased fraction of a share is not a gift to them: if it were, a sole holder could
	/// ratchet one share's value without bound by buying just under two shares and redeeming one (#1832).
	function _quoteMint(uint64 collateralStateId, uint256 questionId, uint256 cash) private view returns (SettlementMath.MintQuote memory quote) {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		require(isCashFunded(collateralStateId), 'Settlement in runoff');
		uint64 frozenStateId;
		(quote.question, frozenStateId) = scaledQuestion(collateralStateId, questionId);
		WeightedQuestion memory state = quote.question;
		require(frozenStateId == 0 && state.finalAfter == 0, 'Settlement mint closed');
		quote.rawCash = cash;
		quote.backing = _backing(collateralStateId, collateralState);
		uint256 addedUnits = SettlementMath.checkedMintUnits(cash, quote.backing);
		if (state.outcomeSupplyAttoShares == 0) {
			quote.shares = cash;
			quote.creditedUnits = ClaimUnits.wrap(addedUnits);
			return quote;
		}
		uint256 value = SettlementMath.scaledValue(state.units, _netCash(collateralStateId, collateralState), collateralState.units);
		require(Math.mulDiv(value, EXCHANGE_RATE_SCALE / UNIT_SCALE, state.outcomeSupplyAttoShares) >= minimumOutcomeExchangeRate(), 'Outcome exchange below minimum');
		quote.shares = Math.mulDiv(addedUnits, state.outcomeSupplyAttoShares, state.units);
		// shares * units / supply <= addedUnits, so the ceiling never exceeds the purchased units.
		quote.creditedUnits = ClaimUnits.wrap(Math.mulDiv(quote.shares, state.units, state.outcomeSupplyAttoShares, Math.Rounding.Ceil));
	}

	function quoteMintPrincipal(uint64 collateralStateId, uint256 questionId, uint256 rawCash) external view returns (uint256 principalCash, ClaimUnits principal, ClaimUnits budget) {
		SettlementMath.MintQuote memory quote = _quoteMint(collateralStateId, questionId, rawCash);
		principalCash = SettlementMath.quoteMintPrincipal(quote);
		// Project the same net backing as mint, including the uncredited fraction carried to fees.
		uint256 remainder = quote.backing.remainder + SettlementMath.mintDust(quote);
		ScaledNetCash net = SettlementMath.netCash(quote.backing.cash + rawCash, remainder);
		SettlementMath.applyMint(quote);
		principal = quote.question.principalUnits;
		budget = ClaimUnits.wrap(SettlementMath.feeBudget(quote.question.units, quote.question.outcomeSupplyAttoShares, minimumOutcomeExchangeRate(), net, quote.backing.units + ClaimUnits.unwrap(quote.creditedUnits)));
	}

	function _netCash(uint64 collateralStateId, UniverseCollateralState storage collateralState) internal view returns (ScaledNetCash) {
		return SettlementMath.netCash(collateralState.rawCash, feeRemainders[collateralStateId]);
	}

	function _feeBudget(uint64 collateralStateId, UniverseCollateralState storage collateralState, WeightedQuestion memory state) internal view returns (uint256) {
		// The fee clock pauses in runoff. Size the dormant stream for the cash at which
		// it will resume, even if a later child inherits it without another refresh.
		uint256 cash = Math.max(collateralState.rawCash, requiredCash(collateralStateId));
		return SettlementMath.feeBudget(state.units, state.outcomeSupplyAttoShares, minimumOutcomeExchangeRate(), SettlementMath.netCash(cash, feeRemainders[collateralStateId]), collateralState.units);
	}

	function _collateralState(uint64 collateralStateId) internal view returns (UniverseCollateralState storage collateralState) {
		require(collateralStateId != 0 && collateralStateId <= lastCollateralStateId, 'Unknown collateral state');
		return collateralStates[collateralStateId];
	}

	function _activeCollateralState(uint64 collateralStateId) internal view returns (UniverseCollateralState storage collateralState) {
		collateralState = _collateralState(collateralStateId);
		require(!collateralState.isSealed, 'Collateral state sealed');
	}

	function _backing(uint64 collateralStateId, UniverseCollateralState storage collateralState) private view returns (SettlementMath.Backing memory) {
		return SettlementMath.Backing({ cash: collateralState.rawCash, units: collateralState.units, remainder: feeRemainders[collateralStateId] });
	}

	/// @dev Commit the balances calculated by the same transition used for quotes.
	function _chargeFees(uint64 collateralStateId, UniverseCollateralState storage collateralState, ClaimUnits units) private returns (uint256 cash) {
		SettlementMath.Backing memory backing;
		(backing, cash) = SettlementMath.backingAfterFees(_backing(collateralStateId, collateralState), units);
		collateralState.units = backing.units;
		feeRemainders[collateralStateId] = backing.remainder;
		if (cash != 0) {
			collateralState.rawCash = backing.cash;
			_creditEscrow(collateralStateId, collateralState, cash);
		}
	}

	/// @dev Unallocated scaled cash joins fee carry, which moves each whole raw unit to escrow. Otherwise repeated dust
	/// could compound a dust-only collateral state's index until purchases lose precision. A mint's purchased share fraction can exceed one raw unit.
	/// Escrow also arises while accrual is disabled. The settlement authority must collect it in the same transaction
	/// for every caller operating on a funded collateral state, or the next fork seal reverts on uncollected fees.
	function _carryDust(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint256 dust) internal {
		uint256 carry = feeRemainders[collateralStateId] + dust;
		// Every caller accrues fees first, so the collateral state clock is the current one.
		uint256 cash = carry / UNIT_SCALE;
		if (cash != 0) {
			collateralState.rawCash -= cash;
			_creditEscrow(collateralStateId, collateralState, cash);
		}
		feeRemainders[collateralStateId] = carry % UNIT_SCALE;
	}

	/// @dev The caller has already debited this cash from active backing.
	function _creditEscrow(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint256 cash) private {
		collateralState.escrowedFees += cash;
		emit AggregateFeesAccrued(collateralStateId, collateralState.securityPoolTimestamp, cash);
	}

	/// @notice Settlement enables accrual after setting the initial clock for the origin or a live fork child.
	function createCollateralState(uint48 securityPoolTimestamp) external onlySettlement returns (uint64 collateralStateId) {
		collateralStateId = ++lastCollateralStateId;
		fundingTargets[collateralStateId] = FundingTarget(1, 1);
		collateralStates[collateralStateId].securityPoolTimestamp = securityPoolTimestamp;
		_setFeeMode({ collateralState: collateralStates[collateralStateId], funded: false });
		emit CollateralStateCreated(collateralStateId, 0, 0, 0);
	}

	/// @notice Seal a source at fork time after protecting claims already final strictly before it.
	/// @dev Sealed sources allow frozen claims and fee collection, but no active-unit redemptions.
	function sealForFork(uint64 collateralStateId, uint48 securityPoolTimestamp) external onlySettlement {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		// Keep finality dust with live units: fork-time fee collection bypasses the
		// ordinary settlement path, so sealing must not create fee escrow.
		_freezeMatured(collateralStateId, collateralState, securityPoolTimestamp, DustPolicy.RetainAsBacking);
		collateralState.isSealed = true;
	}

	/// @notice Create a child with independently supplied collateral and every source outcome liability.
	/// @dev Source fee escrow and finalized claims remain source obligations and are not duplicated.
	/// Inherit claim weights and snapshot roots from the sealed source collateral state.
	/// The child starts with fee accrual disabled.
	function createChildCollateralState(uint64 sourceStateId, uint256 fundedCash) external onlySettlement returns (uint64 collateralStateId) {
		UniverseCollateralState storage source = _collateralState(sourceStateId);
		require(source.isSealed, 'Settlement source not sealed');
		require(fundedCash <= requiredForkCash(sourceStateId), 'Child cash exceeds liabilities');
		collateralStateId = ++lastCollateralStateId;
		UniverseCollateralState storage child = collateralStates[collateralStateId];
		fundingTargets[collateralStateId] = _childTarget(sourceStateId, source);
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
		_setFeeMode({ collateralState: child, funded: false });
		emit CollateralStateCreated(collateralStateId, sourceStateId, fundedCash, SettlementMath.wholeUnits(source.units));
	}

	/// @notice Full-precision claim weights for fork recovery and conservation checks.
	function scaledUnits(uint64 collateralStateId) external view returns (uint256) {
		return _collateralState(collateralStateId).units;
	}

	/// @notice Whether sealing at the fork clock preserves this question as a live source liability.
	function hasLiveForkRecoveryRight(uint64 collateralStateId, uint256 questionId, uint48 forkTimestamp) external view returns (bool) {
		(uint256 supply, ) = forkRecoveryTerms(collateralStateId, questionId, forkTimestamp);
		return supply != 0;
	}

	/// @dev Only live source shares participate. Their units can be zero, so supply determines eligibility.
	function forkRecoveryTerms(uint64 collateralStateId, uint256 questionId, uint48 forkTimestamp) public view returns (uint256 supply, uint256 units) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		ClaimSource source = _resolveClaim(collateralStateId, collateralState, frozenStateId, state.finalAfter, forkTimestamp);
		if (state.outcomeSupplyAttoShares == 0 || (source != ClaimSource.Active && source != ClaimSource.Sealed)) return (0, 0);
		return (state.outcomeSupplyAttoShares, state.units);
	}

	function feeTimestamp(uint64 collateralStateId) external view returns (uint48) {
		return FeeTime.unwrap(_feeTimestamp(_collateralState(collateralStateId)));
	}

	/// @notice Skip an inactive fork window without extending any question's calendar deadline.
	/// @dev The child is prepared before its activation date, so this clock may be in the future
	/// while fees are disabled. Its security pool finality clock and inherited claims do not advance.
	function setFeeClock(uint64 collateralStateId, uint48 nativeTimestamp) external onlySettlement {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		require(!collateralState.feesEnabled, 'Pause fees before clock change');
		require(nativeTimestamp >= FeeTime.unwrap(_feeTimestamp(collateralState)), 'Fee clock cannot go backwards');
		collateralState.feeTimeOffset = nativeTimestamp - collateralState.securityPoolTimestamp;
		_setFeeMode({ collateralState: collateralState, funded: false });
	}

	/// @notice Display totals round claim weight up once across the active collateral state.
	/// Use scaledUnits for exact accounting and never sum rounded question values.
	function totals(uint64 collateralStateId) external view returns (uint256 rawCash, uint256 wholeUnits, uint256 escrowedFees, uint48 securityPoolTimestamp, bool isSealed, bool feesEnabled) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		return (collateralState.rawCash, SettlementMath.wholeUnits(collateralState.units), collateralState.escrowedFees, collateralState.securityPoolTimestamp, collateralState.isSealed, collateralState.feesEnabled);
	}

	/// @notice Donate the whole repair deficit: the repairable reserve's share, then the active basket's.
	/// @dev Settlement passes the nonzero repairDeficit, computed in the same call.
	function topUp(uint64 collateralStateId, uint256 rawCash) external onlySettlement {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		RepairableReserve storage reserve = repairableReserves[collateralStateId];
		uint256 reserveCash = _reserveDeficit(reserve);
		if (reserveCash != 0) frozenStates[reserve.frozenStateId].rawCash += reserveCash;
		collateralState.rawCash += rawCash - reserveCash;
		_syncFeeMode(collateralStateId, collateralState);
		emit CollateralStateRepaired(collateralStateId, rawCash, reserveCash);
	}

	/// @notice Mint outcome shares for funded cash.
	function mint(uint64 collateralStateId, uint256 questionId, uint256 rawCash, uint48 securityPoolTimestamp) external onlySettlement returns (uint256 outcomeShares) {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		_accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		require(rawCash > 0, 'Zero settlement funding');
		SettlementMath.MintQuote memory quote = _quoteMint(collateralStateId, questionId, rawCash);
		outcomeShares = quote.shares;
		require(outcomeShares > 0, 'Insufficient outcome shares');
		uint256 dust = SettlementMath.mintDust(quote);
		SettlementMath.applyMint(quote);
		collateralState.rawCash += rawCash;
		collateralState.units += ClaimUnits.unwrap(quote.creditedUnits);
		// Carry after recording the deposit. Dust can exceed the old collateral state's entire cash balance.
		_carryDust(collateralStateId, collateralState, dust);
		_storeQuestion(collateralStateId, questionId, quote.question, 0);
		emit SettlementMinted(collateralStateId, questionId, rawCash, outcomeShares);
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

	/// @dev Both reads and writes price the same burn. Maturity first reserves the whole question,
	/// then prices the partial burn against that rounded cash. An underfunded collateral state
	/// reserves into its shared repairable reserve, so the burn is priced against the joined basket.
	function _priceRedemption(uint64 collateralStateId, ClaimSource source, uint64 frozenStateId, WeightedQuestion memory state, uint256 shares, SettlementMath.Backing memory backing) private view returns (Redemption memory result) {
		result.burned = SettlementMath.redemptionUnits(state, shares);
		uint256 burned = ClaimUnits.unwrap(result.burned);
		if (source == ClaimSource.LocalReserve) {
			FrozenCollateralState storage frozen = frozenStates[frozenStateId];
			result.payout = SettlementMath.cashForUnits(frozen.rawCash, frozen.units, 0, burned);
		} else if (source == ClaimSource.Mature) {
			result.activeRelease = SettlementMath.release(backing, ClaimUnits.wrap(state.units));
			uint256 reserveCash = result.activeRelease.cash;
			uint256 reserveUnits = state.units;
			// A claim that opens its own reserve is priced alone.
			(uint64 joinedId, ) = _joinableReserve(collateralStateId);
			if (joinedId != 0) {
				FrozenCollateralState storage joined = frozenStates[joinedId];
				reserveCash += joined.rawCash;
				reserveUnits += joined.units;
			}
			result.payout = SettlementMath.cashForUnits(reserveCash, reserveUnits, 0, burned);
		} else {
			result.activeRelease = SettlementMath.release(backing, result.burned);
			result.payout = result.activeRelease.cash;
		}
	}

	/// @notice Burn authenticated complete sets or winning outcomes and return their funded cash.
	function redeem(uint64 collateralStateId, uint256 questionId, uint256 outcomeShares, uint48 securityPoolTimestamp) external onlySettlement returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		if (!collateralState.isSealed) _accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		require(outcomeShares > 0 && state.outcomeSupplyAttoShares != 0, 'Invalid outcome burn');
		ClaimSource source = _resolveClaim(collateralStateId, collateralState, frozenStateId, state.finalAfter, securityPoolTimestamp);
		require(source != ClaimSource.AncestorReserve, 'Use source final claim');
		require(frozenStateId != 0 || !collateralState.isSealed, 'Use child collateral state');
		Redemption memory result = _priceRedemption(collateralStateId, source, frozenStateId, state, outcomeShares, _backing(collateralStateId, collateralState));
		if (source == ClaimSource.Mature && state.units != 0) {
			// Nothing has changed the backing or the claim since pricing, so this reserves exactly the release priced above.
			frozenStateId = _reserveClaim(collateralStateId, collateralState, ClaimUnits.wrap(state.units), DustPolicy.CreditToFees);
			_storeQuestion(collateralStateId, questionId, state, frozenStateId);
		}
		if (frozenStateId == 0) {
			_applyRelease(collateralStateId, collateralState, result.activeRelease, DustPolicy.CreditToFees);
		} else {
			FrozenCollateralState storage frozen = frozenStates[frozenStateId];
			frozen.rawCash -= result.payout;
			frozen.units -= ClaimUnits.unwrap(result.burned);
		}
		_reduceQuestionAndFeeRate(collateralStateId, state, outcomeShares, result.burned);
		_storeQuestion(collateralStateId, questionId, state, 0);
		_syncFeeMode(collateralStateId, collateralState);
		rawCash = result.payout;
		wholeUnitsBurned = SettlementMath.wholeUnits(ClaimUnits.unwrap(result.burned));
		emit SettlementRedeemed(collateralStateId, questionId, outcomeShares, wholeUnitsBurned, rawCash);
	}

	/// @dev Update the aggregate fee-rate tree in storage and reduce the question
	/// in memory. The caller persists that question after the tree update.
	function _reduceQuestionAndFeeRate(uint64 collateralStateId, WeightedQuestion memory state, uint256 outcomeShares, ClaimUnits unitsBurned) private {
		uint256 oldRate = state.unitsPerSecond;
		SettlementMath.applyRedemption(state, outcomeShares, unitsBurned);
		// The end stays fixed, so the aggregate tree needs just one net decrease.
		if (oldRate != 0) _changeFeeRate(collateralStateId, state.feeEnd, oldRate - state.unitsPerSecond, DECREASE_BALANCE);
	}

	/// @notice Effective stream after applying the shared horizon, budget and end grid.
	function normalizeFeeStream(uint128 unitsPerSecond, uint48 end, uint48 clock, uint256 budgetUnits) public view returns (uint128, uint48) {
		return SettlementMath.normalizeFeeStream(unitsPerSecond, end, clock, budgetUnits, feeEndGranularity, FEE_END_LIMIT);
	}

	/// @notice Set the claim units charged per second after checkpointing the old streams.
	/// @dev Clamp the end to the fee budget above the backing floor and FEE_END_LIMIT, then round it
	/// down to feeEndGranularity. Runoff pauses accrual globally, so skipped intervals
	/// are never charged after recap. The budget bound counts from the current fee clock, so a
	/// replacement after a pause can end later than the stream it replaces, at the same rate; its
	/// charges stay within the fee budget above the backing floor.
	function replaceFeeStream(uint64 collateralStateId, uint256 questionId, uint128 unitsPerSecond, uint48 end, uint48 securityPoolTimestamp) external onlySettlement {
		(UniverseCollateralState storage collateralState, WeightedQuestion memory state) = _liveQuestion(collateralStateId, questionId, securityPoolTimestamp);
		_replaceFeeStream(collateralStateId, collateralState, questionId, state, unitsPerSecond, end);
		_storeQuestion(collateralStateId, questionId, state, 0);
	}

	/// @dev Checkpoint fees, then load a question whose claim is not yet frozen.
	function _liveQuestion(uint64 collateralStateId, uint256 questionId, uint48 securityPoolTimestamp) private returns (UniverseCollateralState storage collateralState, WeightedQuestion memory state) {
		collateralState = _activeCollateralState(collateralStateId);
		_accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		uint64 frozenStateId;
		(state, frozenStateId) = scaledQuestion(collateralStateId, questionId);
		require(frozenStateId == 0, 'Final claim fees closed');
	}

	/// @dev Install the normalized stream in `state` and the aggregate fee-rate index; the caller writes `state`.
	function _replaceFeeStream(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint256 questionId, WeightedQuestion memory state, uint128 unitsPerSecond, uint48 end) private {
		uint48 feeClockTimestamp = FeeTime.unwrap(_feeTimestamp(collateralState));
		require(unitsPerSecond == 0 || (state.finalAfter == 0 && end > feeClockTimestamp), 'Invalid question fee interval');
		(unitsPerSecond, end) = normalizeFeeStream(unitsPerSecond, end, feeClockTimestamp, _feeBudget(collateralStateId, collateralState, state));
		uint48 nextEnd = unitsPerSecond == 0 ? 0 : end;
		uint256 previousRate = state.unitsPerSecond;
		// An unchanged end receives one net write; only a moved stream is removed and re-added.
		if (state.feeEnd == nextEnd) {
			bool increasing = unitsPerSecond > previousRate;
			uint256 delta = increasing ? unitsPerSecond - previousRate : previousRate - unitsPerSecond;
			_changeFeeRate(collateralStateId, nextEnd, delta, increasing);
		} else {
			_changeFeeRate(collateralStateId, state.feeEnd, previousRate, DECREASE_BALANCE);
			_changeFeeRate(collateralStateId, nextEnd, unitsPerSecond, INCREASE_BALANCE);
		}
		state.unitsPerSecond = unitsPerSecond;
		state.feeStart = feeClockTimestamp;
		state.feeEnd = nextEnd;
		emit FeeStreamReplaced(collateralStateId, questionId, unitsPerSecond, nextEnd);
	}

	function collectFees(uint64 collateralStateId, uint256 rawCash) external onlySettlement {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		require(rawCash <= collateralState.escrowedFees, 'Fee escrow insufficient');
		collateralState.escrowedFees -= rawCash;
	}

	/// @notice Checkpoint the old fee mode before switching at the supplied pool time.
	function setFeeAccrualEnabled(uint64 collateralStateId, bool enabled, uint48 securityPoolTimestamp) external onlySettlement {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		_accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		require(!enabled || FeeTime.unwrap(_feeTimestamp(collateralState)) <= block.timestamp, 'Fee activation is in the future');
		collateralState.feesEnabled = enabled;
		_syncFeeMode(collateralStateId, collateralState);
	}

	/// @notice Stop holding fees and set or cancel finality. A deadline becomes immutable only after maturity.
	/// @dev The authority must replace/cancel this schedule atomically whenever reporting changes it.
	/// Nonzero `resolutionFeeUnits` charge the question's one resolution fee the first time reporting
	/// schedules it while the collateral state is funded, at most the fee budget above the backing floor; a collateral state in
	/// runoff skips the charge and leaves the question uncharged.
	/// The fee joins the fee escrow and is returned so the authority can vest it instead of crediting
	/// it as time-weighted income.
	function scheduleFinality(uint64 collateralStateId, uint256 questionId, uint48 finalAfter, uint48 securityPoolTimestamp, ClaimUnits resolutionFeeUnits) external onlySettlement returns (uint256 resolutionFeeCash) {
		(UniverseCollateralState storage collateralState, WeightedQuestion memory state) = _liveQuestion(collateralStateId, questionId, securityPoolTimestamp);
		_replaceFeeStream(collateralStateId, collateralState, questionId, state, 0, 0);
		require(!_isMature(collateralState, state.finalAfter, collateralState.securityPoolTimestamp), 'Final claim immutable');
		require(finalAfter == 0 || finalAfter >= securityPoolTimestamp, 'Finality already elapsed');
		state.finalAfter = finalAfter;
		// A collateral state in runoff skips the charge without recording it, so a schedule after recapitalization collects it.
		if (ClaimUnits.unwrap(resolutionFeeUnits) != 0 && !state.resolutionFeeCharged && isCashFunded(collateralStateId)) {
			state.resolutionFeeCharged = true;
			resolutionFeeUnits = ClaimUnits.wrap(Math.min(ClaimUnits.unwrap(resolutionFeeUnits), _feeBudget(collateralStateId, collateralState, state)));
			resolutionFeeCash = _chargeFees(collateralStateId, collateralState, resolutionFeeUnits);
			state.units -= ClaimUnits.unwrap(resolutionFeeUnits);
		}
		_storeQuestion(collateralStateId, questionId, state, 0);
		emit FinalityScheduled(collateralStateId, questionId, finalAfter);
	}

	/// @notice Checkpoint time fees only. Unrelated maturities stay pending. A sealed collateral state is left unchanged.
	function checkpointFees(uint64 collateralStateId, uint48 securityPoolTimestamp) external onlySettlement {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		if (!collateralState.isSealed) _accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
	}

	/// @notice Checkpoint fees and reserve a mature claim, which then stops counting as underwriting demand.
	/// An underfunded collateral state reserves it at the current rate and keeps it eligible for repair.
	/// Sealed collateral states stay unchanged.
	function finalizeQuestion(uint64 collateralStateId, uint256 questionId, uint48 securityPoolTimestamp) external onlySettlement {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		if (collateralState.isSealed) return;
		_accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		if (frozenStateId == 0) _finalizeQuestion(collateralStateId, collateralState, questionId, state);
	}

	function freezeMatured(uint64 collateralStateId, uint48 securityPoolTimestamp) external onlySettlement returns (uint64 frozenStateId) {
		UniverseCollateralState storage collateralState = _activeCollateralState(collateralStateId);
		return _freezeMatured(collateralStateId, collateralState, securityPoolTimestamp, DustPolicy.CreditToFees);
	}

	/// @notice Value at the checkpoint, including active claims in sealed sources.
	function redemptionValueAtCheckpoint(uint64 collateralStateId, uint256 questionId, uint256 shares) external view returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		UniverseCollateralState storage collateralState = collateralStates[collateralStateId];
		ClaimSource source = _resolveClaim(collateralStateId, collateralState, frozenStateId, state.finalAfter, collateralState.securityPoolTimestamp);
		return _quote(collateralStateId, source, frozenStateId, state, shares, _backing(collateralStateId, collateralState));
	}

	/// @notice A child carries no local supply or cash for an ancestor's reserve.
	function questionClaim(uint64 collateralStateId, uint256 questionId) external view returns (uint256 supply, uint256 cash) {
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		UniverseCollateralState storage collateralState = collateralStates[collateralStateId];
		ClaimSource source = _resolveClaim(collateralStateId, collateralState, frozenStateId, state.finalAfter, collateralState.securityPoolTimestamp);
		if (source == ClaimSource.AncestorReserve) return (0, 0);
		supply = state.outcomeSupplyAttoShares;
		(cash, ) = _quote(collateralStateId, source, frozenStateId, state, supply, _backing(collateralStateId, collateralState));
	}

	function _quote(uint64 collateralStateId, ClaimSource source, uint64 frozenStateId, WeightedQuestion memory state, uint256 shares, SettlementMath.Backing memory backing) private view returns (uint256 cash, uint256 wholeUnitsBurned) {
		if (source == ClaimSource.AncestorReserve) {
			SettlementMath.redemptionUnits(state, shares);
			return (0, 0);
		}
		Redemption memory result = _priceRedemption(collateralStateId, source, frozenStateId, state, shares, backing);
		return (result.payout, SettlementMath.wholeUnits(ClaimUnits.unwrap(result.burned)));
	}

	/// @notice Payable proceeds with an explicit fee cutoff. Both inputs use pool time.
	function previewRedemptionWithFeeCutoff(uint64 collateralStateId, uint256 questionId, uint256 shares, uint48 securityPoolTimestamp, uint48 feeThrough) external view returns (uint256 rawCash, uint256 wholeUnitsBurned) {
		(WeightedQuestion memory state, uint64 frozenStateId) = scaledQuestion(collateralStateId, questionId);
		UniverseCollateralState storage collateralState = collateralStates[collateralStateId];
		ClaimSource source = _resolveClaim(collateralStateId, collateralState, frozenStateId, state.finalAfter, securityPoolTimestamp);
		SettlementMath.Backing memory backing = _backing(collateralStateId, collateralState);
		if (frozenStateId == 0) {
			if (collateralState.isSealed) return (0, 0);
			PoolTime finality = _validateClock(collateralState, securityPoolTimestamp);
			FeeWindow memory window = _feeWindow(collateralState, _feeCutoff(collateralState, finality, feeThrough));
			if (window.funded) {
				(backing, ) = SettlementMath.backingAfterFees(backing, window.aggregateCharge);
				_materializeFees(collateralState, state, window.nativeEnd);
			}
		}
		return _quote(collateralStateId, source, frozenStateId, state, shares, backing);
	}

	/// @dev A simulated pause can cap the fee interval but cannot rewind the collateral state
	/// or push accrual beyond the validated redemption time.
	function _feeCutoff(UniverseCollateralState storage collateralState, PoolTime finality, uint48 feeThrough) private view returns (PoolTime) {
		uint256 end = Math.min(PoolTime.unwrap(finality), feeThrough);
		return PoolTime.wrap(uint48(Math.max(collateralState.securityPoolTimestamp, end)));
	}

	function _validateClock(UniverseCollateralState storage collateralState, uint48 timestamp) private view returns (PoolTime) {
		require(timestamp >= collateralState.securityPoolTimestamp && timestamp <= block.timestamp, 'Invalid settlement clock');
		return PoolTime.wrap(timestamp);
	}

	function _accrueFees(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint48 securityPoolTimestamp) private {
		PoolTime through = _validateClock(collateralState, securityPoolTimestamp);
		FeeWindow memory window = _feeWindow(collateralState, through);
		// The escrow reports at the collateral state clock, so advance it before charging.
		collateralState.securityPoolTimestamp = securityPoolTimestamp;
		if (window.funded) _chargeFees(collateralStateId, collateralState, window.aggregateCharge);
	}

	function _finalizeQuestion(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint256 questionId, WeightedQuestion memory state) private returns (uint64 frozenStateId) {
		if (!_isMature(collateralState, state.finalAfter, collateralState.securityPoolTimestamp) || state.units == 0) return 0;
		frozenStateId = _reserveClaim(collateralStateId, collateralState, ClaimUnits.wrap(state.units), DustPolicy.CreditToFees);
		_storeQuestion(collateralStateId, questionId, state, frozenStateId);
	}

	function _freezeMatured(uint64 collateralStateId, UniverseCollateralState storage collateralState, uint48 securityPoolTimestamp, DustPolicy policy) private returns (uint64 frozenStateId) {
		_accrueFees(collateralStateId, collateralState, securityPoolTimestamp);
		ClaimUnits units = _takeMaturedWeight(collateralState, securityPoolTimestamp);
		if (ClaimUnits.unwrap(units) == 0) return 0;
		frozenStateId = _reserveClaim(collateralStateId, collateralState, units, policy);
		_recordBulkFreeze(collateralState, securityPoolTimestamp, frozenStateId);
	}

	/// @dev A funded claim gets its own reserve at par. Underfunded claims share one, because a donation
	/// must restore every one of them without iterating. They all leave the basket at its one runoff rate,
	/// so sharing moves only raw-unit rounding between them.
	function _reserveClaim(uint64 collateralStateId, UniverseCollateralState storage collateralState, ClaimUnits weight, DustPolicy policy) private returns (uint64 frozenStateId) {
		bool funded;
		(frozenStateId, funded) = _joinableReserve(collateralStateId);
		if (frozenStateId == 0) {
			frozenStateId = ++lastFrozenStateId;
			frozenStates[frozenStateId].sourceStateId = collateralStateId;
			// Releasing the last active unit resets the basket's own target, so save it first.
			if (!funded) repairableReserves[collateralStateId] = RepairableReserve(frozenStateId, fundingTargets[collateralStateId]);
		}
		SettlementMath.Release memory amount = SettlementMath.release(_backing(collateralStateId, collateralState), weight);
		_applyRelease(collateralStateId, collateralState, amount, policy);
		uint256 units = ClaimUnits.unwrap(weight);
		FrozenCollateralState storage frozen = frozenStates[frozenStateId];
		frozen.rawCash += amount.cash;
		frozen.units += units;
		_syncFeeMode(collateralStateId, collateralState);
		emit FinalClaimsFrozen(collateralStateId, frozenStateId, collateralState.securityPoolTimestamp, SettlementMath.wholeUnits(units), amount.cash);
	}

	/// @notice Claim units available to pay fees after reserving the rounded-up backing floor.
	function scaledAvailableFeeBudget(uint64 collateralStateId, uint256 questionId) public view returns (ClaimUnits) {
		UniverseCollateralState storage collateralState = _collateralState(collateralStateId);
		(WeightedQuestion memory state, ) = scaledQuestion(collateralStateId, questionId);
		return ClaimUnits.wrap(_feeBudget(collateralStateId, collateralState, state));
	}

	/// @dev Remove active units for a redemption or a finality reservation at the floored net index.
	/// Only the final removal takes every remaining raw unit. A partial removal from a funded collateral state carries
	/// its sub-unit rounding dust into the fee remainder under CreditToFees, so neither redemptions
	/// nor repeated finality can raise the remaining units' cash index above their target. In runoff the
	/// dust stays as backing for the underfunded units; mints are closed there.
	function _applyRelease(uint64 collateralStateId, UniverseCollateralState storage collateralState, SettlementMath.Release memory amount, DustPolicy policy) private {
		uint256 units = ClaimUnits.unwrap(amount.weight);
		if (units != collateralState.units && policy == DustPolicy.CreditToFees && isCashFunded(collateralStateId)) _carryDust(collateralStateId, collateralState, amount.dust);
		collateralState.rawCash -= amount.cash;
		collateralState.units -= units;
		_clearEmptyCollateralState(collateralStateId, collateralState);
	}

	function _clearEmptyCollateralState(uint64 collateralStateId, UniverseCollateralState storage collateralState) private {
		if (collateralState.units != 0) return;
		feeRemainders[collateralStateId] = 0;
		fundingTargets[collateralStateId] = FundingTarget(1, 1);
	}

	function _syncFeeMode(uint64 collateralStateId, UniverseCollateralState storage collateralState) private {
		bool funded = isCashFunded(collateralStateId) && collateralState.feesEnabled;
		if (_fundedAt(collateralState, _feeTimestamp(collateralState)) != funded) _setFeeMode(collateralState, funded);
	}
}
