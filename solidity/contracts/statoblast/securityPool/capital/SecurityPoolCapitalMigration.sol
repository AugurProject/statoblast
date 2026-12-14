// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolCapitalState } from './SecurityPoolCapitalState.sol';
import { SecurityPoolCommitmentIndex } from '../commitments/SecurityPoolCommitmentIndex.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';
import { maximumHealthyPriceOf } from './SecurityPoolCapitalMath.sol';

/// @dev Compiled into capital custody. The coordinator moves position records
/// during choice, then funds the child before closing its import window.
abstract contract SecurityPoolCapitalMigration is SecurityPoolCapitalState {
	function _requireInitialized() internal view virtual;

	modifier onlyForkAuthority() {
		_requireInitialized();
		require(msg.sender == securityPool() || msg.sender == forkAuthority(), 'Only fork authority');
		_;
	}

	/// @notice Export one owner's active backing and retirement intent exactly once.
	function exportChoice(address owner) external onlyForkAuthority returns (ChoicePosition memory choice, uint256 target) {
		require(frozen && !owners[owner].exported, 'Fork choice unavailable');
		require(owners[owner].unclaimedRepairAuctionBids == 0, 'Claim repair auction bids before choosing');
		_settleOwner(owner);
		Owner storage account = owners[owner].account;
		uint96 id = account.positionId;
		if (id != 0) {
			SecurityPoolCommitmentIndex.Account memory position = commitmentIndex.accountOf(id);
			uint96 batch;
			if (position.batch != 0) batch = position.batch == commitmentIndex.currentBatch() ? 1 : 2;
			choice = ChoicePosition({rep: position.rep, commitment: position.commitment, batch: batch, remainingCommitment: position.remainingCommitment, retirementOrder: commitmentIndex.retirementOrder(id)});
		}
		owners[owner].exported = true;
		target = _target(account);
	}

	/// @dev The index accepts imports only on a fresh index, before any position
	/// or earlier import, and opens and seals them together with `importing`.
	function beginForkImport() external onlyForkAuthority {
		importing = true;
		commitmentIndex.initCohorts(1, 2);
	}

	function importChoice(address owner, ChoicePosition calldata position, uint256 target) external onlyForkAuthority {
		require(importing && target >= SecurityPoolUtils.BPS_DENOMINATOR, 'Fork import unavailable');
		Owner storage account = owners[owner].account;
		require(account.positionId == 0 && account.freeAttoRep == 0, 'Owner already imported');
		account.targetHealthFactorBps = target;
		require(position.commitment != 0 && position.rep != 0, 'Empty fork choice');
		uint96 id = commitmentIndex.importPosition(owner, position.rep, position.commitment, maximumHealthyPriceOf(position.rep, position.commitment, securityMultiplierBps()), position.batch, position.remainingCommitment, position.retirementOrder);
		account.positionId = id;
	}

	function finishForkImport(uint256 fundedDemand) external onlyForkAuthority {
		(uint256 pledged, ) = commitmentIndex.totals();
		require(repToken().balanceOf(address(this)) >= pledged + totalFreeAttoRep + retirementCashAttoRep, 'Fork principal unfunded');
		commitmentIndex.sealImports();
		importing = false;
		demandAttoEth = fundedDemand;
		if (isPriceValid()) commitmentIndex.observeHealthy(liquidationPrice);
	}
}
