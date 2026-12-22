// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolRepairAuction } from '../securityPool/repair/SecurityPoolRepairAuction.sol';

/// @notice A security pool's per-universe clocks, branch readiness and fork state.
/// @dev Security pool time freezes at a universe's native fork and each child branch's
/// clock advances only once that branch is operational. Settlement, reporting and
/// finality use security pool time; native fee deadlines use blockchain time.
interface ISecurityPoolForkCoordinator {
	/// @dev A source remains Finalizable indefinitely. Each child activates independently.
	enum ForkPhase {
		Inactive,
		Operational,
		Choosing,
		Pricing,
		Recapitalizing,
		Finalizable
	}
	enum BranchStage {
		Unprepared,
		Prepared,
		Started,
		Active
	}
	struct ForkSchedule {
		ForkPhase phase;
		uint256 forkTime;
		uint256 choiceDeadline;
		uint256 pricingDeadline;
		uint256 activationDeadline;
	}
	/// @dev Stage describes entry from the parent, independent of this universe's own fork.
	/// An active origin has no incoming branch. Unprepared children have no parent binding.
	struct BranchStatus {
		BranchStage stage;
		uint256 parent;
		uint256 outcome;
		uint256 chosenPledgedAttoRep;
		uint256 chosenCommitment;
		uint256 parentCash;
		SecurityPoolRepairAuction repairAuction;
		uint48 inheritedTime;
		uint48 activatedAt;
		bool reportingOpen;
	}
	function getForkSchedule(uint256 universeId) external view returns (ForkSchedule memory);
	function getBranchStatus(uint256 universeId) external view returns (BranchStatus memory);
	function clocks(uint256 universeId) external view returns (uint48 inheritedTime, uint48 activatedAt, bool ready);
	function getForkChoiceDeadline(uint256 universeId) external view returns (uint256);
	function getForkPricingDeadline(uint256 universeId) external view returns (uint256);
	function getForkRecapitalizationDeadline(uint256 universeId) external view returns (uint256);
	function isReady(uint256 universeId) external view returns (bool);
	function isPriceReportingOpen(uint256 universeId) external view returns (bool);
	function securityPoolTime(uint256 universeId) external view returns (uint48);
	function forkSecurityPoolTime(uint256 universeId) external view returns (uint48);
	function securityPoolTimeForNative(uint256 universeId, uint48 timestamp) external view returns (uint48);
	function nativeTimeForSecurityPoolTime(uint256 universeId, uint48 timestamp) external view returns (uint48);
	function inheritedFixedOutcome(uint256 universeId, uint256 questionId) external view returns (bool fixedOutcome, uint256 outcome, uint48 finalAfter);
	function fixedQuestionFinalAfter(uint256 universeId, uint256 questionId) external view returns (uint48);
	function repairAuctions(uint256 universeId) external view returns (SecurityPoolRepairAuction);
	function repairAuctionExposure(uint256 universeId) external view returns (uint256 commitment, uint256 rep);

	/// @dev Security pool only.
	function activateOrigin() external;
	function ensureReady(uint256 universeId) external;
	function freeze(uint256 universeId) external;
}
