// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolReporterLedger } from '../reporting/SecurityPoolReporterLedger.sol';
import { ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolFeePolicy } from './SecurityPoolFeePolicy.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { Collateral } from '../../../Collateral.sol';
import { SecurityPoolCapitalLedger } from '../capital/SecurityPoolCapitalLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolSettlementBook } from './SecurityPoolSettlementBook.sol';
import { IERC20 } from '../../../IERC20.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';

/// @notice ERC20 custody for the security pool's virtual question and branch settlement books.
/// @dev The root admits purchases. Only registered question ledgers can redeem.
/// At rest, settlement collateral backs active book cash, frozen claims, escrowed
/// fees, unpaid capital fees and unassigned fork cash across all universes. Count
/// a sealed parent's unassigned balance once, never again as active book cash.
/// Purchase fees go directly to capital. A holding fee moves from active cash to
/// escrow to capital debt without moving tokens. Only withdrawal pays that debt.
/// After synchronization, demand equals active cash. During a purchase capital
/// reserves the deposit first. See SecurityPool for the transaction map and
/// securityPoolSettlementSnapshot.test.ts for the live, single-book invariant.
contract SecurityPoolSettlement {
	/// @dev Each settlement clone binds its security pool and that pool's collateral token as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SECURITY_POOL_BINDING_INDEX = 0;
	uint256 private constant COLLATERAL_TOKEN_BINDING_INDEX = 1;

	// operationLock spans the entire mint or redemption, including callbacks.
	// custodyLock protects book and custody changes. Snapshot credits only
	// update fees and demand. Explicit checkpoints and fee funding can call
	// checkpointCapitalFees, so they run outside custodyLock.
	bool private operationEntered;
	SecurityPoolSettlementBook public ledger;
	bool private custodyEntered;

	/// @dev Only the values custody consumes. The book's second return value
	/// is rounded claim units and must never be treated as collateral.
	struct BookStatus {
		uint256 activeCash;
		uint256 escrowedFees;
		uint48 poolTime;
		bool isSealed;
		bool feesEnabled;
	}

	struct QuestionSource {
		uint248 universeId;
		uint256 questionId;
		bool registered;
	}

	/// @dev Cash, demand and fees are raw collateral token amounts regardless of
	/// token decimals. Only outcome supply is denominated in attoShares.
	struct Snapshot {
		uint256 outcomeSupplyAttoShares;
		uint256 questionCashAttoEth;
		uint256 demandAttoEth;
		uint256 earnedFeesAttoEth;
		uint48 timestamp;
	}

	mapping(address => QuestionSource) public questions;

	/// @dev `owedCapitalFeesAttoEth` is earned fee cash, including resolution fees, collected from the
	/// universe's book and not yet withdrawn by that universe's capital ledger.
	struct UniverseSettlement {
		uint64 bookId;
		uint256 availableForkCashAttoEth;
		uint256 owedCapitalFeesAttoEth;
	}

	mapping(uint248 => UniverseSettlement) public universes;

	event ResolutionFeeCharged(uint248 indexed universeId, uint256 indexed questionId, uint256 amountAttoEth);
	event SettlementRepaired(uint248 indexed universeId, address indexed sponsor, uint256 cashAttoEth);

	function bookIds(uint248 universeId) external view returns (uint64) {
		return universes[universeId].bookId;
	}

	/// @notice The security pool that created this custody and authenticates its callbacks.
	function securityPool() public view returns (ISecurityPool) {
		return ISecurityPool(SecurityPoolBoundClones.boundAddress(SECURITY_POOL_BINDING_INDEX, BINDING_WORDS));
	}

	function collateralToken() public view returns (IERC20) {
		return IERC20(SecurityPoolBoundClones.boundAddress(COLLATERAL_TOKEN_BINDING_INDEX, BINDING_WORDS));
	}

	modifier onlySecurityPool() {
		require(msg.sender == address(securityPool()), 'Only security pool');
		_;
	}

	modifier onlyForkAuthority() {
		require(msg.sender == address(securityPool()) || msg.sender == address(securityPool().forkController()), 'Only security pool fork authority');
		_;
	}

	modifier operationLock() {
		require(!operationEntered, 'Settlement operation active');
		operationEntered = true;
		_;
		operationEntered = false;
	}

	modifier custodyLock() {
		require(!custodyEntered, 'Settlement reentry');
		custodyEntered = true;
		_;
		custodyEntered = false;
	}

	/// @notice Installs the book, then opens the origin universe's book with fee accrual disabled.
	/// @dev The security pool creates `book` with this settlement as its authority.
	function initialize(SecurityPoolSettlementBook book, uint248 originUniverseId, uint48 timestamp) external {
		require(msg.sender == address(securityPool()), 'Only security pool');
		require(address(ledger) == address(0) && address(book) != address(0), 'Settlement ledger initialized');
		ledger = book;
		universes[originUniverseId].bookId = book.createBook(timestamp);
	}

	function registerQuestion(address pool, uint248 universeId, uint256 questionId) external onlySecurityPool {
		require(pool != address(0) && !questions[pool].registered, 'Settlement question registered');
		_bookId(universeId);
		questions[pool] = QuestionSource({universeId: universeId, questionId: questionId, registered: true});
	}

	// Purchase

	/// @notice Collect collateral and the purchase fee before issuing complete sets.
	/// @dev Checkpoint the old underwriting weights before pricing. Reserve the full
	/// purchase against healthy capacity, then reconcile demand to actual book cash.
	function mintCompleteSets(address trader, uint248 universeId, uint256 questionId, uint256 cash, address recipient, uint256 minimumShares, uint256 maximumFee) external onlySecurityPool operationLock returns (uint256 minted, uint256 fee) {
		require(cash != 0, 'Purchase amount zero');
		ISecurityPool poolRoot = securityPool();
		IQuestionLedger questionLedger = poolRoot.prepareCompleteSetMint(universeId, questionId);
		SecurityPoolCapitalLedger capital = poolRoot.capitalLedger(universeId);
		// Capital calls checkpointCapitalFees here while the old weights still apply.
		capital.checkpoint();
		fee = _collectPurchase(trader, universeId, questionId, capital, cash, maximumFee);
		_reserveCapacity(universeId, capital, cash, recipient);
		minted = _recordPurchase(questionLedger, universeId, capital, cash, minimumShares);
		if (fee != 0) capital.fundVestedFees(fee);
		// Every book, local snapshot and fee allocation is complete before recipient callbacks.
		questionLedger.mintCompleteSetShares(recipient, minted);
	}

	function _collectPurchase(address trader, uint248 universeId, uint256 questionId, SecurityPoolCapitalLedger capital, uint256 cash, uint256 maximumFee) private returns (uint256 fee) {
		fee = purchaseQuote(universeId, questionId, cash);
		require(fee <= maximumFee, 'Purchase fee exceeds budget');
		IERC20 collateral = collateralToken();
		Collateral.pull(collateral, trader, address(this), cash);
		Collateral.pull(collateral, trader, address(capital), fee);
	}

	/// @notice The purchase fee is `purchaseFeePeriod` of holding fee on the cash a purchase adds, or on
	/// its principal when that is smaller, at least the minimum purchase fee. It vests over that period.
	/// @dev A decayed question's principal increment exceeds the cash added; the cash is the risk
	/// providers newly underwrite, so it caps the basis.
	/// @dev Quotes use the current central checkpoint. The transaction checkpoints
	/// again before enforcing the caller's total raw-collateral budget.
	function purchaseQuote(uint248 universeId, uint256 questionId, uint256 cash) public view returns (uint256 fee) {
		ISecurityPool poolRoot = securityPool();
		uint256 principalCash = ledger.quoteMintPrincipal(_bookId(universeId), questionId, cash);
		fee = SecurityPoolFeePolicy.purchase(cash, principalCash, poolRoot.annualFeeBps(), poolRoot.purchaseFeePeriod(), poolRoot.minimumPurchaseFeeAttoEth());
	}

	function _reserveCapacity(uint248 universeId, SecurityPoolCapitalLedger capital, uint256 cash, address recipient) private {
		require(cash <= availableMintCapacity(universeId), 'Purchase exceeds healthy capacity');
		require(recipient != address(0) && recipient != address(this), 'Invalid share recipient');
		// Reserve capacity before minting because synchronizeDemand cannot increase demand.
		capital.setDemand(capital.demandAttoEth() + cash);
	}

	function availableMintCapacity(uint248 universeId) public view returns (uint256) {
		ISecurityPoolForkCoordinator coordinator = securityPool().forkController();
		if (address(coordinator) == address(0) || !coordinator.isReady(universeId)) return 0;
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		if (capital.zoltar().getForkTime(universeId) != 0 || !capital.isPriceValid()) return 0;
		SecurityPoolSettlementBook book = ledger;
		uint64 bookId = _bookId(universeId);
		if (!book.isCashFunded(bookId)) return 0;
		uint256 active = capital.commitmentIndex().eligibleActiveCommitment(capital.conservativePrice());
		uint256 demand = capital.demandAttoEth();
		return active > demand ? active - demand : 0;
	}

	/// @dev Use one pool time for both snapshots. The first credits the mint;
	/// after capital checkpoints, the second includes the new holding-fee stream.
	function _recordPurchase(IQuestionLedger questionLedger, uint248 universeId, SecurityPoolCapitalLedger capital, uint256 cash, uint256 minimumShares) private returns (uint256 minted) {
		Snapshot memory snapshot;
		uint48 poolTime = _clock().securityPoolTime(universeId);
		(minted, snapshot) = _mint(address(questionLedger), cash, poolTime);
		_creditFeesAndSyncDemand(capital, snapshot.earnedFeesAttoEth, snapshot.demandAttoEth);
		require(minted > 0 && minted >= minimumShares, 'Minimum shares not met');
		// Settle the updated book before replacing the question's holding fee stream.
		capital.checkpoint();
		snapshot = _refreshQuestionSettlement(address(questionLedger), universeId, capital, poolTime, true);
		questionLedger.applyCompleteSetMint(cash, minted, snapshot.outcomeSupplyAttoShares, snapshot.questionCashAttoEth, snapshot.timestamp);
	}

	/// @dev Adds funded complete-set mint cash to the central book; the mint coordinator enforces share slippage before delivery.
	function _mint(address questionLedger, uint256 cash, uint48 timestamp) internal custodyLock returns (uint256 shares, Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		shares = ledger.mint(bookId, source.questionId, cash, timestamp);
		snapshot = _collectQuestionSnapshot(source, bookId);
	}

	function quoteMint(address pool, uint256 cashAttoEth) external view returns (uint256) {
		(QuestionSource memory source, uint64 bookId) = _question(pool);
		return ledger.quoteMint(bookId, source.questionId, cashAttoEth);
	}

	// Redemption

	/// @notice Pay `recipient` for `shares` the calling question ledger has already burned.
	function redeemQuestionSettlement(address recipient, uint256 shares) external operationLock returns (uint256, uint256, uint256) {
		uint248 universeId = _registeredLedger();
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		capital.checkpoint();
		(uint256 paid, Snapshot memory snapshot) = _redeem(msg.sender, recipient, shares, _clock().securityPoolTime(universeId));
		_creditFeesAndSyncDemand(capital, snapshot.earnedFeesAttoEth, snapshot.demandAttoEth);
		return (paid, snapshot.outcomeSupplyAttoShares, snapshot.questionCashAttoEth);
	}

	function _redeem(address questionLedger, address recipient, uint256 shares, uint48 timestamp) internal custodyLock returns (uint256 cash, Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		(cash, ) = ledger.redeem(bookId, source.questionId, shares, timestamp);
		snapshot = _collectQuestionSnapshot(source, bookId);
		Collateral.send(collateralToken(), recipient, cash);
	}

	/// @notice Quote at the last book checkpoint, without projecting later fees.
	function redemptionValueAtCheckpoint(address questionLedger, uint256 shares) external view returns (uint256 cashAttoEth) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		(cashAttoEth, ) = ledger.redemptionValueAtCheckpoint(bookId, source.questionId, shares);
	}

	/// @notice Quote now on the pool clock, restricting projected fees to the eligible price window.
	function previewRedemptionNow(address questionLedger, uint256 shares) external view returns (uint256 cashAttoEth) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		ISecurityPoolForkCoordinator clock = securityPool().forkController();
		uint48 securityPoolTimestamp = clock.securityPoolTime(source.universeId);
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(source.universeId);
		uint48 through =
			capital.importing()
				? securityPoolTimestamp
				: clock.securityPoolTimeForNative(source.universeId, uint48(Math.min(capital.effectiveTime(), capital.priceValidUntil())));
		(cashAttoEth, ) = ledger.previewRedemptionWithFeeCutoff(bookId, source.questionId, shares, securityPoolTimestamp, through);
	}

	// Question checkpoints and reporting

	/// @notice Checkpoint the calling question ledger's claim; `refresh` also restarts its holding-fee stream.
	function checkpointQuestionSettlement(bool refresh) external returns (uint256, uint256, uint48) {
		uint248 universeId = _registeredLedger();
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		capital.checkpoint();
		Snapshot memory snapshot = _refreshQuestionSettlement(msg.sender, universeId, capital, _clock().securityPoolTime(universeId), refresh);
		return (snapshot.outcomeSupplyAttoShares, snapshot.questionCashAttoEth, snapshot.timestamp);
	}

	/// @dev Callers checkpoint capital first; complete-set mints reuse their clock within the same transaction.
	function _refreshQuestionSettlement(address questionLedger, uint248 universeId, SecurityPoolCapitalLedger capital, uint48 timestamp, bool refresh) private returns (Snapshot memory snapshot) {
		if (!refresh || capital.zoltar().getForkTime(universeId) != 0 || isQuestionScheduled(questionLedger)) {
			snapshot = _checkpointQuestion(questionLedger, timestamp);
		} else {
			(uint128 rate, uint48 end) = feeStream(IQuestionLedger(payable(questionLedger)));
			snapshot = _replaceFeeStream(questionLedger, rate, end, timestamp);
		}
		_creditFeesAndSyncDemand(capital, snapshot.earnedFeesAttoEth, snapshot.demandAttoEth);
	}

	function _checkpointQuestion(address questionLedger, uint48 timestamp) internal custodyLock returns (Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		ledger.finalizeQuestion(bookId, source.questionId, timestamp);
		return _collectQuestionSnapshot(source, bookId);
	}

	function _replaceFeeStream(address questionLedger, uint128 unitsPerSecond, uint48 end, uint48 timestamp) internal custodyLock returns (Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		ledger.replaceFeeStream(bookId, source.questionId, unitsPerSecond, end, timestamp);
		return _collectQuestionSnapshot(source, bookId);
	}

	function feeStream(IQuestionLedger pool) public view returns (uint128 rate, uint48 stop) {
		ISecurityPool poolRoot = securityPool();
		uint248 universeId = pool.universeId();
		uint256 questionId = pool.questionId();
		if (address(pool.escalationGame()) != address(0)) return (0, 0);
		(SecurityPoolReporterLedger.Question memory reporter, ) = poolRoot.reporters().question(universeId, questionId);
		if (reporter.sourceGame != address(0)) return (0, 0);
		SecurityPoolSettlementBook book = ledger;
		uint64 bookId = _bookId(universeId);
		uint48 feeTime = book.feeTimestamp(bookId);
		(SecurityPoolSettlementBook.WeightedQuestion memory question, ) = book.scaledQuestion(bookId, questionId);
		if (question.finalAfter != 0) return (0, 0);
		(uint128 perSecond, uint256 spendable) = SecurityPoolFeePolicy.stream(question.principalUnits, poolRoot.annualFeeBps(), poolRoot.resolutionFeePeriod(), book.scaledAvailableFeeBudget(bookId, questionId));
		return book.normalizeFeeStream(perSecond, type(uint48).max, feeTime, spendable);
	}

	/// @notice Scheduled claims have already stopped their holding-fee stream.
	function isQuestionScheduled(address pool) public view returns (bool) {
		(QuestionSource memory source, uint64 bookId) = _question(pool);
		(SecurityPoolSettlementBook.WeightedQuestion memory state, ) = ledger.scaledQuestion(bookId, source.questionId);
		return state.finalAfter != 0;
	}

	/// @dev A funded book charges the resolution fee once, even if holding fees
	/// are paused. Split it out before crediting holding fees. Resolution fees
	/// vest over time so a reporter cannot choose the earning block. Unassignable
	/// income burns as it vests. Reporting begins only after capital imports finish.
	/// `finalAfter` is security pool time, zero when the question has no deadline.
	function onQuestionFinalityChanged(IQuestionLedger pool, uint48 finalAfter) external onlySecurityPool {
		uint248 universeId = pool.universeId();
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		capital.checkpoint();
		(Snapshot memory snapshot, uint256 resolutionFee) = _scheduleFinality(address(pool), finalAfter, _clock().securityPoolTime(universeId), securityPool().annualFeeBps() * securityPool().resolutionFeePeriod());
		uint256 holdingFees = snapshot.earnedFeesAttoEth - resolutionFee;
		_creditFeesAndSyncDemand(capital, holdingFees, snapshot.demandAttoEth);
		if (resolutionFee == 0) return;
		emit ResolutionFeeCharged(universeId, pool.questionId(), resolutionFee);
		capital.fundDeferredResolutionFees(resolutionFee);
	}

	/// @notice Reporting stops holding fees and can charge the resolution fee once.
	/// @dev Reporting may replace the deadline or cancel it with zero until the claim matures.
	/// @return snapshot Its earned fees include `resolutionFeeCash`.
	/// @param resolutionFeeNumerator The annual fee in basis points times the resolution-fee period in seconds.
	function _scheduleFinality(address questionLedger, uint48 finalAfter, uint48 timestamp, uint256 resolutionFeeNumerator) internal custodyLock returns (Snapshot memory snapshot, uint256 resolutionFeeCash) {
		(QuestionSource memory source, uint64 bookId) = _question(questionLedger);
		(SecurityPoolSettlementBook.WeightedQuestion memory state, ) = ledger.scaledQuestion(bookId, source.questionId);
		ClaimUnits units = SecurityPoolFeePolicy.resolution(state.principalUnits, resolutionFeeNumerator);
		resolutionFeeCash = ledger.scheduleFinality(bookId, source.questionId, finalAfter, timestamp, units);
		snapshot = _collectQuestionSnapshot(source, bookId);
	}

	/// @notice Reserve a mature question claim even before its child question ledger has been deployed.
	function finalizeQuestion(uint248 universeId, uint256 questionId) external {
		SecurityPoolCapitalLedger capital = _unforkedCapital(universeId);
		uint64 bookId = _bookId(universeId);
		capital.checkpoint();
		ledger.finalizeQuestion(bookId, questionId, securityPool().forkController().securityPoolTime(universeId));
		capital.checkpoint();
	}

	// Each checkpoint is two phases. Reserve under custodyLock, then credit the
	// same capital ledger outside it. A price lapse can require two checkpoints:
	// settle the old rate at expiry before advancing finality with fees paused.
	enum FeeAction {
		Accrue,
		Pause,
		Resume
	}

	/// @dev Capital owns checkpoint recursion and calls settlement before changing weights.
	/// `through` is native price-valid time. Convert it before comparing with the
	/// book's previous pool time. Only holding fees pause, finality keeps advancing.
	function checkpointCapitalFees(uint248 universeId, uint48 through) external {
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		require(msg.sender == address(capital), 'Only universe capital ledger');
		BookStatus memory previous = _bookStatus(_bookId(universeId));
		ISecurityPoolForkCoordinator clock = _clock();
		uint48 poolTime = clock.securityPoolTime(universeId);
		uint48 eligiblePoolTime = uint48(Math.min(poolTime, clock.securityPoolTimeForNative(universeId, through)));
		if (previous.isSealed) return;

		// Pause holding fees at expiry without rewinding a later checkpoint.
		// A second checkpoint below still advances finality to current pool time.
		if (through < capital.effectiveTime() && previous.feesEnabled) {
			uint48 pauseAt = uint48(Math.max(previous.poolTime, eligiblePoolTime));
			_checkpointAndCredit(universeId, capital, pauseAt, FeeAction.Pause);
		}
		_checkpointAndCredit(universeId, capital, poolTime, FeeAction.Accrue);
	}

	/// @dev The security pool activates a fork child once it is ready; the universe's capital
	/// ledger asks each time it accepts a price, which counts only once the universe is ready.
	function activateFees(uint248 universeId) external {
		require(msg.sender == address(securityPool()) || msg.sender == address(securityPool().capitalLedger(universeId)), 'Only security pool or universe capital');
		if (!_clock().isReady(universeId)) return;
		_checkpointAndCredit(universeId, securityPool().capitalLedger(universeId), _clock().securityPoolTime(universeId), FeeAction.Resume);
	}

	function _checkpointAndCredit(uint248 universeId, SecurityPoolCapitalLedger capital, uint48 poolTime, FeeAction action) private {
		(uint256 fees, uint256 demand) = _checkpointBook(universeId, poolTime, action);
		_creditFeesAndSyncDemand(capital, fees, demand);
	}

	/// @dev All three book actions accrue at the old rate before changing mode.
	/// No call into capital is allowed while these book balances are in flight.
	function _checkpointBook(uint248 universeId, uint48 poolTime, FeeAction action) internal custodyLock returns (uint256 fees, uint256 demand) {
		uint64 bookId = _bookId(universeId);
		if (action == FeeAction.Accrue) ledger.checkpointFees(bookId, poolTime);
		else ledger.setFeeAccrualEnabled(bookId, action == FeeAction.Resume, poolTime);
		(fees, demand, ) = _reserveCapitalFees(universeId, bookId);
	}

	function feeTimestamp(uint248 universeId) external view returns (uint48) {
		return ledger.feeTimestamp(_bookId(universeId));
	}

	// Convert book fees into a debt to capital, then pay on demand.

	/// @dev Collects earned book fees before completing the question snapshot.
	function _collectQuestionSnapshot(QuestionSource memory source, uint64 bookId) private returns (Snapshot memory) {
		Snapshot memory snapshot;
		(snapshot.earnedFeesAttoEth, snapshot.demandAttoEth, snapshot.timestamp) = _reserveCapitalFees(source.universeId, bookId);
		return _includeQuestionClaim(source, bookId, snapshot);
	}

	function snapshotQuestion(address pool) external view returns (Snapshot memory) {
		(QuestionSource memory source, uint64 bookId) = _question(pool);
		Snapshot memory snapshot;
		BookStatus memory status = _bookStatus(bookId);
		snapshot.demandAttoEth = status.activeCash;
		snapshot.timestamp = status.poolTime;
		return _includeQuestionClaim(source, bookId, snapshot);
	}

	/// @dev Completes `snapshot`, which already holds the book's fees, cash and clock, with the question's claim.
	function _includeQuestionClaim(QuestionSource memory source, uint64 bookId, Snapshot memory snapshot) private view returns (Snapshot memory) {
		(SecurityPoolSettlementBook.WeightedQuestion memory state, uint64 frozenBookId) = ledger.scaledQuestion(bookId, source.questionId);
		if (frozenBookId != 0) {
			(, , uint64 sourceBookId) = ledger.frozenBooks(frozenBookId);
			if (sourceBookId != bookId) return snapshot;
		}
		snapshot.outcomeSupplyAttoShares = state.outcomeSupplyAttoShares;
		if (state.outcomeSupplyAttoShares != 0)
			(snapshot.questionCashAttoEth, ) = ledger.redemptionValueAtCheckpoint(bookId, source.questionId, state.outcomeSupplyAttoShares);
		return snapshot;
	}

	/// @dev Only active cash counts as demand. Escrow becomes a separate debt to capital.
	/// Record the debt under custodyLock. Cash stays here until capital
	/// withdraws it. Only after unlocking may _creditFeesAndSyncDemand call back.
	function _reserveCapitalFees(uint248 universeId, uint64 bookId) private returns (uint256 fees, uint256 demand, uint48 poolTime) {
		BookStatus memory status = _bookStatus(bookId);
		demand = status.activeCash;
		fees = status.escrowedFees;
		poolTime = status.poolTime;
		if (fees != 0) {
			ledger.collectFees(bookId, fees);
			universes[universeId].owedCapitalFeesAttoEth += fees;
		}
	}

	/// @dev First credit income to the old weights, then release any excess
	/// demand. Synchronize even when the fee is zero (for example after a redemption).
	function _creditFeesAndSyncDemand(SecurityPoolCapitalLedger capital, uint256 fees, uint256 demand) private {
		if (fees != 0) capital.creditDeferredTimedFees(fees);
		capital.synchronizeDemand(demand);
	}

	/// @notice Pay the calling capital ledger the fees collected for its universe; a capital
	/// ledger calls this only when a payout needs cash. Nothing owed is a no-op.
	/// @dev Fees owed to a universe that later forks stay owed to that universe's frozen ledger.
	function withdrawCapitalFees(uint248 universeId) external {
		uint256 amount = universes[universeId].owedCapitalFeesAttoEth;
		if (amount == 0) return;
		require(msg.sender == address(securityPool().capitalLedger(universeId)), 'Only universe capital ledger');
		_payCapitalFees(universeId, amount);
	}

	function _payCapitalFees(uint248 universeId, uint256 amount) private custodyLock {
		universes[universeId].owedCapitalFeesAttoEth = 0;
		Collateral.send(collateralToken(), msg.sender, amount);
	}

	// Repair and fork funding

	/// @notice Restore an impaired branch by replacing its entire active cash deficit.
	/// This is a donation: no shares, commitments or REP are paid to the sponsor.
	/// The deficit is read after the checkpoint, so redemptions and finality that
	/// move it before inclusion do not invalidate a donor's bounded transaction.
	/// @param maximumCashAttoEth Largest deficit the sponsor agrees to supply.
	/// @return cashAttoEth The live deficit pulled from the sponsor.
	function topUp(uint248 universeId, uint256 maximumCashAttoEth) external returns (uint256 cashAttoEth) {
		// Checkpoint before taking the custody lock: capital's normal callback
		// enters this settlement to pause stale time and protect finalized claims.
		SecurityPoolCapitalLedger capital = _unforkedCapital(universeId);
		capital.checkpoint();
		uint64 bookId = _bookId(universeId);
		uint48 timestamp = _bookStatus(bookId).poolTime;
		// Protect already-final claims at the old exchange rate, then release
		// their capital demand before the donation reprices the live basket.
		if (ledger.freezeMatured(bookId, timestamp) != 0) capital.checkpoint();
		cashAttoEth = _repair(universeId, bookId, capital, maximumCashAttoEth);
		// The custody lock is released before capital synchronizes the repaired
		// cash demand through its ordinary settlement callback.
		capital.checkpoint();
	}

	function _repair(uint248 universeId, uint64 bookId, SecurityPoolCapitalLedger capital, uint256 maximumCash) private custodyLock returns (uint256 cash) {
		uint256 demand = _bookStatus(bookId).activeCash;
		uint256 required = ledger.requiredCash(bookId);
		require(required > demand, 'No settlement deficit');
		cash = required - demand;
		require(cash <= maximumCash, 'Settlement deficit exceeds maximum');
		Collateral.pull(collateralToken(), msg.sender, address(this), cash);
		ledger.topUp(bookId, cash);
		capital.recordSettlementRepair(required);
		emit SettlementRepaired(universeId, msg.sender, cash);
	}

	/// @dev Shared prologue of the permissionless entry points that checkpoint unforked capital.
	function _unforkedCapital(uint248 universeId) private view returns (SecurityPoolCapitalLedger capital) {
		require(!custodyEntered, 'Settlement reentry');
		require(securityPool().zoltar().getForkTime(universeId) == 0, 'Settlement universe forked');
		capital = securityPool().capitalLedger(universeId);
	}

	/// @dev Capital.freeze checkpoints every fee through the fork time before sealing, so none remain.
	function sealUniverse(uint248 universeId, uint48 timestamp) external onlyForkAuthority custodyLock returns (uint256 cashAttoEth, uint256 units) {
		uint64 bookId = _bookId(universeId);
		ledger.sealForFork(bookId, timestamp);
		// Collecting fees changes only the fee escrow, never the book's cash.
		uint256 uncollectedFees;
		(uncollectedFees, cashAttoEth, ) = _reserveCapitalFees(universeId, bookId);
		require(uncollectedFees == 0, 'Uncollected settlement fees');
		units = ledger.scaledUnits(bookId);
		universes[universeId].availableForkCashAttoEth = cashAttoEth;
	}

	/// @notice Fund one child's claim basket with assigned collateral and repair-auction cash,
	/// start its fee clock at `nativeTimestamp` and, when `finalAfter` is nonzero, fix the fork's
	/// triggering question `fixedQuestionId` even before a native child pool exists.
	/// @dev Pull repairAuctionCash collateral tokens from the fork authority. Only assigned source
	/// cash consumes the parent's balance. Claims are backed by collateral only.
	function createChildUniverse(uint248 sourceUniverseId, uint248 childUniverseId, uint256 parentContributionAttoEth, uint256 repairAuctionCash, uint48 nativeTimestamp, uint256 fixedQuestionId, uint48 finalAfter) external onlyForkAuthority custodyLock returns (uint64 bookId) {
		require(universes[childUniverseId].bookId == 0, 'Settlement universe registered');
		uint256 available = universes[sourceUniverseId].availableForkCashAttoEth;
		require(parentContributionAttoEth <= available, 'Fork settlement cash insufficient');
		universes[sourceUniverseId].availableForkCashAttoEth = available - parentContributionAttoEth;
		Collateral.pull(collateralToken(), msg.sender, address(this), repairAuctionCash);
		bookId = ledger.createChildBook(_bookId(sourceUniverseId), parentContributionAttoEth + repairAuctionCash);
		universes[childUniverseId].bookId = bookId;
		// A source forked at or before its own activation seals one second after its native fork,
		// so a child forked in that same second must not move the inherited fee clock backwards.
		uint48 inheritedFeeTimestamp = ledger.feeTimestamp(bookId);
		ledger.setFeeClock(bookId, nativeTimestamp > inheritedFeeTimestamp ? nativeTimestamp : inheritedFeeTimestamp);
		if (finalAfter != 0) {
			(, uint64 frozenBookId) = ledger.scaledQuestion(bookId, fixedQuestionId);
			if (frozenBookId == 0) {
				uint48 timestamp = _bookStatus(bookId).poolTime;
				ledger.scheduleFinality(bookId, fixedQuestionId, finalAfter, timestamp, ClaimUnits.wrap(0));
			}
		}
	}

	/// @notice Transfer an explicit part of unassigned source cash to the security pool's recovery book.
	function withdrawForkRecoveryCash(uint248 universeId, uint256 cashAttoEth) external onlyForkAuthority custodyLock {
		require(cashAttoEth <= universes[universeId].availableForkCashAttoEth, 'Fork settlement cash insufficient');
		universes[universeId].availableForkCashAttoEth -= cashAttoEth;
		Collateral.send(collateralToken(), msg.sender, cashAttoEth);
	}

	// Decode the book's public tuple once for every settlement path.
	function _bookStatus(uint64 bookId) private view returns (BookStatus memory status) {
		(status.activeCash, , status.escrowedFees, status.poolTime, status.isSealed, status.feesEnabled) = ledger.totals(bookId);
	}

	// Question identity and universe lookup

	/// @dev Authenticates the caller as a question ledger the security pool registered: settlement's
	/// registry holds exactly those ledgers, each with the universe it was registered in.
	function _registeredLedger() private view returns (uint248 universeId) {
		QuestionSource memory source = questions[msg.sender];
		require(source.registered, 'Unknown question callback');
		return source.universeId;
	}

	/// @dev A registered question's universe has a book: registration requires one and a
	/// nonzero book id is never replaced.
	function _question(address questionLedger) private view returns (QuestionSource memory source, uint64 bookId) {
		source = questions[questionLedger];
		require(source.registered, 'Unknown settlement question');
		bookId = universes[source.universeId].bookId;
	}

	function _bookId(uint248 universeId) private view returns (uint64 bookId) {
		bookId = universes[universeId].bookId;
		require(bookId != 0, 'Unknown settlement universe');
	}

	function _clock() private view returns (ISecurityPoolForkCoordinator) {
		return securityPool().forkController();
	}
}
