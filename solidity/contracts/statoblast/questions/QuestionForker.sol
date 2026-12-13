// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolReporterLedger } from '../securityPool/reporting/SecurityPoolReporterLedger.sol';
import { Zoltar } from '../../Zoltar.sol';
import { IQuestionLedger, ISecurityPoolFactory, SystemState } from '../interfaces/IQuestionLedger.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';
import { EscalationGame } from '../escalation/EscalationGame.sol';
import { ISecurityPoolForkCoordinator } from '../interfaces/ISecurityPoolForkCoordinator.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';
import { SecurityPoolSettlement } from '../securityPool/settlement/SecurityPoolSettlement.sol';
import { SecurityPoolSettlementBook } from '../securityPool/settlement/SecurityPoolSettlementBook.sol';

/// @notice Materialize one question directly from its last live source game.
/// @dev Security pool assets already migrated at branch level. No per-question collateral
/// repair auction, vault migration or reporter-token transfer occurs here.
contract QuestionForker {
	/// @dev The reporter book selects the source game. An already operational
	/// child needs no source lookup and must never be activated a second time.
	struct PreparedQuestion {
		IQuestionLedger child;
		ISecurityPool pool;
		uint256 questionId;
		address sourceGame;
		bool operational;
	}

	Zoltar public immutable zoltar;

	constructor(Zoltar protocol) {
		require(address(protocol).code.length != 0, 'Native fork protocol is missing');
		zoltar = protocol;
	}

	/// @notice Freezes question accounting in a forked universe; reporter and capital migration follow their separate ledgers. Callable by anyone.
	function initiateQuestionLedgerFork(IQuestionLedger questionLedger) external {
		require(zoltar.getForkTime(questionLedger.universeId()) != 0, 'Universe has not forked');
		require(getQuestionOutcome(questionLedger) == BinaryOutcomes.BinaryOutcome.None, 'Question finalized before fork');
		questionLedger.activateForkMode();
	}

	/// @notice Forks the universe on the pool's own question once its escalation game allows it, burning reporter-ledger REP; callable by anyone.
	/// @dev When the live fork threshold exceeds the question's escrow (genesis supply grew after the game started),
	/// the caller pays the shortfall from REP approved to the reporter ledger; see `getOwnForkAdmissionShortfall`.
	function forkZoltarWithOwnEscalationGame(IQuestionLedger questionLedger) external {
		ISecurityPool securityPool = ISecurityPool(questionLedger.securityPoolFactory().securityPoolOf(questionLedger));
		// A question whose outcome an ancestor fork fixed can be carried by a later fork, never fork on its own.
		(bool isFixed, ) = _inheritedFixedOutcome(securityPool, questionLedger);
		require(!isFixed, 'Forked');
		securityPool.forkWithReporterQuestion(questionLedger, msg.sender);
		questionLedger.activateForkMode();
	}

	/// @notice Returns the reporter ledger a caller of `forkZoltarWithOwnEscalationGame` must approve and the REP it pulls from that caller.
	function getOwnForkAdmissionShortfall(IQuestionLedger questionLedger) external view returns (address reporterLedger, uint256 shortfallAttoRep) {
		uint248 universeId = questionLedger.universeId();
		SecurityPoolReporterLedger reporters = ISecurityPool(questionLedger.securityPoolFactory().securityPoolOf(questionLedger)).reporters();
		reporterLedger = address(reporters);
		shortfallAttoRep = reporters.forkAdmissionShortfallAttoRep(universeId, questionLedger.questionId());
	}

	/// @notice Deploys `questionLedger`'s question in `targetUniverse` and activates it when it can be; callable by anyone.
	/// @dev `questionLedger` is any canonical ledger of the question; it only names the security pool and question.
	/// The child's parent is derived, never supplied: the ledger of the game the target's reporter book continues,
	/// otherwise the ledger in the nearest ancestor universe. A target that forked before this question was
	/// materialized there cannot activate a live question: it reverts when `requireActivation`, otherwise it leaves
	/// the prepared, forked ledger for share migration.
	function materialize(IQuestionLedger questionLedger, uint248 targetUniverse, bool requireActivation) external returns (IQuestionLedger child) {
		PreparedQuestion memory prepared = _deploy(questionLedger, targetUniverse);
		child = prepared.child;
		if (prepared.operational) return child;
		if (
			zoltar.getForkTime(targetUniverse) != 0 &&
			!_canActivateInForkedUniverse(prepared.pool, targetUniverse, prepared.questionId)
		) {
			require(!requireActivation, 'Only finalized questions can activate in a forked universe');
			return child;
		}
		_activate(prepared.pool, child, prepared.sourceGame);
	}

	/// @notice Deploys `questionLedger`'s question in an already forked `targetUniverse` without activating it, so its
	/// shares can migrate or recover unchosen cash; callable by anyone.
	/// @dev A live universe has no prepare-only state: `materialize` activates the child there in the same call.
	function prepare(IQuestionLedger questionLedger, uint248 targetUniverse) external returns (IQuestionLedger child) {
		require(zoltar.getForkTime(targetUniverse) != 0, 'Only a forked universe prepares without activation');
		child = _deploy(questionLedger, targetUniverse).child;
	}

	/// @dev Returns the target's ledger, deploying it from its derived parent when missing; `operational` reports an
	/// existing ledger already in operation, which callers return unchanged.
	function _deploy(IQuestionLedger questionLedger, uint248 targetUniverse) private returns (PreparedQuestion memory prepared) {
		ISecurityPoolFactory factory = questionLedger.securityPoolFactory();
		ISecurityPool securityPool = ISecurityPool(factory.securityPoolOf(questionLedger));
		require(address(securityPool) != address(0), 'Question ledger is not canonical');
		uint256 questionId = questionLedger.questionId();
		prepared.pool = securityPool;
		prepared.questionId = questionId;
		// Readies the target branch, which proves it descends from the security pool's origin.
		securityPool.forkController().ensureReady(targetUniverse);
		prepared.child = factory.getQuestionLedger(address(securityPool), questionId, targetUniverse);
		if (address(prepared.child) != address(0)) {
			_requireFromFactory(prepared.child, factory);
			if (prepared.child.systemState() == SystemState.Operational) {
				prepared.operational = true;
				return prepared;
			}
		}
		SecurityPoolReporterLedger reporters = securityPool.reporters();
		reporters.checkpoint(targetUniverse);
		(SecurityPoolReporterLedger.Question memory reporterState, bool finalClaim) = reporters.question(targetUniverse, questionId);
		require(!finalClaim || reporterState.balanceAttoRep != 0, 'Question finalized in source universe');
		prepared.sourceGame = reporterState.sourceGame;
		if (address(prepared.child) == address(0)) {
			IQuestionLedger source =
				prepared.sourceGame == address(0)
					? _nearestAncestorLedger(factory, securityPool, questionId, targetUniverse)
					: EscalationGame(prepared.sourceGame).questionLedger();
			// The factory creates the branch's shared price feed if needed and registers the child with the
			// question's share token as it deploys it. A child in an already forked universe starts forked.
			prepared.child = factory.deployChildQuestionLedger(source, targetUniverse);
			_requireFromFactory(prepared.child, factory);
			securityPool.registerChildQuestionLedger(prepared.child);
		}
	}

	/// @dev Activates a prepared, non-operational child, continuing its source game when it has one.
	function _activate(ISecurityPool securityPool, IQuestionLedger child, address sourceGame) private {
		if (sourceGame != address(0)) {
			_continueReporterGame(securityPool, child, EscalationGame(sourceGame));
			// The continuation game registers as the reporter source before it resumes.
			securityPool.registerReporterGame(address(child.escalationGame()));
		}
		child.activate();
		child.updateSettlementCollateral();
	}

	function _hasProtectedQuestionCash(ISecurityPool securityPool, uint248 universe, uint256 questionId) private view returns (bool) {
		(
			SecurityPoolSettlementBook.Question memory question,
			uint64 frozenBookId,
			SecurityPoolSettlementBook ledger,
			uint64 bookId
		) = _settlementQuestion(securityPool, universe, questionId);
		if (frozenBookId == 0 || question.outcomeSupplyAttoShares == 0) return false;
		(, , uint64 sourceBookId) = ledger.frozenBooks(frozenBookId);
		return sourceBookId == bookId;
	}

	function _settlementQuestion(ISecurityPool securityPool, uint248 universe, uint256 questionId)
		private
		view
		returns (
			SecurityPoolSettlementBook.Question memory question,
			uint64 frozenBookId,
			SecurityPoolSettlementBook ledger,
			uint64 bookId
		)
	{
		SecurityPoolSettlement engine = securityPool.settlement();
		ledger = engine.ledger();
		bookId = engine.bookIds(universe);
		(question, frozenBookId) = ledger.question(bookId, questionId);
	}

	function _canActivateInForkedUniverse(ISecurityPool securityPool, uint248 targetUniverse, uint256 questionId) private view returns (bool) {
		(SecurityPoolReporterLedger.Question memory state, bool finalClaim) = securityPool.reporters().question(targetUniverse, questionId);
		return
			(finalClaim && state.balanceAttoRep != 0) ||
			_hasProtectedQuestionCash(securityPool, targetUniverse, questionId);
	}

	/// @dev `factory` comes from the caller's ledger, so a child must prove it is that factory's before this forker uses
	/// its privileges on it: a counterfeit factory cannot hand over a canonical ledger, whose factory is the real one.
	function _requireFromFactory(IQuestionLedger child, ISecurityPoolFactory factory) private view {
		require(address(child.securityPoolFactory()) == address(factory), 'Child pool is not from the source factory');
	}

	/// @dev The question's ledger in the closest proper ancestor, up to the pool's origin; work is linear in traversed ancestry.
	function _nearestAncestorLedger(ISecurityPoolFactory factory, ISecurityPool securityPool, uint256 questionId, uint248 universe) private view returns (IQuestionLedger ledger) {
		uint248 origin = securityPool.originUniverseId();
		while (universe != origin && universe != 0) {
			(, , , , universe) = zoltar.universes(universe);
			ledger = factory.getQuestionLedger(address(securityPool), questionId, universe);
			if (address(ledger) != address(0)) return ledger;
		}
		revert('Question has no source ledger');
	}

	function getQuestionOutcome(IQuestionLedger pool) public view returns (BinaryOutcomes.BinaryOutcome) {
		if (pool.systemState() != SystemState.Operational) return BinaryOutcomes.BinaryOutcome.None;
		EscalationGame game = pool.escalationGame();
		if (address(game) != address(0)) return game.getFinalQuestionResolution();
		ISecurityPool securityPool = ISecurityPool(pool.securityPoolFactory().securityPoolOf(pool));
		(bool isFixed, BinaryOutcomes.BinaryOutcome fixedOutcome) = _inheritedFixedOutcome(securityPool, pool);
		if (!isFixed) return BinaryOutcomes.BinaryOutcome.None;
		ISecurityPoolForkCoordinator clock = securityPool.forkController();
		return
			clock.securityPoolTime(pool.universeId()) >
				clock.fixedQuestionFinalAfter(pool.universeId(), pool.questionId())
				? fixedOutcome
				: BinaryOutcomes.BinaryOutcome.None;
	}

	function _inheritedFixedOutcome(ISecurityPool securityPool, IQuestionLedger pool) private view returns (bool isFixed, BinaryOutcomes.BinaryOutcome outcome) {
		uint256 value;
		(isFixed, value) = securityPool.forkController().inheritedFixedOutcome(pool.universeId(), pool.questionId());
		require(!isFixed || value < uint256(BinaryOutcomes.BinaryOutcome.None), 'Unsupported inherited reporter outcome');
		outcome = isFixed ? BinaryOutcomes.BinaryOutcome(value) : BinaryOutcomes.BinaryOutcome.None;
	}

	/// @dev The source universe has forked, so `game` takes no more deposits, and it is not final, so none
	/// were consumed: its totals are every deposit of its lineage, which child claims read from those games.
	function _continueReporterGame(ISecurityPool securityPool, IQuestionLedger child, EscalationGame game) private {
		require(game.getFinalQuestionResolution() == BinaryOutcomes.BinaryOutcome.None, 'Final reporter game cannot export live carry');
		(, BinaryOutcomes.BinaryOutcome fixedOutcome) = _inheritedFixedOutcome(securityPool, child);
		child.initializeForkedEscalationGame(game.startBondAttoRep(), game.nonDecisionThresholdAttoRep(), fixedOutcome, address(game));
	}
}
