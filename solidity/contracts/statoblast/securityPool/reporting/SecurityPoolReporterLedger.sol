// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Zoltar } from '../../../Zoltar.sol';
import { SecurityPoolBoundClones } from '../../libraries/SecurityPoolBoundClones.sol';
import { IERC20 } from '../../../IERC20.sol';
import { SafeERC20Ops } from '../../../SafeERC20Ops.sol';
import { SecurityPoolQuestionMap } from '../commitments/SecurityPoolQuestionMap.sol';
import { SecurityPoolMaturityMap } from '../commitments/SecurityPoolMaturityMap.sol';
import { IQuestionLedger } from '../../interfaces/IQuestionLedger.sol';
import { ISecurityPool } from '../../interfaces/ISecurityPool.sol';
import { ISecurityPoolReporterLedger } from '../../interfaces/ISecurityPoolReporterLedger.sol';

interface IReporterGameIdentity {
	function questionLedger() external view returns (IQuestionLedger);
}

/// @notice Disjoint reporter custody with immutable per-question roots shared by fork children.
/// @dev One ledger stores every security pool universe, so root copies never traverse ancestors.
/// Games finalized strictly before a fork retain parent REP; only live escrow migrates.
contract SecurityPoolReporterLedger is ISecurityPoolReporterLedger {
	using SafeERC20Ops for IERC20;
	using SecurityPoolMaturityMap for SecurityPoolMaturityMap.Store;
	using SecurityPoolQuestionMap for SecurityPoolQuestionMap.Store;

	struct Book {
		uint256 liveAttoRep;
		uint256 finalAttoRep;
		uint64 questionRoot;
		uint64 finalityRoot;
		uint48 timestamp;
		bool exists;
		bool isSealed;
		uint48 minimumFinalAfter;
		uint256 finalizedRepPrefix;
	}

	struct Question {
		uint256 balanceAttoRep;
		address sourceGame;
		uint48 finalAfter;
		bool winnerHaircutPaidByFork;
	}

	struct Game {
		uint256 universeId;
		uint256 questionId;
	}

	/// @dev Each reporter ledger clone binds its security pool and Zoltar as ABI words.
	uint256 private constant BINDING_WORDS = 2;
	uint256 private constant SECURITY_POOL_BINDING_INDEX = 0;
	uint256 private constant ZOLTAR_BINDING_INDEX = 1;
	SecurityPoolMaturityMap.Store private tree;
	SecurityPoolQuestionMap.Store private questionMap;
	uint64 private lastQuestionStateId;
	mapping(uint256 => Book) public books;
	mapping(uint64 => Question) private questions;

	event GameRegistered(uint256 indexed universeId, uint256 indexed questionId, address indexed game);
	event ReporterBalanceChanged(uint256 indexed universeId, uint256 indexed questionId, uint256 balanceAttoRep);
	event ReporterForkFrozen(uint256 indexed universeId, uint256 migrationAttoRep, uint256 protectedParentAttoRep);
	event ReporterChildCreated(uint256 indexed sourceUniverseId, uint256 indexed childUniverseId, uint256 escrowAttoRep);
	event ReporterFinalityScheduled(address indexed game, uint48 finalAfter);

	function securityPool() public view returns (address) {
		return SecurityPoolBoundClones.boundAddress(SECURITY_POOL_BINDING_INDEX, BINDING_WORDS);
	}

	function zoltar() public view returns (Zoltar) {
		return Zoltar(SecurityPoolBoundClones.boundAddress(ZOLTAR_BINDING_INDEX, BINDING_WORDS));
	}

	modifier onlySecurityPool() {
		require(msg.sender == securityPool(), 'Only security pool reporter authority');
		_;
	}

	modifier onlyForkAuthority() {
		require(msg.sender == securityPool() || msg.sender == address(ISecurityPool(securityPool()).forkController()), 'Only security pool fork authority');
		_;
	}

	/// @notice Opens the origin universe's book. The security pool calls this once, in the transaction that
	/// creates the clone, after checking that the origin universe has a REP token.
	function initialize(uint256 originUniverseId) external onlySecurityPool {
		require(!books[originUniverseId].exists, 'Reporter ledger initialized');
		books[originUniverseId].exists = true;
	}

	/// @dev The security pool passes the escalation game of one of its canonical question ledgers, with that
	/// ledger's universe and question; the factory binds the ledger, game and REP to this ledger's Zoltar.
	function registerGame(uint256 universeId, uint256 questionId, address game) external onlySecurityPool {
		Book storage book = _book(universeId);
		if (!book.isSealed) _freezeMatured(book, _securityPoolTime(universeId));
		(Question memory state, bool finalClaim) = _question(universeId, questionId);
		// A canonical ledger has one game. Until it registers, the source is a game from an earlier universe or none.
		if (state.sourceGame == game) return;
		require(!finalClaim || state.balanceAttoRep != 0, 'Use source reporter claim');
		// A final claim reaching here holds REP, so only live claims need an unsealed, unforked universe.
		require(finalClaim || (!book.isSealed && zoltar().getForkTime(universeId) == 0), 'Reporter universe sealed');
		state.sourceGame = game;
		_writeQuestion(book, questionId, state);
		emit GameRegistered(universeId, questionId, game);
	}

	/// @notice The last materialized source game and exact escrow needed by a lazy child.
	function question(uint256 universeId, uint256 questionId) external view returns (Question memory state, bool finalClaim) {
		_book(universeId);
		(state, finalClaim) = _question(universeId, questionId);
		// A registered game proves membership. Before the first report, even a lazy child has an origin ledger.
		if (state.sourceGame == address(0)) {
			ISecurityPool pool = ISecurityPool(securityPool());
			pool.getQuestionLedger(questionId, pool.originUniverseId());
		}
	}

	function balanceOfGame(address game) external view returns (uint256) {
		(Game memory identity, bool canonical) = _identify(game);
		if (!canonical) return 0;
		(Question memory state, ) = _question(identity.universeId, identity.questionId);
		return state.balanceAttoRep;
	}

	/// @notice Credit funded REP and move the complete balance to its resulting deadline in one snapshot.
	function depositAndScheduleFinality(address game, uint256 amountAttoRep, uint48 finalAfter) external {
		Game memory identity = _authorizedGame(game);
		(Book storage book, Question memory state) = _liveQuestion(identity.universeId, identity.questionId, finalAfter);
		require(IERC20(address(zoltar().getRepToken(identity.universeId))).balanceOf(address(this)) >= book.liveAttoRep + book.finalAttoRep + amountAttoRep, 'Reporter deposit is not funded');
		if (state.finalAfter == finalAfter) {
			_changeFinality({ book: book, finalAfter: finalAfter, amountAttoRep: amountAttoRep, increase: true });
		} else {
			_changeFinality({ book: book, finalAfter: state.finalAfter, amountAttoRep: state.balanceAttoRep, increase: false });
			_changeFinality({ book: book, finalAfter: finalAfter, amountAttoRep: state.balanceAttoRep + amountAttoRep, increase: true });
		}
		state.balanceAttoRep += amountAttoRep;
		state.finalAfter = finalAfter;
		book.liveAttoRep += amountAttoRep;
		_writeQuestion(book, identity.questionId, state);
		emit ReporterBalanceChanged(identity.universeId, identity.questionId, state.balanceAttoRep);
		emit ReporterFinalityScheduled(game, finalAfter);
	}

	/// @notice Registered game only: pays `recipient` from the game's own balance.
	function transferFromGame(address game, address recipient, uint256 amountAttoRep) external {
		require(recipient != address(0) && recipient != address(this), 'Invalid reporter recipient');
		uint256 universeId = _debitGame(game, amountAttoRep);
		IERC20(address(zoltar().getRepToken(universeId))).safeTransfer(recipient, amountAttoRep);
	}

	/// @notice Registered game only: burns REP from the game's own balance.
	function burnFromGame(address game, uint256 amountAttoRep) external {
		uint256 universeId = _debitGame(game, amountAttoRep);
		address rep = address(zoltar().getRepToken(universeId));
		if (rep == address(zoltar().genesisReputationToken())) IERC20(rep).safeApprove(address(zoltar()), amountAttoRep);
		zoltar().burnRep(universeId, amountAttoRep);
	}

	/// @dev Takes REP leaving custody off the calling game's balance. A sealed book only allows final claims.
	function _debitGame(address game, uint256 amountAttoRep) private returns (uint256 universeId) {
		Game memory identity = _authorizedGame(game);
		Book storage book = _book(identity.universeId);
		if (!book.isSealed) {
			if (zoltar().getForkTime(identity.universeId) == 0) {
				_freezeMatured(book, _securityPoolTime(identity.universeId));
			} else {
				_sealBook(identity.universeId, book);
			}
		}
		(Question memory state, bool finalClaim) = _question(identity.universeId, identity.questionId);
		require(!book.isSealed || finalClaim, 'Use child reporter escrow');
		require(amountAttoRep <= state.balanceAttoRep, 'Reporter escrow is insufficient');
		state.balanceAttoRep -= amountAttoRep;
		if (finalClaim) {
			book.finalAttoRep -= amountAttoRep;
		} else {
			book.liveAttoRep -= amountAttoRep;
			_changeFinality({ book: book, finalAfter: state.finalAfter, amountAttoRep: amountAttoRep, increase: false });
		}
		_writeQuestion(book, identity.questionId, state);
		emit ReporterBalanceChanged(identity.universeId, identity.questionId, state.balanceAttoRep);
		return identity.universeId;
	}

	/// @dev Games update this when reporting changes the unique leader or response deadline.
	function scheduleFinality(address game, uint48 finalAfter) external {
		Game memory identity = _authorizedGame(game);
		(Book storage book, Question memory state) = _liveQuestion(identity.universeId, identity.questionId, finalAfter);
		// Deposits already credit new REP at the stored deadline.
		if (state.finalAfter != finalAfter) {
			_changeFinality({ book: book, finalAfter: state.finalAfter, amountAttoRep: state.balanceAttoRep, increase: false });
			_changeFinality({ book: book, finalAfter: finalAfter, amountAttoRep: state.balanceAttoRep, increase: true });
			state.finalAfter = finalAfter;
			_writeQuestion(book, identity.questionId, state);
		}
		emit ReporterFinalityScheduled(game, finalAfter);
	}

	/// @notice Finalize elapsed reporter deadlines without starting any migration work.
	function checkpoint(uint256 universeId) external {
		Book storage book = _book(universeId);
		if (!book.isSealed) _freezeMatured(book, _securityPoolTime(universeId));
	}

	function freezeFork(uint256 universeId) external onlyForkAuthority {
		Book storage book = _book(universeId);
		_sealFork(universeId, book);
	}

	/// @notice REP that `triggerFork` pulls from its payer because the live fork threshold exceeds the question's escrow.
	/// @dev Nonzero only when the genesis supply grew after the game fixed its non-decision threshold.
	function forkAdmissionShortfallAttoRep(uint256 universeId, uint256 questionId) public view returns (uint256) {
		(Question memory state, ) = _question(universeId, questionId);
		uint256 threshold = zoltar().getForkThresholdAttoRep(universeId);
		return threshold > state.balanceAttoRep ? threshold - state.balanceAttoRep : 0;
	}

	/// @notice Charge admission only to the actual triggering question, then freeze the aggregate.
	/// @dev A game's non-decision threshold is fixed when it starts, but the genesis fork threshold
	/// follows the live external supply. Any shortfall is pulled from `payer` (who approves this ledger)
	/// and joins the question's escrow as a donation without a separate claim.
	function triggerFork(uint256 universeId, uint256 questionId, address payer) external onlySecurityPool {
		(Book storage book, Question memory state) = _liveQuestion(universeId, questionId, 0);
		require(state.balanceAttoRep != 0, 'Triggering question lacks fork admission REP');
		uint256 threshold = zoltar().getForkThresholdAttoRep(universeId);
		IERC20 repToken = IERC20(address(zoltar().getRepToken(universeId)));
		if (state.balanceAttoRep < threshold) {
			uint256 shortfall = threshold - state.balanceAttoRep;
			repToken.safeTransferFrom(payer, address(this), shortfall);
			_changeFinality({ book: book, finalAfter: state.finalAfter, amountAttoRep: shortfall, increase: true });
			state.balanceAttoRep = threshold;
			book.liveAttoRep += shortfall;
		}
		uint256 haircut = threshold / zoltar().forkBurnDivisor();
		state.balanceAttoRep -= haircut;
		state.winnerHaircutPaidByFork = true;
		book.liveAttoRep -= haircut;
		_changeFinality({ book: book, finalAfter: state.finalAfter, amountAttoRep: haircut, increase: false });
		_writeQuestion(book, questionId, state);
		emit ReporterBalanceChanged(universeId, questionId, state.balanceAttoRep);
		// REP transfers leave the theoretical supply, and therefore the threshold, unchanged.
		repToken.safeApprove(address(zoltar()), threshold);
		zoltar().forkUniverse(universeId, questionId, threshold);
		_sealFork(universeId, book);
	}

	/// @notice Duplicate all live reporter balances into one branch with one native migration.
	/// @param forkQuestionId The source universe's fork question, which the fork authority has already read.
	function createChild(uint256 sourceUniverseId, uint256 outcomeIndex, uint256 forkQuestionId, bool preserveFixedDeadline) external onlyForkAuthority {
		Book storage source = _book(sourceUniverseId);
		require(source.isSealed, 'Reporter source is not sealed');
		uint256 childUniverseId = zoltar().getChildUniverseId(sourceUniverseId, outcomeIndex);
		require(!books[childUniverseId].exists, 'Reporter child already exists');
		if (source.liveAttoRep != 0) {
			uint256[] memory outcomes = new uint256[](1);
			outcomes[0] = outcomeIndex;
			zoltar().splitMigrationRep(sourceUniverseId, source.liveAttoRep, outcomes, 0);
		}
		// The fork coordinator prepares the branch, which deploys the child REP token, before creating a child book.
		books[childUniverseId] = Book({ liveAttoRep: source.liveAttoRep, finalAttoRep: 0, questionRoot: source.questionRoot, finalityRoot: source.finalityRoot, timestamp: source.timestamp, exists: true, isSealed: false, minimumFinalAfter: source.timestamp, finalizedRepPrefix: source.finalizedRepPrefix });
		(Question memory fixedQuestion, bool alreadyFinal) = _question(childUniverseId, forkQuestionId);
		if (!alreadyFinal && !preserveFixedDeadline && fixedQuestion.balanceAttoRep != 0) {
			Book storage child = books[childUniverseId];
			_changeFinality({ book: child, finalAfter: fixedQuestion.finalAfter, amountAttoRep: fixedQuestion.balanceAttoRep, increase: false });
			// The fork decided this question here, so it is final from the branch's first second.
			fixedQuestion.finalAfter = child.minimumFinalAfter;
			_changeFinality({ book: child, finalAfter: fixedQuestion.finalAfter, amountAttoRep: fixedQuestion.balanceAttoRep, increase: true });
			_writeQuestion(child, forkQuestionId, fixedQuestion);
		}
		emit ReporterChildCreated(sourceUniverseId, childUniverseId, source.liveAttoRep);
	}

	function _sealFork(uint256 universeId, Book storage book) private {
		_sealBook(universeId, book);
		uint256 prepared = zoltar().getMigrationRepBalanceAttoRep(address(this), universeId);
		require(prepared <= book.liveAttoRep, 'Reporter migration exceeds live inventory');
		uint256 remaining = book.liveAttoRep - prepared;
		if (remaining != 0) {
			IERC20(address(zoltar().getRepToken(universeId))).safeApprove(address(zoltar()), remaining);
			zoltar().addRepToMigrationBalance(universeId, remaining);
		}
		emit ReporterForkFrozen(universeId, book.liveAttoRep, book.finalAttoRep);
	}

	/// @dev Protect parent claims independently of the admission capacity for unrelated live REP.
	/// The security pool's fork clock reverts unless the native universe has forked.
	function _sealBook(uint256 universeId, Book storage book) private {
		if (book.isSealed) return;
		_freezeMatured(book, ISecurityPool(securityPool()).forkController().forkSecurityPoolTime(universeId));
		book.isSealed = true;
	}

	/// @dev Shared prologue of the live-question mutations: the universe must be unsealed and unforked,
	/// matured deadlines are frozen first, and a nonzero new deadline must not have elapsed.
	function _liveQuestion(uint256 universeId, uint256 questionId, uint48 finalAfter) private returns (Book storage book, Question memory state) {
		book = _book(universeId);
		require(!book.isSealed && zoltar().getForkTime(universeId) == 0, 'Reporter universe is forked');
		uint48 timestamp = _securityPoolTime(universeId);
		_freezeMatured(book, timestamp);
		bool finalClaim;
		(state, finalClaim) = _question(universeId, questionId);
		require(!finalClaim, 'Reporter claim is final');
		// Deadlines are expressed in the security pool clock, which pauses across forks.
		require(finalAfter == 0 || finalAfter >= timestamp, 'Reporter finality already elapsed');
	}

	/// @dev A book has settled every deadline before its `timestamp`. A branch starts at the exact time its parent
	/// stopped, so a deadline before `minimumFinalAfter` was settled in an ancestor, which keeps that REP.
	function _question(uint256 universeId, uint256 questionId) private view returns (Question memory state, bool finalClaim) {
		Book storage book = books[universeId];
		state = questions[uint64(questionMap.get(book.questionRoot, questionId))];
		if (state.finalAfter == 0) return (state, false);
		finalClaim = state.finalAfter < book.timestamp;
		if (state.finalAfter < book.minimumFinalAfter) state.balanceAttoRep = 0;
	}

	function _securityPoolTime(uint256 universeId) private view returns (uint48) {
		return ISecurityPool(securityPool()).forkController().securityPoolTime(universeId);
	}

	function _freezeMatured(Book storage book, uint48 timestamp) private {
		require(timestamp >= book.timestamp, 'Reporter clock moved backwards');
		book.timestamp = timestamp;
		if (timestamp <= book.minimumFinalAfter) return;
		(uint256 prefix, ) = tree.prefix(book.finalityRoot, timestamp - 1);
		uint256 amountAttoRep;
		// Unprocessed scheduled REP is bounded by live custody. Historical
		// prefixes may wrap; their modular difference cannot exceed that custody.
		unchecked {
			amountAttoRep = prefix - book.finalizedRepPrefix;
		}
		book.finalizedRepPrefix = prefix;
		if (amountAttoRep == 0) return;
		book.liveAttoRep -= amountAttoRep;
		book.finalAttoRep += amountAttoRep;
	}

	function _changeFinality(Book storage book, uint48 finalAfter, uint256 amountAttoRep, bool increase) private {
		if (finalAfter == 0 || amountAttoRep == 0) return;
		if (!increase) {
			(uint256 prior, ) = tree.get(book.finalityRoot, finalAfter);
			require(prior >= amountAttoRep, 'Reporter deadline balance too low');
		}
		unchecked {
			book.finalityRoot = tree.add(book.finalityRoot, finalAfter, increase ? amountAttoRep : 0 - amountAttoRep, 0);
		}
	}

	function _writeQuestion(Book storage book, uint256 questionId, Question memory state) private {
		uint64 id = ++lastQuestionStateId;
		questions[id] = state;
		book.questionRoot = questionMap.set(book.questionRoot, questionId, id);
	}

	function _authorizedGame(address game) private view returns (Game memory identity) {
		require(msg.sender == game, 'Only canonical reporter game');
		bool canonical;
		(identity, canonical) = _identify(game);
		require(canonical, 'Reporter game is not registered');
	}

	/// @dev Canonical means the game of a question ledger that the factory records for this security pool. The ledger's
	/// code fixes its universe and question.
	function _identify(address game) private view returns (Game memory identity, bool canonical) {
		IQuestionLedger questionLedger = IReporterGameIdentity(game).questionLedger();
		address pool = securityPool();
		if (ISecurityPool(pool).factory().securityPoolOf(questionLedger) != pool || address(questionLedger.escalationGame()) != game) return (identity, false);
		return (Game({ universeId: questionLedger.universeId(), questionId: questionLedger.questionId() }), true);
	}

	function _book(uint256 universeId) private view returns (Book storage book) {
		book = books[universeId];
		require(book.exists, 'Reporter universe is not registered');
	}
}
