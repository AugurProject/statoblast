// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SharedPoolPriceFeed } from '../contracts/statoblast/oracle/SharedPoolPriceFeed.sol';
import { SecurityPoolBoundClones } from '../contracts/statoblast/libraries/SecurityPoolBoundClones.sol';
import { IReportOperations } from '../contracts/statoblast/interfaces/IReportOperations.sol';
import { IWeth9 } from '../contracts/statoblast/interfaces/IWeth9.sol';
import { OpenOracle } from '../contracts/statoblast/openOracle/OpenOracle.sol';

contract FundingToken {
	mapping(address => uint256) public balanceOf;
	address public sender;
	address public recipient;
	uint256 public calls;
	constructor() {
		balanceOf[msg.sender] = 1000;
	}
	function transferFrom(address from, address to, uint256 amount) external returns (bool) {
		require(msg.sender == to, 'Unexpected transfer caller');
		sender = from;
		recipient = to;
		calls++;
		balanceOf[from] -= amount;
		balanceOf[to] += amount;
		return true;
	}
	function approve(address, uint256) external pure returns (bool) {
		return true;
	}
}

/// @dev The pool, tokens and report sink are test doubles. Both external entries, the
/// implementation constructor, clone, quote and token calls are production code.
contract FundingTest {
	SharedPoolPriceFeed private feed;
	FundingToken public collateralToken;
	FundingToken private rep;
	uint256 private exposure = 101;
	uint256 private constant PRICE = 5e17 + 1;

	function setUp() public {
		rep = new FundingToken();
		collateralToken = new FundingToken();
		SharedPoolPriceFeed implementation = new SharedPoolPriceFeed(IWeth9(address(0)), OpenOracle(address(this)), 1, 60, 1, 0, 0, 100, address(this), 10000, 10000);
		feed = SharedPoolPriceFeed(SecurityPoolBoundClones.create(address(implementation), abi.encode(address(this), uint256(0), address(rep))));
	}

	function forkController() external view returns (address) { return address(this); }
	function isPriceReportingOpen(uint248 id) external pure returns (bool) { return id == 0; }
	function initialReportPriorityFeeAttoEthPerGas() external pure returns (uint256) { return 0; }
	function minimumReportCollateral() external pure returns (uint256) { return 7; }
	function oracleExposure(uint248 id) external pure returns (uint256) {
		require(id == 0, 'Wrong collateral universe');
		return 11;
	}
	function oracleRepExposure(uint248 id) external view returns (uint256) {
		require(id == 0, 'Wrong REP universe');
		return exposure;
	}

	function report(OpenOracle.OracleGame calldata game, bool, bool, OpenOracle.TimingBoundaries calldata) external payable returns (uint256) {
		require(msg.sender == address(feed) && game.currentReporter == address(this), 'Wrong sponsor');
		require(game.currentAmount1 == 10 && game.currentAmount2 == 6, 'Wrong funding');
		require(game.token1 == address(collateralToken) && game.token2 == address(rep), 'Wrong assets');
		return 42;
	}

	function checkFunding(uint256 id) private view {
		require(id == 42 && feed.pendingReportId() == id, 'Missing report');
		require(rep.calls() == 1 && rep.sender() == address(this) && rep.recipient() == address(feed), 'Wrong transfer');
		require(rep.balanceOf(address(feed)) == 6 && collateralToken.balanceOf(address(feed)) == 10, 'Wrong amount');
	}

	function testPlain() public {
		require(feed.minimumToken1ReportAttoEthForPrice(PRICE) == 8, 'Wrong minimum');
		checkFunding(feed.requestSecurityPoolPrice{value: 1 ether}(PRICE, 10, 1 ether));
	}

	function testOperations() public {
		IReportOperations.Operation[] memory ops = new IReportOperations.Operation[](1);
		ops[0] = IReportOperations.Operation(50000, hex'01');
		IReportOperations.Batch memory batch = IReportOperations.Batch(150000, 1, PRICE, type(uint48).max, ops);
		checkFunding(feed.requestSecurityPoolPriceWithOperations{value: 1 ether}(PRICE, 10, 1 ether, batch));
	}

	function reject(uint256 price, bytes memory reason) private view {
		(bool ok, bytes memory data) = address(feed).staticcall(abi.encodeCall(feed.minimumToken1ReportAttoEthForPrice, (price)));
		require(!ok && keccak256(data) == keccak256(reason), 'Wrong rejection');
	}

	function testBoundaries() public {
		reject(0, abi.encodeWithSignature('Error(string)', 'Initial oracle price zero'));
		reject(1, abi.encodeWithSignature('Error(string)', 'Oracle liquidation price is zero'));
		require(feed.minimumToken1ReportAttoEthForPrice(2) == 1e18, 'REP bound');
		require(feed.minimumToken1ReportAttoEthForPrice(1e18) == 8, 'Collateral bound');
		exposure = type(uint256).max;
		reject(2, abi.encodeWithSignature('Panic(uint256)', 17));
	}
}
