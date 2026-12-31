// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IQuestionLedger } from '../interfaces/IQuestionLedger.sol';
import { ISecurityPoolReporterLedger } from '../interfaces/ISecurityPoolReporterLedger.sol';
import { ISecurityPool } from '../interfaces/ISecurityPool.sol';

/// @dev One adapter for native game logic and security pool reporter custody. Every question
/// ledger clone is bound to its security pool at creation, so every game uses it.
library EscalationGameRepCustody {
	function securityPool(address questionLedger) internal view returns (address authority) {
		authority = address(IQuestionLedger(payable(questionLedger)).securityPool());
		require(authority != address(0), 'Reporter security pool required');
	}

	function ledger(address questionLedger) internal view returns (ISecurityPoolReporterLedger custody) {
		return _ledgerOf(securityPool(questionLedger));
	}

	function _ledgerOf(address authority) private view returns (ISecurityPoolReporterLedger custody) {
		address ledgerAddress = address(ISecurityPool(authority).reporters());
		require(ledgerAddress.code.length != 0, 'Security pool reporter ledger is missing');
		return ISecurityPoolReporterLedger(ledgerAddress);
	}

	function balance(address questionLedger) internal view returns (uint256) {
		return balance(ledger(questionLedger));
	}

	function balance(ISecurityPoolReporterLedger custody) internal view returns (uint256) {
		return custody.balanceOfGame(address(this));
	}

	/// @dev `authority` is the game's security pool and `finalAfter` is the game's deadline in security pool time.
	/// The question ledger already sent the REP to the reporter ledger, which checks that it arrived.
	function receiveDeposit(address authority, uint256 amountAttoRep, uint48 finalAfter) internal {
		_ledgerOf(authority).depositAndScheduleFinality(address(this), amountAttoRep, finalAfter);
	}

	function transfer(address questionLedger, address recipient, uint256 amountAttoRep) internal {
		if (amountAttoRep == 0) return;
		ledger(questionLedger).transferFromGame(address(this), recipient, amountAttoRep);
	}

	function burn(address questionLedger, uint256 amountAttoRep) internal {
		if (amountAttoRep == 0) return;
		burn(ledger(questionLedger), amountAttoRep);
	}

	function burn(ISecurityPoolReporterLedger custody, uint256 amountAttoRep) internal {
		custody.burnFromGame(address(this), amountAttoRep);
	}

	/// @dev `finalAfter` is the game's own deadline in security pool time, never rewritten, so the reporter and
	/// settlement ledgers hold exactly the game's deadline.
	function scheduleFinality(address questionLedger, uint48 finalAfter) internal {
		address authority = securityPool(questionLedger);
		_ledgerOf(authority).scheduleFinality(address(this), finalAfter);
		ISecurityPool(authority).onQuestionFinalityChanged(finalAfter);
	}

	/// @notice The current security pool time of `questionLedger`'s universe, the clock every game time uses.
	function securityPoolTime(address questionLedger) internal view returns (uint48) {
		return ISecurityPool(securityPool(questionLedger)).forkController().securityPoolTime(IQuestionLedger(payable(questionLedger)).universeId());
	}
}
