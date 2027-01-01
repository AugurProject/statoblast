// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Static ABI layout appended to each QuestionLedger clone.
library QuestionLedgerBindings {
	struct Config {
		address securityPool;
		address parent;
		address shareToken;
		address repToken;
		uint256 universeId;
		uint256 questionId;
	}

	// Getter offsets mirror Config in ABI words.
	uint256 internal constant WORDS = 6;
	uint256 internal constant SECURITY_POOL = 0;
	uint256 internal constant PARENT = 1;
	uint256 internal constant SHARE_TOKEN = 2;
	uint256 internal constant REP_TOKEN = 3;
	uint256 internal constant UNIVERSE_ID = 4;
	uint256 internal constant QUESTION_ID = 5;
}
