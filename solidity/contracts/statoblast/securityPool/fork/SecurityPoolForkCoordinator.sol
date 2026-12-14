// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';

import { RepairAuctionBindings } from '../../libraries/bindings/RepairAuctionBindings.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { Zoltar } from '../../../Zoltar.sol';
import { Collateral } from '../../../Collateral.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { SecurityPoolCapitalLedger } from '../capital/SecurityPoolCapitalLedger.sol';
import { SecurityPoolSettlement } from '../settlement/SecurityPoolSettlement.sol';
import { SecurityPoolSettlementBook } from '../settlement/SecurityPoolSettlementBook.sol';
import { SecurityPoolReporterLedger } from '../reporting/SecurityPoolReporterLedger.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolRepairAuction } from '../repair/SecurityPoolRepairAuction.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

interface ISecurityPoolRecoveryShares {
	function consumeSecurityPoolRecoveryCompleteSets(uint248 sourceUniverse, address holder, uint256 amount) external returns (uint256);
}

/// @notice One owner choice and one shared migration per actual native fork.
/// @dev No operation enumerates questions, owners, bidders or previous forks.
/// Principal outside pledged positions and old vested income remain in the parent.
contract SecurityPoolForkCoordinator is ISecurityPoolForkCoordinator {
	using SafeERC20Ops for IERC20;
	using SecurityPoolQuestionMap for SecurityPoolQuestionMap.Store;

	/// @dev Owners choose a branch for this long once a fork's phases start.
	uint256 private constant FORK_CHOICE_TIME = 8 weeks;
	/// @dev Branches recapitalize for this long after the choice deadline.
	uint256 private constant FORK_RECAPITALIZATION_TIME = 1 weeks;

	/// @dev Each coordinator clone binds its security pool, Zoltar and the origin universe as ABI words.
	uint256 private constant BINDING_WORDS = 3;
	uint256 private constant SECURITY_POOL_BINDING_INDEX = 0;
	uint256 private constant ZOLTAR_BINDING_INDEX = 1;
	uint256 private constant ORIGIN_UNIVERSE_ID_BINDING_INDEX = 2;
	bool private entered;
	/// @dev Security pool time is the one clock reporting, settlement and finality use. The origin's equals
	/// native time. Every universe's clock stops at its native fork. A child starts at its parent's
	/// clock at that fork (`inheritedTime`) and stays there until its branch activates; activation
	/// resumes it one second past `inheritedTime`, so a deadline equal to `inheritedTime` (the
	/// question the parent forked on) is already past from the branch's first block.
	struct UniverseClock {
		uint48 inheritedTime;
		uint48 activatedAt;
		BranchStage stage;
	}

	mapping(uint248 => UniverseClock) private universeClocks;

	struct Fork {
		uint256 backing;
		uint256 commitment;
		uint256 cash;
		uint256 units;
		uint256 assignedCash;
		uint256 neutralCash;
		uint256 recoveredUnits;
		bool frozen;
		bool recoveryFunded;
		bool migrationPrepared;
	}

	struct Branch {
		uint248 parent;
		uint256 outcome;
		uint256 chosenBacking;
		uint256 chosenCommitment;
		uint256 parentCash;
		SecurityPoolRepairAuction repairAuction;
		uint64 fixedRoot;
	}

	/// @dev Capital ledgers authenticate their branch's auction through this getter.
	function repairAuctions(uint248 universeId) external view returns (SecurityPoolRepairAuction) {
		return branchData[universeId].repairAuction;
	}

	struct Choice {
		uint256 outcome;
		bool recorded;
	}

	mapping(uint248 => Fork) public forks;
	mapping(uint248 => Branch) private branchData;
	mapping(uint248 => mapping(address => Choice)) public choices;
	mapping(uint248 => mapping(uint256 => uint256)) public recoveredQuestionShares;
	SecurityPoolQuestionMap.Store private fixedTree;

	event ForkFrozen(uint248 indexed universeId, uint256 backing, uint256 cash, uint256 units);
	event BranchChosen(uint248 indexed universeId, address indexed owner, uint256 indexed outcome, uint256 backing, uint256 commitment);
	event BranchStarted(uint248 indexed universeId, uint256 parentCash);
	event BranchActivated(uint248 indexed universeId, uint256 fundedCash);
	event NeutralCashRecovered(uint248 indexed universeId, uint256 indexed questionId, address indexed owner, uint256 shares, uint256 cash);

	function securityPool() public view returns (ISecurityPool) {
		return ISecurityPool(SecurityPoolBoundClones.boundAddress(SECURITY_POOL_BINDING_INDEX, BINDING_WORDS));
	}

	function zoltar() public view returns (Zoltar) {
		return Zoltar(SecurityPoolBoundClones.boundAddress(ZOLTAR_BINDING_INDEX, BINDING_WORDS));
	}

	function originUniverseId() public view returns (uint248) {
		return uint248(SecurityPoolBoundClones.word(ORIGIN_UNIVERSE_ID_BINDING_INDEX, BINDING_WORDS));
	}

	modifier nonReentrant() {
		require(!entered, 'Fork operation active');
		entered = true;
		_;
		entered = false;
	}

	/// @notice Marks the origin universe's clock operational once the security pool is set up.
	function activateOrigin() external {
		require(msg.sender == address(securityPool()), 'Origin activation unavailable');
		universeClocks[originUniverseId()].stage = BranchStage.Active;
	}

	/// @dev The clock stores the only lifecycle stage. Derive the component views
	/// used by reporting and auction readers from that same value.
	function clocks(uint248 universeId) external view returns (uint48 inheritedTime, uint48 activatedAt, bool ready) {
		UniverseClock memory clock = universeClocks[universeId];
		return (clock.inheritedTime, clock.activatedAt, clock.stage == BranchStage.Active);
	}

	function branches(uint248 universeId)
		external
		view
		returns (
			uint248 parent,
			uint256 outcome,
			uint256 chosenBacking,
			uint256 chosenCommitment,
			uint256 parentCash,
			bool prepared,
			bool started,
			SecurityPoolRepairAuction repairAuction,
			uint64 fixedRoot
		)
	{
		Branch storage branch = branchData[universeId];
		BranchStage stage = universeClocks[universeId].stage;
		bool incoming = universeId != originUniverseId();
		return (
			branch.parent,
			branch.outcome,
			branch.chosenBacking,
			branch.chosenCommitment,
			branch.parentCash,
			incoming && stage >= BranchStage.Prepared,
			incoming && stage >= BranchStage.Started,
			branch.repairAuction,
			branch.fixedRoot
		);
	}

	function isReady(uint248 universeId) external view returns (bool) {
		return universeClocks[universeId].stage == BranchStage.Active;
	}

	/// @notice A universe's own fork cannot start its choice clock until the branch is active.
	/// Freezing is lazy and never changes the schedule. Both windows exclude their closing second.
	function getForkSchedule(uint248 universeId) public view returns (ForkSchedule memory schedule) {
		schedule.forkTime = zoltar().getForkTime(universeId);
		UniverseClock memory clock = universeClocks[universeId];
		if (clock.stage != BranchStage.Active) return schedule;
		if (schedule.forkTime == 0) {
			schedule.phase = ForkPhase.Operational;
			return schedule;
		}
		schedule.choiceDeadline = Math.max(schedule.forkTime, clock.activatedAt) + FORK_CHOICE_TIME;
		schedule.activationDeadline = schedule.choiceDeadline + FORK_RECAPITALIZATION_TIME;
		if (block.timestamp < schedule.choiceDeadline) schedule.phase = ForkPhase.Choosing;
		else if (block.timestamp < schedule.activationDeadline) schedule.phase = ForkPhase.Recapitalizing;
		else schedule.phase = ForkPhase.Finalizable;
	}

	/// @notice Incoming branch progress and custody, including branches started after the auction window.
	function getBranchStatus(uint248 universeId) external view returns (BranchStatus memory status) {
		Branch storage branch = branchData[universeId];
		UniverseClock memory clock = universeClocks[universeId];
		status.stage = clock.stage;
		status.parent = branch.parent;
		status.outcome = branch.outcome;
		status.chosenBacking = branch.chosenBacking;
		status.chosenCommitment = branch.chosenCommitment;
		status.parentCash = branch.parentCash;
		status.repairAuction = branch.repairAuction;
		status.inheritedTime = clock.inheritedTime;
		status.activatedAt = clock.activatedAt;
		status.reportingOpen = isPriceReportingOpen(universeId);
	}

	function getForkChoiceDeadline(uint248 universeId) external view returns (uint256) {
		return getForkSchedule(universeId).choiceDeadline;
	}

	function getForkRecapitalizationDeadline(uint248 universeId) external view returns (uint256) {
		return getForkSchedule(universeId).activationDeadline;
	}

	function _scheduledFork(uint248 universeId) private view returns (ForkSchedule memory schedule) {
		schedule = getForkSchedule(universeId);
		require(schedule.choiceDeadline != 0, 'Fork schedule unavailable');
	}

	function _afterChoice(uint248 universeId) private view {
		require(_scheduledFork(universeId).phase != ForkPhase.Choosing, 'Fork choices still open');
	}

	/// @dev A child's own native fork cannot close its parent's preparation window.
	function isPriceReportingOpen(uint248 universeId) public view returns (bool) {
		if (universeClocks[universeId].stage == BranchStage.Active) return zoltar().getForkTime(universeId) == 0;
		Branch storage branch = branchData[universeId];
		return
			universeClocks[universeId].stage == BranchStage.Started &&
			_scheduledFork(branch.parent).phase == ForkPhase.Recapitalizing;
	}

	/// @notice Reports reserve the maximum winning liability before bids begin.
	/// These budgets remain fixed until activation, including a delayed closing.
	function repairAuctionExposure(uint248 universeId) external view returns (uint256 commitment, uint256 rep) {
		Branch storage branch = branchData[universeId];
		if (universeClocks[universeId].stage != BranchStage.Started) return (0, 0);
		SecurityPoolRepairAuction repairAuction = branch.repairAuction;
		if (address(repairAuction) == address(0)) return (branch.chosenCommitment, 0);
		return (
			branch.chosenCommitment + repairAuction.targetLots() * repairAuction.lotAttoEth(),
			repairAuction.inventoryAttoRep()
		);
	}

	// Before activation a native deadline maps to inherited time. A fork that
	// already happened must instead seal at the first active second.
	bool private constant USE_FIRST_ACTIVE_SECOND = true;
	bool private constant USE_INHERITED_TIME = false;

	/// @notice The security pool clock used for settlement, reporting and finality.
	function securityPoolTime(uint248 universeId) public view returns (uint48) {
		uint256 forkTime = zoltar().getForkTime(universeId);
		return
			_securityPoolTimeAt(universeId, forkTime == 0 ? block.timestamp : Math.min(forkTime, block.timestamp), USE_FIRST_ACTIVE_SECOND);
	}

	/// @notice The clock's value at this universe's native fork, where it stops.
	function forkSecurityPoolTime(uint248 universeId) external view returns (uint48) {
		uint256 forkTime = zoltar().getForkTime(universeId);
		require(forkTime != 0, 'Universe has not forked');
		return _securityPoolTimeAt(universeId, forkTime, USE_FIRST_ACTIVE_SECOND);
	}

	/// @notice Converts a native timestamp the protocol records in native time (price validity, fee checkpoints).
	/// A native time before a branch's activation maps to its inherited time.
	function securityPoolTimeForNative(uint248 universeId, uint48 timestamp) external view returns (uint48) {
		return _securityPoolTimeAt(universeId, timestamp, USE_INHERITED_TIME);
	}

	/// @notice Display only: the native time at which an operational, unforked universe's clock reaches
	/// `timestamp`, the inverse of `securityPoolTimeForNative`. An active branch maps linearly, so a time before its
	/// inherited time, such as an inherited game's start, maps to the matching earlier native time. A branch still in
	/// preparation reads its inherited time until its earliest activation, so earlier times map there.
	/// Protocol decisions never read this.
	function nativeTimeForSecurityPoolTime(uint248 universeId, uint48 timestamp) external view returns (uint48) {
		UniverseClock memory clock = _knownClock(universeId);
		if (universeId == originUniverseId()) return timestamp;
		// An active branch's base, the native second before activation, is after its parent universe's fork, whose
		// security pool time it inherited, so `base - inheritedTime` cannot underflow.
		uint256 base =
			clock.stage == BranchStage.Active
				? clock.activatedAt - 1
				: _scheduledFork(branchData[universeId].parent).activationDeadline;
		uint256 wall =
			clock.stage != BranchStage.Active && timestamp <= clock.inheritedTime
				? base
				: base - clock.inheritedTime + timestamp;
		require(wall <= type(uint48).max, 'Native clock exhausted');
		return uint48(wall);
	}

	/// @dev `useFirstActiveSecond` reads a native time before an operational branch's activation (a native fork that
	/// preceded it) as its first second; otherwise such a time maps to the inherited time.
	function _securityPoolTimeAt(uint248 universeId, uint256 wall, bool useFirstActiveSecond) private view returns (uint48) {
		UniverseClock memory clock = _knownClock(universeId);
		uint256 time;
		if (universeId == originUniverseId()) time = wall;
		else if (clock.stage != BranchStage.Active || (wall < clock.activatedAt && !useFirstActiveSecond))
			time = clock.inheritedTime;
		else time = clock.inheritedTime + 1 + (wall > clock.activatedAt ? wall - clock.activatedAt : 0);
		require(time <= type(uint48).max, 'Security pool clock exhausted');
		return uint48(time);
	}

	/// @dev The origin's clock exists once it is ready; a child's once its branch is prepared.
	function _knownClock(uint248 universeId) private view returns (UniverseClock memory clock) {
		clock = universeClocks[universeId];
		require(clock.stage != BranchStage.Unprepared, 'Unknown security pool universe');
	}

	function inheritedFixedOutcome(uint248 universeId, uint256 questionId) external view returns (bool, uint256) {
		uint256 fixer = fixedTree.get(branchData[universeId].fixedRoot, questionId);
		return fixer == 0 ? (false, uint256(0)) : (true, branchData[uint248(fixer - 1)].outcome);
	}

	/// @notice The security pool time after which a fork-fixed question is final, or zero when no fork fixed it.
	/// @dev The only record of this deadline: the fork decided the question in the branch that fixed it, so it is
	/// final from that branch's first second, and unrelated later forks inherit it unchanged.
	function fixedQuestionFinalAfter(uint248 universeId, uint256 questionId) external view returns (uint48) {
		uint256 fixer = fixedTree.get(branchData[universeId].fixedRoot, questionId);
		return fixer == 0 ? 0 : universeClocks[uint248(fixer - 1)].inheritedTime;
	}

	function freeze(uint248 universeId) external nonReentrant {
		_freeze(universeId);
	}

	function _freeze(uint248 universeId) private {
		Fork storage fork = forks[universeId];
		if (fork.frozen) return;
		uint256 forkTime = zoltar().getForkTime(universeId);
		require(forkTime != 0, 'Native fork missing');
		require(universeClocks[universeId].stage == BranchStage.Active, 'Prepare source branch first');
		SecurityPoolCapitalLedger capital = securityPool().capitalLedger(universeId);
		(fork.backing, fork.commitment) = capital.freeze();
		(fork.cash, fork.units) = securityPool().settlement().sealUniverse(universeId, _securityPoolTimeAt(universeId, forkTime, USE_FIRST_ACTIVE_SECOND));
		capital.synchronizeDemand(fork.cash);
		securityPool().reporters().freezeFork(universeId);
		fork.frozen = true;
		// Capital.freeze checkpoints every pre-fork earned fee before weights freeze.
		emit ForkFrozen(universeId, fork.backing, fork.cash, fork.units);
	}

	/// @notice Export only the reviewed active position. Idle principal remains in the source.
	function choose(uint248 source, uint256 outcome, uint256 expectedRep, uint256 expectedCommitment, uint256 deadline) external nonReentrant returns (uint256 rep, uint256 commitment) {
		SecurityPoolUtils.checkDeadline(deadline);
		_freeze(source);
		require(_scheduledFork(source).phase == ForkPhase.Choosing, 'Fork choice window closed');
		require(!choices[source][msg.sender].recorded, 'Fork choice already recorded');
		uint248 child = _prepareBranch(source, outcome);
		SecurityPoolCapitalLedger parentCapital = securityPool().capitalLedger(source);
		(SecurityPoolCapitalLedger.ChoicePosition memory position, uint256 target) = parentCapital.exportChoice(msg.sender);
		rep = position.rep;
		commitment = position.commitment;
		require(rep != 0, 'No pledged fork principal');
		require(rep == expectedRep && commitment == expectedCommitment, 'Fork position changed');
		_allocateBranchCash(source, child, rep, commitment);
		choices[source][msg.sender] = Choice(outcome, true);
		securityPool().capitalLedger(child).importChoice(msg.sender, position, target);
		emit BranchChosen(source, msg.sender, outcome, rep, commitment);
	}

	/// @dev Recompute the cumulative entitlement before taking the delta so
	/// choices in a branch share rounding across the entire chosen commitment.
	function _allocateBranchCash(uint248 source, uint248 child, uint256 rep, uint256 commitment) private {
		Fork storage fork = forks[source];
		Branch storage branch = branchData[child];
		uint256 previousCash = branch.parentCash;
		branch.chosenBacking += rep;
		branch.chosenCommitment += commitment;
		// Cash follows accepted liability: excess personal collateral cannot move
		// more collateral into a branch than its owners committed to underwrite.
		require(fork.commitment != 0, 'Fork commitment missing');
		branch.parentCash = Math.mulDiv(fork.cash, branch.chosenCommitment, fork.commitment);
		fork.assignedCash += branch.parentCash - previousCash;
	}

	/// @dev Unprepared -> Prepared. The parent is frozen. Bind the inherited clock
	/// and fixed answers once, even when preparation is reached through choose().
	function _prepareBranch(uint248 parent, uint256 outcome) private returns (uint248 child) {
		child = zoltar().getChildUniverseId(parent, outcome);
		Branch storage branch = branchData[child];
		if (universeClocks[child].stage != BranchStage.Unprepared) return child;
		// Every caller froze the parent first, so its fork schedule exists; the child's preparation clock reads it.
		universeClocks[child].inheritedTime = _securityPoolTimeAt(parent, zoltar().getForkTime(parent), USE_FIRST_ACTIVE_SECOND);
		branch.parent = parent;
		branch.outcome = outcome;
		universeClocks[child].stage = BranchStage.Prepared;
		securityPool().prepareForkChild(parent, outcome);
		uint64 root = branchData[parent].fixedRoot;
		(, uint256 questionId, , , ) = zoltar().universes(parent);
		// A later fork cannot overwrite a question outcome already fixed in an ancestor. The map records the
		// branch that fixed it, whose outcome and anchor are the question's outcome and deadline everywhere below.
		if (fixedTree.get(root, questionId) == 0) root = fixedTree.set(root, questionId, uint256(child) + 1);
		branch.fixedRoot = root;
	}

	/// @dev Preparation changes the root only for a newly fixed answer. Inherited
	/// answers keep both the ancestor's reporter decision and its settlement deadline.
	function _inheritsFixedAnswer(Branch storage branch) private view returns (bool) {
		return branch.fixedRoot == branchData[branch.parent].fixedRoot;
	}

	/// @notice Prepare custody separately from migration and auction deployment.
	/// This fixed setup step keeps a branch with no choosing owners deployable
	/// within the transaction gas limit, without processing any owner or bid list.
	function prepareBranch(uint248 parent, uint256 outcome) external nonReentrant returns (uint248 child) {
		_freeze(parent);
		return _prepareBranch(parent, outcome);
	}

	/// @notice Reserve frozen source REP admission while owners are still choosing branches.
	function prepareSourceMigration(uint248 source) external nonReentrant {
		_freeze(source);
		_prepareSourceMigration(source, forks[source]);
	}

	function startBranch(uint248 parent, uint256 outcome) external nonReentrant returns (uint248 child) {
		_freeze(parent);
		child = _prepareBranch(parent, outcome);
		_startBranch(child);
	}

	/// @dev Prepared -> Started after choice closes. Split the source REP once,
	/// fund chosen positions and auction or burn the remaining inventory.
	function _startBranch(uint248 child) private {
		Branch storage branch = branchData[child];
		if (universeClocks[child].stage >= BranchStage.Started) return;
		_afterChoice(branch.parent);
		Fork storage fork = forks[branch.parent];
		universeClocks[child].stage = BranchStage.Started;
		SecurityPoolCapitalLedger childCapital = securityPool().capitalLedger(child);
		uint256 migratingPrincipalAttoRep = _prepareSourceMigration(branch.parent, fork);
		if (migratingPrincipalAttoRep != 0) {
			uint256[] memory outcomes = new uint256[](1);
			outcomes[0] = branch.outcome;
			zoltar().splitMigrationRep(branch.parent, migratingPrincipalAttoRep, outcomes, 0);
		}
		IERC20 token = IERC20(address(zoltar().getRepToken(child)));
		if (branch.chosenBacking != 0) token.safeTransfer(address(childCapital), branch.chosenBacking);
		(, uint256 forkQuestionId, , , ) = zoltar().universes(branch.parent);
		securityPool().reporters().createChild(branch.parent, branch.outcome, forkQuestionId, _inheritsFixedAnswer(branch));
		_allocateBranchInventory(child, branch, fork, migratingPrincipalAttoRep - branch.chosenBacking);
		emit BranchStarted(child, branch.parentCash);
	}

	/// @dev Release parent custody once. Every child splits the same migration credit.
	function _prepareSourceMigration(uint248 source, Fork storage fork) private returns (uint256 backing) {
		backing = fork.backing;
		if (fork.migrationPrepared) return backing;
		fork.migrationPrepared = true;
		securityPool().capitalLedger(source).releaseForkBacking(backing);
		if (backing == 0) return 0;
		IERC20 sourceToken = IERC20(address(zoltar().getRepToken(source)));
		if (address(sourceToken) == address(zoltar().genesisReputationToken()))
			sourceToken.safeApprove(address(zoltar()), backing);
		zoltar().addRepToMigrationBalance(source, backing);
	}

	/// @dev Only collateral backs claims. Burn unchosen REP if the branch
	/// needs no auction, otherwise hold it here until the auction settles.
	function _allocateBranchInventory(uint248 child, Branch storage branch, Fork storage fork, uint256 inventoryAttoRep) private {
		if (inventoryAttoRep == 0) return;
		SecurityPoolSettlement settlement = securityPool().settlement();
		uint256 targetCash = settlement.ledger().requiredForkCash(settlement.bookIds(branch.parent));
		uint256 collateralShortfall = targetCash - branch.parentCash;
		if (fork.units == 0 || collateralShortfall < securityPool().minimumCommitmentAttoEth()) {
			zoltar().burnRep(child, inventoryAttoRep);
			return;
		}
		SecurityPoolRepairAuction auction = _createRepairAuction(child, _scheduledFork(branch.parent).activationDeadline, inventoryAttoRep, collateralShortfall);
		auction.initialize();
		branch.repairAuction = auction;
	}

	/// @dev The coordinator supplies REP and receives proceeds. The child capital
	/// ledger records winning positions.
	function _createRepairAuction(uint248 child, uint256 closesAt, uint256 inventoryAttoRep, uint256 collateralShortfall) private returns (SecurityPoolRepairAuction) {
		ISecurityPool poolRoot = securityPool();
		SecurityPoolCapitalLedger capital = poolRoot.capitalLedger(child);
		uint256 multiplier = capital.securityMultiplierBps();
		RepairAuctionBindings.Config memory config;
		config.forkAuthority = address(this);
		config.securityPool = address(poolRoot);
		config.universeId = child;
		config.closesAt = closesAt;
		config.inventoryAttoRep = inventoryAttoRep;
		config.shortfallAttoEth = collateralShortfall;
		config.capital = address(capital);
		config.collateralToken = address(poolRoot.collateralToken());
		config.minimumLotAttoEth = poolRoot.minimumCommitmentAttoEth();
		config.securityMultiplierBps = multiplier;
		config.repGrid = SecurityPoolUtils.repairRepGrid(multiplier);
		bytes memory bindings = abi.encode(config);
		return
			SecurityPoolRepairAuction(SecurityPoolBoundClones.create(poolRoot.repairAuctionImplementation(), bindings));
	}

	function finalizeBranch(uint248 child) external nonReentrant {
		_activateBranch(child);
	}

	/// @dev Started -> Active. A late activation can start the branch here.
	/// Publish readiness only after settlement and capital imports are complete.
	function _activateBranch(uint248 child) private {
		Branch storage branch = branchData[child];
		require(universeClocks[child].stage != BranchStage.Unprepared && child != originUniverseId(), 'Fork branch unknown');
		if (universeClocks[child].stage == BranchStage.Active) return;
		_startBranch(child);
		// The earliest activation date remains fixed even when bids or quotes are missing.
		require(_scheduledFork(branch.parent).phase == ForkPhase.Finalizable, 'Fork activation window still open');
		uint256 raisedCollateral = _settleBranchRepairAuction(child, branch);
		// No inherited reporting time elapses while the branch is in preparation.
		universeClocks[child].activatedAt = CheckedCast.toUint48(block.timestamp);
		_initializeChildSettlement(child, branch, raisedCollateral);
		securityPool().capitalLedger(child).finishForkImport(branch.parentCash + raisedCollateral);
		universeClocks[child].stage = BranchStage.Active;
		securityPool().activateForkChild(child);
		emit BranchActivated(child, branch.parentCash + raisedCollateral);
	}

	function _settleBranchRepairAuction(uint248 child, Branch storage branch) private returns (uint256 raisedCollateral) {
		SecurityPoolRepairAuction repairAuction = branch.repairAuction;
		if (address(repairAuction) == address(0)) return 0;
		SecurityPoolRepairAuction.Clearing memory result = repairAuction.finalize();
		raisedCollateral = result.raisedAttoEth;
		// Sold inventory enters capital custody for the winning lots. Claims are backed by
		// collateral only: REP that found no buyer, including any indivisible remainder,
		// is burned whether or not the sale raised the whole shortfall.
		uint256 unsoldAttoRep = repairAuction.inventoryAttoRep() - result.soldAttoRep;
		if (unsoldAttoRep != 0) zoltar().burnRep(child, unsoldAttoRep);
		if (result.filledLots != 0) {
			SecurityPoolCapitalLedger capital = securityPool().capitalLedger(child);
			IERC20(address(zoltar().getRepToken(child))).safeTransfer(address(capital), result.soldAttoRep);
			capital.installRepairAuctionCohort(address(repairAuction), result.filledLots, result.attoRepPerLot, repairAuction.lotAttoEth());
		}
	}

	function _initializeChildSettlement(uint248 child, Branch storage branch, uint256 raisedCollateral) private {
		SecurityPoolSettlement settlement = securityPool().settlement();
		securityPool().collateralToken().safeApprove(address(settlement), raisedCollateral);
		uint256 nativeForkTime = zoltar().getForkTime(child);
		SecurityPoolSettlement.ChildSettlement memory terms;
		if (!_inheritsFixedAnswer(branch)) {
			(, terms.fixedQuestionId, , , ) = zoltar().universes(branch.parent);
			// The fork decided this question here; activation starts the clock past this deadline.
			terms.finalAfter = universeClocks[child].inheritedTime;
		}
		terms.sourceUniverseId = branch.parent;
		terms.childUniverseId = child;
		terms.parentCash = branch.parentCash;
		terms.auctionCash = raisedCollateral;
		// The fee clock follows the security pool clock, which reads `inheritedTime + 1` at activation.
		terms.nativeFeeStart = CheckedCast.toUint48(nativeForkTime == 0 ? block.timestamp - 1 : nativeForkTime);
		settlement.createChildUniverse(terms);
	}

	/// @notice Resolve only this actual fork, never recursively walk ancestors.
	/// @dev The origin is never a branch; it is ready once security pool setup completes.
	function ensureReady(uint248 child) external nonReentrant {
		if (child != originUniverseId()) {
			if (universeClocks[child].stage == BranchStage.Unprepared) {
				(, , uint256 outcome, , uint248 parent) = zoltar().universes(child);
				require(address(zoltar().getRepToken(child)) != address(0), 'Native child not deployed');
				_freeze(parent);
				// The deployed child's stored parent and outcome derive this same child ID.
				_prepareBranch(parent, outcome);
			}
			_activateBranch(child);
		}
		require(universeClocks[child].stage == BranchStage.Active, 'Child settlement not ready');
	}

	/// @notice Unassigned source cash requires complete sets, independently of
	/// every child token mint. Spending this right never burns branch entitlements.
	function recoverUnchosenCash(uint248 source, uint256 questionId, uint256 shares, uint256 minimumCash, uint256 deadline) external nonReentrant returns (uint256 cash) {
		SecurityPoolUtils.checkDeadline(deadline);
		_freeze(source);
		_afterChoice(source);
		SecurityPoolSettlementBook.WeightedQuestion memory question = _recoveryQuestion(source, questionId);
		IQuestionLedger questionLedger = securityPool().getQuestionLedger(questionId, source);
		ISecurityPoolRecoveryShares(address(questionLedger.shareToken())).consumeSecurityPoolRecoveryCompleteSets(source, msg.sender, shares);
		cash = _recordRecovery(source, questionId, question, shares);
		require(cash >= minimumCash, 'Recovery below minimum');
		Collateral.send(securityPool().collateralToken(), msg.sender, cash);
		emit NeutralCashRecovered(source, questionId, msg.sender, shares, cash);
	}

	function _recoveryQuestion(uint248 source, uint256 questionId) private returns (SecurityPoolSettlementBook.WeightedQuestion memory question) {
		Fork storage fork = forks[source];
		SecurityPoolSettlement settlement = securityPool().settlement();
		if (!fork.recoveryFunded) {
			fork.recoveryFunded = true;
			fork.neutralCash = fork.cash - fork.assignedCash;
			if (fork.neutralCash != 0) settlement.withdrawForkRecoveryCash(source, fork.neutralCash);
		}
		SecurityPoolSettlementBook ledger = settlement.ledger();
		uint64 bookId = settlement.bookIds(source);
		(question, ) = ledger.scaledQuestion(bookId, questionId);
		require(ledger.hasLiveForkRecoveryRight(bookId, questionId, 0), 'No live source recovery right');
	}

	function _recordRecovery(uint248 source, uint256 questionId, SecurityPoolSettlementBook.WeightedQuestion memory question, uint256 shares) private returns (uint256 cash) {
		Fork storage fork = forks[source];
		uint256 beforeShares = recoveredQuestionShares[source][questionId];
		uint256 afterShares = beforeShares + shares;
		require(afterShares <= question.outcomeSupplyAttoShares, 'Recovery exceeds source supply');
		recoveredQuestionShares[source][questionId] = afterShares;
		uint256 units = SecurityPoolUtils.cumulativeShare(question.units, beforeShares, afterShares, question.outcomeSupplyAttoShares);
		// Apply the same cumulative allocation to the fixed neutral cash basket.
		if (fork.units != 0)
			cash = SecurityPoolUtils.cumulativeShare(fork.neutralCash, fork.recoveredUnits, fork.recoveredUnits + units, fork.units);
		fork.recoveredUnits += units;
	}
}
