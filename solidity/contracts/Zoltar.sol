// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { Pagination } from './Pagination.sol';
import { UniverseIds } from './UniverseIds.sol';
import { Constants } from './Constants.sol';
import { IERC20 } from './IERC20.sol';
import { IExternalGenesisReputationToken } from './IExternalGenesisReputationToken.sol';
import { ReputationToken } from './ReputationToken.sol';
import { SafeERC20Ops } from './SafeERC20Ops.sol';
import { ZoltarQuestionData } from './ZoltarQuestionData.sol';

/// @notice Fork a universe on an ended question and migrate REP into its outcome universes.
/// @dev For pre-fork supply S, threshold T and haircut H = floor(T / forkBurnDivisor):
///   parent supply after admission = S - T
///   initiator credit per child    = T - H
///   initial supply of each child  = S - H
/// Each later migration burns parent REP once and increases credit for every child.
/// A plain burn reduces only the burning universe's supply. Deploying a child mints nothing.
contract Zoltar {
	using SafeERC20Ops for IERC20;

	struct Universe {
		uint256 forkTime;
		// The question this universe forked on; zero until it forks.
		uint256 forkQuestionId;
		// The parent fork outcome this child universe follows.
		uint256 forkingOutcomeIndex;
		ReputationToken reputationToken;
		uint256 parentUniverseId;
	}

	// Universe ID keys each mapping; child outcome indexes follow deployment order.
	mapping(uint256 => Universe) public universes;
	mapping(uint256 => uint256[]) private deployedChildOutcomeIndexes;
	// Gross external genesis supply captured at the fork, before cumulative burns.
	uint256 private grossGenesisAtForkAttoRep;
	// Fixed initialization supply shared by every child of a parent universe.
	mapping(uint256 => uint256) private childSupplyCapAttoRep;
	uint256 public childReputationTokenCount;

	// For each (migrator, parent), mintedByChildAttoRep[child] <= limitAttoRep.
	// A burn in the child never restores the parent's mint allowance.
	struct MigrationCredit {
		uint256 limitAttoRep;
		mapping(uint256 childId => uint256) mintedByChildAttoRep;
	}
	mapping(address migrator => mapping(uint256 parentId => MigrationCredit)) private migrationCredits;

	struct MigrationTarget {
		uint256 answer;
		uint256 amountAttoRep;
	}

	struct ForkPreview {
		uint256 thresholdAttoRep;
		uint256 haircutAttoRep;
		uint256 migrationCreditAttoRep;
		uint256 childSupplyCapAttoRep;
	}

	struct MigrationPreview {
		uint256 childUniverseId;
		ReputationToken reputationToken;
		uint256 mintedAttoRep;
		uint256 remainingAttoRep;
	}

	struct SupplyAccounting {
		uint256 tokenTotalSupplyAttoRep;
		uint256 theoreticalSupplyAttoRep;
		uint256 migrationCreditAttoRep;
		uint256 permanentBurnAttoRep;
		uint256 forkHaircutAttoRep;
		uint256 childSupplyCapAttoRep;
	}

	// Aggregate credits count each conversion once, regardless of how many children receive REP.
	struct SupplyTotals {
		uint256 migrationCreditAttoRep;
		uint256 permanentBurnAttoRep;
		uint256 forkHaircutAttoRep;
	}
	mapping(uint256 universeId => SupplyTotals) private supplyTotals;

	event UniverseForked(address indexed forker, uint256 indexed universeId, uint256 indexed questionId, uint256 forkTime, uint256 forkThresholdAttoRep, uint256 migrationRepBalanceAttoRep, uint256 universeTheoreticalSupplyAttoRep);
	event DeployChild(address deployer, uint256 indexed universeId, uint256 indexed outcomeIndex, uint256 indexed childUniverseId, ReputationToken childReputationToken, uint256 childUniverseTheoreticalSupplyAttoRep);
	event MigrationRepAdded(address indexed migrator, uint256 indexed universeId, uint256 amountAttoRep, uint256 migrationRepBalanceAttoRep, uint256 universeTheoreticalSupplyAttoRep);
	event MigrationRepSplit(address indexed migrator, uint256 indexed universeId, uint256 outcomeIndex, uint256 indexed childUniverseId, uint256 amountAttoRep, uint256 childMigrationRepAmountAttoRep);
	event UniverseInitialized(uint256 indexed universeId, uint256 forkTime, uint256 forkQuestionId, uint256 forkingOutcomeIndex, ReputationToken reputationToken, uint256 indexed parentUniverseId, uint256 universeTheoreticalSupplyAttoRep);
	event RepBurned(address indexed burner, uint256 indexed universeId, uint256 amountAttoRep, uint256 universeTheoreticalSupplyAttoRep);

	uint256 public immutable forkThresholdDivisor;
	uint256 public immutable forkBurnDivisor;
	IExternalGenesisReputationToken public immutable genesisReputationToken;
	ZoltarQuestionData public immutable zoltarQuestionData;

	constructor(ZoltarQuestionData _zoltarQuestionData, IExternalGenesisReputationToken _genesisReputationToken, uint256 _forkThresholdDivisor, uint256 _forkBurnDivisor) {
		require(_forkThresholdDivisor > 1, 'Zoltar fork threshold divisor must be greater than one');
		require(_forkBurnDivisor >= Constants.MINIMUM_FORK_BURN_DIVISOR, 'Zoltar fork burn divisor must be at least five');
		require(address(_genesisReputationToken).code.length != 0, 'Genesis REP token address must contain code');
		require(address(_zoltarQuestionData).code.length != 0, 'Question data address must contain code');
		zoltarQuestionData = _zoltarQuestionData;
		genesisReputationToken = _genesisReputationToken;
		forkThresholdDivisor = _forkThresholdDivisor;
		forkBurnDivisor = _forkBurnDivisor;
		universes[0] = Universe({ forkTime: 0, forkQuestionId: 0, forkingOutcomeIndex: 0, reputationToken: ReputationToken(address(_genesisReputationToken)), parentUniverseId: 0 });
		// Mainnet REPv2 exposes this theoretical-supply extension in addition to ERC-20.
		uint256 genesisSupply = _genesisReputationToken.getTotalTheoreticalSupply();
		require(genesisSupply != 0, 'Genesis REP missing supply: theoretical supply must be non-zero');
		require(genesisSupply <= Constants.MAX_ATTO_REP, 'Genesis REP exceeds maximum supply');
		emit UniverseInitialized(0, 0, 0, 0, ReputationToken(address(_genesisReputationToken)), 0, genesisSupply);
	}

	// Universe queries

	function _knownUniverse(uint256 universeId) private view returns (Universe storage universe) {
		universe = universes[universeId];
		require(address(universe.reputationToken) != address(0), 'Unknown universe');
	}

	/// @notice Returns the universe's fork timestamp, or zero if it has not forked.
	function getForkTime(uint256 universeId) external view returns (uint256) {
		return _knownUniverse(universeId).forkTime;
	}

	/// @notice Registry lookup returning the zero address for an undeployed universe.
	function getRepToken(uint256 universeId) external view returns (ReputationToken) {
		return universes[universeId].reputationToken;
	}

	/// @notice Returns the universe's theoretical REP supply divided by the fork threshold divisor, rounded up.
	function getForkThresholdAttoRep(uint256 universeId) public view returns (uint256) {
		return _forkThresholdAttoRep(getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	function _forkThresholdAttoRep(uint256 theoreticalSupplyAttoRep) private view returns (uint256) {
		return Math.ceilDiv(theoreticalSupplyAttoRep, forkThresholdDivisor);
	}

	/// @notice Returns live genesis supply net of burns before its fork, or the captured genesis baseline net of cumulative burns afterward.
	/// Child universes use their token's current supply, independently of their fixed initialization supply.
	function getUniverseTheoreticalSupplyAttoRep(uint256 universeId) public view returns (uint256) {
		if (universeId != 0) return _knownUniverse(universeId).reputationToken.getTotalTheoreticalSupply();
		SupplyTotals storage totals = supplyTotals[0];
		// Each genesis burn is either permanent or converted to credit. The fork haircut is already permanent.
		if (universes[0].forkTime != 0) return grossGenesisAtForkAttoRep - totals.permanentBurnAttoRep - totals.migrationCreditAttoRep;
		uint256 externalSupply = genesisReputationToken.getTotalTheoreticalSupply();
		require(externalSupply <= Constants.MAX_ATTO_REP, 'Genesis REP exceeds maximum supply');
		require(externalSupply >= totals.permanentBurnAttoRep, 'Genesis supply below burned REP');
		return externalSupply - totals.permanentBurnAttoRep;
	}

	/// @notice Raw ERC-20 supply includes genesis REP transferred to the burn address.
	/// Permanent burns include the admission haircut but exclude reusable migration credit.
	function getSupplyAccounting(uint256 universeId) external view returns (SupplyAccounting memory accounting) {
		Universe storage universe = _knownUniverse(universeId);
		SupplyTotals storage totals = supplyTotals[universeId];
		accounting.tokenTotalSupplyAttoRep = universe.reputationToken.totalSupply();
		accounting.theoreticalSupplyAttoRep = getUniverseTheoreticalSupplyAttoRep(universeId);
		accounting.migrationCreditAttoRep = totals.migrationCreditAttoRep;
		accounting.permanentBurnAttoRep = totals.permanentBurnAttoRep;
		accounting.forkHaircutAttoRep = totals.forkHaircutAttoRep;
		accounting.childSupplyCapAttoRep = childSupplyCapAttoRep[universeId];
	}

	/// @notice Current admission amounts. Question timing and wallet funding are checked at execution.
	function previewFork(uint256 universeId) external view returns (ForkPreview memory) {
		require(_knownUniverse(universeId).forkTime == 0, 'Universe already forked');
		return _previewFork(getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	function _previewFork(uint256 supplyAttoRep) private view returns (ForkPreview memory quote) {
		quote.thresholdAttoRep = _forkThresholdAttoRep(supplyAttoRep);
		require(quote.thresholdAttoRep != 0, 'Fork threshold must be non-zero');
		quote.haircutAttoRep = quote.thresholdAttoRep / forkBurnDivisor;
		quote.migrationCreditAttoRep = quote.thresholdAttoRep - quote.haircutAttoRep;
		quote.childSupplyCapAttoRep = supplyAttoRep - quote.haircutAttoRep;
	}

	/// @notice Forks an unforked universe on an ended question, burning the fork threshold from the caller and crediting it to migration net of the burn haircut.
	function forkUniverse(uint256 universeId, uint256 questionId, uint256 maximumThresholdAttoRep) external {
		Universe storage universe = _knownUniverse(universeId);
		_requireForkable(universe, questionId);
		uint256 supplyAttoRep = getUniverseTheoreticalSupplyAttoRep(universeId);
		// Capture the external baseline before fork time switches supply reads.
		if (universeId == 0) grossGenesisAtForkAttoRep = supplyAttoRep + supplyTotals[0].permanentBurnAttoRep;
		universe.forkTime = block.timestamp;
		universe.forkQuestionId = questionId;
		ForkPreview memory quote = _previewFork(supplyAttoRep);
		require(quote.thresholdAttoRep <= maximumThresholdAttoRep, 'Fork threshold exceeds maximum');
		_burnRep(universe.reputationToken, msg.sender, quote.thresholdAttoRep);
		childSupplyCapAttoRep[universeId] = quote.childSupplyCapAttoRep;
		migrationCredits[msg.sender][universeId].limitAttoRep = quote.migrationCreditAttoRep;
		SupplyTotals storage totals = supplyTotals[universeId];
		totals.migrationCreditAttoRep = quote.migrationCreditAttoRep;
		totals.permanentBurnAttoRep += quote.haircutAttoRep;
		totals.forkHaircutAttoRep = quote.haircutAttoRep;
		emit UniverseForked(msg.sender, universeId, questionId, block.timestamp, quote.thresholdAttoRep, quote.migrationCreditAttoRep, supplyAttoRep - quote.thresholdAttoRep);
	}

	function _requireForkable(Universe storage universe, uint256 questionId) private view {
		require(universe.forkTime == 0, 'Universe already forked');
		// Any existing ended question may fork any unforked universe.
		// Downstream protocols enforce stricter universe/question relationships.
		uint256 endTime = zoltarQuestionData.getQuestionEndDate(questionId);
		require(block.timestamp >= endTime, 'Question has not ended, so it cannot force a fork yet');
	}

	/// @notice Burns the caller's REP in `universeId` without creating migration credit.
	/// @dev Escalation games use this path when their question resolves without paying
	/// the winner haircut through an own-question universe fork.
	function burnRep(uint256 universeId, uint256 amountAttoRep) external {
		require(amountAttoRep > 0, 'Burn amount zero');
		// The burn reverts for a universe without REP (a call to a codeless address) and for an amount above the
		// theoretical supply: child burns or the post-fork genesis supply read underflow, and pre-fork genesis
		// fails the supply read below once burned REP exceeds the external supply.
		_burnRep(universes[universeId].reputationToken, msg.sender, amountAttoRep);
		supplyTotals[universeId].permanentBurnAttoRep += amountAttoRep;
		emit RepBurned(msg.sender, universeId, amountAttoRep, getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	/// @dev Callers account for each burn in the universe's permanent burns or migration credit.
	function _burnRep(ReputationToken reputationToken, address migrator, uint256 amountAttoRep) private {
		// External genesis REP is retired by transfer; internal accounting tracks the burn.
		if (address(reputationToken) == address(genesisReputationToken)) {
			IERC20(address(reputationToken)).safeTransferFrom(migrator, Constants.BURN_ADDRESS, amountAttoRep);
		} else {
			reputationToken.burn(migrator, amountAttoRep);
		}
	}

	function getChildUniverseId(uint256 universeId, uint256 outcomeIndex) public pure returns (uint256) {
		return UniverseIds.child(universeId, outcomeIndex);
	}

	/// @notice Remaining mint capacity before any additional preparation. An undeployed token has address zero.
	function previewMigration(address migrator, uint256 universeId, uint256 answer) external view returns (MigrationPreview memory quote) {
		(quote.childUniverseId, quote.reputationToken) = _validatedChild(universeId, answer);
		MigrationCredit storage migration = migrationCredits[migrator][universeId];
		quote.mintedAttoRep = migration.mintedByChildAttoRep[quote.childUniverseId];
		quote.remainingAttoRep = migration.limitAttoRep - quote.mintedAttoRep;
	}

	function _validatedChild(uint256 universeId, uint256 outcomeIndex) private view returns (uint256 childUniverseId, ReputationToken token) {
		childUniverseId = getChildUniverseId(universeId, outcomeIndex);
		Universe storage existing = universes[childUniverseId];
		token = existing.reputationToken;
		if (address(token) != address(0)) {
			// Genesis also has an entry. Its (0, 0) pair derives a nonzero child ID.
			require(existing.parentUniverseId == universeId && existing.forkingOutcomeIndex == outcomeIndex, 'Child universe already assigned');
			return (childUniverseId, token);
		}
		Universe storage universe = universes[universeId];
		require(universe.forkTime != 0, 'Universe has not forked, so child universes are unavailable');
		require(!zoltarQuestionData.isMalformedAnswerOption(universe.forkQuestionId, outcomeIndex), 'Malformed outcome index for the universe fork question');
	}

	/// @notice Deploys the child and its ERC-20 once, returning the same ID on later calls.
	function ensureChild(uint256 universeId, uint256 outcomeIndex) public returns (uint256 childUniverseId) {
		ReputationToken childReputationToken;
		(childUniverseId, childReputationToken) = _validatedChild(universeId, outcomeIndex);
		if (address(childReputationToken) != address(0)) return childUniverseId;
		childReputationToken = new ReputationToken{ salt: bytes32(childUniverseId) }(address(this));
		uint256 childUniverseTheoreticalSupplyAttoRep = childSupplyCapAttoRep[universeId];
		uint256 repNumber = childReputationTokenCount + 1;
		childReputationToken.initialize(childUniverseId, childUniverseTheoreticalSupplyAttoRep, repNumber);
		childReputationTokenCount = repNumber;
		// The child's own fork question stays zero until it forks; the question that created it is the parent's.
		universes[childUniverseId] = Universe({ forkTime: 0, forkQuestionId: 0, forkingOutcomeIndex: outcomeIndex, reputationToken: childReputationToken, parentUniverseId: universeId });
		deployedChildOutcomeIndexes[universeId].push(outcomeIndex);
		emit DeployChild(msg.sender, universeId, outcomeIndex, childUniverseId, childReputationToken, childUniverseTheoreticalSupplyAttoRep);
	}

	/// @notice Returns a page of the universe's deployed child universes in deployment order.
	function getDeployedChildUniverses(uint256 universeId, uint256 startIndex, uint256 count) external view returns (uint256[] memory childUniverseIds, Universe[] memory childUniverses) {
		_knownUniverse(universeId);
		uint256[] storage deployedOutcomeIndexes = deployedChildOutcomeIndexes[universeId];
		uint256 iterateUntil = Pagination.sliceEnd(startIndex, count, deployedOutcomeIndexes.length);
		uint256 resultLength = iterateUntil - startIndex;
		childUniverseIds = new uint256[](resultLength);
		childUniverses = new Universe[](resultLength);
		for (uint256 i = startIndex; i < iterateUntil; i++) {
			uint256 resultIndex = i - startIndex;
			uint256 childUniverseId = getChildUniverseId(universeId, deployedOutcomeIndexes[i]);
			childUniverseIds[resultIndex] = childUniverseId;
			childUniverses[resultIndex] = universes[childUniverseId];
		}
	}

	/// @notice Burns the caller's REP in a forked universe and credits it 1:1 to the caller's migration balance.
	function addRepToMigrationBalance(uint256 universeId, uint256 amountAttoRep) external {
		Universe storage universe = universes[universeId];
		require(universe.forkTime != 0, 'Universe has not forked, so migration balance cannot be added');
		_creditMigration(universeId, universe.reputationToken, amountAttoRep);
	}

	function _creditMigration(uint256 universeId, ReputationToken token, uint256 amountAttoRep) private {
		// Burning more than the theoretical supply reverts: a child balance never exceeds its
		// supply, and the post-fork genesis supply read underflows.
		_burnRep(token, msg.sender, amountAttoRep);
		MigrationCredit storage migration = migrationCredits[msg.sender][universeId];
		migration.limitAttoRep += amountAttoRep;
		supplyTotals[universeId].migrationCreditAttoRep += amountAttoRep;
		emit MigrationRepAdded(msg.sender, universeId, amountAttoRep, migration.limitAttoRep, getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	/// @notice Mint different amounts into strictly increasing answers after one optional parent burn.
	function migrateRep(uint256 universeId, uint256 preparationAttoRep, MigrationTarget[] calldata targets) external {
		_prepareMigration(universeId, preparationAttoRep, targets.length);
		for (uint256 i; i < targets.length; i++) {
			MigrationTarget calldata target = targets[i];
			if (i != 0) require(target.answer > targets[i - 1].answer, 'Migration answers must be strictly increasing');
			_mintMigration(universeId, target.answer, target.amountAttoRep);
		}
	}

	/// @notice Compact equal-amount batch for callers funding the same position in each child.
	function splitMigrationRep(uint256 universeId, uint256 amountAttoRep, uint256[] calldata outcomeIndexes, uint256 preparationAttoRep) external {
		_prepareMigration(universeId, preparationAttoRep, outcomeIndexes.length);
		for (uint256 i; i < outcomeIndexes.length; i++) {
			if (i != 0) require(outcomeIndexes[i] > outcomeIndexes[i - 1], 'Migration answers must be strictly increasing');
			_mintMigration(universeId, outcomeIndexes[i], amountAttoRep);
		}
	}

	function _prepareMigration(uint256 universeId, uint256 preparationAttoRep, uint256 count) private {
		Universe storage universe = universes[universeId];
		require(universe.forkTime != 0, 'Universe has not forked, so migration REP cannot be split');
		require(count > 0, 'Select at least one outcome universe');
		if (preparationAttoRep > 0) _creditMigration(universeId, universe.reputationToken, preparationAttoRep);
	}

	function _mintMigration(uint256 universeId, uint256 answer, uint256 amountAttoRep) private {
		require(amountAttoRep > 0, 'Split amount must be greater than zero');
		MigrationCredit storage migration = migrationCredits[msg.sender][universeId];
		uint256 childUniverseId = ensureChild(universeId, answer);
		uint256 mintedAttoRep = migration.mintedByChildAttoRep[childUniverseId];
		require(amountAttoRep <= migration.limitAttoRep - mintedAttoRep, 'Cannot migrate more than internal balance: requested child REP exceeds sender migration REP');
		mintedAttoRep += amountAttoRep;
		migration.mintedByChildAttoRep[childUniverseId] = mintedAttoRep;
		universes[childUniverseId].reputationToken.mint(msg.sender, amountAttoRep);
		emit MigrationRepSplit(msg.sender, universeId, answer, childUniverseId, amountAttoRep, mintedAttoRep);
	}

	/// @notice Returns how much migration REP `migrator` has minted into each listed child universe.
	function getChildMigrationRepAmountsAttoRep(address migrator, uint256 universeId, uint256[] calldata childUniverseIds) external view returns (uint256[] memory amountsAttoRep) {
		MigrationCredit storage migration = migrationCredits[migrator][universeId];
		amountsAttoRep = new uint256[](childUniverseIds.length);
		for (uint256 i = 0; i < childUniverseIds.length; i++) amountsAttoRep[i] = migration.mintedByChildAttoRep[childUniverseIds[i]];
	}

	function getMigrationRepBalanceAttoRep(address migrator, uint256 universeId) public view returns (uint256 migrationRepBalanceAttoRep) {
		return migrationCredits[migrator][universeId].limitAttoRep;
	}
}
