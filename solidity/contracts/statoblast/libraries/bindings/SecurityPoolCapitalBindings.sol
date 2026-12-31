// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Canonical static ABI layout appended to every underwriter ledger clone.
/// The underwriter operations delegate reads the same bindings in the ledger's context.
library SecurityPoolCapitalBindings {
	struct Config {
		uint256 universeId;
		address repToken;
		address securityPool;
		address zoltar;
		uint256 securityMultiplierBps;
		uint256 minimumCommitmentRawCollateral;
		address underwriterOperationsDelegate;
		address settlement;
		address forkAuthority;
	}

	// Field indices mirror Config; compiler-schema and production getter tests pin the layout.
	uint256 internal constant WORDS = 9;
	uint256 internal constant UNIVERSE_ID = 0;
	uint256 internal constant REP_TOKEN = 1;
	uint256 internal constant SECURITY_POOL = 2;
	uint256 internal constant ZOLTAR = 3;
	uint256 internal constant SECURITY_MULTIPLIER_BPS = 4;
	uint256 internal constant MINIMUM_COMMITMENT_RAW_COLLATERAL = 5;
	uint256 internal constant UNDERWRITER_OPERATIONS_DELEGATE = 6;
	uint256 internal constant SETTLEMENT = 7;
	uint256 internal constant FORK_AUTHORITY = 8;
}
