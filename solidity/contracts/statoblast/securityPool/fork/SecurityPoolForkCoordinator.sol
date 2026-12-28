// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CheckedCast } from '../../../CheckedCast.sol';

import { RepairAuctionBindings } from '../../libraries/bindings/RepairAuctionBindings.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { Zoltar } from '../../../Zoltar.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { SecurityPoolUnderwriterLedger } from '../capital/SecurityPoolUnderwriterLedger.sol';
import { SecurityPoolCollateralCustody } from '../settlement/SecurityPoolCollateralCustody.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolRepairAuction } from '../repair/SecurityPoolRepairAuction.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @notice One owner choice and one shared migration per actual native fork.
/// @dev No operation enumerates questions, owners, bidders or previous forks.
/// Principal outside pledged positions and old vested income remain in the parent.
/// Backed commitment carries the collateral first, so REP a provider lacks cannot take collateral from the branch
/// other providers chose. The position itself moves unchanged.
/// Collateral above what the chosen commitment may carry stays locked in settlement: the parent cannot
/// tell which shares are true, so paying it out there would give losing shares value. Each child's
/// repair auction raises that shortfall for the branch's own claims instead.
contract SecurityPoolForkCoordinator is ISecurityPoolForkCoordinator {
	using SafeERC20Ops for IERC20;
	using SecurityPoolQuestionMap for SecurityPoolQuestionMap.Store;

	/// @dev Owners choose a branch for this long once a fork's phases start.
	uint256 private constant FORK_CHOICE_TIME = 8 weeks;
	/// @dev Branches recapitalize for this long after the choice deadline.
	uint256 private constant FORK_RECAPITALIZATION_TIME = 1 weeks;
	/// @notice Commitment that chose a branch carries unchosen commitment's collateral only while all the collateral it
	/// carries stays within this share of the REP the security multiplier requires behind it.
	/// @dev Choosing a false branch forfeits that REP to move the collateral, so this share leaves a 40% fall in the
	/// REP price before it pays. It never reduces the commitment's own share of the collateral.
	uint256 public constant CARRIED_COLLATERAL_LIMIT_BPS = 6_000;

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

	mapping(uint256 => UniverseClock) private universeClocks;

	struct Fork {
		uint256 pledgedAttoRep;
		uint256 commitment;
		uint256 cash;
		uint256 units;
		uint256 chosenCommitment;
		bool frozen;
		bool migrationPrepared;
		uint256 backedCommitment;
		uint256 chosenBackedCommitment;
	}

	struct Branch {
		uint256 parent;
		uint256 outcome;
		uint256 chosenPledgedAttoRep;
		uint256 chosenCommitment;
		uint256 chosenBackedCommitment;
		SecurityPoolRepairAuction repairAuction;
		uint64 fixedRoot;
	}

	/// @dev Underwriter ledgers authenticate their branch's auction through this getter.
	function repairAuctions(uint256 universeId) external view returns (SecurityPoolRepairAuction) {
		return branchData[universeId].repairAuction;
	}

	struct Choice {
		uint256 outcome;
		bool recorded;
	}

	mapping(uint256 => Fork) public forks;
	mapping(uint256 => Branch) private branchData;
	mapping(uint256 => mapping(address => Choice)) public choices;
	/// @dev Every branch at least one owner chose. Only the `lockedForkCash` view enumerates it.
	mapping(uint256 source => uint256[] children) private chosenBranches;
	SecurityPoolQuestionMap.Store private fixedTree;

	event ForkFrozen(uint256 indexed universeId, uint256 pledgedAttoRep, uint256 cash, uint256 units);
	event BranchChosen(uint256 indexed universeId, address indexed owner, uint256 indexed outcome, uint256 pledgedAttoRep, uint256 commitment);
	event BranchStarted(uint256 indexed universeId, uint256 parentCash);
	event BranchActivated(uint256 indexed universeId, uint256 fundedCash);

	function securityPool() public view returns (ISecurityPool) {
		return ISecurityPool(SecurityPoolBoundClones.boundAddress(SECURITY_POOL_BINDING_INDEX, BINDING_WORDS));
	}

	function zoltar() public view returns (Zoltar) {
		return Zoltar(SecurityPoolBoundClones.boundAddress(ZOLTAR_BINDING_INDEX, BINDING_WORDS));
	}

	function originUniverseId() public view returns (uint256) {
		return SecurityPoolBoundClones.word(ORIGIN_UNIVERSE_ID_BINDING_INDEX, BINDING_WORDS);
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
	function clocks(uint256 universeId) external view returns (uint48 inheritedTime, uint48 activatedAt, bool ready) {
		UniverseClock memory clock = universeClocks[universeId];
		return (clock.inheritedTime, clock.activatedAt, clock.stage == BranchStage.Active);
	}

	/// @dev `parentCash` is a projection from the choices so far until the choice window closes, then final.
	function branches(uint256 universeId) external view returns (uint256 parent, uint256 outcome, uint256 chosenPledgedAttoRep, uint256 chosenCommitment, uint256 parentCash, bool prepared, bool started, SecurityPoolRepairAuction repairAuction, uint64 fixedRoot) {
		Branch storage branch = branchData[universeId];
		BranchStage stage = universeClocks[universeId].stage;
		bool incoming = universeId != originUniverseId();
		return (branch.parent, branch.outcome, branch.chosenPledgedAttoRep, branch.chosenCommitment, _parentCash(branch), incoming && stage >= BranchStage.Prepared, incoming && stage >= BranchStage.Started, branch.repairAuction, branch.fixedRoot);
	}

	function isReady(uint256 universeId) external view returns (bool) {
		return universeClocks[universeId].stage == BranchStage.Active;
	}

	/// @notice A universe's own fork cannot start its choice clock until the branch is active.
	/// Freezing is lazy and never changes the schedule. Both windows exclude their closing second.
	function getForkSchedule(uint256 universeId) public view returns (ForkSchedule memory schedule) {
		schedule.forkTime = zoltar().getForkTime(universeId);
		UniverseClock memory clock = universeClocks[universeId];
		if (clock.stage != BranchStage.Active) return schedule;
		if (schedule.forkTime == 0) {
			schedule.phase = ForkPhase.Operational;
			return schedule;
		}
		schedule.choiceDeadline = Math.max(schedule.forkTime, clock.activatedAt) + FORK_CHOICE_TIME;
		schedule.activationDeadline = schedule.choiceDeadline + FORK_RECAPITALIZATION_TIME;
		if (block.timestamp < schedule.choiceDeadline) {
			schedule.phase = ForkPhase.Choosing;
		} else if (block.timestamp < schedule.activationDeadline) {
			schedule.phase = ForkPhase.Recapitalizing;
		} else {
			schedule.phase = ForkPhase.Finalizable;
		}
	}

	/// @notice Incoming branch progress and custody, including branches started after the auction window.
	function getBranchStatus(uint256 universeId) external view returns (BranchStatus memory status) {
		Branch storage branch = branchData[universeId];
		UniverseClock memory clock = universeClocks[universeId];
		status.stage = clock.stage;
		status.parent = branch.parent;
		status.outcome = branch.outcome;
		status.chosenPledgedAttoRep = branch.chosenPledgedAttoRep;
		status.chosenCommitment = branch.chosenCommitment;
		status.parentCash = _parentCash(branch);
		status.repairAuction = branch.repairAuction;
		status.inheritedTime = clock.inheritedTime;
		status.activatedAt = clock.activatedAt;
		status.reportingOpen = isPriceReportingOpen(universeId);
	}

	function getForkChoiceDeadline(uint256 universeId) external view returns (uint256) {
		return getForkSchedule(universeId).choiceDeadline;
	}

	function getForkRecapitalizationDeadline(uint256 universeId) external view returns (uint256) {
		return getForkSchedule(universeId).activationDeadline;
	}

	function _scheduledFork(uint256 universeId) private view returns (ForkSchedule memory schedule) {
		schedule = getForkSchedule(universeId);
		require(schedule.choiceDeadline != 0, 'Fork schedule unavailable');
	}

	function _afterChoice(uint256 universeId) private view {
		require(_scheduledFork(universeId).phase != ForkPhase.Choosing, 'Fork choices still open');
	}

	/// @dev A child's own native fork cannot close its parent's preparation window.
	function isPriceReportingOpen(uint256 universeId) public view returns (bool) {
		if (universeClocks[universeId].stage == BranchStage.Active) return zoltar().getForkTime(universeId) == 0;
		Branch storage branch = branchData[universeId];
		return universeClocks[universeId].stage == BranchStage.Started && _scheduledFork(branch.parent).phase == ForkPhase.Recapitalizing;
	}

	/// @notice Reports reserve the maximum commitment and demand the branch can open with before bids begin.
	/// These budgets remain fixed until activation, including a delayed closing.
	/// @dev Opening demand is the carried collateral plus auction proceeds. Carried collateral is final once the
	/// branch starts and can exceed the commitment that chose it.
	function repairAuctionExposure(uint256 universeId) external view returns (uint256 commitment, uint256 rep) {
		Branch storage branch = branchData[universeId];
		if (universeClocks[universeId].stage != BranchStage.Started) return (0, 0);
		SecurityPoolRepairAuction repairAuction = branch.repairAuction;
		uint256 carriedCash = _parentCash(branch);
		if (address(repairAuction) == address(0)) return (Math.max(branch.chosenCommitment, carriedCash), 0);
		commitment = Math.max(branch.chosenCommitment + repairAuction.targetLots() * repairAuction.lotRawCollateral(), carriedCash + repairAuction.shortfallRawCollateral());
		rep = repairAuction.inventoryAttoRep();
	}

	// Before activation a native deadline maps to inherited time. A fork that
	// already happened must instead seal at the first active second.
	bool private constant USE_FIRST_ACTIVE_SECOND = true;
	bool private constant USE_INHERITED_TIME = false;

	/// @notice The security pool clock used for settlement, reporting and finality.
	function securityPoolTime(uint256 universeId) public view returns (uint48) {
		(uint256 forkTime, , , , ) = zoltar().universes(universeId);
		return _securityPoolTimeAt(universeId, forkTime == 0 ? block.timestamp : Math.min(forkTime, block.timestamp), USE_FIRST_ACTIVE_SECOND);
	}

	/// @notice The clock's value at this universe's native fork, where it stops.
	function forkSecurityPoolTime(uint256 universeId) external view returns (uint48) {
		uint256 forkTime = zoltar().getForkTime(universeId);
		require(forkTime != 0, 'Universe has not forked');
		return _securityPoolTimeAt(universeId, forkTime, USE_FIRST_ACTIVE_SECOND);
	}

	/// @notice Converts a native timestamp the protocol records in native time (price validity, fee checkpoints).
	/// A native time before a branch's activation maps to its inherited time.
	function securityPoolTimeForNative(uint256 universeId, uint48 timestamp) external view returns (uint48) {
		return _securityPoolTimeAt(universeId, timestamp, USE_INHERITED_TIME);
	}

	/// @notice Display only: the native time at which an operational, unforked universe's clock reaches
	/// `timestamp`, the inverse of `securityPoolTimeForNative`. An active branch maps linearly, so a time before its
	/// inherited time, such as an inherited game's start, maps to the matching earlier native time. A branch still in
	/// preparation reads its inherited time until its earliest activation, so earlier times map there.
	/// Protocol decisions never read this.
	function nativeTimeForSecurityPoolTime(uint256 universeId, uint48 timestamp) external view returns (uint48) {
		UniverseClock memory clock = _knownClock(universeId);
		if (universeId == originUniverseId()) return timestamp;
		// An active branch's base, the native second before activation, is after its parent universe's fork, whose
		// security pool time it inherited, so `base - inheritedTime` cannot underflow.
		uint256 base = clock.stage == BranchStage.Active ? clock.activatedAt - 1 : _scheduledFork(branchData[universeId].parent).activationDeadline;
		uint256 wall = clock.stage != BranchStage.Active && timestamp <= clock.inheritedTime ? base : base - clock.inheritedTime + timestamp;
		require(wall <= type(uint48).max, 'Native clock exhausted');
		return uint48(wall);
	}

	/// @dev `useFirstActiveSecond` reads a native time before an operational branch's activation (a native fork that
	/// preceded it) as its first second; otherwise such a time maps to the inherited time.
	function _securityPoolTimeAt(uint256 universeId, uint256 wall, bool useFirstActiveSecond) private view returns (uint48) {
		UniverseClock memory clock = _knownClock(universeId);
		uint256 time;
		if (universeId == originUniverseId()) {
			time = wall;
		} else if (clock.stage != BranchStage.Active || (wall < clock.activatedAt && !useFirstActiveSecond)) {
			time = clock.inheritedTime;
		} else {
			time = clock.inheritedTime + 1 + (wall > clock.activatedAt ? wall - clock.activatedAt : 0);
		}
		require(time <= type(uint48).max, 'Security pool clock exhausted');
		return uint48(time);
	}

	/// @dev The origin's clock exists once it is ready; a child's once its branch is prepared.
	function _knownClock(uint256 universeId) private view returns (UniverseClock memory clock) {
		clock = universeClocks[universeId];
		require(clock.stage != BranchStage.Unprepared, 'Unknown security pool universe');
	}

	/// @dev The first branch to fix the answer owns both the outcome and its deadline.
	/// Later forks inherit both unchanged. Zero is a valid outcome (Invalid).
	function inheritedFixedOutcome(uint256 universeId, uint256 questionId) public view returns (bool fixedOutcome, uint256 outcome, uint48 finalAfter) {
		uint256 branch = fixedTree.get(branchData[universeId].fixedRoot, questionId);
		if (branch == 0) return (false, 0, 0);
		return (true, branchData[branch].outcome, universeClocks[branch].inheritedTime);
	}

	function fixedQuestionFinalAfter(uint256 universeId, uint256 questionId) external view returns (uint48 finalAfter) {
		_knownClock(universeId);
		// A native fork can fix an unrelated question. Only pool questions have a pool deadline.
		securityPool().getQuestionLedger(questionId, originUniverseId());
		(, , finalAfter) = inheritedFixedOutcome(universeId, questionId);
	}

	function freeze(uint256 universeId) external nonReentrant {
		_freeze(universeId);
	}

	function _freeze(uint256 universeId) private {
		Fork storage fork = forks[universeId];
		if (fork.frozen) return;
		uint256 forkTime = zoltar().getForkTime(universeId);
		require(forkTime != 0, 'Native fork missing');
		require(universeClocks[universeId].stage == BranchStage.Active, 'Prepare source branch first');
		SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(universeId);
		(fork.pledgedAttoRep, fork.commitment, fork.backedCommitment) = capital.freeze();
		(fork.cash, fork.units) = securityPool().collateralCustody().sealUniverse(universeId, _securityPoolTimeAt(universeId, forkTime, USE_FIRST_ACTIVE_SECOND));
		capital.reduceDemandTo(fork.cash);
		securityPool().reporters().freezeFork(universeId);
		fork.frozen = true;
		// Capital.freeze checkpoints every pre-fork earned fee before weights freeze.
		emit ForkFrozen(universeId, fork.pledgedAttoRep, fork.cash, fork.units);
	}

	/// @notice Export only the reviewed active position. Idle principal remains in the source.
	function choose(uint256 source, uint256 outcome, uint256 expectedRep, uint256 expectedCommitment, uint256 deadline) external nonReentrant returns (uint256 rep, uint256 commitment) {
		SecurityPoolUtils.checkDeadline(deadline);
		_freeze(source);
		require(_scheduledFork(source).phase == ForkPhase.Choosing, 'Fork choice window closed');
		require(!choices[source][msg.sender].recorded, 'Fork choice already recorded');
		uint256 child = _prepareBranch(source, outcome);
		SecurityPoolUnderwriterLedger parentCapital = securityPool().underwriterLedger(source);
		(SecurityPoolUnderwriterLedger.ChoicePosition memory position, uint256 target) = parentCapital.exportChoice(msg.sender);
		rep = position.rep;
		commitment = position.commitment;
		require(rep != 0, 'No pledged fork principal');
		require(rep == expectedRep && commitment == expectedCommitment, 'Fork position changed');
		uint256 backed = parentCapital.backedCommitment(rep, commitment);
		Branch storage branch = branchData[child];
		if (branch.chosenCommitment == 0) chosenBranches[source].push(child);
		branch.chosenPledgedAttoRep += rep;
		branch.chosenCommitment += commitment;
		branch.chosenBackedCommitment += backed;
		forks[source].chosenCommitment += commitment;
		forks[source].chosenBackedCommitment += backed;
		choices[source][msg.sender] = Choice(outcome, true);
		securityPool().underwriterLedger(child).importChoice(msg.sender, position, target);
		emit BranchChosen(source, msg.sender, outcome, rep, commitment);
	}

	/// @notice Source collateral no branch may carry, including rounding. It stays locked in settlement and nobody can withdraw it.
	/// @dev A projection from the choices so far until the choice window closes, then final.
	function lockedForkCash(uint256 source) external view returns (uint256 locked) {
		locked = forks[source].cash;
		uint256[] storage children = chosenBranches[source];
		for (uint256 i; i < children.length; i++) locked -= _parentCash(branchData[children[i]]);
	}

	/// @dev Source collateral that moves with the owners who chose a branch. The result is final once the choice window
	/// closes. A branch carries its owners' own share of the collateral. The collateral of owners who chose no branch
	/// follows in proportion to those shares, up to the limit. No state-changing operation enumerates branches.
	function _parentCash(Branch storage branch) private view returns (uint256) {
		uint256 commitment = branch.chosenCommitment;
		if (commitment == 0) return 0;
		Fork storage fork = forks[branch.parent];
		uint256 ownShare = _ownShare(fork, commitment, branch.chosenBackedCommitment);
		uint256 totalOwnShare = _ownShare(fork, fork.chosenCommitment, fork.chosenBackedCommitment);
		// The owners who chose share the whole collateral. Rounding down here keeps all branches within `fork.cash`.
		uint256 nominalShare = Math.mulDiv(fork.cash, commitment, fork.chosenCommitment);
		uint256 chosenShare = totalOwnShare == 0 ? nominalShare : Math.mulDiv(fork.cash, ownShare, totalOwnShare);
		// Backed commitment forfeits the REP the limit counts on. Unbacked commitment does not, so it can raise the limit
		// only as far as the branch's nominal share. A branch that alone was chosen still carries everything its commitment allows.
		uint256 multiplierBps = securityPool().underwriterLedger(branch.parent).securityMultiplierBps();
		uint256 limit = Math.max(_carriedLimit(branch.chosenBackedCommitment, multiplierBps), Math.min(_carriedLimit(commitment, multiplierBps), nominalShare));
		return Math.max(ownShare, Math.min(chosenShare, limit));
	}

	function _carriedLimit(uint256 commitment, uint256 multiplierBps) private pure returns (uint256) {
		return Math.mulDiv(commitment, multiplierBps * CARRIED_COLLATERAL_LIMIT_BPS, SecurityPoolUtils.BPS_DENOMINATOR * SecurityPoolUtils.BPS_DENOMINATOR);
	}

	/// @dev Collateral that belongs to `commitment`, of which REP backs `backed`. Backed commitment carries the collateral
	/// first, at most one unit each. Only collateral that no REP backs follows unbacked commitment, so an underbacked owner
	/// cannot move collateral that the REP of other owners backs. A pool without more commitment than collateral divides it
	/// by nominal commitment. Each case adds up over owners, so the shares of all branches never exceed `fork.cash`.
	function _ownShare(Fork storage fork, uint256 commitment, uint256 backed) private view returns (uint256) {
		uint256 cash = fork.cash;
		if (fork.commitment <= cash || cash == 0) return Math.mulDiv(cash, commitment, fork.commitment);
		// Auction lots claimed after the freeze can join a position with spare REP, so the backed part of
		// all choices can exceed the frozen total.
		uint256 totalBacked = Math.max(fork.backedCommitment, fork.chosenBackedCommitment);
		if (totalBacked >= cash) return Math.mulDiv(cash, backed, totalBacked);
		return backed + Math.mulDiv(cash - totalBacked, commitment - backed, fork.commitment - totalBacked);
	}

	/// @dev Unprepared -> Prepared. The parent is frozen. Bind the inherited clock
	/// and fixed answers once, even when preparation is reached through choose().
	function _prepareBranch(uint256 parent, uint256 outcome) private returns (uint256 child) {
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
		// Only children fix questions. Zero is reserved for genesis and denotes no entry.
		if (fixedTree.get(root, questionId) == 0) root = fixedTree.set(root, questionId, child);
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
	function prepareBranch(uint256 parent, uint256 outcome) external nonReentrant returns (uint256 child) {
		_freeze(parent);
		return _prepareBranch(parent, outcome);
	}

	/// @notice Reserve frozen source REP admission while owners are still choosing branches.
	function prepareSourceMigration(uint256 source) external nonReentrant {
		_freeze(source);
		_prepareSourceMigration(source, forks[source]);
	}

	function startBranch(uint256 parent, uint256 outcome) external nonReentrant returns (uint256 child) {
		_freeze(parent);
		child = _prepareBranch(parent, outcome);
		_startBranch(child);
	}

	/// @dev Prepared -> Started after choice closes. Split the source REP once,
	/// fund chosen positions and auction or burn the remaining inventory.
	function _startBranch(uint256 child) private {
		Branch storage branch = branchData[child];
		if (universeClocks[child].stage >= BranchStage.Started) return;
		_afterChoice(branch.parent);
		Fork storage fork = forks[branch.parent];
		universeClocks[child].stage = BranchStage.Started;
		SecurityPoolUnderwriterLedger childCapital = securityPool().underwriterLedger(child);
		uint256 migratingPrincipalAttoRep = _prepareSourceMigration(branch.parent, fork);
		if (migratingPrincipalAttoRep != 0) {
			uint256[] memory outcomes = new uint256[](1);
			outcomes[0] = branch.outcome;
			zoltar().splitMigrationRep(branch.parent, migratingPrincipalAttoRep, outcomes, 0);
		}
		IERC20 token = IERC20(address(zoltar().getRepToken(child)));
		if (branch.chosenPledgedAttoRep != 0) token.safeTransfer(address(childCapital), branch.chosenPledgedAttoRep);
		(, uint256 forkQuestionId, , , ) = zoltar().universes(branch.parent);
		securityPool().reporters().createChild(branch.parent, branch.outcome, forkQuestionId, _inheritsFixedAnswer(branch));
		_allocateBranchInventory(child, branch, migratingPrincipalAttoRep - branch.chosenPledgedAttoRep);
		emit BranchStarted(child, _parentCash(branch));
	}

	/// @dev Release parent custody once. Every child splits the same migration credit.
	function _prepareSourceMigration(uint256 source, Fork storage fork) private returns (uint256 pledgedAttoRep) {
		pledgedAttoRep = fork.pledgedAttoRep;
		if (fork.migrationPrepared) return pledgedAttoRep;
		fork.migrationPrepared = true;
		securityPool().underwriterLedger(source).releaseForkBacking(pledgedAttoRep);
		if (pledgedAttoRep == 0) return 0;
		IERC20 sourceToken = IERC20(address(zoltar().getRepToken(source)));
		if (address(sourceToken) == address(zoltar().genesisReputationToken())) sourceToken.safeApprove(address(zoltar()), pledgedAttoRep);
		zoltar().addRepToMigrationBalance(source, pledgedAttoRep);
	}

	/// @dev Only collateral backs claims. Burn unchosen REP if the branch
	/// needs no auction, otherwise hold it here until the auction settles.
	/// Any shortfall gets an auction: one below the minimum commitment sells a single
	/// minimum lot, and the auction burns the collateral it raises above the shortfall.
	function _allocateBranchInventory(uint256 child, Branch storage branch, uint256 inventoryAttoRep) private {
		if (inventoryAttoRep == 0) return;
		SecurityPoolCollateralCustody settlement = securityPool().collateralCustody();
		uint256 targetCash = settlement.claimLedger().requiredForkCash(settlement.collateralStateIds(branch.parent));
		uint256 collateralShortfall = targetCash - _parentCash(branch);
		if (collateralShortfall == 0) {
			zoltar().burnRep(child, inventoryAttoRep);
			return;
		}
		SecurityPoolRepairAuction auction = _createRepairAuction(child, _scheduledFork(branch.parent).activationDeadline, inventoryAttoRep, collateralShortfall);
		auction.initialize();
		branch.repairAuction = auction;
	}

	/// @dev The coordinator supplies REP and receives proceeds. The child capital
	/// ledger records winning positions.
	function _createRepairAuction(uint256 child, uint256 closesAt, uint256 inventoryAttoRep, uint256 collateralShortfall) private returns (SecurityPoolRepairAuction) {
		ISecurityPool poolRoot = securityPool();
		SecurityPoolUnderwriterLedger capital = poolRoot.underwriterLedger(child);
		uint256 multiplier = capital.securityMultiplierBps();
		RepairAuctionBindings.Config memory config;
		config.forkAuthority = address(this);
		config.securityPool = address(poolRoot);
		config.universeId = child;
		config.closesAt = closesAt;
		config.inventoryAttoRep = inventoryAttoRep;
		config.shortfallRawCollateral = collateralShortfall;
		config.capital = address(capital);
		config.collateralToken = address(poolRoot.collateralToken());
		config.minimumLotRawCollateral = poolRoot.minimumCommitmentRawCollateral();
		config.securityMultiplierBps = multiplier;
		config.repGrid = SecurityPoolUtils.repairRepGrid(multiplier);
		bytes memory bindings = abi.encode(config);
		return SecurityPoolRepairAuction(SecurityPoolBoundClones.create(poolRoot.repairAuctionImplementation(), bindings));
	}

	function activateBranch(uint256 child) external nonReentrant {
		_activateBranch(child);
	}

	/// @dev Started -> Active. A late activation can start the branch here.
	/// Publish readiness only after settlement and capital imports are complete.
	function _activateBranch(uint256 child) private {
		Branch storage branch = branchData[child];
		require(universeClocks[child].stage != BranchStage.Unprepared && child != originUniverseId(), 'Fork branch unknown');
		if (universeClocks[child].stage == BranchStage.Active) return;
		_startBranch(child);
		// The earliest activation date remains fixed even when bids or quotes are missing.
		require(_scheduledFork(branch.parent).phase == ForkPhase.Finalizable, 'Fork activation window still open');
		uint256 parentCash = _parentCash(branch);
		uint256 raisedCollateral = _settleBranchRepairAuction(child, branch);
		// No inherited reporting time elapses while the branch is in preparation.
		universeClocks[child].activatedAt = CheckedCast.toUint48(block.timestamp);
		_initializeChildSettlement(child, branch, parentCash, raisedCollateral);
		securityPool().underwriterLedger(child).finishForkImport(parentCash + raisedCollateral);
		universeClocks[child].stage = BranchStage.Active;
		securityPool().activateForkChild(child);
		securityPool().underwriterLedger(child).recordActivationPrice();
		emit BranchActivated(child, parentCash + raisedCollateral);
	}

	function _settleBranchRepairAuction(uint256 child, Branch storage branch) private returns (uint256 raisedCollateral) {
		SecurityPoolRepairAuction repairAuction = branch.repairAuction;
		if (address(repairAuction) == address(0)) return 0;
		SecurityPoolRepairAuction.Clearing memory result = repairAuction.finalize();
		raisedCollateral = result.raisedRawCollateral;
		// Sold inventory enters capital custody for the winning lots. Claims are backed by
		// collateral only: REP that found no buyer, including any indivisible remainder,
		// is burned whether or not the sale raised the whole shortfall.
		uint256 unsoldAttoRep = repairAuction.inventoryAttoRep() - result.soldAttoRep;
		if (unsoldAttoRep != 0) zoltar().burnRep(child, unsoldAttoRep);
		if (result.filledLots != 0) {
			SecurityPoolUnderwriterLedger capital = securityPool().underwriterLedger(child);
			IERC20(address(zoltar().getRepToken(child))).safeTransfer(address(capital), result.soldAttoRep);
			capital.installUnclaimedAuctionPosition(address(repairAuction), result.filledLots, result.attoRepPerLot, repairAuction.lotRawCollateral());
		}
	}

	function _initializeChildSettlement(uint256 child, Branch storage branch, uint256 parentCash, uint256 raisedCollateral) private {
		SecurityPoolCollateralCustody settlement = securityPool().collateralCustody();
		securityPool().collateralToken().safeApprove(address(settlement), raisedCollateral);
		uint256 nativeForkTime = zoltar().getForkTime(child);
		SecurityPoolCollateralCustody.ChildSettlement memory terms;
		if (!_inheritsFixedAnswer(branch)) {
			(, terms.fixedQuestionId, , , ) = zoltar().universes(branch.parent);
			// The fork decided this question here; activation starts the clock past this deadline.
			terms.finalAfter = universeClocks[child].inheritedTime;
		}
		terms.sourceUniverseId = branch.parent;
		terms.childUniverseId = child;
		terms.parentCash = parentCash;
		terms.auctionCash = raisedCollateral;
		// The fee clock follows the security pool clock, which reads `inheritedTime + 1` at activation.
		terms.nativeFeeStart = CheckedCast.toUint48(nativeForkTime == 0 ? block.timestamp - 1 : nativeForkTime);
		settlement.createChildUniverse(terms);
	}

	/// @notice Resolve only this actual fork, never recursively walk ancestors.
	/// @dev The origin is never a branch; it is ready once security pool setup completes.
	function ensureReady(uint256 child) external nonReentrant {
		if (child != originUniverseId()) {
			if (universeClocks[child].stage == BranchStage.Unprepared) {
				(, , uint256 outcome, , uint256 parent) = zoltar().universes(child);
				require(address(zoltar().getRepToken(child)) != address(0), 'Native child not deployed');
				_freeze(parent);
				// The deployed child's stored parent and outcome derive this same child ID.
				_prepareBranch(parent, outcome);
			}
			_activateBranch(child);
		}
		require(universeClocks[child].stage == BranchStage.Active, 'Child settlement not ready');
	}
}
