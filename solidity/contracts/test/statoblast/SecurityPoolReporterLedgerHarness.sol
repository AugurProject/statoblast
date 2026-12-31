// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Zoltar } from '../../Zoltar.sol';
import { IERC20 } from '../../IERC20.sol';
import { SafeERC20Ops } from '../../SafeERC20Ops.sol';
import { SecurityPoolReporterLedger } from '../../statoblast/securityPool/reporting/SecurityPoolReporterLedger.sol';

/// @dev A deliberately narrow canonical pool/game context for reporter-ledger tests.
contract SecurityPoolReporterLedgerHarness {
	using SafeERC20Ops for IERC20;
	Zoltar public immutable zoltar;
	uint256 public immutable universeId;
	uint256 public immutable questionId;
	SecurityPoolReporterLedger public immutable ledger;

	constructor(Zoltar protocol, SecurityPoolReporterLedger custody, uint256 universe, uint256 question) {
		zoltar = protocol;
		ledger = custody;
		universeId = universe;
		questionId = question;
	}

	function questionLedger() external view returns (address) {
		return address(this);
	}
	function escalationGame() external view returns (address) {
		return address(this);
	}
	function repToken() external view returns (address) {
		return address(zoltar.getRepToken(universeId));
	}

	function deposit(uint256 amountAttoRep) external {
		IERC20 token = IERC20(address(zoltar.getRepToken(universeId)));
		token.safeTransferFrom(msg.sender, address(ledger), amountAttoRep);
		_credit(amountAttoRep);
	}

	function depositAndSchedule(uint256 amountAttoRep, uint48 finalAfter) external {
		IERC20(address(zoltar.getRepToken(universeId))).safeTransferFrom(msg.sender, address(ledger), amountAttoRep);
		ledger.depositAndScheduleFinality(address(this), amountAttoRep, finalAfter);
	}

	function creditUnfunded(uint256 amountAttoRep) external {
		_credit(amountAttoRep);
	}

	/// @dev Credit at the stored deadline, as the canonical game does when its finality is unchanged.
	function _credit(uint256 amountAttoRep) private {
		(SecurityPoolReporterLedger.Question memory state, ) = ledger.question(universeId, questionId);
		ledger.depositAndScheduleFinality(address(this), amountAttoRep, state.finalAfter);
	}

	function withdraw(address recipient, uint256 amountAttoRep) external {
		ledger.transferFromGame(address(this), recipient, amountAttoRep);
	}

	function burn(uint256 amountAttoRep) external {
		ledger.burnFromGame(address(this), amountAttoRep);
	}

	function schedule(uint48 finalAfter) external {
		ledger.scheduleFinality(address(this), finalAfter);
	}
}

contract SecurityPoolReporterAuthorityHarness {
	// All synthetic question slots belong to this pool, including those without a game yet.
	uint256 public constant originUniverseId = 0;

	function getQuestionLedger(uint256, uint256 universeId) external view returns (address) {
		require(universeId == originUniverseId, 'Expected origin lookup');
		return address(this);
	}

	/// @dev This harness is also its pool's factory. Every game harness is its own canonical question ledger.
	function factory() external view returns (address) {
		return address(this);
	}
	function securityPoolOf(address) external view returns (address) {
		return address(this);
	}

	Zoltar public immutable zoltar;
	address public immutable owner;
	constructor(Zoltar protocol) {
		zoltar = protocol;
		owner = msg.sender;
	}
	struct BranchClock {
		uint48 inherited;
		uint48 activation;
	}
	mapping(uint256 => BranchClock) private clocks;

	function setBranchClock(uint256 universeId, uint48 inherited, uint48 activation) external {
		require(msg.sender == owner, 'Only test owner');
		clocks[universeId] = BranchClock(inherited, activation);
	}

	function securityPoolTime(uint256 universeId) public view returns (uint48) {
		uint256 forkTime = zoltar.getForkTime(universeId);
		uint48 wall = uint48(forkTime == 0 ? block.timestamp : forkTime);
		BranchClock memory clock = clocks[universeId];
		if (clock.activation == 0) return wall;
		if (block.timestamp < clock.activation) return clock.inherited;
		return clock.inherited + 1 + (wall > clock.activation ? wall - clock.activation : 0);
	}
	/// @dev This harness is also the fork coordinator: it supplies the clock and makes fork-authority calls through `execute`.
	function forkController() external view returns (address) {
		return address(this);
	}
	function forkSecurityPoolTime(uint256 universeId) external view returns (uint48) {
		uint256 forkTime = zoltar.getForkTime(universeId);
		require(forkTime != 0, 'Universe has not forked');
		return securityPoolTime(universeId);
	}
	function execute(address target, bytes calldata callData) external returns (bytes memory result) {
		require(msg.sender == owner, 'Only test owner');
		(bool success, bytes memory data) = target.call(callData);
		if (!success)
			assembly ('memory-safe') {
				revert(add(data, 32), mload(data))
			}
		return data;
	}
}
