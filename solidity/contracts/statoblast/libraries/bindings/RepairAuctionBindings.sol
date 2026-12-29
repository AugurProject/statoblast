// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Static ABI layout appended to each SecurityPoolRepairAuction clone.
library RepairAuctionBindings {
	struct Config {
		address forkAuthority;
		address securityPool;
		uint256 universeId;
		uint256 closesAt;
		uint256 inventoryAttoRep;
		uint256 shortfallRawCollateral;
		address capital;
		address collateralToken;
		uint256 minimumLotRawCollateral;
		uint256 minimumRepPerCollateral;
		uint256 repGrid;
	}

	// Getter offsets mirror Config in ABI words.
	uint256 internal constant WORDS = 11;
	uint256 internal constant FORK_AUTHORITY = 0;
	uint256 internal constant SECURITY_POOL = 1;
	uint256 internal constant UNIVERSE_ID = 2;
	uint256 internal constant CLOSES_AT = 3;
	uint256 internal constant INVENTORY_ATTO_REP = 4;
	uint256 internal constant SHORTFALL_ATTO_ETH = 5;
	uint256 internal constant CAPITAL = 6;
	uint256 internal constant COLLATERAL_TOKEN = 7;
	uint256 internal constant MINIMUM_LOT_ATTO_ETH = 8;
	uint256 internal constant MINIMUM_REP_PER_COLLATERAL = 9;
	uint256 internal constant REP_GRID = 10;
}
