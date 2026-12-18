// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Static ABI layout appended to each QuestionLedger clone.
library QuestionLedgerBindings {
	struct Config {
		address securityPool;
		address parent;
		address shareToken;
		address priceFeed;
		address repToken;
		uint248 universeId;
		uint256 questionId;
		uint256 statoblastSecurityMultiplierBps;
	}

	// Getter offsets mirror Config in ABI words.
	uint256 internal constant WORDS = 8;
	uint256 internal constant SECURITY_POOL = 0;
	uint256 internal constant PARENT = 1;
	uint256 internal constant SHARE_TOKEN = 2;
	uint256 internal constant PRICE_FEED = 3;
	uint256 internal constant REP_TOKEN = 4;
	uint256 internal constant UNIVERSE_ID = 5;
	uint256 internal constant QUESTION_ID = 6;
	uint256 internal constant STATOBLAST_SECURITY_MULTIPLIER_BPS = 7;
}
