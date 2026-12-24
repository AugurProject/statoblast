// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { OraclePriceMath } from './OraclePriceMath.sol';
import { Collateral } from '../../Collateral.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';
import { IERC20 } from '../../IERC20.sol';
import { SafeERC20Ops } from '../../SafeERC20Ops.sol';
import { SecurityPoolBoundClones } from '../libraries/SecurityPoolBoundClones.sol';
import { IReportOperations } from '../interfaces/IReportOperations.sol';
import { IWeth9 } from '../interfaces/IWeth9.sol';
import { OpenOracle } from '../openOracle/OpenOracle.sol';
import { SharedPoolReportCallback } from './SharedPoolReportCallback.sol';
import { ReputationToken } from '../../ReputationToken.sol';
import { SecurityPoolUtils } from '../securityPool/SecurityPoolUtils.sol';
import { Math } from '../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { REPORT_EXPOSURE_DIVISOR, PRICE_VALID_FOR_SECONDS, SEPOLIA_CHAIN_ID, SEPOLIA_PRICE_VALID_FOR_SECONDS, FEED_SETTLEMENT_CALLBACK_GAS, settlementBountyAttoEth, settlementPaymentAttoEth, REPORTER_FEE_STAKE_DIVISOR, OPEN_ORACLE_FLAG_TIME_TYPE, OPEN_ORACLE_FLAG_TRACK_DISPUTES, OPEN_ORACLE_FLAG_STORE_ALL, IStoredOpenOracleGame, PriceReportRejectionReason } from './OraclePriceTypes.sol';

/// @notice One REP/collateral report and freshness clock for all question ledgers in one pool and universe.
/// @dev Report sizing reads live aggregate capital, including direct authorizations
/// that do not touch any question. No question or owner enumeration is required.
contract SharedPoolPriceFeed {
	using SafeERC20Ops for IERC20;
	bool public constant timeType = true;
	bool public constant trackDisputes = true;
	uint256 public constant OPEN_INTEREST_DIVIDER = REPORT_EXPOSURE_DIVISOR;
	uint32 public constant REPORT_OPERATION_GAS_OVERHEAD = 100_000;
	// Every allowed capital operation is a fixed-size call far below this length. Stored
	// operation data is read back inside the callback, which REPORT_OPERATION_GAS_OVERHEAD
	// covers only for bounded data.
	uint256 public constant MAXIMUM_REPORT_OPERATION_DATA_BYTES = 512;
	uint256 public constant FEED_SETTLEMENT_GAS_OVERHEAD = FEED_SETTLEMENT_CALLBACK_GAS;
	/// @dev Upper bound on callback gas, including sponsor operations, so every
	/// report this feed creates stays settleable within one transaction.
	uint256 private constant MAXIMUM_REPORT_CALLBACK_GAS = 10_000_000;
	/// @dev Every feed is a clone of one implementation, which holds the oracle configuration
	/// shared by all security pools. Each clone binds, as ABI words, its security pool, universe
	/// and that universe's REP. The security pool supplies its own report configuration. A feed
	/// is canonical only when its factory's `sharedPriceFeeds(securityPool, universeId)` returns it.
	uint256 private constant BINDING_WORDS = 3;
	OpenOracle public immutable openOracle;
	/// @notice OpenOracle callback contract for every report a clone of this implementation creates.
	SharedPoolReportCallback public immutable reportCallback;
	IWeth9 public immutable weth;
	uint256 public immutable targetPriceErrorForDispute;
	uint48 public immutable settlementTime;
	uint24 public immutable disputeDelay;
	uint24 public immutable protocolFee;
	uint24 public immutable feePercentage;
	uint16 public immutable multiplier;
	address public immutable protocolFeeRecipient;
	uint256 public immutable escalationHaltMultiplierBps;
	uint256 public immutable maxSettlementBaseFeeMultiplierBps;
	uint256 public pendingReportId;
	uint256 public acceptedExposureLimitRawCollateral;
	uint256 public acceptedRepExposureLimitAttoRep;
	uint256 public acceptedEpoch;
	bool private processingReport;
	uint8 private constant REPORT_PENDING = 0;
	uint8 private constant REPORT_ACCEPTED = 1;
	uint8 private constant REPORT_REJECTED = 2;
	/// @notice Accepted evidence. The timestamp is settlement eligibility, not callback execution.
	struct Observation {
		uint256 price;
		uint256 conservativePrice;
		uint256 liquidationPrice;
		uint256 timestamp;
		uint256 validUntil;
		uint256 exposureLimitRawCollateral;
		uint256 repExposureLimitAttoRep;
	}

	enum AuthorizationStatus {
		Unknown,
		Pending,
		Rejected,
		BaseFeeExceeded,
		Stale,
		InsufficientExposure,
		Eligible
	}

	struct ReportAuthorization {
		AuthorizationStatus status;
		uint256 maxSettlementBaseFee;
		uint256 canonicalEpoch;
		Observation observation;
	}

	struct ReportFundingQuote {
		uint256 collateralAmount;
		uint256 repAttoRep;
		uint256 haltRawCollateral;
		uint256 maxSettlementBaseFeeAttoEthPerGas;
	}
	/// @dev The sponsor is the report's OpenOracle reporter, so OpenOracle credits its
	/// returned funding and dispute proceeds directly to the sponsor's internal balance.
	struct ReportCandidate {
		address sponsor;
		uint8 outcome;
		/// @dev ETH this feed holds until the report completes. The bounty fits uint96 and covers
		/// `maxSettlementBaseFee` over millions of gas, so the ceiling fits the rest of its slot.
		uint96 bountyAttoEth;
		uint160 maxSettlementBaseFee;
	}
	uint256 private constant EVIDENCE_TIMESTAMP_SHIFT = 160;
	/// @dev Caller of `settle` while OpenOracle calls back, or zero for a direct OpenOracle settlement.
	address private transient settler;
	mapping(uint256 => ReportCandidate) private reports;
	mapping(uint256 => IReportOperations.Batch) private operationBatches;
	mapping(address => uint256) public sponsorOperationReport;
	event ReportOperationAttempted(uint256 indexed reportId, address indexed sponsor, uint256 indexed operationIndex, bool success);
	uint256 public lastPrice;
	uint256 public lastSettlementTimestamp;
	/// @dev Report ids start at 1, so a cleared pending report reads the zero candidate.
	function _pendingReportMaxSettlementBaseFee() private view returns (uint256) {
		return reports[pendingReportId].maxSettlementBaseFee;
	}
	/// @notice The report's sponsor, base-fee ceiling and the bounty still held for its settlement.
	function reportCandidates(uint256 reportId) external view returns (address sponsor, uint256 maxSettlementBaseFee, uint256 bountyAttoEth) {
		ReportCandidate storage candidate = reports[reportId];
		return (candidate.sponsor, candidate.maxSettlementBaseFee, candidate.bountyAttoEth);
	}
	/// @dev 0 = unknown or pending, 1 = accepted, 2 = rejected. Recovery can produce either final outcome.
	function reportOutcome(uint256 reportId) external view returns (uint8) {
		return reports[reportId].outcome;
	}

	event PriceRequested(uint256 indexed reportId, uint256 pendingReportMaxSettlementBaseFeeAttoEthPerGas);
	event ReportFundingAssigned(uint256 indexed reportId, address indexed sponsor);
	event PriceReported(uint256 indexed reportId, uint256 price, uint256 lastSettlementTimestamp);
	/// @notice The settled candidate and the canonical feed observation after accepting it.
	event PriceCandidateAccepted(uint256 indexed reportId, uint256 candidatePrice, uint256 canonicalPrice, uint256 observationTimestamp, bool canonicalUpdated);
	event PriceReportRejected(uint256 indexed reportId, PriceReportRejectionReason reason, uint256 pendingReportId, uint256 pendingReportMaxSettlementBaseFeeAttoEthPerGas, uint256 lastPrice, uint256 lastSettlementTimestamp);
	/// @notice The report settled in a block above its base-fee ceiling. It stays pending
	/// so `recoverReport` can complete it at or below the ceiling while it is fresh.
	event PriceReportDeferred(uint256 indexed reportId, uint256 baseFee, uint256 maxSettlementBaseFee);
	/// @notice The bounty split of a completed report. Both parts are OpenOracle internal ETH balances.
	event SettlementBountyPaid(uint256 indexed reportId, address indexed settler, uint256 paidAttoEth, uint256 refundedAttoEth);
	event PendingReportRecovered(uint256 indexed reportId, uint256 settlementTimestamp, uint256 pendingReportId, uint256 pendingReportMaxSettlementBaseFeeAttoEthPerGas, uint256 lastPrice, uint256 lastSettlementTimestamp);

	constructor(IWeth9 _weth, OpenOracle _openOracle, uint256 _targetPriceErrorForDispute, uint48 _settlementTime, uint24 _disputeDelay, uint24 _protocolFee, uint24 _feePercentage, uint16 _multiplier, address _protocolFeeRecipient, uint256 _escalationHaltMultiplierBps, uint256 _maxSettlementBaseFeeMultiplierBps) {
		OraclePriceMath.maximumPriorityFee(_targetPriceErrorForDispute, _protocolFee, _feePercentage, _escalationHaltMultiplierBps, _maxSettlementBaseFeeMultiplierBps);
		require(_settlementTime > _disputeDelay, 'Settlement time must exceed dispute delay');
		require(_multiplier >= 100, 'Oracle dispute multiplier must be at least one hundred percent');
		weth = _weth;
		openOracle = _openOracle;
		reportCallback = new SharedPoolReportCallback(_openOracle);
		targetPriceErrorForDispute = _targetPriceErrorForDispute;
		settlementTime = _settlementTime;
		disputeDelay = _disputeDelay;
		protocolFee = _protocolFee;
		feePercentage = _feePercentage;
		multiplier = _multiplier;
		protocolFeeRecipient = _protocolFeeRecipient;
		escalationHaltMultiplierBps = _escalationHaltMultiplierBps;
		maxSettlementBaseFeeMultiplierBps = _maxSettlementBaseFeeMultiplierBps;
	}

	/// @notice The largest report priority fee this oracle configuration supports.
	function maximumReportPriorityFeeAttoEthPerGas() external view returns (uint256) {
		return OraclePriceMath.maximumPriorityFee(targetPriceErrorForDispute, protocolFee, feePercentage, escalationHaltMultiplierBps, maxSettlementBaseFeeMultiplierBps);
	}

	function securityPool() public view returns (ISecurityPool) {
		return ISecurityPool(SecurityPoolBoundClones.boundAddress(0, BINDING_WORDS));
	}
	function universeId() public view returns (uint256) {
		return SecurityPoolBoundClones.word(1, BINDING_WORDS);
	}
	function reputationToken() public view returns (ReputationToken) {
		return ReputationToken(SecurityPoolBoundClones.boundAddress(2, BINDING_WORDS));
	}
	function initialReportPriorityFeeAttoEthPerGas() public view returns (uint256) {
		return securityPool().initialReportPriorityFeeAttoEthPerGas();
	}
	function collateralToken() public view returns (IERC20) {
		return securityPool().collateralToken();
	}
	function minimumReportCollateral() public view returns (uint256) {
		return securityPool().minimumReportCollateral();
	}

	function aggregateExposureRawCollateral() public view returns (uint256) {
		return securityPool().oracleExposure(universeId());
	}

	/// @notice Capital may grow only within an already challenged report's budget.
	/// Pending candidates neither lower this budget nor grant premature capacity.
	function validateExposure() external view {
		require(aggregateExposureRawCollateral() <= acceptedExposureLimitRawCollateral, 'Accepted report exposure exceeded');
	}

	/// @notice Conservative upper REP/collateral bound for entry, withdrawals and capacity.
	function conservativePrice() external view returns (uint256) {
		return OraclePriceMath.conservativePrice(lastPrice, targetPriceErrorForDispute);
	}

	/// @notice Lower REP/collateral bound for externally rewarded adverse actions.
	function liquidationPrice() external view returns (uint256) {
		return OraclePriceMath.liquidationPrice(lastPrice, targetPriceErrorForDispute);
	}

	/// @notice Report collateral covers aggregate standing commitment or funded demand.
	/// Unused accepted capacity does not raise renewal funding. Concurrent growth
	/// may require sponsor headroom: settlement rechecks actual exposure.
	function minimumToken1ReportRawCollateral() public view returns (uint256) {
		return minimumReportCollateral() + Math.ceilDiv(aggregateExposureRawCollateral(), OPEN_INTEREST_DIVIDER);
	}

	/// @notice Auction inventory needs a challenged REP-side budget as well as
	/// the collateral liability budget. Neither budget may be inferred from the other
	/// using an unchallenged proposed price.
	function minimumToken2ReportAttoRep() public view returns (uint256) {
		return Math.ceilDiv(securityPool().oracleRepExposure(universeId()), OPEN_INTEREST_DIVIDER);
	}
	/// @param proposedRepPerCollateralPrice AttoREP per raw collateral unit, scaled by 1e18.
	function minimumToken1ReportRawCollateralForPrice(uint256 proposedRepPerCollateralPrice) public view returns (uint256) {
		require(proposedRepPerCollateralPrice != 0, 'Initial oracle price zero');
		require(OraclePriceMath.liquidationPrice(proposedRepPerCollateralPrice, targetPriceErrorForDispute) != 0, 'Oracle liquidation price is zero');
		return Math.max(minimumToken1ReportRawCollateral(), Math.mulDiv(minimumToken2ReportAttoRep(), SecurityPoolUtils.PRICE_PRECISION, proposedRepPerCollateralPrice, Math.Rounding.Ceil));
	}

	function getSettlementCallbackGasLimit() public pure returns (uint32) {
		return uint32(FEED_SETTLEMENT_GAS_OVERHEAD);
	}

	/// @notice Sponsor-funded incentive for independent settlement, including
	/// callback dispatch, EIP-150 slack, and collecting the public reward.
	function getRequestPriceCostAttoEth() public view returns (uint256) {
		return _minimumSettlementBounty(getSettlementCallbackGasLimit());
	}

	function _minimumSettlementBounty(uint256 callbackGas) private view returns (uint256) {
		return settlementBountyAttoEth(callbackGas, _maxSettlementBaseFee());
	}

	function _maxSettlementBaseFee() private view returns (uint256) {
		return Math.mulDiv(block.basefee + initialReportPriorityFeeAttoEthPerGas(), maxSettlementBaseFeeMultiplierBps, SecurityPoolUtils.BPS_DENOMINATOR);
	}

	/// @notice Fund a shared observation without first deploying a child question.
	/// The signed inclusion deadline is the last block timestamp at which the report may open.
	/// The caller approves this feed for the configured collateral and the branch's REP; only that caller
	/// receives the candidate's returned funding, as OpenOracle internal balance it withdraws
	/// from OpenOracle. No pool collateral funds reports. A sponsor contract must be able to call
	/// `OpenOracle.withdraw` or `withdrawTo`; otherwise its returned funding stays in OpenOracle.
	function requestSecurityPoolPrice(uint256 proposedRepPerCollateralPrice, uint256 requestedInitialRawCollateral, uint256 bountyAttoEth, uint256 inclusionDeadline) external payable returns (uint256 reportId) {
		reportId = _requestPrice(proposedRepPerCollateralPrice, requestedInitialRawCollateral, bountyAttoEth, inclusionDeadline, getSettlementCallbackGasLimit());
		_refundExcessBounty(bountyAttoEth);
	}

	/// @notice Anyone may settle, but these ordered operations retain the funding sponsor.
	/// Returned funding follows `requestSecurityPoolPrice`, including its sponsor contract requirement.
	/// The inclusion deadline bounds opening the report. The batch deadline bounds execution after settlement.
	/// Count is limited only by the declared gas budget and transaction gas limits.
	function requestSecurityPoolPriceWithOperations(uint256 proposedRepPerCollateralPrice, uint256 requestedInitialRawCollateral, uint256 bountyAttoEth, uint256 inclusionDeadline, IReportOperations.Batch calldata batch) external payable returns (uint256 reportId) {
		require(batch.deadline >= block.timestamp + settlementTime, 'Report operations expire before settlement');
		require(batch.maximumPrice >= batch.minimumPrice && batch.maximumPrice != 0, 'Invalid operation price bounds');
		require(batch.operations.length != 0, 'No report operations');
		uint256 requiredGas;
		for (uint256 index = 0; index < batch.operations.length; index++) {
			require(batch.operations[index].gasLimit != 0, 'Operation gas zero');
			require(batch.operations[index].data.length <= MAXIMUM_REPORT_OPERATION_DATA_BYTES, 'Operation data too large');
			requiredGas += uint256(batch.operations[index].gasLimit) + REPORT_OPERATION_GAS_OVERHEAD;
		}
		require(requiredGas <= batch.gasLimit, 'Operation gas budget insufficient');
		uint256 callbackGas = uint256(getSettlementCallbackGasLimit()) + batch.gasLimit;
		require(callbackGas <= MAXIMUM_REPORT_CALLBACK_GAS, 'Callback gas exceeds limit');
		reportId = _requestPrice(proposedRepPerCollateralPrice, requestedInitialRawCollateral, bountyAttoEth, inclusionDeadline, uint32(callbackGas));
		IReportOperations.Batch storage stored = operationBatches[reportId];
		stored.gasLimit = batch.gasLimit;
		stored.minimumPrice = batch.minimumPrice;
		stored.maximumPrice = batch.maximumPrice;
		stored.deadline = batch.deadline;
		for (uint256 index = 0; index < batch.operations.length; index++) stored.operations.push(batch.operations[index]);
		sponsorOperationReport[msg.sender] = reportId;
		_refundExcessBounty(bountyAttoEth);
	}

	/// @dev Complete candidate and operation storage before invoking a sponsor callback.
	function _refundExcessBounty(uint256 bountyAttoEth) private {
		uint256 excess = msg.value - bountyAttoEth;
		if (excess == 0) return;
		(bool sent, ) = payable(msg.sender).call{ value: excess }('');
		require(sent, 'Oracle feed failed to refund excess ETH bounty');
	}

	/// @dev The caller funds the report and becomes its sponsor.
	function _requestPrice(uint256 proposedRepPerCollateralPrice, uint256 requestedInitialRawCollateral, uint256 bountyAttoEth, uint256 inclusionDeadline, uint32 callbackGasLimit) private returns (uint256 reportId) {
		require(block.timestamp <= inclusionDeadline, 'Price request expired');
		require(securityPool().forkController().isPriceReportingOpen(universeId()), 'Security pool reporting window closed');
		require(bountyAttoEth >= _minimumSettlementBounty(callbackGasLimit), 'Oracle bounty too small');
		require(msg.value >= bountyAttoEth, 'Not enough ETH for oracle bounty');
		ReportFundingQuote memory quote = _quoteReportFunding(proposedRepPerCollateralPrice, requestedInitialRawCollateral, bountyAttoEth);
		reportId = _submitReport(msg.sender, quote.collateralAmount, quote.repAttoRep, quote.haltRawCollateral, callbackGasLimit);
		pendingReportId = reportId;
		reports[reportId] = ReportCandidate({ sponsor: msg.sender, outcome: REPORT_PENDING, bountyAttoEth: uint96(bountyAttoEth), maxSettlementBaseFee: uint160(quote.maxSettlementBaseFeeAttoEthPerGas) });
		emit PriceRequested(reportId, quote.maxSettlementBaseFeeAttoEthPerGas);
		emit ReportFundingAssigned(reportId, msg.sender);
	}

	/// @dev Quote first; custody changes and report submission stay in the request path.
	function _quoteReportFunding(uint256 proposedRepPerCollateralPrice, uint256 requestedInitialRawCollateral, uint256 bountyAttoEth) private view returns (ReportFundingQuote memory quote) {
		require(requestedInitialRawCollateral >= minimumToken1ReportRawCollateralForPrice(proposedRepPerCollateralPrice), 'Report funding below minimum');
		quote.collateralAmount = requestedInitialRawCollateral;
		quote.repAttoRep = Math.mulDiv(quote.collateralAmount, proposedRepPerCollateralPrice, SecurityPoolUtils.PRICE_PRECISION, Math.Rounding.Ceil);
		quote.haltRawCollateral = Math.mulDiv(quote.collateralAmount, escalationHaltMultiplierBps, SecurityPoolUtils.BPS_DENOMINATOR);
		uint256 exposureEscalationHaltRawCollateral = Math.ceilDiv(aggregateExposureRawCollateral(), OPEN_INTEREST_DIVIDER);
		if (exposureEscalationHaltRawCollateral > quote.haltRawCollateral) quote.haltRawCollateral = exposureEscalationHaltRawCollateral;
		require(quote.collateralAmount <= type(uint128).max, 'Collateral report exceeds uint128');
		require(quote.repAttoRep <= type(uint128).max, 'REP report exceeds uint128');
		require(quote.haltRawCollateral <= type(uint128).max, 'Oracle escalation halt amount exceeds uint128 maximum');
		require(bountyAttoEth <= type(uint96).max, 'Oracle settler reward exceeds uint96 maximum');
		quote.maxSettlementBaseFeeAttoEthPerGas = _maxSettlementBaseFee();
	}

	/// @dev OpenOracle credits `sponsor` (its currentReporter), not this pass-through feed. The report carries no
	/// settler reward of its own, because this feed holds the bounty and `settle` pays it.
	function _submitReport(address sponsor, uint256 amountRawCollateral, uint256 repAmount, uint256 haltAmount, uint32 callbackGasLimit) private returns (uint256 id) {
		ReputationToken rep = reputationToken();
		IERC20 collateral = collateralToken();
		Collateral.pull(collateral, sponsor, address(this), amountRawCollateral);
		require(rep.transferFrom(sponsor, address(this), repAmount), 'REP transfer for initial report failed');
		collateral.safeApprove(address(openOracle), amountRawCollateral);
		require(rep.approve(address(openOracle), repAmount), 'Oracle REP approval failed');
		OpenOracle.OracleGame memory parameters;
		parameters.currentAmount1 = uint128(amountRawCollateral);
		parameters.currentAmount2 = uint128(repAmount);
		parameters.currentReporter = sponsor;
		parameters.token1 = address(collateral);
		parameters.settlementTime = settlementTime;
		parameters.escalationHalt = uint128(haltAmount);
		parameters.protocolFeeRecipient = protocolFeeRecipient;
		parameters.token2 = address(rep);
		parameters.disputeDelay = disputeDelay;
		parameters.feePercentage = feePercentage;
		parameters.multiplier = multiplier;
		parameters.callbackContract = address(reportCallback);
		parameters.callbackGasLimit = callbackGasLimit;
		parameters.protocolFee = protocolFee;
		parameters.flags = OPEN_ORACLE_FLAG_STORE_ALL | OPEN_ORACLE_FLAG_TRACK_DISPUTES | OPEN_ORACLE_FLAG_TIME_TYPE;
		id = openOracle.report(parameters, false, false, OpenOracle.TimingBoundaries({ blockNumber: 0, blockNumberBound: 0, blockTimestamp: 0, blockTimestampBound: 0 }));
	}

	/// @notice Settle a report this feed created and earn part of its bounty as OpenOracle internal ETH balance.
	/// @dev Same arguments as `OpenOracle.settle`. The payment grows after the report becomes eligible; see
	/// `settlementPaymentAttoEth`. Settling in OpenOracle directly still works but earns nothing, and the sponsor
	/// gets the whole bounty back. Above the base-fee ceiling a settlement would defer the report and pay nothing,
	/// so this reverts instead. A report deferred by a direct settlement pays whoever recovers it.
	function settle(uint256 reportId, OpenOracle.OracleGame calldata game, OpenOracle.PreimageHelper calldata helper) external {
		ReportCandidate storage candidate = reports[reportId];
		require(candidate.sponsor != address(0), 'Unknown report');
		require(block.basefee <= candidate.maxSettlementBaseFee, 'Base fee too high');
		settler = msg.sender;
		openOracle.settle(reportId, game, helper);
		settler = address(0);
	}

	/// @notice What `settle` or `recoverReport` would pay for completing this report now, at or below its base-fee ceiling.
	function settlementPayment(uint256 reportId) external view returns (uint256 attoEth) {
		(, , , uint48 reportTimestamp, ) = IStoredOpenOracleGame(address(openOracle)).storedGame(reportId);
		uint256 eligibleAt = uint256(reportTimestamp) + settlementTime;
		if (block.timestamp <= eligibleAt) return 0;
		return settlementPaymentAttoEth(reports[reportId].bountyAttoEth, block.timestamp - eligibleAt);
	}

	/// @dev Pay the settler its share and return the rest to the sponsor. Internal balances accept every
	/// recipient, so neither can block the report.
	function _releaseBounty(uint256 reportId, ReportCandidate memory candidate, address recipient) private {
		uint256 bounty = candidate.bountyAttoEth;
		if (bounty == 0) return;
		reports[reportId].bountyAttoEth = 0;
		uint256 paid;
		if (recipient != address(0)) {
			(, , , uint48 reportTimestamp, ) = IStoredOpenOracleGame(address(openOracle)).storedGame(reportId);
			paid = settlementPaymentAttoEth(bounty, block.timestamp - reportTimestamp - settlementTime);
		}
		_creditEth(recipient, paid);
		_creditEth(candidate.sponsor, bounty - paid);
		emit SettlementBountyPaid(reportId, recipient, paid, bounty - paid);
	}

	function _creditEth(address recipient, uint256 amount) private {
		if (amount != 0) openOracle.deposit{ value: amount }(address(0), uint128(amount), recipient);
	}

	/// @notice Accept one independently challenged candidate without executing a question's queue.
	/// Every candidate remains individually recoverable. A disputed report cannot
	/// prevent a different sponsor from establishing a fresh, funded observation.
	/// @dev Only the report callback relays settlements, after enforcing the callback gas guard.
	function settleReport(uint256 reportId, uint256 amount1, uint256 amount2) external {
		ReportCandidate memory candidate = reports[reportId];
		require(msg.sender == address(reportCallback) && candidate.sponsor != address(0), 'Unknown report callback');
		_completeReport(reportId, amount1, amount2, candidate, settler);
	}

	/// @dev Acceptance records evidence. Only a newer observation replaces the
	/// canonical price. A rejected candidate can still use an independent price.
	enum ReportAction {
		Reject,
		UseCanonical,
		AcceptEqualTime,
		AdvancePrice
	}

	struct ReportDecision {
		ReportAction action;
		PriceReportRejectionReason reason;
		uint256 timestamp;
		uint256 price;
	}

	function _decideReport(uint256 reportId, uint256 collateral, uint256 rep) private view returns (ReportDecision memory decision) {
		(decision.reason, decision.timestamp, decision.price) = _validateSettledReport(reportId, collateral, rep);
		if (decision.reason == PriceReportRejectionReason.None) {
			decision.action = decision.timestamp > lastSettlementTimestamp ? ReportAction.AdvancePrice : ReportAction.AcceptEqualTime;
		} else if (_canUseCanonicalPrice(reportId, decision.reason)) {
			decision.action = ReportAction.UseCanonical;
		} else {
			decision.action = ReportAction.Reject;
		}
	}

	/// @dev Callback and recovery use identical freshness, funding and operation checks.
	/// Anyone may choose the settlement block, so a base fee above the report's ceiling
	/// is never final: when it is the only failed check the report stays pending and
	/// returns false. A later recovery at or below the ceiling completes it, and the
	/// freshness check retires it once its validity window closes.
	function _completeReport(uint256 reportId, uint256 amount1, uint256 amount2, ReportCandidate memory candidate, address recipient) private returns (bool completed) {
		require(!processingReport, 'Report processing active');
		// Both callers loaded the candidate just before, with no write in between.
		require(candidate.outcome == REPORT_PENDING, 'Report already completed');
		ReportDecision memory decision = _decideReport(reportId, amount1, amount2);
		bool runOperations = decision.action != ReportAction.Reject;
		if (runOperations && block.basefee > candidate.maxSettlementBaseFee) {
			emit PriceReportDeferred(reportId, block.basefee, candidate.maxSettlementBaseFee);
			return false;
		}
		processingReport = true;
		_recordReport(reportId, amount1, amount2, decision);
		// Rejection grants no price authority. Independently secured canonical
		// prices can still satisfy the sponsor's signed operation bounds.
		if (runOperations) _executeReportOperations(reportId, candidate.sponsor);
		processingReport = false;
		_releaseBounty(reportId, candidate, recipient);
		return true;
	}

	/// @dev Publish the terminal outcome before calling capital. Keep the
	/// processing guard through the last operation, including rejected reports
	/// that use an existing canonical price.
	function _recordReport(uint256 reportId, uint256 collateral, uint256 rep, ReportDecision memory decision) private {
		bool accepted = decision.action == ReportAction.AdvancePrice || decision.action == ReportAction.AcceptEqualTime;
		reports[reportId].outcome = accepted ? REPORT_ACCEPTED : REPORT_REJECTED;
		if (reportId == pendingReportId) pendingReportId = 0;
		_creditSupersededReport(reportId, decision);
		if (!accepted) {
			emit PriceReportRejected(reportId, decision.reason, pendingReportId, _pendingReportMaxSettlementBaseFee(), lastPrice, lastSettlementTimestamp);
			return;
		}
		bool advance = decision.action == ReportAction.AdvancePrice;
		if (advance) _advanceCanonicalPrice(_evidenceOrder(reportId, decision), collateral, rep, decision.timestamp, decision.price, reports[reportId].sponsor);
		emit PriceReported(reportId, lastPrice, lastSettlementTimestamp);
		emit PriceCandidateAccepted(reportId, decision.price, lastPrice, decision.timestamp, advance);
	}

	/// @dev Only these rejection reasons allow an existing fresh price to authorize a batch.
	function _canUseCanonicalPrice(uint256 reportId, PriceReportRejectionReason reason) private view returns (bool) {
		return operationBatches[reportId].operations.length != 0 && lastPrice != 0 && _isFreshPriceTimestamp(lastSettlementTimestamp) && (reason == PriceReportRejectionReason.Uneconomic || reason == PriceReportRejectionReason.RepBudgetInsufficient || reason == PriceReportRejectionReason.NotNewer);
	}

	function _advanceCanonicalPrice(uint256 evidenceOrder, uint256 amount1, uint256 amount2, uint256 priceTimestamp, uint256 candidatePrice, address sponsor) private {
		uint256 validForSeconds = priceValidityWindowSeconds();
		require(priceTimestamp + validForSeconds <= type(uint48).max, 'Price clock overflow');
		// Final report collateral may increase during disputes. Only its actually
		// challenged final amount grants capacity, never a pending candidate.
		acceptedExposureLimitRawCollateral = _exposureLimit(amount1);
		acceptedRepExposureLimitAttoRep = amount2 * OPEN_INTEREST_DIVIDER;
		acceptedEpoch++;
		lastSettlementTimestamp = priceTimestamp;
		lastPrice = candidatePrice;
		// The required stake, not a larger posted one, bounds the reporter fee. It is a collateral amount,
		// so the accepted price converts it to REP without any outside price.
		uint256 reporterBudgetAttoRep = Math.mulDiv(minimumToken1ReportRawCollateral() / REPORTER_FEE_STAKE_DIVISOR, candidatePrice, SecurityPoolUtils.PRICE_PRECISION);
		securityPool().underwriterLedger(universeId()).acceptPrice(candidatePrice, uint48(priceTimestamp + validForSeconds), acceptedEpoch, targetPriceErrorForDispute, evidenceOrder, sponsor, reporterBudgetAttoRep);
	}

	/// @dev Settlement order is not evidence order: anyone can copy a pending report and settle the copy first, or delay the
	/// original by disputing it at the same price. A fresh report that a later one overtook still hands its sponsor the
	/// unspent reporter fee, before the sponsor's own operations run. The ledger checks that this price shows the shortage too.
	function _creditSupersededReport(uint256 reportId, ReportDecision memory decision) private {
		if (decision.action == ReportAction.Reject || decision.action == ReportAction.UseCanonical) {
			if (decision.reason != PriceReportRejectionReason.NotNewer || !_isFreshPriceTimestamp(decision.timestamp)) return;
		}
		uint256 order = _evidenceOrder(reportId, decision);
		// An advancing report that kept its final timestamp is newer than every accepted report.
		if (decision.action == ReportAction.AdvancePrice && order >> EVIDENCE_TIMESTAMP_SHIFT == decision.timestamp) return;
		securityPool().underwriterLedger(universeId()).creditEarlierReport(decision.price, targetPriceErrorForDispute, order, reports[reportId].sponsor);
	}

	/// @dev Reports are ordered by when their evidence first became eligible, then by opening order. A dispute that leaves
	/// the price within the dispute error of the sponsor's own price keeps the original time. A larger correction is new
	/// evidence, so a wrong early report gains no priority.
	function _evidenceOrder(uint256 reportId, ReportDecision memory decision) private view returns (uint256) {
		(uint128 amount1, uint128 amount2, , uint48 openedAt) = openOracle.disputeHistory(reportId, 0);
		uint256 openingPrice = Math.mulDiv(amount2, SecurityPoolUtils.PRICE_PRECISION, amount1);
		bool corrected = OraclePriceMath.liquidationPrice(openingPrice, targetPriceErrorForDispute) > decision.price || OraclePriceMath.liquidationPrice(decision.price, targetPriceErrorForDispute) > openingPrice;
		return ((corrected ? decision.timestamp : uint256(openedAt) + settlementTime) << EVIDENCE_TIMESTAMP_SHIFT) | reportId;
	}

	function _executeReportOperations(uint256 reportId, address sponsor) private {
		IReportOperations.Batch storage batch = operationBatches[reportId];
		if (batch.operations.length == 0) return;
		// Starving any promised attempt rolls back acceptance and earlier operations.
		// A failing operation itself consumes only its own allowance and rolls back
		// only that operation. Later operations are still attempted in order.
		require(gasleft() > uint256(batch.gasLimit) + REPORT_OPERATION_GAS_OVERHEAD, 'Report operations gas too low');
		address ledger = address(securityPool().underwriterLedger(universeId()));
		for (uint256 index = 0; index < batch.operations.length; index++) {
			IReportOperations.Operation storage operation = batch.operations[index];
			bool success;
			if (block.timestamp <= batch.deadline && lastPrice >= batch.minimumPrice && lastPrice <= batch.maximumPrice) {
				// The underwriter ledger rejects every call except its listed owner operations.
				bytes memory data = abi.encodeCall(IReportOperations.executeReportOperation, (sponsor, operation.data));
				uint256 operationGas = uint256(operation.gasLimit);
				require(gasleft() > operationGas + Math.ceilDiv(operationGas, 63) + REPORT_OPERATION_GAS_OVERHEAD, 'Operation gas too low');
				(success, ) = ledger.call{ gas: operation.gasLimit }(data);
			}
			emit ReportOperationAttempted(reportId, sponsor, index, success);
		}
	}

	/// @notice Process the latest candidate after a failed OpenOracle callback.
	function recoverSettledPendingReport() external {
		recoverReport(pendingReportId);
	}

	/// @notice Complete a settled report whose callback failed or whose settlement block
	/// exceeded its base-fee ceiling, using the amounts and observation timestamp OpenOracle stored.
	/// The caller earns the report's settlement payment as in `settle`.
	/// Funding remains withdrawable by the sponsor from its OpenOracle internal balance.
	/// Expired observations retire normally; fresh canonical prices may still serve
	/// superseded candidates’ bounded operations. Fresh candidates retain
	/// their original sponsor operations and cannot be killed by callback starvation
	/// or by a third party settling them in a high-base-fee block. These guarantees assume
	/// well-behaved collateral: transfers must not invoke external callbacks or recipient
	/// hooks. Hook-invoking collateral is unsupported (security model A-EXACT-TRANSFERS).
	function recoverReport(uint256 reportId) public {
		ReportCandidate memory candidate = reports[reportId];
		require(candidate.sponsor != address(0) && candidate.outcome == REPORT_PENDING, 'No report to recover');
		(uint128 amount1, uint128 amount2, , , uint48 settlementTimestamp) = IStoredOpenOracleGame(address(openOracle)).storedGame(reportId);
		require(settlementTimestamp != 0, 'Report not settled');
		require(_completeReport(reportId, amount1, amount2, candidate, msg.sender), 'Base fee too high');
		emit PendingReportRecovered(reportId, settlementTimestamp, pendingReportId, _pendingReportMaxSettlementBaseFee(), lastPrice, lastSettlementTimestamp);
	}

	function _validateSettledReport(uint256 reportId, uint256 amount1, uint256 amount2) private view returns (PriceReportRejectionReason reason, uint256 priceTimestamp, uint256 price) {
		// Before activation, closing is anchored to the native recap deadline.
		// A later callback must reject the candidate without replacing its frozen quote.
		if (!securityPool().forkController().isPriceReportingOpen(universeId())) return (PriceReportRejectionReason.ReportingClosed, 0, 0);
		(, , , uint48 finalReportTimestamp, , , , , , , , , uint24 numReports, , , , , , , ) = openOracle.storedGame(reportId);
		if (numReports == type(uint24).max) return (PriceReportRejectionReason.CounterSaturated, 0, 0);
		// FLAG_TRACK_DISPUTES makes OpenOracle count the initial report, so a settled game has numReports >= 1.
		if (!_isProfitableForExposure(amount1, aggregateExposureRawCollateral())) return (PriceReportRejectionReason.Uneconomic, 0, 0);
		if (amount2 < minimumToken2ReportAttoRep()) return (PriceReportRejectionReason.RepBudgetInsufficient, 0, 0);
		priceTimestamp = uint256(finalReportTimestamp) + settlementTime;
		// Profitability keeps amount1 above the nonzero collateral floor.
		price = Math.mulDiv(amount2, SecurityPoolUtils.PRICE_PRECISION, amount1);
		if (priceTimestamp < lastSettlementTimestamp) return (PriceReportRejectionReason.NotNewer, priceTimestamp, price);
		// Equal-time observations are independently challenged evidence. Ordering
		// their settlements must not suppress a sponsor's authorized operation.
		if (!_isFreshPriceTimestamp(priceTimestamp)) return (PriceReportRejectionReason.Stale, 0, 0);
		// A zero REP amount or price also has a zero liquidation price.
		if (OraclePriceMath.liquidationPrice(price, targetPriceErrorForDispute) == 0) return (PriceReportRejectionReason.ZeroLiquidationPrice, 0, 0);
	}

	/// @notice The current pool-wide observation. Expiry does not erase the last accepted evidence.
	function canonicalObservation() external view returns (Observation memory observation, uint256 epoch) {
		return (_observation(lastPrice, lastSettlementTimestamp, acceptedExposureLimitRawCollateral, acceptedRepExposureLimitAttoRep), acceptedEpoch);
	}

	function _observation(uint256 price, uint256 timestamp, uint256 exposureLimit, uint256 repLimit) private view returns (Observation memory observation) {
		observation.price = price;
		observation.conservativePrice = OraclePriceMath.conservativePrice(price, targetPriceErrorForDispute);
		observation.liquidationPrice = OraclePriceMath.liquidationPrice(price, targetPriceErrorForDispute);
		observation.timestamp = timestamp;
		observation.validUntil = _validUntil(timestamp);
		observation.exposureLimitRawCollateral = exposureLimit;
		observation.repExposureLimitAttoRep = repLimit;
	}

	/// @notice Evaluate a report proof for projected aggregate exposure, independently of the current
	/// canonical price. Only accepted reports have an observation. Eligibility can change each block.
	/// @dev Accepted OpenOracle games are immutable. Reconstruct their evidence without another storage copy.
	function previewReportAuthorization(uint256 reportId, uint256 newExposure) public view returns (ReportAuthorization memory proof) {
		ReportCandidate memory candidate = reports[reportId];
		proof.canonicalEpoch = acceptedEpoch;
		proof.maxSettlementBaseFee = candidate.maxSettlementBaseFee;
		if (candidate.sponsor == address(0)) return proof;
		if (candidate.outcome != REPORT_ACCEPTED) {
			proof.status = candidate.outcome == REPORT_PENDING ? AuthorizationStatus.Pending : AuthorizationStatus.Rejected;
			return proof;
		}
		(uint128 amount1, uint128 amount2, , uint48 reportedAt, ) = IStoredOpenOracleGame(address(openOracle)).storedGame(reportId);
		proof.observation = _observation(Math.mulDiv(amount2, SecurityPoolUtils.PRICE_PRECISION, amount1), uint256(reportedAt) + settlementTime, _exposureLimit(amount1), uint256(amount2) * OPEN_INTEREST_DIVIDER);
		if (block.basefee > candidate.maxSettlementBaseFee) {
			proof.status = AuthorizationStatus.BaseFeeExceeded;
		} else if (block.timestamp >= proof.observation.validUntil) {
			proof.status = AuthorizationStatus.Stale;
		} else if (newExposure > proof.observation.exposureLimitRawCollateral) {
			proof.status = AuthorizationStatus.InsufficientExposure;
		} else {
			proof.status = AuthorizationStatus.Eligible;
		}
	}

	/// @notice An accepted candidate can authorize growth even after a smaller canonical report arrives.
	/// The ledger retains the proof's price floor until a later canonical epoch secures the enlarged exposure.
	function reportAuthorization(uint256 reportId, uint256 newExposure) external view returns (uint256 conservativeReportPrice, uint256 epoch) {
		ReportAuthorization memory proof = previewReportAuthorization(reportId, newExposure);
		AuthorizationStatus status = proof.status;
		require(status != AuthorizationStatus.Unknown, 'Unknown report candidate');
		require(status != AuthorizationStatus.Pending && status != AuthorizationStatus.Rejected, 'Report candidate not accepted');
		require(status != AuthorizationStatus.BaseFeeExceeded, 'Report base fee limit exceeded');
		require(status != AuthorizationStatus.Stale, 'Report candidate stale');
		require(status == AuthorizationStatus.Eligible, 'Report exposure insufficient');
		return (proof.observation.conservativePrice, proof.canonicalEpoch);
	}

	function _exposureLimit(uint256 acceptedAmount) private view returns (uint256) {
		return (acceptedAmount - minimumReportCollateral()) * OPEN_INTEREST_DIVIDER;
	}

	function _isProfitableForExposure(uint256 finalAmount1, uint256 exposure) private view returns (bool) {
		return finalAmount1 >= minimumReportCollateral() + Math.ceilDiv(exposure, OPEN_INTEREST_DIVIDER);
	}

	function isPriceValid() public view returns (bool) {
		return lastPrice > 0 && _isFreshPriceTimestamp(lastSettlementTimestamp);
	}

	/// @notice One complete challenge period plus bounded keeper slack after settlement eligibility.
	/// @dev Mainnet's 480-second challenge and 300-second slack allow continuous renewal,
	/// but permit a final report to remain usable for at most 1,260 seconds after reporting.
	/// A pending, disputed or rejected renewal never extends the accepted price's expiry.
	function priceValidityWindowSeconds() public view returns (uint256) {
		return uint256(settlementTime) + (block.chainid == SEPOLIA_CHAIN_ID ? SEPOLIA_PRICE_VALID_FOR_SECONDS : PRICE_VALID_FOR_SECONDS);
	}

	function priceValidUntil() public view returns (uint256) {
		return _validUntil(lastSettlementTimestamp);
	}

	function _validUntil(uint256 timestamp) private view returns (uint256) {
		return timestamp == 0 ? 0 : timestamp + priceValidityWindowSeconds();
	}

	function _isFreshPriceTimestamp(uint256 priceTimestamp) private view returns (bool) {
		return _validUntil(priceTimestamp) > block.timestamp;
	}
}
