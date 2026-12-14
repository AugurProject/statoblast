// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { Zoltar } from '../../../Zoltar.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolRepairAuction } from '../repair/SecurityPoolRepairAuction.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolForkCoordinator } from '../../interfaces/ISecurityPoolForkCoordinator.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev The incoming branch stage and the outgoing fork phase are independent.
/// All readers derive both from the same clock. Only the coordinator writes
/// branch records, and it publishes Active after settlement and capital agree.
abstract contract SecurityPoolForkState is ISecurityPoolForkCoordinator {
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

	mapping(uint248 => UniverseClock) internal universeClocks;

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
	mapping(uint248 => Branch) internal branchData;
	mapping(uint248 => mapping(address => Choice)) public choices;
	mapping(uint248 => mapping(uint256 => uint256)) public recoveredQuestionShares;
	SecurityPoolQuestionMap.Store internal fixedTree;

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

	function _scheduledFork(uint248 universeId) internal view returns (ForkSchedule memory schedule) {
		schedule = getForkSchedule(universeId);
		require(schedule.choiceDeadline != 0, 'Fork schedule unavailable');
	}

	function _afterChoice(uint248 universeId) internal view {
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
	enum BeforeActivation {
		InheritedTime,
		FirstActiveSecond
	}

	/// @notice The security pool clock used for settlement, reporting and finality.
	function securityPoolTime(uint248 universeId) public view returns (uint48) {
		uint256 forkTime = zoltar().getForkTime(universeId);
		return
			_securityPoolTimeAt(universeId, forkTime == 0 ? block.timestamp : Math.min(forkTime, block.timestamp), BeforeActivation.FirstActiveSecond);
	}

	/// @notice The clock's value at this universe's native fork, where it stops.
	function forkSecurityPoolTime(uint248 universeId) external view returns (uint48) {
		uint256 forkTime = zoltar().getForkTime(universeId);
		require(forkTime != 0, 'Universe has not forked');
		return _securityPoolTimeAt(universeId, forkTime, BeforeActivation.FirstActiveSecond);
	}

	/// @notice Converts a native timestamp the protocol records in native time (price validity, fee checkpoints).
	/// A native time before a branch's activation maps to its inherited time.
	function securityPoolTimeForNative(uint248 universeId, uint48 timestamp) external view returns (uint48) {
		return _securityPoolTimeAt(universeId, timestamp, BeforeActivation.InheritedTime);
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

	/// @dev `FirstActiveSecond` reads a native time before an operational branch's activation (a native fork that
	/// preceded it) as its first second; otherwise such a time maps to the inherited time.
	function _securityPoolTimeAt(uint248 universeId, uint256 wall, BeforeActivation beforeActivation) internal view returns (uint48) {
		UniverseClock memory clock = _knownClock(universeId);
		uint256 time;
		if (universeId == originUniverseId()) time = wall;
		else if (
			clock.stage != BranchStage.Active ||
			(wall < clock.activatedAt && beforeActivation == BeforeActivation.InheritedTime)
		) time = clock.inheritedTime;
		else time = clock.inheritedTime + 1 + (wall > clock.activatedAt ? wall - clock.activatedAt : 0);
		require(time <= type(uint48).max, 'Security pool clock exhausted');
		return uint48(time);
	}

	/// @dev The origin's clock exists once it is ready; a child's once its branch is prepared.
	function _knownClock(uint248 universeId) private view returns (UniverseClock memory clock) {
		clock = universeClocks[universeId];
		require(clock.stage != BranchStage.Unprepared, 'Unknown security pool universe');
	}

	/// @dev The first branch to fix the answer owns both the outcome and its deadline.
	/// Later forks inherit both unchanged. Zero is a valid outcome (Invalid).
	function inheritedFixedOutcome(uint248 universeId, uint256 questionId) public view returns (bool fixedOutcome, uint256 outcome, uint48 finalAfter) {
		uint256 fixer = fixedTree.get(branchData[universeId].fixedRoot, questionId);
		if (fixer == 0) return (false, 0, 0);
		uint248 branch = uint248(fixer - 1);
		return (true, branchData[branch].outcome, universeClocks[branch].inheritedTime);
	}

	function fixedQuestionFinalAfter(uint248 universeId, uint256 questionId) external view returns (uint48 finalAfter) {
		(, , finalAfter) = inheritedFixedOutcome(universeId, questionId);
	}
}
