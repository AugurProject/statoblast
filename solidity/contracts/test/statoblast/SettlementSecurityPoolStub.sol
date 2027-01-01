// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Names the universe and question that settlement reads from a question ledger.
contract SettlementQuestionLedgerStub {
	uint256 public immutable universeId;
	uint256 public immutable questionId;
	constructor(uint256 universe, uint256 question) {
		universeId = universe;
		questionId = question;
	}
}

/// @dev Plays the security pool a settlement clone binds, and that pool's factory: tests impersonate this address
/// for the pool's callbacks. It names each universe's canonical underwriter ledger and the pool's question ledgers.
contract SettlementSecurityPoolStub {
	mapping(uint256 => address) public underwriterLedger;
	/// @notice The factory's record of each question ledger's pool.
	mapping(address => address) public securityPoolOf;
	mapping(uint256 => mapping(uint256 => address)) public questionLedgerOf;
	function setUnderwriterLedger(uint256 universeId, address ledger) external {
		underwriterLedger[universeId] = ledger;
	}
	function factory() external view returns (address) {
		return address(this);
	}
	function createQuestionLedger(uint256 universeId, uint256 questionId) external {
		address questionLedger = address(new SettlementQuestionLedgerStub(universeId, questionId));
		questionLedgerOf[universeId][questionId] = questionLedger;
		securityPoolOf[questionLedger] = address(this);
	}
}
