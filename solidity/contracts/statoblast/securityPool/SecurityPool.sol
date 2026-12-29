// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { REPORT_EXPOSURE_DIVISOR } from '../oracle/OraclePriceTypes.sol';

import { Pagination } from '../../Pagination.sol';

import { Constants } from '../../Constants.sol';
import { CheckedCast } from '../../CheckedCast.sol';

import { IQuestionLedger, ISecurityPoolFactory } from '../interfaces/IQuestionLedger.sol';
import { ISecurityPoolQuestionAdmissionPolicy } from '../interfaces/ISecurityPoolQuestionAdmissionPolicy.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../interfaces/ISecurityPoolForkCoordinator.sol';
import { IERC20 } from '../../IERC20.sol';
import { SafeERC20Ops } from '../../SafeERC20Ops.sol';
import { Zoltar } from '../../Zoltar.sol';
import { SecurityPoolCapitalBindings } from '../libraries/bindings/SecurityPoolCapitalBindings.sol';
import { SecurityPoolBindings } from '../libraries/bindings/SecurityPoolBindings.sol';
import { SecurityPoolUnderwriterLedger } from './capital/SecurityPoolUnderwriterLedger.sol';
import { ICapitalFeeStreams } from '../interfaces/ICapitalAccounting.sol';
import { SecurityPoolCommitmentIndex } from './commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolCollateralCustody } from './settlement/SecurityPoolCollateralCustody.sol';
import { SecurityPoolClaimLedger } from './settlement/SecurityPoolClaimLedger.sol';
import { SecurityPoolFeePolicy } from './settlement/SecurityPoolFeePolicy.sol';
import { SecurityPoolReporterLedger } from './reporting/SecurityPoolReporterLedger.sol';
import { SecurityPoolBoundClones } from '../libraries/SecurityPoolBoundClones.sol';
import { Math } from '../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from './SecurityPoolUtils.sol';

interface ISecurityPoolReporterIdentity {
	function questionLedger() external view returns (IQuestionLedger);
}

/// @notice Coordinates question admission, pricing and the pool's per-universe modules.
/// @dev Transaction map. The root admits questions and binds modules. Each
/// IQuestionLedger identifies one question in one universe.
///
/// Purchase: createCompleteSet -> admission -> Settlement.mintCompleteSets.
/// Settlement collects cash, sends the purchase fee to capital, reserves demand,
/// records the claim and refreshes the fee stream. The question ledger updates its
/// local supply before mintCompleteSetShares can invoke a receiver.
///
/// Redemption: QuestionLedger burns sets or winners -> Settlement.redeemQuestionSettlement
/// -> ClaimLedger.redeem. Settlement pays the holder and reconciles demand. The question
/// ledger checks minimum cash and refreshes the stream. Failure rolls back the burn.
///
/// Checkpoint: UnderwriterLedger -> Settlement.checkpointCapitalFees -> ClaimLedger.
/// Settlement reserves fee cash under custodyLock and returns the credit and
/// demand. Capital credits old weights, releases demand and vests both schedules
/// before changing positions. Only withdrawCapitalFees moves reserved cash to capital.
///
/// Takeover: UnderwriterLedger checkpoints -> UnderwriterOperationsDelegate runs in ledger storage
/// and rejects the request when backing covers demand. Otherwise it checks bounds, has the
/// CommitmentIndex apply the proportional cut and move commitment, then reconciles REP.
/// The index never has token custody.
///
/// Fork: ForkCoordinator freezes capital, settlement and reporters. A choice imports
/// a position, not tokens. Starting a child splits REP and auctions or burns excess.
/// Activation funds the child collateral state and finishes capital imports before marking it ready.
///
/// Cash, demand and commitments are raw collateral token amounts. Priority fees use
/// attoETH per gas. REP uses attoREP and share supply uses attoShares.
/// For the difference between cash and claim weights see SecurityPoolSettlementState.
contract SecurityPool is ISecurityPool {
	using SafeERC20Ops for IERC20;
	using SecurityPoolBindings for SecurityPoolBindings.Field;
	/// @dev Shared implementations, each deployed once with the factory. Every security pool
	/// module is a clone of one of them with the pool's own bindings appended to its code.
	struct Modules {
		address capital;
		address underwriterOperationsDelegate;
		address commitments;
		address fees;
		address claimLedger;
		address settlement;
		address reporters;
		address forks;
		address repairAuction;
	}

	/// @dev The factory that created the implementation; it is the only caller that may initialize a clone.
	ISecurityPoolFactory public immutable factory;
	Zoltar public immutable zoltar;
	uint48 private constant MINIMUM_PURCHASE_FEE_PERIOD = 1 days;
	/// @dev An undisputed report resolves after the activation delay, so the resolution fee covers at least that.
	uint48 private constant MINIMUM_RESOLUTION_FEE_PERIOD = Constants.FORK_RESPONSE_DELAY;
	uint48 private constant MAXIMUM_FEE_PERIOD = 30 days;
	/// @dev Settlement scales raw collateral by 1e9 and bounds question principal below 2^128.
	/// Collateral with 6 to 18 decimals keeps that bound above any realistic question size and
	/// keeps one raw unit of rounding negligible.
	uint256 private constant MINIMUM_COLLATERAL_DECIMALS = 6;
	uint256 private constant MAXIMUM_COLLATERAL_DECIMALS = 18;
	/// @dev Fees can lower a question's value per share only to the minimum outcome rate, so
	/// principal per unit of new cash grows by at most 1e18 / rate. Flooring the rate at 0.001
	/// keeps the principal bound at least 1e-3 of its initial size.
	uint256 private constant MINIMUM_OUTCOME_RATE = 1e15;
	address public immutable repairAuctionImplementation;
	// Shared implementations every pool clones its modules from, in `Modules` order.
	address private immutable capitalImplementation;
	address private immutable underwriterOperationsDelegate;
	address private immutable commitmentIndexImplementation;
	address private immutable feeStreamsImplementation;
	address private immutable claimLedgerImplementation;
	address private immutable settlementImplementation;
	address private immutable reporterLedgerImplementation;
	address private immutable forkCoordinatorImplementation;
	SecurityPoolCollateralCustody public collateralCustody;
	SecurityPoolReporterLedger public reporters;
	ISecurityPoolForkCoordinator public forkController;
	mapping(uint256 => SecurityPoolUnderwriterLedger) public underwriterLedger;
	uint256[] private questions;
	bool public purchaseActive;

	event QuestionRegistered(uint256 indexed questionId, IQuestionLedger indexed questionLedger);
	event CompleteSetsFunded(uint256 indexed universeId, uint256 indexed questionId, address indexed recipient, uint256 cashRawCollateral, uint256 shares, uint256 purchaseFeeRawCollateral);
	event UniversePrepared(uint256 indexed universeId, address underwriterLedger);

	/// @dev The factory deploys this implementation once with its pinned module implementations,
	/// which every clone shares through these immutables. The modules may be deployed after the
	/// factory, so `initialize` checks their code.
	constructor(Zoltar _zoltar, Modules memory deployment) {
		factory = ISecurityPoolFactory(msg.sender);
		zoltar = _zoltar;
		capitalImplementation = deployment.capital;
		underwriterOperationsDelegate = deployment.underwriterOperationsDelegate;
		commitmentIndexImplementation = deployment.commitments;
		feeStreamsImplementation = deployment.fees;
		claimLedgerImplementation = deployment.claimLedger;
		settlementImplementation = deployment.settlement;
		reporterLedgerImplementation = deployment.reporters;
		forkCoordinatorImplementation = deployment.forks;
		repairAuctionImplementation = deployment.repairAuction;
	}

	function collateralToken() public view returns (IERC20) {
		return IERC20(SecurityPoolBindings.Field.CollateralToken.boundAddress());
	}

	function minimumReportCollateral() external view returns (uint256) {
		return SecurityPoolBindings.Field.MinimumReportCollateral.word();
	}

	function originUniverseId() public view returns (uint256) {
		return SecurityPoolBindings.Field.UniverseId.word();
	}

	function statoblastSecurityMultiplierBps() public view returns (uint256) {
		return SecurityPoolBindings.Field.SecurityMultiplierBps.word();
	}

	function initialReportPriorityFeeAttoEthPerGas() public view returns (uint256) {
		return SecurityPoolBindings.Field.ReportPriorityFeeAttoEthPerGas.word();
	}

	function questionAdmissionPolicy() public view returns (ISecurityPoolQuestionAdmissionPolicy) {
		return ISecurityPoolQuestionAdmissionPolicy(SecurityPoolBindings.Field.QuestionAdmissionPolicy.boundAddress());
	}

	function annualFeeBps() external view returns (uint256) {
		return SecurityPoolBindings.Field.AnnualFeeBps.word();
	}

	function minimumPurchaseFeeRawCollateral() external view returns (uint256) {
		return SecurityPoolBindings.Field.MinimumPurchaseFeeRawCollateral.word();
	}

	function minimumCommitmentRawCollateral() public view returns (uint256) {
		return SecurityPoolBindings.Field.MinimumCommitmentRawCollateral.word();
	}

	function minimumOutcomeRate() external view returns (uint256) {
		return SecurityPoolBindings.Field.MinimumOutcomeRate.word();
	}

	function purchaseFeePeriod() public view returns (uint48) {
		return uint48(SecurityPoolBindings.Field.PurchaseFeePeriod.word());
	}

	function resolutionFeePeriod() public view returns (uint48) {
		return uint48(SecurityPoolBindings.Field.ResolutionFeePeriod.word());
	}

	/// @notice Validates the bound configuration, creates every module and activates the origin universe.
	/// @dev The factory calls this once, in the transaction that creates the pool, so no one
	/// can use or fund the pool before setup completes. Decoding the bindings rejects any word
	/// outside its type, so the narrowing getters above never truncate.
	function initialize() external {
		require(msg.sender == address(factory), 'Only security pool factory');
		require(address(collateralCustody) == address(0), 'Security pool initialized');
		SecurityPoolBindings.Config memory configuration = SecurityPoolBindings.configuration();
		SecurityPoolBindings.OriginConfig memory origin = configuration.origin;
		SecurityPoolBindings.EconomicsConfig memory config = configuration.economics;
		_validate(origin, configuration.questionAdmissionPolicy, config);
		collateralCustody = SecurityPoolCollateralCustody(SecurityPoolBoundClones.create(settlementImplementation, abi.encode(address(this), origin.collateralToken)));
		reporters = SecurityPoolReporterLedger(SecurityPoolBoundClones.create(reporterLedgerImplementation, abi.encode(address(this), zoltar)));
		forkController = ISecurityPoolForkCoordinator(SecurityPoolBoundClones.create(forkCoordinatorImplementation, abi.encode(address(this), zoltar, origin.universeId)));
		SecurityPoolClaimLedger claimLedger = SecurityPoolClaimLedger(SecurityPoolBoundClones.create(claimLedgerImplementation, abi.encode(address(collateralCustody), config.minimumOutcomeRate)));
		collateralCustody.initialize(claimLedger, origin.universeId, CheckedCast.toUint48(block.timestamp));
		reporters.initialize(origin.universeId);
		_createCapital(origin.universeId);
		factory.ensurePriceFeed(address(this), origin.universeId);
		forkController.activateOrigin();
	}

	function _validate(SecurityPoolBindings.OriginConfig memory origin, ISecurityPoolQuestionAdmissionPolicy admission, SecurityPoolBindings.EconomicsConfig memory config) private view {
		require(address(admission).code.length != 0, 'Admission policy has no code');
		require(config.minimumPurchaseFeeRawCollateral <= type(uint128).max, 'Minimum purchase fee exceeds fee stream capacity');
		require(config.annualFeeBps <= 10_000 && config.minimumCommitmentRawCollateral > 0, 'Invalid security pool economics');
		require(config.minimumOutcomeRate >= MINIMUM_OUTCOME_RATE && config.minimumOutcomeRate <= 1e18, 'Invalid minimum exchange rate');
		_validateModules();
		require(config.purchaseFeePeriod >= MINIMUM_PURCHASE_FEE_PERIOD && config.purchaseFeePeriod <= MAXIMUM_FEE_PERIOD, 'Invalid purchase fee period');
		require(config.resolutionFeePeriod >= MINIMUM_RESOLUTION_FEE_PERIOD && config.resolutionFeePeriod <= MAXIMUM_FEE_PERIOD, 'Invalid resolution fee period');
		_validateFeeBudget(config);
		_validateOrigin(origin);
		_validateCollateral(address(origin.collateralToken));
		require(origin.minimumReportCollateral > 0 && origin.minimumReportCollateral <= factory.maximumReportCollateral(), 'Invalid report collateral floor');
		require(config.minimumCommitmentRawCollateral <= REPORT_EXPOSURE_DIVISOR * (uint256(type(uint128).max) - origin.minimumReportCollateral), 'Minimum commitment exceeds report exposure');
	}

	/// @dev A purchase needs a holding-fee stream after reserving the resolution fee. A new question
	/// starts at 1e18 per share, and rounding a stream's end down can remove almost one whole bucket.
	/// With less budget, purchases of a new question can fail depending on the time of day, or always. The strict bound absorbs
	/// claim-unit rounding. Small purchases of low-decimal collateral can still lose their budget to raw-token rounding.
	function _validateFeeBudget(SecurityPoolBindings.EconomicsConfig memory config) private view {
		if (config.annualFeeBps == 0) return;
		uint256 feeSeconds = uint256(config.resolutionFeePeriod) + SecurityPoolClaimLedger(claimLedgerImplementation).feeEndGranularity();
		require(SecurityPoolFeePolicy.charge(1e18, config.annualFeeBps * feeSeconds) < 1e18 - config.minimumOutcomeRate, 'Fee budget cannot support purchases');
	}

	function _validateModules() private view {
		require(capitalImplementation.code.length != 0 && underwriterOperationsDelegate.code.length != 0 && commitmentIndexImplementation.code.length != 0 && feeStreamsImplementation.code.length != 0 && claimLedgerImplementation.code.length != 0 && settlementImplementation.code.length != 0 && reporterLedgerImplementation.code.length != 0 && forkCoordinatorImplementation.code.length != 0 && repairAuctionImplementation.code.length != 0, 'Security pool module has no code');
	}

	function _validateOrigin(SecurityPoolBindings.OriginConfig memory origin) private view {
		require(origin.reportPriorityFeeAttoEthPerGas > 0, 'Initial priority fee zero');
		require(origin.reportPriorityFeeAttoEthPerGas <= factory.maximumReportPriorityFeeAttoEthPerGas(), 'Initial report priority fee exceeds OpenOracle limits');
		require(origin.securityMultiplierBps >= SecurityPoolUtils.MINIMUM_SECURITY_MULTIPLIER_BPS, 'Multiplier must be at least 10500 BPS');
		require(origin.securityMultiplierBps <= uint256(Constants.MAX_ATTO_REP) * 10_000, 'Security multiplier exceeds REP supply');
		require(SecurityPoolUtils.repairRepGrid(origin.securityMultiplierBps) <= Constants.MAX_ATTO_REP, 'Repair grid exceeds REP supply');
		require(address(zoltar.getRepToken(origin.universeId)) != address(0), 'Universe REP token missing');
		require(zoltar.getForkTime(origin.universeId) == 0, 'Origin universe forked');
		SecurityPoolUtils.requireMinimumRepSupply(zoltar.getUniverseTheoreticalSupplyAttoRep(origin.universeId));
	}

	function _validateCollateral(address token) private view {
		require(token.code.length != 0, 'Collateral token missing');
		// Canonical REP must remain distinct from collateral in every branch's oracle and custody accounting.
		require(token != address(zoltar.getRepToken(0)), 'REP cannot be security pool collateral');
		(bool hasDecimals, bytes memory encodedDecimals) = token.staticcall{ gas: 30_000 }(abi.encodeWithSignature('decimals()'));
		require(hasDecimals && encodedDecimals.length == 32, 'Collateral decimals unavailable');
		uint256 collateralDecimals = abi.decode(encodedDecimals, (uint256));
		require(collateralDecimals >= MINIMUM_COLLATERAL_DECIMALS && collateralDecimals <= MAXIMUM_COLLATERAL_DECIMALS, 'Collateral decimals out of range');
		(bool hasUniverse, bytes memory encodedUniverse) = token.staticcall{ gas: 30_000 }(abi.encodeWithSignature('universeId()'));
		if (hasUniverse && encodedUniverse.length == 32) {
			uint256 tokenUniverse = abi.decode(encodedUniverse, (uint256));
			require(token != address(zoltar.getRepToken(tokenUniverse)), 'REP cannot be security pool collateral');
		}
	}

	modifier nonReentrant() {
		require(!purchaseActive, 'Security pool operation active');
		purchaseActive = true;
		_;
		purchaseActive = false;
	}

	modifier onlyForkController() {
		require(msg.sender == address(forkController), 'Only fork coordinator');
		_;
	}

	function questionCount() external view returns (uint256) {
		return questions.length;
	}

	function getQuestions(uint256 start, uint256 count) external view returns (uint256[] memory page) {
		require(start <= questions.length, 'Invalid question page');
		return Pagination.questionPage(questions, start, count);
	}

	/// @notice This pool's canonical ledger of `questionId` in `universeId`, from the factory's registry.
	function getQuestionLedger(uint256 questionId, uint256 universeId) public view returns (IQuestionLedger questionLedger) {
		questionLedger = factory.getQuestionLedger(address(this), questionId, universeId);
		if (address(questionLedger) != address(0)) return questionLedger;
		require(address(factory.getQuestionLedger(address(this), questionId, originUniverseId())) != address(0), 'Question not registered');
		revert('Question pool unavailable');
	}

	function priceFeed(uint256 universeId) external view returns (address) {
		return factory.sharedPriceFeeds(address(this), universeId);
	}

	function oracleExposure(uint256 universeId) external view returns (uint256) {
		(, uint256 commitment, ) = underwriterLedger[universeId].totals();
		(uint256 repairAuctionCommitment, ) = forkController.repairAuctionExposure(universeId);
		return Math.max(Math.max(commitment, repairAuctionCommitment), underwriterLedger[universeId].demandRawCollateral());
	}

	function oracleRepExposure(uint256 universeId) external view returns (uint256 rep) {
		(, rep) = forkController.repairAuctionExposure(universeId);
		(uint256 pledged, , ) = underwriterLedger[universeId].totals();
		rep += pledged;
	}

	function prepareForkChild(uint256 parent, uint256 outcome) external onlyForkController {
		uint256 child = zoltar.ensureChild(parent, outcome);
		require(address(underwriterLedger[child]) == address(0), 'Child already prepared');
		_createCapital(child).beginForkImport();
	}

	function activateForkChild(uint256 child) external onlyForkController {
		factory.ensurePriceFeed(address(this), child);
		if (zoltar.getForkTime(child) == 0) collateralCustody.activateFees(child);
	}

	function addQuestion(uint256 questionId) public returns (IQuestionLedger questionLedger) {
		_requireAdmitted(questionId);
		uint256 origin = originUniverseId();
		questionLedger = factory.getQuestionLedger(address(this), questionId, origin);
		if (address(questionLedger) != address(0)) return questionLedger;
		require(zoltar.getForkTime(origin) == 0, 'Origin universe forked');
		questionLedger = factory.deploySecurityPoolQuestionLedger(origin, questionId);
		questions.push(questionId);
		_registerQuestionLedger(questionLedger, origin, questionId);
		emit QuestionRegistered(questionId, questionLedger);
	}

	function _requireAdmitted(uint256 questionId) private view {
		require(questionAdmissionPolicy().isQuestionAllowed(address(this), originUniverseId(), questionId), 'Question rejected by admission policy');
	}

	/// @dev `questionLedger` is the unregistered canonical ledger of `questionId` in `universeId`, created in this
	/// transaction. Settlement registers it before its first synchronization.
	function _registerQuestionLedger(IQuestionLedger questionLedger, uint256 universeId, uint256 questionId) private {
		collateralCustody.registerQuestion(address(questionLedger), universeId, questionId);
		questionLedger.initializeSettlement();
	}

	function registerChildQuestionLedger(IQuestionLedger questionLedger) external {
		uint256 universeId = questionLedger.universeId();
		forkController.ensureReady(universeId);
		uint256 questionId = questionLedger.questionId();
		require(address(getQuestionLedger(questionId, universeId)) == address(questionLedger), 'Pool is not canonical');
		if (!_isRegistered(address(questionLedger))) _registerQuestionLedger(questionLedger, universeId, questionId);
	}

	/// @dev Settlement's question registry holds exactly the ledgers `_registerQuestionLedger` registered.
	function _isRegistered(address questionLedger) private view returns (bool registered) {
		(, , registered) = collateralCustody.questions(questionLedger);
	}

	function _registeredQuestionLedger(address caller) private view returns (IQuestionLedger) {
		require(_isRegistered(caller), 'Unknown question callback');
		return IQuestionLedger(payable(caller));
	}

	/// @notice Spend `mintRawCollateral` raw collateral units plus at most `maximumFee`.
	/// @dev Hold the purchase lock across admission, registration and delivery.
	/// A redemption cannot enter during preparation, or vice versa.
	function createCompleteSet(uint256 universeId, uint256 questionId, uint256 mintRawCollateral, address recipient, uint256 minimumShares, uint256 maximumFee) external nonReentrant returns (uint256) {
		require(!collateralCustody.operationEntered(), 'Settlement operation active');
		require(mintRawCollateral != 0, 'Purchase amount zero');
		IQuestionLedger ledger = _prepareCompleteSetMint(universeId, questionId);
		(uint256 minted, uint256 fee) = collateralCustody.mintCompleteSets(msg.sender, ledger, mintRawCollateral, recipient, minimumShares, maximumFee);
		emit CompleteSetsFunded(universeId, questionId, recipient, mintRawCollateral, minted, fee);
		return minted;
	}

	function _prepareCompleteSetMint(uint256 universeId, uint256 questionId) private returns (IQuestionLedger questionLedger) {
		forkController.ensureReady(universeId);
		bool origin = universeId == originUniverseId();
		if (!origin) _requireAdmitted(questionId);
		questionLedger = origin ? addQuestion(questionId) : getQuestionLedger(questionId, universeId);
		questionLedger.requireCompleteSetMintOpen();
	}

	function registerReporterGame(address game) external {
		ISecurityPoolReporterIdentity identity = ISecurityPoolReporterIdentity(game);
		IQuestionLedger questionLedger = identity.questionLedger();
		_registeredQuestionLedger(address(questionLedger));
		require(address(questionLedger.escalationGame()) == game, 'Reporter game is not canonical');
		reporters.registerGame(questionLedger.universeId(), questionLedger.questionId(), game);
	}

	function onQuestionFinalityChanged(uint48 finalAfter) external {
		IQuestionLedger questionLedger = ISecurityPoolReporterIdentity(msg.sender).questionLedger();
		_registeredQuestionLedger(address(questionLedger));
		require(address(questionLedger.escalationGame()) == msg.sender, 'Finality caller is not canonical');
		collateralCustody.onQuestionFinalityChanged(questionLedger, finalAfter);
	}

	function freezeForFork() external {
		IQuestionLedger questionLedger = _registeredQuestionLedger(msg.sender);
		forkController.freeze(questionLedger.universeId());
	}

	/// @dev `payer` funds any fork admission shortfall; only the canonical forker supplies it, as its own caller.
	function forkWithReporterQuestion(IQuestionLedger questionLedger, address payer) external {
		_registeredQuestionLedger(address(questionLedger));
		require(msg.sender == questionLedger.questionForker(), 'Only canonical native forker');
		require(questionLedger.escalationGame().canTriggerOwnFork(), 'Reporter game cannot fork');
		uint256 universeId = questionLedger.universeId();
		reporters.triggerFork(universeId, questionLedger.questionId(), payer);
	}

	function _createCapital(uint256 universeId) private returns (SecurityPoolUnderwriterLedger capital) {
		address rep = address(zoltar.getRepToken(universeId));
		require(rep != address(0), 'Capital REP unavailable');
		// Static struct encoding preserves the capital clone's nine ABI words.
		SecurityPoolCapitalBindings.Config memory config;
		config.universeId = universeId;
		config.repToken = rep;
		config.securityPool = address(this);
		config.zoltar = address(zoltar);
		config.securityMultiplierBps = statoblastSecurityMultiplierBps();
		config.minimumCommitmentRawCollateral = minimumCommitmentRawCollateral();
		config.underwriterOperationsDelegate = underwriterOperationsDelegate;
		config.settlement = address(collateralCustody);
		config.forkAuthority = address(forkController);
		capital = SecurityPoolUnderwriterLedger(SecurityPoolBoundClones.create(capitalImplementation, abi.encode(config)));
		SecurityPoolCommitmentIndex index = SecurityPoolCommitmentIndex(SecurityPoolBoundClones.create(commitmentIndexImplementation, abi.encode(address(capital))));
		ICapitalFeeStreams streams = ICapitalFeeStreams(SecurityPoolBoundClones.create(feeStreamsImplementation, abi.encode(address(capital), purchaseFeePeriod(), resolutionFeePeriod())));
		capital.initialize(index, streams, factory.sharedPriceFeedImplementation().targetPriceErrorForDispute());
		underwriterLedger[universeId] = capital;
		emit UniversePrepared(universeId, address(capital));
	}
}
