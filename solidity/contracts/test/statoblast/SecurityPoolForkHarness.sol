// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { HoldingFeeCheckpoint, MaturedClaims } from '../../statoblast/interfaces/ICapitalAccounting.sol';

interface ITestForkInitializer {
	function activateOrigin() external;
	function securityPoolTime(uint256 universeId) external view returns (uint48);
	function forkSecurityPoolTime(uint256 universeId) external view returns (uint48);
}

import { WETH9 } from '../../statoblast/WETH9.sol';
import { ReputationToken } from '../../ReputationToken.sol';
import { Zoltar } from '../../Zoltar.sol';
import { IQuestionLedger } from '../../statoblast/interfaces/IQuestionLedger.sol';
import { SecurityPoolUnderwriterLedger } from '../../statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol';
import { SecurityPoolSettlementHarness as SecurityPoolCollateralCustody } from './SecurityPoolSettlementHarness.sol';
import { SecurityPoolClaimLedger } from '../../statoblast/securityPool/settlement/SecurityPoolClaimLedger.sol';
import { SecurityPoolReporterLedger } from '../../statoblast/securityPool/reporting/SecurityPoolReporterLedger.sol';
import { UnderwriterLedgerTestComponents } from './UnderwriterLedgerHarness.sol';
import { SettlementQuestionLedgerStub } from './SettlementSecurityPoolStub.sol';

/// @dev Native migration is independently tested against Zoltar. This substitute
/// gives the composed security pool tests explicit fork times and exact child mints.
contract SecurityPoolForkZoltarMock {
	struct Universe {
		uint256 forkTime;
		uint256 forkQuestionId;
		uint256 outcome;
		ReputationToken token;
		uint256 parent;
	}
	mapping(uint256 => Universe) public universes;
	mapping(address => mapping(uint256 => uint256)) private migration;
	mapping(address => mapping(uint256 => uint256)) private minted;
	constructor() {
		ReputationToken token = new ReputationToken(address(this));
		token.initialize(1, 11_000_000e18, 1);
		universes[0].token = token;
	}
	function getRepToken(uint256 u) external view returns (ReputationToken) {
		return universes[u].token;
	}
	function getUniverseTheoreticalSupplyAttoRep(uint256 u) external view returns (uint256) {
		return universes[u].token.getTotalTheoreticalSupply();
	}
	function genesisReputationToken() external view returns (ReputationToken) {
		return universes[0].token;
	}
	function getForkTime(uint256 u) external view returns (uint256) {
		return universes[u].forkTime;
	}
	function getChildUniverseId(uint256 u, uint256 outcome) public pure returns (uint256) {
		return uint256(keccak256(abi.encode(u, outcome)));
	}
	function ensureChild(uint256 u, uint256 outcome) public returns (uint256 child) {
		child = getChildUniverseId(u, outcome);
		if (address(universes[child].token) != address(0)) return child;
		require(universes[u].forkTime != 0 && outcome < 3, 'Invalid native child');
		ReputationToken token = new ReputationToken(address(this));
		token.initialize(child, 11_000_000e18, 2);
		universes[child] = Universe(0, 0, outcome, token, u);
	}
	function mint(uint256 u, address recipient, uint256 amount) external {
		universes[u].token.mint(recipient, amount);
	}
	function setFork(uint256 u, uint256 q) external {
		require(universes[u].forkTime == 0, 'Already forked');
		universes[u].forkTime = block.timestamp;
		universes[u].forkQuestionId = q;
	}
	function setForkTimestamp(uint256 u, uint256 timestamp) external {
		require(universes[u].forkTime != 0 && timestamp <= block.timestamp, 'Invalid test fork time');
		universes[u].forkTime = timestamp;
	}
	function burnRep(uint256 u, uint256 amount) external {
		universes[u].token.burn(msg.sender, amount);
	}
	function addRepToMigrationBalance(uint256 u, uint256 amount) external {
		universes[u].token.burn(msg.sender, amount);
		migration[msg.sender][u] += amount;
	}
	function getMigrationRepBalanceAttoRep(address owner, uint256 u) external view returns (uint256) {
		return migration[owner][u];
	}
	function splitMigrationRep(uint256 u, uint256 amount, uint256[] calldata outcomes, uint256 preparation) external {
		require(preparation == 0, 'Mock split does not prepare');
		for (uint256 i; i < outcomes.length; i++) {
			uint256 child = ensureChild(u, outcomes[i]);
			require(amount + minted[msg.sender][child] <= migration[msg.sender][u], 'Migration exceeds prepared');
			minted[msg.sender][child] += amount;
			universes[child].token.mint(msg.sender, amount);
		}
	}
}

/// @dev Registered as a question ledger; these tests only need its address.
contract SecurityPoolForkQuestionMock {}

contract SecurityPoolForkHarness {
	WETH9 public collateralToken;
	uint256 public constant minimumReportCollateral = 1e16;
	SecurityPoolForkZoltarMock public immutable zoltar;
	UnderwriterLedgerTestComponents private immutable components;
	uint256 public constant originUniverseId = 0;
	SecurityPoolCollateralCustody public collateralCustody;
	SecurityPoolReporterLedger public reporters;
	address public forkController;
	address public immutable repairAuctionImplementation;
	uint256 public constant minimumCommitmentRawCollateral = 1e15;
	uint256 public constant initialReportPriorityFeeAttoEthPerGas = 2e9;
	mapping(uint256 => bool) private knownUniverses;
	mapping(uint256 => SecurityPoolUnderwriterLedger) public underwriterLedger;
	mapping(uint256 => mapping(uint256 => IQuestionLedger)) private pools;
	/// @dev Settlement reads universe and question from a ledger. These stand in for the registered ones, which can be any address.
	mapping(uint256 => mapping(uint256 => address)) private settlementLedgers;

	constructor(SecurityPoolForkZoltarMock protocol, UnderwriterLedgerTestComponents capitalComponents, address repairAuction) {
		collateralToken = new WETH9();
		zoltar = protocol;
		components = capitalComponents;
		repairAuctionImplementation = repairAuction;
		knownUniverses[0] = true;
	}
	receive() external payable {}
	/// @dev Settlement keeps the collected fees, owed to the universe's underwriter ledger.
	function _creditFees(uint256 u, uint256 amount) private {
		underwriterLedger[u].applySettlement(amount, underwriterLedger[u].demandRawCollateral());
	}

	function initialize(SecurityPoolCollateralCustody engine, SecurityPoolClaimLedger claimLedger, SecurityPoolReporterLedger reporter, address coordinator) external {
		require(forkController == address(0), 'Already initialized');
		collateralCustody = engine;
		reporters = reporter;
		forkController = coordinator;
		collateralCustody.initialize(claimLedger, 0, uint48(block.timestamp));
		reporters.initialize(0);
		_createCapital(0);
		ITestForkInitializer(coordinator).activateOrigin();
	}
	/// @dev Like the production root, the coordinator owns every universe clock.
	function securityPoolTime(uint256 u) public view returns (uint48) {
		return ITestForkInitializer(forkController).securityPoolTime(u);
	}
	function forkSecurityPoolTime(uint256 u) external view returns (uint48) {
		return ITestForkInitializer(forkController).forkSecurityPoolTime(u);
	}
	function _createCapital(uint256 u) private returns (SecurityPoolUnderwriterLedger capital) {
		capital = components.createCapital(address(this), Zoltar(address(zoltar)), u, 10_500, minimumCommitmentRawCollateral, forkController);
		capital.initialize(components.createIndex(address(capital)), components.createStreams(address(capital)), 0);
		underwriterLedger[u] = capital;
	}
	function prepareForkChild(uint256 source, uint256 outcome) external {
		require(msg.sender == forkController, 'Only fork coordinator');
		uint256 child = zoltar.ensureChild(source, outcome);
		require(!knownUniverses[child], 'Child exists');
		knownUniverses[child] = true;
		_createCapital(child).beginForkImport();
	}
	function activateForkChild(uint256 u) external view {
		require(msg.sender == forkController && knownUniverses[u], 'Only fork coordinator');
	}
	function setPrice(uint256 u, uint256 price, uint48 expiry) external {
		underwriterLedger[u].acceptPrice(price, expiry, address(0), 0);
	}
	function priceFeed(uint256) external view returns (address) {
		return address(this);
	}
	function validateExposure() external pure {}
	function setQuestionFee(uint256 u, uint256 q, uint128 rate, uint48 end) external {
		collateralCustody.setFeesEnabled(u, true, securityPoolTime(u));
		collateralCustody.replaceFeeStream(settlementLedgers[u][q], rate, end, securityPoolTime(u));
	}
	function checkpointCapitalFees(uint256 u, MaturedClaims maturedClaims) external returns (HoldingFeeCheckpoint memory result) {
		require(msg.sender == address(underwriterLedger[u]), 'Only capital');
		uint64 collateralStateId = collateralCustody.collateralStateIds(u);
		if (collateralStateId == 0) return result;
		(, , , , bool isSealed, ) = collateralCustody.claimLedger().totals(collateralStateId);
		if (isSealed) return result;
		result.active = true;
		if (maturedClaims == MaturedClaims.Reserve) collateralCustody.reserveMatured(u, securityPoolTime(u));
		(result.earnedFees, result.demand) = collateralCustody.checkpointUniverse(u, securityPoolTime(u));
	}
	function registerQuestion(uint256 u, uint256 q, IQuestionLedger questionLedger) external {
		pools[u][q] = questionLedger;
		settlementLedgers[u][q] = address(new SettlementQuestionLedgerStub(u, q));
	}
	/// @dev This harness is also its pool's factory.
	function factory() external view returns (address) {
		return address(this);
	}
	function securityPoolOf(address) external view returns (address) {
		return address(this);
	}
	function getQuestionLedger(uint256 q, uint256 u) external view returns (IQuestionLedger) {
		return pools[u][q];
	}
	function mintQuestion(uint256 q) external payable {
		underwriterLedger[0].checkpoint();
		underwriterLedger[0].setDemandForPurchase(underwriterLedger[0].demandRawCollateral() + msg.value);
		collateralToken.deposit{ value: msg.value }();
		require(collateralToken.transfer(address(collateralCustody), msg.value), 'Settlement funding failed');
		collateralCustody.mint(settlementLedgers[0][q], msg.value, securityPoolTime(0));
	}
	function redeemQuestion(uint256 u, uint256 q, uint256 shares, address recipient) external {
		collateralCustody.redeem(settlementLedgers[u][q], recipient, shares, securityPoolTime(u));
		(uint256 fees, uint256 demand) = collateralCustody.checkpointUniverse(u, securityPoolTime(u));
		if (fees != 0) _creditFees(u, fees);
		underwriterLedger[u].reduceDemandTo(demand);
	}
	function scheduleQuestionFinality(uint256 u, uint256 q, uint48 finalAfter) external {
		collateralCustody.scheduleFinality(settlementLedgers[u][q], finalAfter, securityPoolTime(u), 0);
	}
}
