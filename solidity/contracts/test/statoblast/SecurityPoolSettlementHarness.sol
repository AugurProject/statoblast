// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolCollateralCustody } from '../../statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol';

/// @dev Isolated custody tests supply their own authenticated clock and funding.
contract SecurityPoolSettlementHarness is SecurityPoolCollateralCustody {
	function mint(address questionLedger, uint256 cash, uint48 timestamp) external onlySecurityPool returns (uint256 shares, Snapshot memory snapshot) {
		return _mint(questionLedger, cash, timestamp);
	}
	function redeem(address questionLedger, address recipient, uint256 shares, uint48 timestamp) external onlySecurityPool returns (uint256 cashRawCollateral, Snapshot memory snapshot) {
		return _redeem(questionLedger, recipient, shares, timestamp);
	}
	/// @notice Quote at the last collateral state checkpoint, without projecting later fees.
	function redemptionValueAtCheckpoint(address questionLedger, uint256 shares) external view returns (uint256 rawCash) {
		(QuestionSource memory source, uint64 collateralStateId) = _question(questionLedger);
		(, , , uint48 checkpoint, , ) = claimLedger.totals(collateralStateId);
		(rawCash, ) = claimLedger.previewRedemption(collateralStateId, source.questionId, shares, checkpoint);
	}

	function checkpointQuestion(address questionLedger, uint48 timestamp) external onlySecurityPool returns (Snapshot memory snapshot) {
		return _checkpointQuestion(questionLedger, timestamp);
	}
	function replaceFeeStream(address questionLedger, uint128 rateRawCollateralPerSecond, uint48 end, uint48 timestamp) external onlySecurityPool returns (Snapshot memory snapshot) {
		return _replaceFeeStream(questionLedger, rateRawCollateralPerSecond, end, timestamp);
	}
	function scheduleFinality(address questionLedger, uint48 finalAfter, uint48 timestamp, uint256 resolutionFeeNumerator) external onlySecurityPool returns (Snapshot memory snapshot, uint256 resolutionFeeRawCollateral) {
		return _scheduleFinality(questionLedger, finalAfter, timestamp, resolutionFeeNumerator);
	}
	function checkpointUniverse(uint256 universeId, uint48 timestamp) external onlySecurityPool custodyLock returns (uint256 earnedFeesRawCollateral, uint256 demandRawCollateral) {
		uint64 collateralStateId = _collateralStateId(universeId);
		claimLedger.checkpointFees(collateralStateId, timestamp);
		(earnedFeesRawCollateral, demandRawCollateral, ) = _reserveCapitalFees(universeId, collateralStateId);
	}
	function reserveMatured(uint256 universeId, uint48 timestamp) external onlySecurityPool custodyLock {
		claimLedger.freezeMatured(_collateralStateId(universeId), timestamp);
	}
	function setFeesEnabled(uint256 universeId, bool enabled, uint48 timestamp) external onlySecurityPool returns (uint256 earnedFeesRawCollateral, uint256 demandRawCollateral) {
		return _setFeeMode(universeId, enabled, timestamp);
	}
}
