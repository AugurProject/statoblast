// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';
import { SecurityPoolUtils } from '../SecurityPoolUtils.sol';

/// @notice How the branches of a fork share the parent's collateral.
/// @dev All amounts are raw collateral. Results round down, so the branches together never carry more than `cash`.
library SecurityPoolForkSplitMath {
	/// @notice Without a confirmed branch, commitment that chose a branch carries unchosen commitment's collateral only
	/// while all the collateral it carries stays within this share of the REP the security multiplier requires behind it.
	/// @dev Choosing a false branch forfeits that REP to move the collateral, so this share leaves a 40% fall in the
	/// REP price before it pays. It never reduces the commitment's own share of the collateral, up to that commitment.
	uint256 internal constant CARRIED_COLLATERAL_LIMIT_BPS = 6_000;
	/// @notice Commitment on other branches that one unit of commitment on the confirmed branch cancels. It matches the
	/// oracle's 80% confirmation price: 20% of the commitment that chose is enough to take everything from the others.
	uint256 internal constant CANCELLED_PER_CONFIRMED = 4;

	/// @dev `commitment` is the parent's whole commitment and `chosen` the part that chose any branch.
	struct Fork {
		uint256 cash;
		uint256 commitment;
		uint256 chosen;
		uint256 securityMultiplierBps;
	}

	/// @notice Collateral a branch chosen with `branchChosen` carries when the market confirmed no branch.
	function unconfirmedCash(Fork memory fork, uint256 branchChosen) internal pure returns (uint256) {
		if (branchChosen == 0) return 0;
		uint256 ownShare = Math.mulDiv(fork.cash, branchChosen, fork.commitment);
		// A child can hold more collateral than commitment. A contested branch then moves at most its commitment (or the
		// limit). The excess returns as the branch outweighs all others by more than four to one.
		if (ownShare > branchChosen) ownShare = branchChosen + Math.mulDiv(ownShare - branchChosen, Math.saturatingSub(branchChosen, CANCELLED_PER_CONFIRMED * (fork.chosen - branchChosen)), branchChosen);
		uint256 chosenShare = Math.mulDiv(fork.cash, branchChosen, fork.chosen);
		uint256 limit = Math.mulDiv(branchChosen, fork.securityMultiplierBps * CARRIED_COLLATERAL_LIMIT_BPS, SecurityPoolUtils.BPS_DENOMINATOR * SecurityPoolUtils.BPS_DENOMINATOR);
		return Math.min(chosenShare, Math.max(ownShare, limit));
	}

	/// @notice Collateral the confirmed branch carries: up to the multiplier times its commitment, which a fully backed
	/// position gives up in REP value when the confirmation is false.
	function confirmedCash(Fork memory fork, uint256 confirmedChosen) internal pure returns (uint256) {
		uint256 reach = Math.mulDiv(confirmedChosen, fork.securityMultiplierBps, SecurityPoolUtils.BPS_DENOMINATOR);
		return Math.min(fork.cash, Math.max(unconfirmedCash(fork, confirmedChosen), reach));
	}

	/// @notice Collateral any other branch keeps once a branch is confirmed: a share of what that branch leaves, less the
	/// commitment it cancels.
	function opposingCash(Fork memory fork, uint256 branchChosen, uint256 confirmedChosen) internal pure returns (uint256) {
		if (branchChosen == 0) return 0;
		uint256 opposing = fork.chosen - confirmedChosen;
		uint256 kept = Math.mulDiv(unconfirmedCash(fork, branchChosen), Math.saturatingSub(opposing, CANCELLED_PER_CONFIRMED * confirmedChosen), opposing);
		return Math.min(kept, Math.mulDiv(fork.cash - confirmedCash(fork, confirmedChosen), branchChosen, opposing));
	}
}
