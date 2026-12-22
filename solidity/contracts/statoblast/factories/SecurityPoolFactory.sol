// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;
import { ZoltarQuestionData } from '../../ZoltarQuestionData.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';
import { IQuestionLedger, ISecurityPoolFactory } from '../interfaces/IQuestionLedger.sol';
import { OpenOracle } from '../openOracle/OpenOracle.sol';
import { Zoltar } from '../../Zoltar.sol';
import { ShareTokenFactory } from './ShareTokenFactory.sol';
import { IShareToken } from '../interfaces/IShareToken.sol';
import { SharedPoolPriceFeed } from '../oracle/SharedPoolPriceFeed.sol';
import { ForkBranchOracle } from '../oracle/ForkBranchOracle.sol';
import { EscalationGameFactory } from './EscalationGameFactory.sol';
import { IQuestionForker } from '../interfaces/IQuestionForker.sol';
import { QuestionLedger } from '../questions/QuestionLedger.sol';
import { SecurityPoolUtils } from '../securityPool/SecurityPoolUtils.sol';
import { SecurityPool } from '../securityPool/SecurityPool.sol';
import { SecurityPoolBindings } from '../libraries/bindings/SecurityPoolBindings.sol';
import { QuestionLedgerBindings } from '../libraries/bindings/QuestionLedgerBindings.sol';
import { SecurityPoolBoundClones } from '../libraries/SecurityPoolBoundClones.sol';

/// @notice Deploys security pools and registers the canonical question ledgers for their universes.
/// @dev Ledger creation also registers the ledger with its share token. Child ledgers refer to their parent.
contract SecurityPoolFactory is ISecurityPoolFactory {
	ShareTokenFactory immutable shareTokenFactory;
	/// @dev Every shared price feed is a clone of this implementation, which holds the oracle configuration.
	SharedPoolPriceFeed public immutable sharedPriceFeedImplementation;
	Zoltar public immutable override zoltar;
	/// @notice Decides for every pool of this factory whether the market confirmed one branch of a fork.
	ForkBranchOracle public immutable override forkBranchOracle;
	ZoltarQuestionData immutable questionData;
	IQuestionForker immutable questionForker;
	/// @notice Every question ledger is a CREATE2 clone of this implementation, which this constructor deploys.
	QuestionLedger public immutable questionLedgerImplementation;
	QuestionLedgerDeployment[] private questionLedgerDeployments;
	// Every security pool this factory deployed, in deployment order.
	address[] private securityPools;
	// The question ledger registry: security pool -> question -> universe -> canonical ledger.
	// `_deployQuestionLedger` is its only writer, together with `securityPoolOf` and the ledger's share token.
	mapping(address => mapping(uint256 => mapping(uint256 => IQuestionLedger))) private questionLedgers;
	/// @notice The security pool of each canonical question ledger; zero for every other address.
	mapping(IQuestionLedger => address) public securityPoolOf;
	mapping(address => mapping(uint256 => address)) public sharedPriceFeeds;
	/// @notice Every security pool is a CREATE2 clone of this implementation, which this constructor deploys
	/// with the pinned module implementations that each pool clones for its origin and for each fork child.
	SecurityPool public immutable securityPoolImplementation;
	uint256 private constant SECURITY_POOL_CONFIGURATION_BYTES = SecurityPoolBindings.WORDS * 32;
	/// @notice Security pools this factory deployed. Only they own a question ledger namespace and shared price feeds.
	mapping(address => bool) public isSecurityPool;
	mapping(address => uint256) private securityPoolCreationCount;

	event DeployQuestionLedger(IQuestionLedger indexed questionLedger, SharedPoolPriceFeed priceFeed, IShareToken shareToken, IQuestionLedger indexed parent, uint256 indexed universeId, uint256 questionId, uint256 statoblastSecurityMultiplierBps, uint256 initialReportPriorityFeeAttoEthPerGas);
	event SharedPriceFeedRegistered(address indexed securityPool, uint256 indexed universeId, address indexed priceFeed);
	event SecurityPoolDeployed(address indexed securityPool, address indexed creator);

	constructor(IQuestionForker _questionForker, ZoltarQuestionData _questionData, EscalationGameFactory _escalationGameFactory, OpenOracle _openOracle, Zoltar _zoltar, ShareTokenFactory _shareTokenFactory, SharedPoolPriceFeed _sharedPriceFeedImplementation, address[9] memory _securityPoolModules) {
		require(address(_sharedPriceFeedImplementation).code.length != 0 && address(_sharedPriceFeedImplementation.openOracle()) == address(_openOracle), 'Shared price feed implementation invalid');
		questionForker = _questionForker;
		shareTokenFactory = _shareTokenFactory;
		sharedPriceFeedImplementation = _sharedPriceFeedImplementation;
		zoltar = _zoltar;
		questionData = _questionData;
		// The implementation trusts its creator as the only factory that may initialize its clones.
		questionLedgerImplementation = new QuestionLedger(_zoltar, address(_questionForker), _questionData, _escalationGameFactory, _openOracle);
		// The module implementations are deterministic addresses that may be deployed after this
		// factory. Every security pool's `initialize` requires each of them to hold code.
		securityPoolImplementation = new SecurityPool(_zoltar, SecurityPool.Modules({ capital: _securityPoolModules[0], underwriterOperationsDelegate: _securityPoolModules[1], commitments: _securityPoolModules[2], fees: _securityPoolModules[3], claimLedger: _securityPoolModules[4], settlement: _securityPoolModules[5], reporters: _securityPoolModules[6], forks: _securityPoolModules[7], repairAuction: _securityPoolModules[8] }));
		forkBranchOracle = new ForkBranchOracle(_zoltar, _openOracle);
	}

	function questionLedgerDeploymentCount() external view returns (uint256) {
		return questionLedgerDeployments.length;
	}

	function securityPoolCount() external view returns (uint256) {
		return securityPools.length;
	}

	function securityPoolsRange(uint256 startIndex, uint256 count) external view returns (address[] memory page) {
		require(startIndex <= securityPools.length, 'Security pool range start out of bounds');
		require(count <= securityPools.length - startIndex, 'Security pool range count too large');
		page = new address[](count);
		for (uint256 index = 0; index < count; index++) {
			page[index] = securityPools[startIndex + index];
		}
	}

	/// @notice The canonical ledger of `securityPool`'s question in `universeId`, or zero.
	/// @dev Its CREATE2 salt is `keccak256(abi.encode(securityPool, questionId, universeId))`, and the question's
	/// share token, shared by every universe, is salted with `keccak256(abi.encode(securityPool, questionId))`.
	function getQuestionLedger(address securityPool, uint256 questionId, uint256 universeId) external view returns (IQuestionLedger) {
		return questionLedgers[securityPool][questionId][universeId];
	}

	function questionLedgerDeploymentsRange(uint256 startIndex, uint256 count) external view returns (QuestionLedgerDeployment[] memory deployments) {
		require(startIndex <= questionLedgerDeployments.length, 'Pool range start out of bounds');
		require(count <= questionLedgerDeployments.length - startIndex, 'Pool range count too large');
		deployments = new QuestionLedgerDeployment[](count);
		for (uint256 index = 0; index < count; index++) {
			deployments[index] = questionLedgerDeployments[startIndex + index];
		}
	}

	/// @notice Forker only: the fork child of a canonical `parent` in `universeId`, with the parent's
	/// security pool, question and share token. Creates the branch's shared price feed if no one has yet.
	function deployChildQuestionLedger(IQuestionLedger parent, uint256 universeId) external returns (IQuestionLedger) {
		require(msg.sender == address(questionForker), 'Only question forker');
		address securityPool = securityPoolOf[parent];
		require(securityPool != address(0), 'Parent pool is not canonical');
		return _deployQuestionLedger(_getOrCreateSharedPriceFeed(securityPool, universeId), parent.shareToken(), parent, universeId, parent.questionId(), securityPool);
	}

	/// @notice Maximum report deposit in raw collateral units under OpenOracle's uint128 amount and halt-multiplier bounds.
	function maximumReportCollateral() external view override returns (uint256) {
		uint256 haltMultiplier = sharedPriceFeedImplementation.escalationHaltMultiplierBps();
		// The report uses floor(deposit * haltMultiplier / BPS).
		uint256 maximum = (uint256(type(uint128).max) + 1) * 10_000 - 1;
		maximum /= haltMultiplier;
		return maximum < type(uint128).max ? maximum : type(uint128).max;
	}

	function maximumReportPriorityFeeAttoEthPerGas() external view override returns (uint256) {
		return sharedPriceFeedImplementation.maximumReportPriorityFeeAttoEthPerGas();
	}

	/// @notice Deploys and sets up a security pool as a clone of the canonical implementation, which binds
	/// `configuration`: the ABI encoding of the origin configuration, admission policy
	/// and economics, in that order.
	/// @dev A security pool's modules hold provider REP and trader collateral, and each fork
	/// child gets fresh clones of the same implementations. Fixing the implementation and its modules
	/// here is what lets pools, the forker and exchanges trust a registered security pool.
	/// Setup completes in this transaction, so no one can use a partially set up pool.
	function deploySecurityPool(bytes calldata configuration) external returns (address securityPool) {
		require(configuration.length == SECURITY_POOL_CONFIGURATION_BYTES, 'Security pool configuration length invalid');
		// The address depends on the creator, so no other deployment can take it.
		bytes32 salt = keccak256(abi.encode(msg.sender, securityPoolCreationCount[msg.sender]++));
		securityPool = SecurityPoolBoundClones.create2(address(securityPoolImplementation), configuration, salt);
		// Registered before `initialize`, which creates the origin price feed through `ensurePriceFeed`.
		isSecurityPool[securityPool] = true;
		securityPools.push(securityPool);
		emit SecurityPoolDeployed(securityPool, msg.sender);
		ISecurityPool(securityPool).initialize();
	}

	/// @notice Deploy in the caller's own namespace; another caller can never add a ledger to it.
	/// @dev Only a canonical security pool has a namespace, and its `addQuestion` deploys only in its
	/// unforked origin universe, whose REP exists.
	function deploySecurityPoolQuestionLedger(uint256 universeId, uint256 questionId) external returns (IQuestionLedger questionLedger) {
		address securityPool = msg.sender;
		require(isSecurityPool[securityPool], 'Security pool is not canonical');

		require(block.timestamp < questionData.getQuestionEndDate(questionId), 'Question has already ended');

		ZoltarQuestionData.QuestionShape memory shape = questionData.getQuestionShape(questionId);
		require(shape.outcomeCount == 2, 'Question must have two outcomes');
		require(shape.numTicks == 1, 'Binary question must have one tick');
		require(keccak256(bytes(questionData.getOutcomeLabel(questionId, 1))) == keccak256(bytes('Yes')), 'First outcome must be Yes');
		require(keccak256(bytes(questionData.getOutcomeLabel(questionId, 2))) == keccak256(bytes('No')), 'Second outcome must be No');
		require(SecurityPoolUtils.nonDecisionThresholdAttoRep(zoltar.getForkThresholdAttoRep(universeId)) > SecurityPoolUtils.calculateInitialEscalationDepositAttoRep(zoltar.getUniverseTheoreticalSupplyAttoRep(universeId)), 'Escalation threshold too low');
		// Each question has one share token, shared by its ledgers in every universe.
		IShareToken shareToken = shareTokenFactory.deployShareToken(keccak256(abi.encode(securityPool, questionId)), questionId);
		return _deployQuestionLedger(_getOrCreateSharedPriceFeed(securityPool, universeId), shareToken, IQuestionLedger(payable(address(0))), universeId, questionId, securityPool);
	}

	/// @dev Atomically clones, initializes and registers the canonical ledger for (security pool, question, universe).
	/// Bindings follow `QuestionLedgerBindings.Config`; security multiplier and priority fee come from the pool.
	/// Only this function writes the registry, `securityPoolOf` and the share token's ledger registration.
	function _deployQuestionLedger(SharedPoolPriceFeed priceFeed, IShareToken shareToken, IQuestionLedger parent, uint256 universeId, uint256 questionId, address securityPool) private returns (IQuestionLedger questionLedger) {
		mapping(uint256 => IQuestionLedger) storage universes = questionLedgers[securityPool][questionId];
		require(address(universes[universeId]) == address(0), 'Question ledger already deployed');
		QuestionLedgerDeployment memory deployment;
		deployment.priceFeed = priceFeed;
		deployment.shareToken = shareToken;
		deployment.parent = parent;
		deployment.universeId = universeId;
		deployment.questionId = questionId;
		deployment.statoblastSecurityMultiplierBps = ISecurityPool(securityPool).statoblastSecurityMultiplierBps();
		deployment.initialReportPriorityFeeAttoEthPerGas = ISecurityPool(securityPool).initialReportPriorityFeeAttoEthPerGas();

		bytes memory bindings = _questionLedgerBindings(securityPool, deployment);
		bytes32 salt = keccak256(abi.encode(securityPool, questionId, universeId));
		questionLedger = IQuestionLedger(payable(SecurityPoolBoundClones.create2(address(questionLedgerImplementation), bindings, salt)));
		QuestionLedger(address(questionLedger)).initialize();
		universes[deployment.universeId] = questionLedger;
		securityPoolOf[questionLedger] = securityPool;
		deployment.shareToken.registerQuestionLedger(deployment.universeId, questionLedger);
		deployment.questionLedger = questionLedger;
		questionLedgerDeployments.push(deployment);
		emit DeployQuestionLedger(questionLedger, deployment.priceFeed, deployment.shareToken, deployment.parent, deployment.universeId, deployment.questionId, deployment.statoblastSecurityMultiplierBps, deployment.initialReportPriorityFeeAttoEthPerGas);
	}

	/// @dev Match the clone's word order in QuestionLedgerBindings.Config.
	/// The priority fee stays in the deployment record, outside the clone bindings.
	function _questionLedgerBindings(address securityPool, QuestionLedgerDeployment memory deployment) private view returns (bytes memory) {
		QuestionLedgerBindings.Config memory config;
		config.securityPool = securityPool;
		config.parent = address(deployment.parent);
		config.shareToken = address(deployment.shareToken);
		config.priceFeed = address(deployment.priceFeed);
		config.repToken = address(zoltar.getRepToken(deployment.universeId));
		config.universeId = deployment.universeId;
		config.questionId = deployment.questionId;
		config.statoblastSecurityMultiplierBps = deployment.statoblastSecurityMultiplierBps;
		return abi.encode(config);
	}

	/// @notice Creates `securityPool`'s shared price feed for `universeId` if it does not exist yet, and returns it.
	/// @dev The security pool itself may create a feed for any universe whose REP exists: its origin during setup
	/// and each fork child as the branch activates. Anyone else may create one only for a universe the pool's fork
	/// coordinator already knows, which the clock lookup checks; that lets a preparing branch be priced early.
	/// The feed's address and bindings depend only on the pool and universe, so who creates it changes nothing.
	function ensurePriceFeed(address securityPool, uint256 universeId) external returns (address) {
		require(isSecurityPool[securityPool], 'Security pool is not canonical');
		if (msg.sender != securityPool) ISecurityPool(securityPool).forkController().securityPoolTime(universeId);
		return address(_getOrCreateSharedPriceFeed(securityPool, universeId));
	}

	function _getOrCreateSharedPriceFeed(address securityPool, uint256 universeId) private returns (SharedPoolPriceFeed feed) {
		feed = SharedPoolPriceFeed(payable(sharedPriceFeeds[securityPool][universeId]));
		if (address(feed) == address(0)) {
			address rep = address(zoltar.getRepToken(universeId));
			require(rep != address(0), 'REP token missing');
			feed = SharedPoolPriceFeed(payable(SecurityPoolBoundClones.create2(address(sharedPriceFeedImplementation), abi.encode(securityPool, universeId, rep), keccak256(abi.encode(securityPool, universeId)))));
			sharedPriceFeeds[securityPool][universeId] = address(feed);
			emit SharedPriceFeedRegistered(securityPool, universeId, address(feed));
		}
	}
}
