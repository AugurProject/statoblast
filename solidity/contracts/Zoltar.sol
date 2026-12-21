// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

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
	uint256 private burnedGenesisAttoRep;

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
		return theoreticalSupplyAttoRep / forkThresholdDivisor + (theoreticalSupplyAttoRep % forkThresholdDivisor == 0 ? 0 : 1);
	}

	/// @notice Returns live genesis supply net of burns before its fork, or the captured genesis baseline net of cumulative burns afterward.
	/// Child universes use their token's current supply, independently of their fixed initialization supply.
	function getUniverseTheoreticalSupplyAttoRep(uint256 universeId) public view returns (uint256) {
		if (universeId == 0 && universes[0].forkTime == 0) {
			uint256 externalSupply = genesisReputationToken.getTotalTheoreticalSupply();
			require(externalSupply <= Constants.MAX_ATTO_REP, 'Genesis REP exceeds maximum supply');
			require(externalSupply >= burnedGenesisAttoRep, 'Genesis supply below burned REP');
			return externalSupply - burnedGenesisAttoRep;
		}
		if (universeId == 0) return grossGenesisAtForkAttoRep - burnedGenesisAttoRep;
		return _knownUniverse(universeId).reputationToken.getTotalTheoreticalSupply();
	}

	/// @notice Forks an unforked universe on an ended question, burning the fork threshold from the caller and crediting it to migration net of the burn haircut.
	function forkUniverse(uint256 universeId, uint256 questionId, uint256 maximumThresholdAttoRep) external {
		Universe storage universe = _knownUniverse(universeId);
		_requireForkable(universe, questionId);
		uint256 supplyAttoRep = getUniverseTheoreticalSupplyAttoRep(universeId);
		// Capture the external baseline before fork time switches supply reads.
		if (universeId == 0) grossGenesisAtForkAttoRep = supplyAttoRep + burnedGenesisAttoRep;
		universe.forkTime = block.timestamp;
		universe.forkQuestionId = questionId;
		// A zero threshold means a zero theoretical supply.
		uint256 thresholdAttoRep = _forkThresholdAttoRep(supplyAttoRep);
		require(thresholdAttoRep != 0, 'Fork threshold must be non-zero');
		require(thresholdAttoRep <= maximumThresholdAttoRep, 'Fork threshold exceeds maximum');
		_burnRep(universe.reputationToken, msg.sender, thresholdAttoRep);
		uint256 haircutAttoRep = thresholdAttoRep / forkBurnDivisor;
		uint256 creditAttoRep = thresholdAttoRep - haircutAttoRep;
		uint256 remainingAttoRep = supplyAttoRep - thresholdAttoRep;
		// The initiator's uncredited admission haircut is permanently absent from
		// every child. Later REP added to the migration balance still converts 1:1.
		childSupplyCapAttoRep[universeId] = supplyAttoRep - haircutAttoRep;
		migrationCredits[msg.sender][universeId].limitAttoRep = creditAttoRep;
		emit UniverseForked(msg.sender, universeId, questionId, block.timestamp, thresholdAttoRep, creditAttoRep, remainingAttoRep);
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
		emit RepBurned(msg.sender, universeId, amountAttoRep, getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	/// @dev Every REP burn goes through here, so it alone keeps the genesis supply accounting:
	/// all genesis supply reads subtract the same cumulative burn counter.
	function _burnRep(ReputationToken reputationToken, address migrator, uint256 amountAttoRep) private {
		// External genesis REP is retired by transfer; internal accounting tracks the burn.
		if (address(reputationToken) == address(genesisReputationToken)) {
			IERC20(address(reputationToken)).safeTransferFrom(migrator, Constants.BURN_ADDRESS, amountAttoRep);
			burnedGenesisAttoRep += amountAttoRep;
		} else {
			reputationToken.burn(migrator, amountAttoRep);
		}
	}

	function getChildUniverseId(uint256 universeId, uint256 outcomeIndex) public pure returns (uint256) {
		return UniverseIds.child(universeId, outcomeIndex);
	}

	/// @notice Returns the child universe id for a valid outcome of a forked universe, deploying the child universe and its REP token first if needed; callable by anyone.
	function ensureChild(uint256 universeId, uint256 outcomeIndex) public returns (uint256 childUniverseId) {
		childUniverseId = getChildUniverseId(universeId, outcomeIndex);
		// Zero is genesis. Never reuse a namespace belonging to another branch.
		require(childUniverseId != 0, 'Child universe conflicts with genesis');
		Universe storage existing = universes[childUniverseId];
		if (address(existing.reputationToken) != address(0)) {
			require(existing.parentUniverseId == universeId && existing.forkingOutcomeIndex == outcomeIndex, 'Child universe already assigned');
			return childUniverseId;
		}
		Universe storage universe = universes[universeId];
		require(universe.forkTime != 0, 'Universe has not forked, so child universes are unavailable');
		require(!zoltarQuestionData.isMalformedAnswerOption(universe.forkQuestionId, outcomeIndex), 'Malformed outcome index for the universe fork question');
		ReputationToken childReputationToken = new ReputationToken{ salt: bytes32(childUniverseId) }(address(this));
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
	function getDeployedChildUniverses(uint256 universeId, uint256 startIndex, uint256 count) external view returns (uint256[] memory outcomeIndexes, uint256[] memory childUniverseIds, Universe[] memory childUniverses) {
		_knownUniverse(universeId);
		uint256[] storage deployedOutcomeIndexes = deployedChildOutcomeIndexes[universeId];
		uint256 iterateUntil = Pagination.sliceEnd(startIndex, count, deployedOutcomeIndexes.length);
		uint256 resultLength = iterateUntil - startIndex;
		outcomeIndexes = new uint256[](resultLength);
		childUniverseIds = new uint256[](resultLength);
		childUniverses = new Universe[](resultLength);
		for (uint256 i = startIndex; i < iterateUntil; i++) {
			uint256 resultIndex = i - startIndex;
			uint256 childUniverseId = getChildUniverseId(universeId, deployedOutcomeIndexes[i]);
			outcomeIndexes[resultIndex] = deployedOutcomeIndexes[i];
			childUniverseIds[resultIndex] = childUniverseId;
			childUniverses[resultIndex] = universes[childUniverseId];
		}
	}

	/// @notice Burns the caller's REP in a forked universe and credits it 1:1 to the caller's migration balance.
	function addRepToMigrationBalance(uint256 universeId, uint256 amountAttoRep) public {
		Universe storage universe = universes[universeId];
		require(universe.forkTime != 0, 'Universe has not forked, so migration balance cannot be added');
		// Burning more than the theoretical supply reverts: a child balance never exceeds its
		// supply, and the post-fork genesis supply read underflows.
		_burnRep(universe.reputationToken, msg.sender, amountAttoRep);
		MigrationCredit storage migration = migrationCredits[msg.sender][universeId];
		migration.limitAttoRep += amountAttoRep;
		emit MigrationRepAdded(msg.sender, universeId, amountAttoRep, migration.limitAttoRep, getUniverseTheoreticalSupplyAttoRep(universeId));
	}

	/// @notice First burns `preparationAttoRep` of the caller's REP into the migration balance (when positive), then mints `amountAttoRep` of child REP to the caller in each selected outcome universe, capped per child by the caller's migration balance.
	function splitMigrationRep(uint256 universeId, uint256 amountAttoRep, uint256[] memory outcomeIndexes, uint256 preparationAttoRep) external {
		if (preparationAttoRep > 0) addRepToMigrationBalance(universeId, preparationAttoRep);
		require(universes[universeId].forkTime != 0, 'Universe has not forked, so migration REP cannot be split');
		require(amountAttoRep > 0, 'Split amount must be greater than zero');
		require(outcomeIndexes.length > 0, 'Select at least one outcome universe');
		MigrationCredit storage migration = migrationCredits[msg.sender][universeId];
		// Each occurrence mints the same amount. Repeated outcomes draw on
		// the same child's limit, while siblings each have the full credit.
		for (uint256 i = 0; i < outcomeIndexes.length; i++) {
			uint256 outcomeIndex = outcomeIndexes[i];
			uint256 childUniverseId = ensureChild(universeId, outcomeIndex);
			uint256 mintedAttoRep = migration.mintedByChildAttoRep[childUniverseId] + amountAttoRep;
			require(mintedAttoRep <= migration.limitAttoRep, 'Cannot migrate more than internal balance: requested child REP exceeds sender migration REP');
			migration.mintedByChildAttoRep[childUniverseId] = mintedAttoRep;
			universes[childUniverseId].reputationToken.mint(msg.sender, amountAttoRep);
			emit MigrationRepSplit(msg.sender, universeId, outcomeIndex, childUniverseId, amountAttoRep, mintedAttoRep);
		}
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
