// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IERC20 } from '../../IERC20.sol';
import { SafeERC20Ops } from '../../SafeERC20Ops.sol';
import { Zoltar } from '../../Zoltar.sol';
import { OpenOracle } from '../openOracle/OpenOracle.sol';
import { OPEN_ORACLE_FLAG_TIME_TYPE, OPEN_ORACLE_FLAG_TRACK_DISPUTES, OPEN_ORACLE_FLAG_STORE_ALL } from './OraclePriceTypes.sol';

/// @notice Decides once per Zoltar fork, for every security pool, whether the market has confirmed one branch.
/// @dev Reports quote branch REP directly in parent REP. One parent REP can be migrated into one REP of every branch,
/// so branch values together cannot stay above parent REP. A branch worth 80% of it leaves at most 20% for all others.
/// The contract holds no funds between transactions and nobody controls it. "Not confirmed" is a normal result.
contract ForkBranchOracle {
	using SafeERC20Ops for IERC20;

	/// @notice Pricing opens this long after the fork, when owner choices in pools that were active at the fork close.
	uint256 public constant PRICING_OPENS_AFTER_FORK = 7 weeks;
	uint256 public constant PRICING_TIME = 1 weeks;
	/// @notice Nothing is confirmed unless some branch gets its first accepted price at least this long before the end.
	uint256 public constant MINIMUM_PRICED_TIME = 72 hours;
	/// @notice A price of at least this share of parent REP counts towards confirming a branch.
	uint256 public constant CONFIRMATION_BPS = 8_000;
	uint256 private constant BPS_DENOMINATOR = 10_000;
	/// @notice A report opens with the branch's theoretical REP supply divided by this. Fixing the branch side keeps a
	/// truthful price of a nearly worthless branch affordable.
	uint256 public constant REPORT_SUPPLY_DIVISOR = 2_000;
	uint48 private constant SETTLEMENT_SECONDS = 480;
	uint128 private constant ESCALATION_HALT_MULTIPLIER = 10;
	/// @dev One percent, in OpenOracle's 1e7 precision.
	uint24 private constant REPORTER_FEE = 100_000;
	/// @dev Each dispute raises the report by 15%, in OpenOracle's percent units.
	uint16 private constant DISPUTE_MULTIPLIER = 115;
	uint32 private constant CALLBACK_GAS = 400_000;
	/// @dev Allowance for entering the callback before its gas check runs.
	uint256 private constant CALLBACK_ENTRY_GAS_MARGIN = 100_000;

	/// @dev `confirmingSeconds` excludes the time since `acceptedAt`, during which the last price still stands.
	struct BranchPrice {
		uint48 reportedAt;
		uint48 acceptedAt;
		uint48 confirmingSeconds;
		bool confirming;
		bool confirmed;
	}

	/// @dev `firstAcceptedAt` starts one clock for all branches, so a branch cannot be confirmed by appearing late.
	/// `confirmedIds` is the XOR of the confirmed branches' ids: exactly the id when there is one.
	struct ForkResult {
		uint256 firstAcceptedAt;
		uint256 confirmedCount;
		uint256 confirmedIds;
	}

	struct BranchReport {
		uint256 parent;
		uint256 branch;
	}

	Zoltar public immutable zoltar;
	OpenOracle public immutable openOracle;
	mapping(uint256 branch => BranchPrice) public branchPrices;
	mapping(uint256 parent => ForkResult) public forkResults;
	mapping(uint256 reportId => BranchReport) public branchReports;

	event BranchReportOpened(uint256 indexed reportId, uint256 indexed parent, uint256 indexed branch);
	event BranchPriceAccepted(uint256 indexed reportId, uint256 indexed branch, uint256 branchAttoRep, uint256 parentAttoRep, bool confirming);

	constructor(Zoltar _zoltar, OpenOracle _openOracle) {
		zoltar = _zoltar;
		openOracle = _openOracle;
	}

	/// @notice The time from which the fork's result is final.
	function pricingEnds(uint256 parent) public view returns (uint256) {
		uint256 forkTime = zoltar.getForkTime(parent);
		require(forkTime != 0, 'Universe has not forked');
		return forkTime + PRICING_OPENS_AFTER_FORK + PRICING_TIME;
	}

	/// @notice The branch REP every report of `branch` opens with.
	function reportBranchAttoRep(uint256 branch) public view returns (uint128) {
		uint256 amount = zoltar.getUniverseTheoreticalSupplyAttoRep(branch) / REPORT_SUPPLY_DIVISOR;
		require(amount != 0 && amount <= type(uint128).max / ESCALATION_HALT_MULTIPLIER, 'Branch supply unsupported');
		return uint128(amount);
	}

	/// @notice Offer to trade the fixed amount of branch REP against `parentAttoRep`. The caller funds both sides,
	/// attaches the settler reward, and OpenOracle returns the funding.
	/// @dev Several reports of one branch may run at once, so stalling one does not stop pricing.
	function report(uint256 parent, uint256 outcome, uint128 parentAttoRep) external payable returns (uint256 reportId) {
		uint256 end = pricingEnds(parent);
		require(block.timestamp >= end - PRICING_TIME && block.timestamp < end, 'Branch pricing closed');
		require(msg.value <= type(uint96).max, 'Settler reward too large');
		uint256 branch = zoltar.ensureChild(parent, outcome);
		uint128 branchAttoRep = reportBranchAttoRep(branch);
		IERC20 branchRep = IERC20(address(zoltar.getRepToken(branch)));
		IERC20 parentRep = IERC20(address(zoltar.getRepToken(parent)));
		branchRep.safeTransferFrom(msg.sender, address(this), branchAttoRep);
		parentRep.safeTransferFrom(msg.sender, address(this), parentAttoRep);
		branchRep.safeApprove(address(openOracle), branchAttoRep);
		parentRep.safeApprove(address(openOracle), parentAttoRep);
		OpenOracle.OracleGame memory game;
		game.currentAmount1 = branchAttoRep;
		game.currentAmount2 = parentAttoRep;
		game.currentReporter = msg.sender;
		game.token1 = address(branchRep);
		game.token2 = address(parentRep);
		game.settlementTime = SETTLEMENT_SECONDS;
		game.escalationHalt = branchAttoRep * ESCALATION_HALT_MULTIPLIER;
		game.settlerReward = uint96(msg.value);
		game.feePercentage = REPORTER_FEE;
		game.multiplier = DISPUTE_MULTIPLIER;
		game.callbackContract = address(this);
		game.callbackGasLimit = CALLBACK_GAS;
		game.flags = OPEN_ORACLE_FLAG_TIME_TYPE | OPEN_ORACLE_FLAG_TRACK_DISPUTES | OPEN_ORACLE_FLAG_STORE_ALL;
		reportId = openOracle.report{ value: msg.value }(game, false, false, OpenOracle.TimingBoundaries({ blockNumber: 0, blockNumberBound: 0, blockTimestamp: 0, blockTimestampBound: 0 }));
		branchReports[reportId] = BranchReport({ parent: parent, branch: branch });
		emit BranchReportOpened(reportId, parent, branch);
	}

	/// @dev Assume every accepted price stands until the end, and correct that when the next one arrives. The result is
	/// therefore final when pricing ends, without a closing transaction or any stored price list.
	function openOracleCallback(uint256 reportId, uint256 branchAttoRep, uint256 parentAttoRep, uint256, address, address) external {
		// An under-funded settlement must fail, not stand without its price. See `SharedPoolReportCallback`.
		if (gasleft() < CALLBACK_GAS - CALLBACK_ENTRY_GAS_MARGIN) {
			assembly ('memory-safe') {
				invalid()
			}
		}
		require(msg.sender == address(openOracle), 'Callback not from OpenOracle');
		BranchReport memory reported = branchReports[reportId];
		require(reported.branch != 0, 'Unknown branch report');
		uint256 end = pricingEnds(reported.parent);
		if (block.timestamp >= end) return;
		(, , , uint48 reportedAt, , , , , , , , , , , , , , , , ) = openOracle.storedGame(reportId);
		BranchPrice memory price = branchPrices[reported.branch];
		bool confirming = parentAttoRep * BPS_DENOMINATOR >= branchAttoRep * CONFIRMATION_BPS;
		// A report settled late must not replace a newer price. Of two reports of equal age, the one that does not
		// confirm wins, whatever the settlement order.
		if (reportedAt < price.reportedAt || (reportedAt == price.reportedAt && confirming)) return;
		ForkResult storage result = forkResults[reported.parent];
		if (result.firstAcceptedAt == 0) {
			if (block.timestamp + MINIMUM_PRICED_TIME > end) return;
			result.firstAcceptedAt = block.timestamp;
		}
		if (price.confirming) price.confirmingSeconds += uint48(block.timestamp) - price.acceptedAt;
		price.reportedAt = reportedAt;
		price.acceptedAt = uint48(block.timestamp);
		price.confirming = confirming;
		uint256 projectedSeconds = price.confirmingSeconds + (confirming ? end - block.timestamp : 0);
		bool confirmed = projectedSeconds * 2 > end - result.firstAcceptedAt;
		if (confirmed != price.confirmed) {
			price.confirmed = confirmed;
			result.confirmedCount = confirmed ? result.confirmedCount + 1 : result.confirmedCount - 1;
			result.confirmedIds ^= reported.branch;
		}
		branchPrices[reported.branch] = price;
		emit BranchPriceAccepted(reportId, reported.branch, branchAttoRep, parentAttoRep, confirming);
	}

	/// @notice The one confirmed branch, or zero while pricing runs, without confirmation, or if several branches qualify.
	function confirmedBranch(uint256 parent) external view returns (uint256) {
		if (block.timestamp < pricingEnds(parent) || forkResults[parent].confirmedCount != 1) return 0;
		return forkResults[parent].confirmedIds;
	}
}
