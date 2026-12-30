// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Test-only stand-in for any protocol contract a unit under test calls. It answers each call with a
/// scripted response and can run a scripted list of calls while one of its functions executes, which puts a
/// hostile or re-entering counterparty where canonical modules never re-enter.
contract ScriptedCallTarget {
	struct ScriptedCall {
		address target;
		uint256 value;
		bytes data;
	}

	mapping(bytes4 selector => bytes) private responses;
	mapping(bytes4 selector => ScriptedCall[]) private reentries;
	bytes4 private recordedSelector;
	/// @notice Calldata of the call `recordNext` waited for.
	bytes public recordedCall;
	/// @notice Whether the last call of a scripted list ran, whether it succeeded, and its revert string otherwise.
	bool public reentered;
	bool public reentrySucceeded;
	string public reentryRevertReason;

	/// @notice Every later call to `selector` returns `response`, whatever its arguments.
	function setResponse(bytes4 selector, bytes calldata response) external {
		responses[selector] = response;
	}

	/// @notice The next call to `selector` first makes `calls` in order. All but the last must succeed.
	function reenterOnce(bytes4 selector, ScriptedCall[] calldata calls) external {
		delete reentries[selector];
		for (uint256 index = 0; index < calls.length; index++) reentries[selector].push(calls[index]);
	}

	/// @notice Stores the calldata of the next call to `selector`, which must not be a static call.
	function recordNext(bytes4 selector) external {
		recordedSelector = selector;
	}

	/// @notice Calls `target` as this contract and forwards a revert.
	function execute(address target, bytes calldata callData) external payable returns (bytes memory result) {
		bool success;
		(success, result) = target.call{ value: msg.value }(callData);
		if (!success) _bubble(result);
	}

	receive() external payable {}

	fallback(bytes calldata callData) external payable returns (bytes memory) {
		if (msg.sig == recordedSelector) {
			recordedSelector = 0;
			recordedCall = callData;
		}
		if (reentries[msg.sig].length != 0) _reenter(msg.sig);
		return responses[msg.sig];
	}

	function _reenter(bytes4 selector) private {
		ScriptedCall[] memory calls = reentries[selector];
		delete reentries[selector];
		for (uint256 index = 0; index < calls.length; index++) {
			(bool success, bytes memory result) = calls[index].target.call{ value: calls[index].value }(calls[index].data);
			if (index + 1 == calls.length) {
				reentered = true;
				reentrySucceeded = success;
				if (!success) reentryRevertReason = this.decodeReason(result);
			} else if (!success) {
				_bubble(result);
			}
		}
	}

	/// @dev Skips the `Error(string)` selector. A revert without a string fails to decode, which stops the test.
	function decodeReason(bytes calldata result) external pure returns (string memory) {
		return abi.decode(result[4:], (string));
	}

	function _bubble(bytes memory result) private pure {
		assembly ('memory-safe') {
			revert(add(result, 32), mload(result))
		}
	}
}
