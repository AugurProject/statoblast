// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { BinaryOutcomes } from '../../statoblast/libraries/BinaryOutcomes.sol';

interface IShareTokenSupply {
	function mintCompleteSets(uint256 universeId, address account, uint256 amountAttoShares) external;
	function burnCompleteSets(uint256 universeId, address account, uint256 amountAttoShares) external;
	function burnTokenId(uint256 universe, BinaryOutcomes.BinaryOutcome outcome, address account) external returns (uint256);
}

/// @dev Minimal canonical token namespace for share migration tests. It also stands in for the security
/// pool, its settlement and its fork coordinator unless `authority` is a contract.
contract ShareTokenMigrationTestPool {
	address public immutable shareToken;
	uint256 public immutable universeId;
	address public immutable parent;
	address private immutable authority;
	constructor(address token, uint256 universe, address source, address poolAuthority) {
		shareToken = token;
		universeId = universe;
		parent = source;
		authority = poolAuthority;
	}
	function securityPool() external view returns (address) {
		return authority.code.length == 0 ? address(this) : authority;
	}
	function forkController() external view returns (address) {
		return authority.code.length == 0 ? address(this) : authority;
	}
	/// @dev Supply changes in this pool's universe, which only its share token's canonical ledger may make.
	function mintCompleteSets(address account, uint256 amountAttoShares) external {
		IShareTokenSupply(shareToken).mintCompleteSets(universeId, account, amountAttoShares);
	}
	function burnCompleteSets(address account, uint256 amountAttoShares) external {
		IShareTokenSupply(shareToken).burnCompleteSets(universeId, account, amountAttoShares);
	}
	function burnTokenId(BinaryOutcomes.BinaryOutcome outcome, address account) external returns (uint256) {
		return IShareTokenSupply(shareToken).burnTokenId(universeId, outcome, account);
	}
	function collateralCustody() external view returns (address) {
		return address(this);
	}
	function claimLedger() external view returns (address) {
		return address(this);
	}
	function questionId() external pure returns (uint256) {
		return 1;
	}
	function collateralStateIds(uint256) external pure returns (uint64) {
		return 1;
	}
	function forkSecurityPoolTime(uint256) external pure returns (uint48) {
		return 0;
	}
	function isLiveAtFork(uint64, uint256, uint48) external pure returns (bool) {
		return true;
	}
	function questionForker() external view returns (address) {
		return address(this);
	}
	function systemState() external pure returns (uint8) {
		return 1;
	}
}
