// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @dev Collateral that makes one scripted call before its next `transfer` moves balances, as a
/// hook-invoking token would. The security model excludes such collateral, so it only probes reentrancy guards.
contract HookedCollateralToken {
	string public constant name = 'Hooked collateral';
	string public constant symbol = 'HOOK';
	uint8 public constant decimals = 18;
	uint256 public totalSupply;
	mapping(address => uint256) public balanceOf;
	mapping(address => mapping(address => uint256)) public allowance;
	address private hookTarget;
	bytes private hookData;
	bool public hookCalled;
	/// @notice The hook call's revert string, or empty when it succeeded.
	string public hookRevertReason;
	event Transfer(address indexed from, address indexed to, uint256 amount);
	event Approval(address indexed owner, address indexed spender, uint256 amount);

	function mint(address to, uint256 amount) external {
		balanceOf[to] += amount;
		totalSupply += amount;
		emit Transfer(address(0), to, amount);
	}

	function callOnNextTransfer(address target, bytes calldata data) external {
		hookTarget = target;
		hookData = data;
	}

	function approve(address spender, uint256 amount) external returns (bool) {
		allowance[msg.sender][spender] = amount;
		emit Approval(msg.sender, spender, amount);
		return true;
	}

	function transfer(address to, uint256 amount) external returns (bool) {
		address target = hookTarget;
		if (target != address(0)) {
			hookTarget = address(0);
			hookCalled = true;
			(bool success, bytes memory result) = target.call(hookData);
			if (!success) hookRevertReason = this.decodeReason(result);
		}
		_transfer(msg.sender, to, amount);
		return true;
	}

	/// @dev Skips the `Error(string)` selector.
	function decodeReason(bytes calldata result) external pure returns (string memory) {
		return abi.decode(result[4:], (string));
	}

	function transferFrom(address from, address to, uint256 amount) external returns (bool) {
		if (allowance[from][msg.sender] != type(uint256).max) allowance[from][msg.sender] -= amount;
		_transfer(from, to, amount);
		return true;
	}

	function _transfer(address from, address to, uint256 amount) private {
		balanceOf[from] -= amount;
		balanceOf[to] += amount;
		emit Transfer(from, to, amount);
	}
}
