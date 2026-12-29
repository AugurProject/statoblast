// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { HoldingFeeCheckpoint, MaturedClaims } from '../../statoblast/interfaces/ICapitalAccounting.sol';

import { SecurityPoolUnderwriterLedger } from '../../statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol';
import { SecurityPoolCapitalState } from '../../statoblast/securityPool/capital/SecurityPoolCapitalState.sol';
import { SecurityPoolBoundClones } from '../../statoblast/libraries/SecurityPoolBoundClones.sol';
import { ICapitalFeeStreams } from '../../statoblast/interfaces/ICapitalAccounting.sol';
import { SecurityPoolCommitmentIndex } from '../../statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol';
import { OPEN_ORACLE_PERCENTAGE_PRECISION } from '../../statoblast/oracle/OraclePriceTypes.sol';
import { WETH9 } from '../../statoblast/WETH9.sol';
import { ReputationToken } from '../../ReputationToken.sol';
import { Zoltar } from '../../Zoltar.sol';

contract UnderwriterLedgerZoltarMock {
	ReputationToken public immutable token;
	uint256 public forkTime;
	constructor() {
		token = new ReputationToken(address(this));
		token.initialize(1, 11_000_000e18, 1);
	}
	function getRepToken(uint256) external view returns (ReputationToken) {
		return token;
	}
	function getForkTime(uint256) external view returns (uint256) {
		return forkTime;
	}
	function mint(address owner, uint256 amount) external {
		token.mint(owner, amount);
	}
	function burnRep(uint256, uint256 amount) external {
		token.burn(msg.sender, amount);
	}
	function setFork(uint256 timestamp) external {
		forkTime = timestamp;
	}
}

/// @dev Production ledger that can start from demand sold before a price fall used up part of the safety buffer.
contract UnderwriterLedgerSeededDemand is SecurityPoolUnderwriterLedger {
	function seedDemand(uint256 demand) external {
		require(msg.sender == securityPool(), 'Only security pool');
		_requireOpen();
		require(demand <= demandRawCollateral || demand <= commitmentIndex.healthyCommitmentForNewDemand(conservativePrice), 'Seeded demand exceeds backing');
		demandRawCollateral = demand;
	}
}

/// @dev Production index whose price error tests can choose after deployment. Production fixes it at initialization.
contract UnderwriterLedgerAdjustableErrorIndex is SecurityPoolCommitmentIndex {
	function setPriceError(uint256 chosenError) external {
		require(msg.sender == SecurityPoolUnderwriterLedger(underwriterLedger()).securityPool(), 'Only security pool');
		require(chosenError < OPEN_ORACLE_PERCENTAGE_PRECISION, 'Invalid oracle uncertainty');
		priceError = uint24(chosenError);
	}
}

/// @dev Clones the shared capital module implementations the way a security pool does.
contract UnderwriterLedgerTestComponents {
	address public immutable capitalImplementation;
	address public immutable underwriterOperationsDelegate;
	address public immutable commitmentIndexImplementation;
	address public immutable feeStreamsImplementation;
	constructor(address capital, address lifecycle, address commitments, address fees) {
		capitalImplementation = capital;
		underwriterOperationsDelegate = lifecycle;
		commitmentIndexImplementation = commitments;
		feeStreamsImplementation = fees;
	}
	/// @dev `pool` initializes the ledger atomically and also stands in for settlement; `forkAuthority` supplies the fork coordinator.
	function createCapital(address pool, Zoltar zoltar, uint256 universeId, uint256 multiplier, uint256 minimumCommitment, address forkAuthority) external returns (SecurityPoolUnderwriterLedger) {
		address rep = address(zoltar.getRepToken(universeId));
		return SecurityPoolUnderwriterLedger(SecurityPoolBoundClones.create(capitalImplementation, abi.encode(universeId, rep, pool, zoltar, multiplier, minimumCommitment, underwriterOperationsDelegate, pool, forkAuthority)));
	}
	function createIndex(address authority) external returns (SecurityPoolCommitmentIndex) {
		return SecurityPoolCommitmentIndex(SecurityPoolBoundClones.create(commitmentIndexImplementation, abi.encode(authority)));
	}
	/// @dev Purchase fees vest over one day and resolution fees over three.
	function createStreams(address authority) external returns (ICapitalFeeStreams) {
		return ICapitalFeeStreams(SecurityPoolBoundClones.create(feeStreamsImplementation, abi.encode(authority, uint48(1 days), uint48(3 days))));
	}
}

contract UnderwriterLedgerHarness {
	WETH9 public collateralToken;
	uint256 private targetPriceErrorForDispute;
	address private reporter;
	uint256 private reporterBudgetAttoRep;
	uint256 public acceptedEpoch;
	SecurityPoolUnderwriterLedger public immutable ledger;
	UnderwriterLedgerZoltarMock public immutable zoltar;
	ReputationToken public immutable token;
	/// @dev Resolution and timed fees a real settlement would hold, owed to the ledger.
	uint256 internal owedCapitalFees;
	uint256 public frozenBackingAttoRep;
	uint256 public frozenCommitmentRawCollateral;
	constructor(UnderwriterLedgerTestComponents components) {
		collateralToken = new WETH9();
		zoltar = new UnderwriterLedgerZoltarMock();
		token = zoltar.token();
		ledger = components.createCapital(address(this), Zoltar(address(zoltar)), 1, 10_500, 1e15, _coordinator());
		ledger.initialize(components.createIndex(address(ledger)), components.createStreams(address(ledger)), 0);
	}
	/// @dev The ledger's fork authority; none unless a harness plays the fork coordinator.
	function _coordinator() internal view virtual returns (address) {
		return address(0);
	}
	/// @dev Plays the security pool's settlement, which keeps fees owed to the ledger.
	function collateralCustody() external view returns (address) {
		return address(this);
	}
	function withdrawCapitalFees(uint256) external {
		uint256 amount = owedCapitalFees;
		if (amount == 0) return;
		require(msg.sender == address(ledger), 'Only universe underwriter ledger');
		owedCapitalFees = 0;
		require(collateralToken.transfer(msg.sender, amount), 'Capital fee transfer failed');
	}
	function mint(address owner, uint256 amount) external {
		zoltar.mint(owner, amount);
	}
	HoldingFeeCheckpoint private pendingCheckpoint;

	function settleHoldingFees(uint256 demand) external payable {
		require(demand <= ledger.demandRawCollateral(), 'Cannot increase demand during release');
		collateralToken.deposit{ value: msg.value }();
		owedCapitalFees += msg.value;
		pendingCheckpoint = HoldingFeeCheckpoint(true, msg.value, demand);
		ledger.checkpoint();
		require(!pendingCheckpoint.active, 'Checkpoint not consumed');
	}

	function checkpointCapitalFees(uint256, MaturedClaims) external returns (HoldingFeeCheckpoint memory result) {
		require(msg.sender == address(ledger), 'Only universe underwriter ledger');
		result = pendingCheckpoint;
		delete pendingCheckpoint;
	}
	function priceFeed(uint256) external view returns (address) {
		return address(this);
	}
	function validateExposure() external pure {}
	/// @dev Later accepted prices credit this sponsor. The default earns no fee.
	function setReporter(address sponsor, uint256 budgetAttoRep) external {
		reporter = sponsor;
		reporterBudgetAttoRep = budgetAttoRep;
	}
	function setPriceError(uint256 priceError) external {
		targetPriceErrorForDispute = priceError;
		UnderwriterLedgerAdjustableErrorIndex(address(ledger.commitmentIndex())).setPriceError(priceError);
	}
	function forkController() external pure returns (address) {
		return address(0);
	}
	function setPrice(uint256 price, uint48 until) external {
		_acceptPrice(price, until);
	}
	function checkpointAndSetPrices(uint256 first, uint256 second, uint48 until) external {
		ledger.checkpoint();
		_acceptPrice(first, until);
		_acceptPrice(second, until);
	}
	/// @dev Applies the canonical feed's acceptance guarantees, which the ledger relies on.
	function _acceptPrice(uint256 price, uint48 until) private {
		++acceptedEpoch;
		require(zoltar.forkTime() == 0, 'Fork price already frozen');
		require(price > 0 && until > block.timestamp, 'Invalid capital price');
		ledger.acceptPrice(price, until, acceptedEpoch, targetPriceErrorForDispute, reporter, reporterBudgetAttoRep);
		require(ledger.liquidationPrice() != 0, 'Liquidation price rounds to zero');
	}
	function setDemandForPurchase(uint256 demand) external {
		ledger.checkpointFromSettlement(HoldingFeeCheckpoint(false, 0, 0));
		ledger.setDemandForPurchase(demand);
	}
	/// @dev Demand up to the full backing, as left by earlier sales and a later price fall.
	function seedDemand(uint256 demand) external {
		ledger.checkpointFromSettlement(HoldingFeeCheckpoint(false, 0, 0));
		UnderwriterLedgerSeededDemand(address(ledger)).seedDemand(demand);
	}
	function fundFees() external payable {
		collateralToken.deposit{ value: msg.value }();
		require(collateralToken.transfer(address(ledger), msg.value), 'Purchase fee transfer failed');
		ledger.fundVestedFees(msg.value);
	}
	function fundResolutionFees() external payable {
		collateralToken.deposit{ value: msg.value }();
		owedCapitalFees += msg.value;
		ledger.fundDeferredResolutionFees(msg.value);
	}
	/// @dev Plays the fork coordinator, which keeps the frozen backing and migrates it once.
	function setFork(uint256 timestamp) external {
		zoltar.setFork(timestamp);
		(frozenBackingAttoRep, frozenCommitmentRawCollateral) = ledger.freeze();
	}
	function beginImport() external {
		ledger.beginForkImport();
	}
	function exportChoice(address owner) external {
		ledger.exportChoice(owner);
	}
	/// @dev Like the ledger, this releases on every call; only the real coordinator's
	/// `migrationPrepared` flag makes the release single-use.
	function releaseForkBacking() external {
		ledger.releaseForkBacking(frozenBackingAttoRep);
	}
	function importChoice(address owner, SecurityPoolUnderwriterLedger.ChoicePosition calldata position, uint256 target) external {
		ledger.importChoice(owner, position, target);
	}
	function finishImport(uint256 demand) external {
		// These imports leave no REP over. The owners still have a weight in it, so the total weight cannot be zero.
		ledger.finishForkImport(demand, 0, 1);
	}
	/// @dev Every imported owner also gets a share of `leftoverAttoRep` in proportion to its pledge.
	function finishImportWithLeftover(uint256 demand, uint256 leftoverAttoRep) external {
		(uint256 pledged, , ) = ledger.totals();
		zoltar.mint(address(ledger), leftoverAttoRep);
		ledger.finishForkImport(demand, leftoverAttoRep, pledged);
	}
	/// @dev Populate the production import path, including custody.
	/// Profiles exercise clustered keys and alternating healthy/unhealthy owners.
	function importChoices(uint256 start, uint256 count, bool alternating) external {
		uint256 principal;
		for (uint256 i = start; i < start + count; i++) {
			uint256 baseRep = 42 ether;
			if (alternating) baseRep = i % 2 == 0 ? 21 ether : 84 ether;
			uint256 rep = baseRep + i * 1e12;
			bool queued = i % 3 != 0;
			ledger.importChoice(address(uint160(0x1000 + i)), SecurityPoolCapitalState.ChoicePosition(rep, 20 ether, queued ? 10 ether : 0, queued ? uint64(i + 1) : 0), 10_000);
			principal += rep;
		}
		zoltar.mint(address(ledger), principal);
	}
	receive() external payable {}
}
