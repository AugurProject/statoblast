// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @notice Security pool question admission. Implementations may impose any onchain admission policy.
/// @dev Called with STATICCALL on registration and purchases, never on withdrawals, claims or fork migration.
interface ISecurityPoolQuestionAdmissionPolicy {
	function isQuestionAllowed(address securityPool, uint256 universeId, uint256 questionId) external view returns (bool);
}
