// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { DecimalStrings } from '../../DecimalStrings.sol';
import { UniverseIds } from '../../UniverseIds.sol';

import { Constants } from '../../Constants.sol';
import { TokenId } from './TokenId.sol';
import { Zoltar } from '../../Zoltar.sol';
import { IQuestionLedger, SystemState } from '../interfaces/IQuestionLedger.sol';
import { IQuestionForker } from '../interfaces/IQuestionForker.sol';
import { IShareToken } from '../interfaces/IShareToken.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';
import { ERC1155 } from './ERC1155.sol';
import { SecurityPoolCollateralCustody } from '../securityPool/settlement/SecurityPoolCollateralCustody.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';

/**
 * @title Share Token
 * @notice ERC1155 contract to hold all share token balances
 */
contract ShareToken is ERC1155, IShareToken {
	string public name;
	string public symbol;
	Zoltar public immutable zoltar;
	/// @notice The security pool factory that created this token, the only account that registers its question ledgers.
	address public immutable securityPoolFactory;
	/// @notice The canonical question ledger of each universe, the only account that mints or burns that universe's shares.
	mapping(uint256 => IQuestionLedger) public canonicalQuestionLedgerByUniverse;
	// Forked source shares remain as branch-independent entitlements. Once an
	// account materializes any branch, its source balance is locked so a transfer
	// cannot let both sender and receiver reproduce the same claim.
	// Source token ID -> target universe ID -> account -> shares already materialized, in attoShares.
	mapping(uint256 sourceTokenId => mapping(uint256 targetUniverseId => mapping(address holder => uint256 shares))) private migratedShareAmountAttoShares;
	// Source token ID -> account -> whether migration locked transfers of the source balance.
	mapping(uint256 sourceTokenId => mapping(address holder => bool)) public isSourceBalanceLocked;
	event Migrate(address indexed migrator, uint256 indexed fromId, uint256 indexed toId, uint256 amountAttoShares);

	constructor(address _securityPoolFactory, Zoltar _zoltar, uint256 questionId) {
		securityPoolFactory = _securityPoolFactory;
		zoltar = _zoltar;
		string memory questionIdString = DecimalStrings.toString(questionId);
		name = string.concat('Shares-', questionIdString);
		symbol = string.concat('SHARE-', questionIdString);
	}

	/// @notice Factory only, once per universe, in the transaction that creates `questionLedger`.
	function registerQuestionLedger(uint256 universeId, IQuestionLedger questionLedger) external {
		require(msg.sender == securityPoolFactory, 'ShareToken caller is not its security pool factory');
		require(address(canonicalQuestionLedgerByUniverse[universeId]) == address(0), 'ShareToken universe already has a canonical pool');
		canonicalQuestionLedgerByUniverse[universeId] = questionLedger;
	}

	function _requireCanonicalLedger(uint256 universeId, string memory reason) private view {
		require(address(canonicalQuestionLedgerByUniverse[universeId]) == msg.sender, reason);
	}

	function mintCompleteSets(uint256 _universeId, address _account, uint256 amountAttoShares) external {
		_requireCanonicalLedger(_universeId, 'ShareToken caller is not authorized to mint complete sets');
		require(amountAttoShares > 0, 'Exchange rate undefined');
		(uint256[] memory _tokenIds, uint256[] memory _values) = _completeSet(_universeId, amountAttoShares);
		_mintBatch(_account, _tokenIds, _values);
	}

	function burnCompleteSets(uint256 _universeId, address _owner, uint256 amountAttoShares) external {
		_requireCanonicalLedger(_universeId, 'ShareToken caller is not authorized to burn complete sets');
		(uint256[] memory _tokenIds, uint256[] memory _values) = _completeSet(_universeId, amountAttoShares);
		_burnBatch(_owner, _tokenIds, _values);
	}

	function _completeSet(uint256 _universeId, uint256 amountAttoShares) private pure returns (uint256[] memory _tokenIds, uint256[] memory _values) {
		_tokenIds = new uint256[](Constants.NUM_OUTCOMES);
		_values = new uint256[](Constants.NUM_OUTCOMES);
		for (uint8 i = 0; i < Constants.NUM_OUTCOMES; i++) {
			_tokenIds[i] = TokenId.getTokenId(_universeId, BinaryOutcomes.BinaryOutcome(i));
			_values[i] = amountAttoShares;
		}
	}

	function burnTokenId(uint256 universeId, BinaryOutcomes.BinaryOutcome outcome, address _owner) external returns (uint256 balanceAttoShares) {
		_requireCanonicalLedger(universeId, 'ShareToken caller is not authorized to burn this token id');
		uint256 tokenId = TokenId.getTokenId(universeId, outcome);
		balanceAttoShares = balanceOf(_owner, tokenId);
		_burn(_owner, tokenId, balanceAttoShares);
	}

	function balanceOfShares(uint256 _universeId, address _account) public view returns (uint256[3] memory balancesAttoShares) {
		balancesAttoShares[0] = balanceOf(_account, getTokenId(_universeId, BinaryOutcomes.BinaryOutcome.Invalid));
		balancesAttoShares[1] = balanceOf(_account, getTokenId(_universeId, BinaryOutcomes.BinaryOutcome.Yes));
		balancesAttoShares[2] = balanceOf(_account, getTokenId(_universeId, BinaryOutcomes.BinaryOutcome.No));
	}

	function getMigratedShareAmountAttoShares(uint256 fromId, uint256 targetUniverseId, address account) external view returns (uint256) {
		return migratedShareAmountAttoShares[fromId][targetUniverseId][account];
	}

	function getTokenId(uint256 _universeId, BinaryOutcomes.BinaryOutcome _outcome) public pure returns (uint256 _tokenId) {
		return TokenId.getTokenId(_universeId, _outcome);
	}

	function migrate(uint256 universeId, BinaryOutcomes.BinaryOutcome outcome, uint256[] calldata targetOutcomeIndexes) external {
		uint256 fromId = TokenId.getTokenId(universeId, outcome);
		require(zoltar.getForkTime(universeId) > 0, 'ShareToken universe has not forked, so shares cannot migrate');
		require(targetOutcomeIndexes.length > 0, 'ShareToken migration requires at least one target outcome');

		uint256 fromIdBalanceAttoShares = balanceOf(msg.sender, fromId);
		require(fromIdBalanceAttoShares > 0, 'ShareToken holder has no balance to migrate from the source token id');

		_validateMigrationTargets(universeId, targetOutcomeIndexes);
		(IQuestionLedger source, IQuestionForker forker) = _prepareMigrationSource(universeId);
		uint256[] memory destinations = _prepareDestinations(source, forker, universeId, targetOutcomeIndexes);
		_mintMigrationDeltas(fromId, outcome, fromIdBalanceAttoShares, destinations);
	}

	/// @dev Reject malformed, duplicate or unordered targets before changing any ledger.
	function _validateMigrationTargets(uint256 universeId, uint256[] calldata targetOutcomeIndexes) private view {
		(, uint256 questionId, , , ) = zoltar.universes(universeId);
		uint256 previousOutcomeIndex;
		for (uint256 i = 0; i < targetOutcomeIndexes.length; i++) {
			uint256 outcomeIndex = targetOutcomeIndexes[i];
			require(!zoltar.zoltarQuestionData().isMalformedAnswerOption(questionId, outcomeIndex), 'ShareToken target outcome is malformed for the fork question');
			if (i > 0) require(outcomeIndex > previousOutcomeIndex, 'ShareToken target outcomes must be provided in strictly increasing order');
			previousOutcomeIndex = outcomeIndex;
		}
	}

	function _prepareMigrationSource(uint256 universeId) private returns (IQuestionLedger sourcePool, IQuestionForker forker) {
		sourcePool = canonicalQuestionLedgerByUniverse[universeId];
		require(address(sourcePool) != address(0x0), 'ShareToken source universe is missing a canonical pool');
		// A question whose claims became final before the fork settles in this
		// universe. A ledger that was never activated there reports no outcome, so
		// finality is read from the settlement schedule.
		require(isForkMigrationEligible(universeId), 'ShareToken question finalized before fork');
		forker = IQuestionForker(sourcePool.questionForker());
		// A source ledger that was prepared but never activated before its universe
		// forked enters fork mode the same way an operational one does.
		if (sourcePool.systemState() != SystemState.PoolForked) forker.initiateQuestionLedgerFork(sourcePool);
		require(sourcePool.systemState() == SystemState.PoolForked, 'ShareToken source pool cannot migrate');
	}

	/// @dev Resolve every child before the first ERC-1155 receiver callback.
	/// Only a single-target migration may create a missing child.
	function _prepareDestinations(IQuestionLedger sourcePool, IQuestionForker forker, uint256 universeId, uint256[] calldata targetOutcomeIndexes) private returns (uint256[] memory targetUniverseIds) {
		targetUniverseIds = new uint256[](targetOutcomeIndexes.length);
		for (uint256 i = 0; i < targetOutcomeIndexes.length; i++) {
			uint256 outcomeIndex = targetOutcomeIndexes[i];
			uint256 targetUniverseId = UniverseIds.child(universeId, outcomeIndex);
			IQuestionLedger targetPool = canonicalQuestionLedgerByUniverse[targetUniverseId];
			if (address(targetPool) == address(0x0)) {
				require(targetOutcomeIndexes.length == 1, 'ShareToken bulk migration requires canonical child pools');
				// Activating a branch together with materializing its question can exceed the
				// per-transaction gas cap, so migration only materializes into an active branch.
				// The branch steps are separate permissionless coordinator transactions.
				require(sourcePool.securityPool().forkController().isReady(targetUniverseId), 'Fork branch not active: run prepareBranch, startBranch and activateBranch first');
				forker.materialize(sourcePool, targetUniverseId, false);
				targetPool = canonicalQuestionLedgerByUniverse[targetUniverseId];
			}
			require(address(targetPool) != address(0x0), 'ShareToken destination is missing a canonical child pool');
			targetUniverseIds[i] = targetUniverseId;
		}
	}

	/// @dev Record each child's migrated balance and lock the source before minting.
	/// A callback cannot migrate the same shares again to that child.
	function _mintMigrationDeltas(uint256 fromId, BinaryOutcomes.BinaryOutcome outcome, uint256 fromIdBalanceAttoShares, uint256[] memory targetUniverseIds) private {
		bool migratedAnyShares;
		for (uint256 i = 0; i < targetUniverseIds.length; i++) {
			uint256 targetUniverseId = targetUniverseIds[i];
			uint256 alreadyMigratedAttoShares = migratedShareAmountAttoShares[fromId][targetUniverseId][msg.sender];
			require(alreadyMigratedAttoShares <= fromIdBalanceAttoShares, 'ShareToken migrated amount exceeds source balance');
			uint256 amountAttoShares = fromIdBalanceAttoShares - alreadyMigratedAttoShares;
			if (amountAttoShares == 0) continue;
			migratedShareAmountAttoShares[fromId][targetUniverseId][msg.sender] = fromIdBalanceAttoShares;
			isSourceBalanceLocked[fromId][msg.sender] = true;
			migratedAnyShares = true;
			uint256 toId = TokenId.getTokenId(targetUniverseId, outcome);
			_mint(msg.sender, toId, amountAttoShares);
			emit Migrate(msg.sender, fromId, toId, amountAttoShares);
		}
		require(migratedAnyShares, 'ShareToken has no new shares to migrate');
	}

	/// @notice Whether the canonical source's universe forked while the question was live, so its shares migrate to children.
	/// Claims that were final before the fork keep ordinary redemption in the source.
	function isForkMigrationEligible(uint256 sourceUniverse) public view returns (bool) {
		IQuestionLedger source = canonicalQuestionLedgerByUniverse[sourceUniverse];
		if (address(source) == address(0) || zoltar.getForkTime(sourceUniverse) == 0) return false;
		ISecurityPool securityPool = source.securityPool();
		SecurityPoolCollateralCustody settlement = securityPool.collateralCustody();
		return settlement.claimLedger().isLiveAtFork(settlement.collateralStateIds(sourceUniverse), source.questionId(), securityPool.forkController().forkSecurityPoolTime(sourceUniverse));
	}

	/// @dev Migration locks transfers, never burns.
	function _requireTransferable(address from, uint256 id) private view {
		require(!isSourceBalanceLocked[id][from], 'ShareToken migrated source balance is locked');
	}

	function _internalTransferFrom(address from, address to, uint256 id, uint256 value, bytes memory data) internal override {
		_requireTransferable(from, id);
		super._internalTransferFrom(from, to, id, value, data);
	}

	function _internalBatchTransferFrom(address from, address to, uint256[] memory ids, uint256[] memory values, bytes memory data) internal override {
		for (uint256 i; i < ids.length; i++) _requireTransferable(from, ids[i]);
		super._internalBatchTransferFrom(from, to, ids, values, data);
	}
}
