// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Plays the security pool a settlement clone binds: tests impersonate this address for the
/// pool's callbacks, and it names each universe's canonical underwriter ledger.
contract SettlementSecurityPoolStub {
	mapping(uint256 => address) public underwriterLedger;
	function setUnderwriterLedger(uint256 universeId, address ledger) external {
		underwriterLedger[universeId] = ledger;
	}
}
