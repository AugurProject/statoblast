// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementPolicy } from './SecurityPoolSettlementPolicy.sol';
import { HoldingFeeCheckpoint } from '../../interfaces/ICapitalAccounting.sol';
import { ClaimUnits } from './SecurityPoolSettlementState.sol';
import { SecurityPoolFeePolicy } from './SecurityPoolFeePolicy.sol';
import { IQuestionLedger, QuestionSnapshot } from '../../interfaces/IQuestionLedger.sol';
import { Collateral } from '../../../Collateral.sol';
import { SecurityPoolUnderwriterLedger } from '../capital/SecurityPoolUnderwriterLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { SecurityPoolClaimLedger } from './SecurityPoolClaimLedger.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';

/// @notice ERC20 custody for the security pool's virtual question and branch collateral states.
/// @dev The root admits purchases. Only registered question ledgers can redeem.
/// At rest, settlement collateral backs active collateral state cash, frozen claims, escrowed
/// fees, unpaid capital fees and unassigned fork cash across all universes. Count
/// a sealed parent's unassigned balance once, never again as active collateral state cash.
/// Purchase fees go directly to capital. A holding fee moves from active cash to
/// escrow to capital debt without moving tokens. Only withdrawal pays that debt.
/// After synchronization, demand equals active cash. During a purchase capital
/// reserves the deposit first. See SecurityPool for the transaction map and
/// securityPoolSettlementSnapshot.test.ts for the live, single-universe invariant.
contract SecurityPoolCollateralCustody {
	SecurityPoolSettlementPolicy private immutable policy = new SecurityPoolSettlementPolicy();

	/// @dev Each settlement clone binds its security pool and that pool's collateral token as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SECURITY_POOL_BINDING_INDEX = 0;
	uint256 private constant COLLATERAL_TOKEN_BINDING_INDEX = 1;

	// The root holds its purchase lock from admission through share delivery.
	// operationLock excludes overlapping payments. custodyLock protects each
	// collateral state mutation and debt reservation until its result can be handed to capital.
	bool public operationEntered;
	/// @notice Tracks the collateral backing shares, accrued fees and redemption claims across universes.
	SecurityPoolClaimLedger public claimLedger;
	bool private custodyEntered;

	/// @dev Only the values custody consumes. The collateral state's second return value
	/// is rounded claim units and must never be treated as collateral.
	struct CollateralStatus {
		uint256 activeCash;
		uint256 escrowedFees;
		uint48 poolTime;
		bool isSealed;
	}

	struct QuestionSource {
		uint248 universeId;
		uint256 questionId;
		bool registered;
	}

	struct CapitalSettlement {
		uint256 earnedFees;
		uint256 activeCash;
	}

	struct Snapshot {
		QuestionSnapshot question;
		CapitalSettlement capital;
	}

	enum StreamAction {
		Checkpoint,
		Refresh
	}

	mapping(address => QuestionSource) public questions;

	/// @dev `owedCapitalFees` is earned fee cash, including resolution fees, collected from the
	/// universe's collateral state and not yet withdrawn by that universe's underwriter ledger.
	struct UniverseSettlement {
		uint64 collateralStateId;
		uint256 availableForkCash;
		uint256 owedCapitalFees;
	}

	mapping(uint248 => UniverseSettlement) public universes;

	event ResolutionFeeCharged(uint248 indexed universeId, uint256 indexed questionId, uint256 rawCash);
	event CollateralToppedUp(uint248 indexed universeId, address indexed sponsor, uint256 rawCash);

	/// @notice Record ID in claimLedger for this universe, or zero if it has no record.
	function collateralStateIds(uint248 universeId) external view returns (uint64) {
		return universes[universeId].collateralStateId;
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

	/// @notice Start the origin fee clock when the ledger is installed.
	/// @dev The security pool creates `initialLedger` with this settlement as its authority.
	function initialize(SecurityPoolClaimLedger initialLedger, uint248 originUniverseId, uint48 timestamp) external {
		require(msg.sender == address(securityPool()), 'Only security pool');
		require(address(claimLedger) == address(0) && address(initialLedger) != address(0), 'Settlement ledger initialized');
		claimLedger = initialLedger;
		uint64 collateralStateId = initialLedger.createCollateralState(timestamp);
		universes[originUniverseId].collateralStateId = collateralStateId;
		initialLedger.setFeeAccrualEnabled({ collateralStateId: collateralStateId, enabled: true, securityPoolTimestamp: timestamp });
	}

	function registerQuestion(address questionLedger, uint248 universeId, uint256 questionId) external onlySecurityPool {
		require(questionLedger != address(0) && !questions[questionLedger].registered, 'Settlement question registered');
		_collateralStateId(universeId);
		questions[questionLedger] = QuestionSource({ universeId: universeId, questionId: questionId, registered: true });
	}

	// Purchase

	/// @notice Collect collateral and the purchase fee before issuing complete sets.
	/// @dev Checkpoint the old underwriting weights before pricing. Reserve the full
	/// purchase against healthy capacity, then reconcile demand to actual collateral state cash.
	function mintCompleteSets(address trader, IQuestionLedger questionLedger, uint256 cash, address recipient, uint256 minimumShares, uint256 maximumFee) external onlySecurityPool operationLock returns (uint256 minted, uint256 fee) {
		(QuestionSource memory source, ) = _question(address(questionLedger));
		uint248 universeId = source.universeId;
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		_checkpointCapital(universeId, capital);
		fee = _collectPurchase(trader, universeId, source.questionId, capital, cash, maximumFee);
		_reserveCapacity(universeId, capital, cash, recipient);
		minted = _recordPurchase(questionLedger, universeId, capital, cash, minimumShares);
		if (fee != 0) capital.fundVestedFees(fee);
		// Every collateral state, local snapshot and fee allocation is complete before recipient callbacks.
		questionLedger.mintCompleteSetShares(recipient, minted);
	}

	function _collectPurchase(address trader, uint248 universeId, uint256 questionId, SecurityPoolUnderwriterLedger capital, uint256 cash, uint256 maximumFee) private returns (uint256 fee) {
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
		bool available;
		(fee, , available) = purchasePreview(universeId, questionId, cash);
		require(available, 'Holding fee budget exhausted');
	}

	/// @notice Estimate the buyer's share of the later resolution fee separately from the upfront charge.
	function purchasePreview(uint248 universeId, uint256 questionId, uint256 cash) public view returns (uint256 fee, uint256 estimatedResolutionFee, bool available) {
		return policy.purchaseQuote(securityPool(), claimLedger, _collateralStateId(universeId), questionId, cash);
	}

	function _reserveCapacity(uint248 universeId, SecurityPoolUnderwriterLedger capital, uint256 cash, address recipient) private {
		require(cash <= availableMintCapacity(universeId), 'Purchase exceeds healthy capacity');
		require(recipient != address(0) && recipient != address(this), 'Invalid share recipient');
		// Reserve capacity before minting because applySettlement cannot increase demand.
		capital.setDemandForPurchase(capital.demandRawCollateral() + cash);
	}

	function availableMintCapacity(uint248 universeId) public view returns (uint256) {
		return policy.availableMintCapacity(securityPool(), claimLedger, universes[universeId].collateralStateId, universeId);
	}

	/// @dev Use one pool time for both snapshots. The first credits the mint;
	/// after releasing demand, the second includes the new holding-fee stream.
	function _recordPurchase(IQuestionLedger questionLedger, uint248 universeId, SecurityPoolUnderwriterLedger capital, uint256 cash, uint256 minimumShares) private returns (uint256 minted) {
		Snapshot memory snapshot;
		uint48 poolTime = _clock().securityPoolTime(universeId);
		(minted, snapshot) = _mint(address(questionLedger), cash, poolTime);
		capital.applySettlement(snapshot.capital.earnedFees, snapshot.capital.activeCash);
		require(minted > 0 && minted >= minimumShares, 'Minimum shares not met');
		// The mint already collected fees at poolTime. No time has elapsed
		// and applying its result cannot change underwriting weights.
		snapshot = _refreshQuestionSettlement(address(questionLedger), universeId, capital, poolTime, StreamAction.Refresh);
		questionLedger.applyCompleteSetMint(cash, minted, snapshot.question);
	}

	/// @dev Adds funded complete-set mint cash to the claim ledger; the mint coordinator enforces share slippage before delivery.
	function _mint(address questionLedger, uint256 cash, uint48 timestamp) internal custodyLock returns (uint256 shares, Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		shares = claimLedger.mint(collateralStateId, source.questionId, cash, timestamp);
		snapshot = _collectQuestionSnapshot(source, collateralStateId);
	}

	function quoteMint(address questionLedger, uint256 rawCash) external view returns (uint256) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		return claimLedger.quoteMint(collateralStateId, source.questionId, rawCash);
	}

	// Redemption

	/// @notice Pay `recipient` for `shares` the calling question ledger has already burned.
	function redeemQuestionSettlement(address recipient, uint256 shares) external operationLock returns (uint256 paidCash, QuestionSnapshot memory remaining) {
		uint248 universeId = _registeredLedger();
		require(!securityPool().purchaseActive(), 'Settlement operation active');
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		// Reuse the pre-burn checkpoint only while it covers this redemption.
		// Sealed collateral states pay frozen reserves without accruing any more fees.
		uint48 timestamp = _clock().securityPoolTime(universeId);
		CollateralStatus memory status = _collateralStatus(_collateralStateId(universeId));
		if (!status.isSealed) require(status.poolTime == timestamp, 'Checkpoint before redemption');
		(uint256 paid, Snapshot memory snapshot) = _redeem(msg.sender, recipient, shares, timestamp);
		capital.applySettlement(snapshot.capital.earnedFees, snapshot.capital.activeCash);
		return (paid, snapshot.question);
	}

	function _redeem(address questionLedger, address recipient, uint256 shares, uint48 timestamp) internal custodyLock returns (uint256 cash, Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		(cash, ) = claimLedger.redeem(collateralStateId, source.questionId, shares, timestamp);
		snapshot = _collectQuestionSnapshot(source, collateralStateId);
		Collateral.send(collateralToken(), recipient, cash);
	}

	/// @notice Quote at the last collateral state checkpoint, without projecting later fees.
	function redemptionValueAtCheckpoint(address questionLedger, uint256 shares) external view returns (uint256 rawCash) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		(rawCash, ) = claimLedger.redemptionValueAtCheckpoint(collateralStateId, source.questionId, shares);
	}

	/// @notice Quote through the same fork-aware pool time used by the pre-burn checkpoint.
	function previewRedemptionNow(address questionLedger, uint256 shares) external view returns (uint256 rawCash) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		uint48 timestamp = _clock().securityPoolTime(source.universeId);
		(rawCash, ) = claimLedger.previewRedemptionWithFeeCutoff(collateralStateId, source.questionId, shares, timestamp, timestamp);
	}

	// Question checkpoints and reporting

	/// @notice Checkpoint the calling question ledger's claim; `Refresh` also restarts its holding-fee stream.
	function checkpointQuestionSettlement(StreamAction action) external returns (QuestionSnapshot memory) {
		uint248 universeId = _registeredLedger();
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		_checkpointCapital(universeId, capital);
		Snapshot memory snapshot = _refreshQuestionSettlement(msg.sender, universeId, capital, _clock().securityPoolTime(universeId), action);
		return snapshot.question;
	}

	/// @dev Callers checkpoint capital first; complete-set mints reuse their clock within the same transaction.
	function _refreshQuestionSettlement(address questionLedger, uint248 universeId, SecurityPoolUnderwriterLedger capital, uint48 timestamp, StreamAction action) private returns (Snapshot memory snapshot) {
		if (action == StreamAction.Checkpoint || capital.zoltar().getForkTime(universeId) != 0 || isQuestionScheduled(questionLedger)) {
			snapshot = _checkpointQuestion(questionLedger, timestamp);
		} else {
			(uint128 rate, uint48 end) = feeStream(IQuestionLedger(payable(questionLedger)));
			snapshot = _replaceFeeStream(questionLedger, rate, end, timestamp);
		}
		capital.applySettlement(snapshot.capital.earnedFees, snapshot.capital.activeCash);
	}

	function _checkpointQuestion(address questionLedger, uint48 timestamp) internal custodyLock returns (Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		claimLedger.finalizeQuestion(collateralStateId, source.questionId, timestamp);
		return _collectQuestionSnapshot(source, collateralStateId);
	}

	function _replaceFeeStream(address questionLedger, uint128 unitsPerSecond, uint48 end, uint48 timestamp) internal custodyLock returns (Snapshot memory snapshot) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		claimLedger.replaceFeeStream(collateralStateId, source.questionId, unitsPerSecond, end, timestamp);
		return _collectQuestionSnapshot(source, collateralStateId);
	}

	function feeStream(IQuestionLedger questionLedger) public view returns (uint128 rate, uint48 stop) {
		uint248 universeId = questionLedger.universeId();
		return policy.feeStream(securityPool(), claimLedger, universeId, universes[universeId].collateralStateId, questionLedger);
	}

	/// @notice Scheduled claims have already stopped their holding-fee stream.
	function isQuestionScheduled(address questionLedger) public view returns (bool) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		(SecurityPoolClaimLedger.WeightedQuestion memory state, ) = claimLedger.scaledQuestion(collateralStateId, source.questionId);
		return state.finalAfter != 0;
	}

	/// @dev A funded collateral state charges the resolution fee once, even if holding fees
	/// are paused. Split it out before crediting holding fees. Resolution fees
	/// vest over time so a reporter cannot choose the earning block. Unassignable
	/// income burns as it vests. Reporting begins only after capital imports finish.
	/// `finalAfter` is security pool time, zero when the question has no deadline.
	function onQuestionFinalityChanged(IQuestionLedger questionLedger, uint48 finalAfter) external onlySecurityPool {
		uint248 universeId = questionLedger.universeId();
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		_checkpointCapital(universeId, capital);
		(Snapshot memory snapshot, uint256 resolutionFee) = _scheduleFinality(address(questionLedger), finalAfter, _clock().securityPoolTime(universeId), securityPool().annualFeeBps() * securityPool().resolutionFeePeriod());
		uint256 holdingFees = snapshot.capital.earnedFees - resolutionFee;
		capital.applySettlement(holdingFees, snapshot.capital.activeCash);
		if (resolutionFee == 0) return;
		emit ResolutionFeeCharged(universeId, questionLedger.questionId(), resolutionFee);
		capital.fundDeferredResolutionFees(resolutionFee);
	}

	/// @notice Reporting stops holding fees and can charge the resolution fee once.
	/// @dev Reporting may replace the deadline or cancel it with zero until the claim matures.
	/// @return snapshot Its earned fees include `resolutionFeeCash`.
	/// @param resolutionFeeNumerator The annual fee in basis points times the resolution-fee period in seconds.
	function _scheduleFinality(address questionLedger, uint48 finalAfter, uint48 timestamp, uint256 resolutionFeeNumerator) internal custodyLock returns (Snapshot memory snapshot, uint256 resolutionFeeCash) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		(SecurityPoolClaimLedger.WeightedQuestion memory state, ) = claimLedger.scaledQuestion(collateralStateId, source.questionId);
		ClaimUnits units = SecurityPoolFeePolicy.resolution(state.principalUnits, resolutionFeeNumerator);
		resolutionFeeCash = claimLedger.scheduleFinality(collateralStateId, source.questionId, finalAfter, timestamp, units);
		snapshot = _collectQuestionSnapshot(source, collateralStateId);
	}

	/// @notice Checkpoint a mature claim even before the child question ledger is deployed.
	/// The payout leaves the active basket, so it stops counting as underwriting demand. An underfunded
	/// collateral state reserves it at the current rate and keeps its unpaid shares eligible for repair.
	function finalizeQuestion(uint248 universeId, uint256 questionId) external {
		SecurityPoolUnderwriterLedger capital = _unforkedCapital(universeId);
		uint64 collateralStateId = _collateralStateId(universeId);
		_checkpointCapital(universeId, capital);
		claimLedger.finalizeQuestion(collateralStateId, questionId, securityPool().forkController().securityPoolTime(universeId));
		_checkpointCapital(universeId, capital);
	}

	/// @dev Owner operations enter through capital. Settlement operations instead
	/// push the same result directly, with no round trip through capital.
	function checkpointCapitalFees(uint248 universeId) external returns (HoldingFeeCheckpoint memory) {
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		require(msg.sender == address(capital), 'Only universe underwriter ledger');
		return _checkpointCollateralState(universeId);
	}

	function _checkpointCapital(uint248 universeId, SecurityPoolUnderwriterLedger capital) private {
		// An importing child has no live weights or accrual yet.
		if (capital.importing()) return;
		HoldingFeeCheckpoint memory result = _checkpointCollateralState(universeId);
		capital.checkpointFromSettlement(result);
	}

	function _checkpointCollateralState(uint248 universeId) private custodyLock returns (HoldingFeeCheckpoint memory result) {
		uint64 collateralStateId = _collateralStateId(universeId);
		if (_collateralStatus(collateralStateId).isSealed) return result;
		claimLedger.checkpointFees(collateralStateId, _clock().securityPoolTime(universeId));
		result.active = true;
		(result.earnedFees, result.demand, ) = _reserveCapitalFees(universeId, collateralStateId);
	}

	/// @dev Start a live child's fee clock once settlement and capital imports are complete.
	function activateFees(uint248 universeId) external onlySecurityPool {
		(uint256 fees, uint256 demand) = _setFeeMode({ universeId: universeId, enabled: true, poolTime: _clock().securityPoolTime(universeId) });
		securityPool().underwriterLedger(universeId).applySettlement(fees, demand);
	}

	function _setFeeMode(uint248 universeId, bool enabled, uint48 poolTime) internal custodyLock returns (uint256 fees, uint256 demand) {
		uint64 collateralStateId = _collateralStateId(universeId);
		claimLedger.setFeeAccrualEnabled(collateralStateId, enabled, poolTime);
		(fees, demand, ) = _reserveCapitalFees(universeId, collateralStateId);
	}

	function feeTimestamp(uint248 universeId) external view returns (uint48) {
		return claimLedger.feeTimestamp(_collateralStateId(universeId));
	}

	// Convert collateral state fees into a debt to capital, then pay on demand.

	/// @dev Reserve the aggregate fees once, then read the question at that checkpoint.
	function _collectQuestionSnapshot(QuestionSource memory source, uint64 collateralStateId) private returns (Snapshot memory snapshot) {
		(snapshot.capital.earnedFees, snapshot.capital.activeCash, snapshot.question.poolTime) = _reserveCapitalFees(source.universeId, collateralStateId);
		(snapshot.question.outcomeSupplyAttoShares, snapshot.question.questionCash) = claimLedger.questionClaim(collateralStateId, source.questionId);
	}

	function snapshotQuestion(address questionLedger) external view returns (QuestionSnapshot memory snapshot) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		snapshot.poolTime = _collateralStatus(collateralStateId).poolTime;
		(snapshot.outcomeSupplyAttoShares, snapshot.questionCash) = claimLedger.questionClaim(collateralStateId, source.questionId);
	}

	/// @dev Only active cash counts as demand. Escrow becomes a separate debt to capital.
	/// Record the debt under custodyLock. Cash stays here until capital
	/// withdraws it. Only after unlocking may capital apply the result.
	function _reserveCapitalFees(uint248 universeId, uint64 collateralStateId) internal returns (uint256 fees, uint256 demand, uint48 poolTime) {
		CollateralStatus memory status = _collateralStatus(collateralStateId);
		demand = status.activeCash;
		fees = status.escrowedFees;
		poolTime = status.poolTime;
		if (fees != 0) {
			claimLedger.collectFees(collateralStateId, fees);
			universes[universeId].owedCapitalFees += fees;
		}
	}

	/// @notice Pay the calling underwriter ledger the fees collected for its universe; a capital
	/// ledger calls this only when a payout needs cash. Nothing owed is a no-op.
	/// @dev Fees owed to a universe that later forks stay owed to that universe's frozen ledger.
	function withdrawCapitalFees(uint248 universeId) external {
		uint256 amount = universes[universeId].owedCapitalFees;
		if (amount == 0) return;
		require(msg.sender == address(securityPool().underwriterLedger(universeId)), 'Only universe underwriter ledger');
		_payCapitalFees(universeId, amount);
	}

	function _payCapitalFees(uint248 universeId, uint256 amount) private custodyLock {
		universes[universeId].owedCapitalFees = 0;
		Collateral.send(collateralToken(), msg.sender, amount);
	}

	// Repair and fork funding

	/// @notice Restore an impaired branch by replacing the cash deficit of its active claims and repairable reserve.
	/// This is a donation: no shares, commitments or REP are paid to the sponsor.
	/// The deficit is read after the checkpoint, so redemptions that
	/// move it before inclusion do not invalidate a donor's bounded transaction.
	/// @param maximumCash Largest deficit the sponsor agrees to supply.
	/// @return rawCash The whole deficit pulled from the sponsor.
	function topUp(uint248 universeId, uint256 maximumCash) external returns (uint256 rawCash) {
		SecurityPoolUnderwriterLedger capital = _unforkedCapital(universeId);
		_checkpointCapital(universeId, capital);
		uint64 collateralStateId = _collateralStateId(universeId);
		rawCash = _repair(universeId, collateralStateId, capital, maximumCash);
		// The custody lock is released before capital synchronizes the repaired
		// cash demand from the repaired collateral state.
		_checkpointCapital(universeId, capital);
	}

	function _repair(uint248 universeId, uint64 collateralStateId, SecurityPoolUnderwriterLedger capital, uint256 maximumCash) private custodyLock returns (uint256 cash) {
		// topUp checkpointed demand to active cash. A child collateral state becomes available
		// in the same activation transaction that finishes capital import.
		uint256 demand = _collateralStatus(collateralStateId).activeCash;
		cash = claimLedger.repairDeficit(collateralStateId);
		require(cash != 0, 'No settlement deficit');
		require(cash <= maximumCash, 'Settlement deficit exceeds maximum');
		Collateral.pull(collateralToken(), msg.sender, address(this), cash);
		claimLedger.topUp(collateralStateId, cash);
		// Reserve the remaining unpaid winners at par. Only the live basket needs underwriting.
		claimLedger.freezeMatured(collateralStateId, _collateralStatus(collateralStateId).poolTime);
		uint256 live = _collateralStatus(collateralStateId).activeCash;
		// Record increases here. The closing checkpoint releases any decrease.
		if (live > demand) capital.setDemandAfterTopUp(live);
		emit CollateralToppedUp(universeId, msg.sender, cash);
	}

	/// @dev Shared prologue of the permissionless entry points that checkpoint unforked capital.
	function _unforkedCapital(uint248 universeId) private view returns (SecurityPoolUnderwriterLedger capital) {
		require(!custodyEntered, 'Settlement reentry');
		require(securityPool().zoltar().getForkTime(universeId) == 0, 'Settlement universe forked');
		capital = securityPool().underwriterLedger(universeId);
	}

	/// @dev Capital.freeze checkpoints every fee through the fork time before sealing, so none remain.
	function sealUniverse(uint248 universeId, uint48 timestamp) external onlyForkAuthority custodyLock returns (uint256 rawCash, uint256 units) {
		uint64 collateralStateId = _collateralStateId(universeId);
		claimLedger.sealForFork(collateralStateId, timestamp);
		// Collecting fees changes only the fee escrow, never the collateral state's cash.
		uint256 uncollectedFees;
		(uncollectedFees, rawCash, ) = _reserveCapitalFees(universeId, collateralStateId);
		require(uncollectedFees == 0, 'Uncollected settlement fees');
		units = claimLedger.scaledUnits(collateralStateId);
		universes[universeId].availableForkCash = rawCash;
	}

	/// @dev The parent supplies existing collateral. The auction adds new
	/// collateral. Only the former reduces the sealed source's available cash.
	struct ChildSettlement {
		uint248 sourceUniverseId;
		uint248 childUniverseId;
		uint256 parentCash;
		uint256 auctionCash;
		uint48 nativeFeeStart;
		uint256 fixedQuestionId;
		uint48 finalAfter;
	}

	/// @notice Fund the child collateral state and optionally fix the triggering question.
	/// A zero finalAfter leaves inherited questions unchanged.
	function createChildUniverse(ChildSettlement calldata child) external onlyForkAuthority custodyLock returns (uint64 collateralStateId) {
		UniverseSettlement storage destination = universes[child.childUniverseId];
		require(destination.collateralStateId == 0, 'Settlement universe registered');
		UniverseSettlement storage source = universes[child.sourceUniverseId];
		require(child.parentCash <= source.availableForkCash, 'Fork settlement cash insufficient');
		source.availableForkCash -= child.parentCash;
		Collateral.pull(collateralToken(), msg.sender, address(this), child.auctionCash);
		collateralStateId = claimLedger.createChildCollateralState(_collateralStateId(child.sourceUniverseId), child.parentCash + child.auctionCash);
		destination.collateralStateId = collateralStateId;

		// A source forked at or before its own activation seals one second after its native fork.
		// A child forked in that same second must not move the inherited fee clock backwards.
		uint48 inherited = claimLedger.feeTimestamp(collateralStateId);
		claimLedger.setFeeClock(collateralStateId, child.nativeFeeStart > inherited ? child.nativeFeeStart : inherited);

		if (child.finalAfter == 0) return collateralStateId;
		(, uint64 frozenStateId) = claimLedger.scaledQuestion(collateralStateId, child.fixedQuestionId);
		if (frozenStateId == 0) {
			uint48 poolTime = _collateralStatus(collateralStateId).poolTime;
			claimLedger.scheduleFinality(collateralStateId, child.fixedQuestionId, child.finalAfter, poolTime, ClaimUnits.wrap(0));
		}
	}

	/// @notice Transfer an explicit part of unassigned source cash to the security pool's recovery collateral state.
	function withdrawUnassignedCash(uint248 universeId, uint256 rawCash) external onlyForkAuthority custodyLock {
		require(rawCash <= universes[universeId].availableForkCash, 'Fork settlement cash insufficient');
		universes[universeId].availableForkCash -= rawCash;
		Collateral.send(collateralToken(), msg.sender, rawCash);
	}

	// Decode the collateral state's public tuple once for every settlement path.
	function _collateralStatus(uint64 collateralStateId) private view returns (CollateralStatus memory status) {
		(status.activeCash, , status.escrowedFees, status.poolTime, status.isSealed, ) = claimLedger.totals(collateralStateId);
	}

	// Question identity and universe lookup

	/// @dev Authenticates the caller as a question ledger the security pool registered: settlement's
	/// registry holds exactly those ledgers, each with the universe it was registered in.
	function _registeredLedger() private view returns (uint248 universeId) {
		QuestionSource memory source = questions[msg.sender];
		require(source.registered, 'Unknown question callback');
		return source.universeId;
	}

	/// @dev A registered question's universe has a collateral state: registration requires one and a
	/// nonzero collateral state ID is never replaced.
	function _question(address questionLedger) private view returns (QuestionSource memory source, uint64 collateralStateId) {
		source = questions[questionLedger];
		require(source.registered, 'Unknown settlement question');
		collateralStateId = universes[source.universeId].collateralStateId;
	}

	function _collateralStateId(uint248 universeId) internal view returns (uint64 collateralStateId) {
		collateralStateId = universes[universeId].collateralStateId;
		require(collateralStateId != 0, 'Unknown settlement universe');
	}

	function _clock() private view returns (ISecurityPoolForkCoordinator) {
		return securityPool().forkController();
	}
}
