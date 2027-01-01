// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { CollateralTestToken } from './CollateralTestToken.sol';

/// @dev Collateral that calls back during a transfer, as a token with transfer hooks would. It keeps what the nested call reverted with.
contract ReentrantAuctionToken is CollateralTestToken {
	address private target;
	bytes private nestedCall;
	bytes public nestedRevert;
	uint256 public nestedCalls;

	constructor() CollateralTestToken(18) {}

	function arm(address contractToCall, bytes calldata data) external {
		target = contractToCall;
		nestedCall = data;
		delete nestedRevert;
		nestedCalls = 0;
	}

	function _beforeTransfer() internal override {
		if (target == address(0)) return;
		address callee = target;
		target = address(0);
		nestedCalls += 1;
		(bool succeeded, bytes memory result) = callee.call(nestedCall);
		if (!succeeded) nestedRevert = result;
	}
}
