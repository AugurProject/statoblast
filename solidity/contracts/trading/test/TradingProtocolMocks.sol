// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { TokenId } from '../../statoblast/tokens/TokenId.sol';

import { ITwoWayConstantProductPair } from '../interfaces/ITwoWayConstantProductPair.sol';

import { ERC20 } from '../../ERC20.sol';
import { BinaryOutcomes } from '../../statoblast/libraries/BinaryOutcomes.sol';
import { IERC1155Receiver } from '../../statoblast/interfaces/IERC1155Receiver.sol';
import { IQuestionLedger, SystemState } from '../../statoblast/interfaces/IQuestionLedger.sol';

contract TradingMockWeth is ERC20 {
	constructor() ERC20('Wrapped Ether', 'WETH') {}
	function deposit() public payable {
		_mint(msg.sender, msg.value);
	}
	function withdraw(uint256 amount) external {
		_burn(msg.sender, amount);
		(bool success, ) = payable(msg.sender).call{ value: amount }('');
		require(success, 'Wrapped native withdrawal failed');
	}
	receive() external payable {
		deposit();
	}
}

contract TradingMockZoltar {
	mapping(uint256 => uint256) public forkTime;

	function getForkTime(uint256 universeId) external view returns (uint256) {
		return forkTime[universeId];
	}

	function setForkTime(uint256 universeId, uint256 value) external {
		forkTime[universeId] = value;
	}
}

contract TradingMockQuestionData {
	mapping(uint256 => uint256) public endTime;

	function getQuestionEndDate(uint256 questionId) external view returns (uint256) {
		return endTime[questionId];
	}

	function setEndTime(uint256 questionId, uint256 value) external {
		endTime[questionId] = value;
	}
}

contract TradingMockForker {
	mapping(address => BinaryOutcomes.BinaryOutcome) public outcome;

	function getQuestionOutcome(IQuestionLedger questionLedger) external view returns (BinaryOutcomes.BinaryOutcome) {
		return outcome[address(questionLedger)];
	}

	function setQuestionOutcome(address questionLedger, BinaryOutcomes.BinaryOutcome value) external {
		outcome[questionLedger] = value;
	}
}

contract TradingMockShareToken {
	mapping(uint256 => mapping(address => uint256)) private balances;
	mapping(address => mapping(address => bool)) private approvals;
	/// @dev Lets tests model a share token that reports a single transfer through the batch receiver hook.
	bool public reportSingleTransfersAsBatches;

	event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);
	event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values);
	event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

	function getTokenId(uint256 universeId, BinaryOutcomes.BinaryOutcome outcome) public pure returns (uint256) {
		return TokenId.getTokenId(universeId, outcome);
	}

	function balanceOf(address owner, uint256 id) external view returns (uint256) {
		return balances[id][owner];
	}

	function isApprovedForAll(address owner, address operator) external view returns (bool) {
		return approvals[owner][operator];
	}

	function setApprovalForAll(address operator, bool approved) external {
		approvals[msg.sender][operator] = approved;
		emit ApprovalForAll(msg.sender, operator, approved);
	}

	/// @dev Opt in only when testing an inner receiver guard. Public transfers wrap errors like ERC1155.
	bool private exposeReceiverErrors;

	function setExposeReceiverErrors(bool enabled) external {
		exposeReceiverErrors = enabled;
	}

	function _accept(address to, address from, uint256 id, uint256 value, bytes memory data) private {
		if (exposeReceiverErrors) {
			require(IERC1155Receiver(to).onERC1155Received(msg.sender, from, id, value, data) == IERC1155Receiver.onERC1155Received.selector, 'Receiver rejected');
			return;
		}
		try IERC1155Receiver(to).onERC1155Received(msg.sender, from, id, value, data) returns (bytes4 response) {
			require(response == IERC1155Receiver.onERC1155Received.selector, 'ERC1155: receiver rejected tokens by returning an unexpected single-transfer selector');
		} catch Panic(uint256) {
			revert('ERC1155: receiver panicked during single-transfer acceptance check');
		} catch (bytes memory reason) {
			require(reason.length == 0, 'ERC1155: receiver rejected tokens during single-transfer acceptance check');
			revert('ERC1155: transfer target does not implement ERC1155Receiver for single transfers');
		}
	}

	function _acceptBatch(address to, address from, uint256[] memory ids, uint256[] memory values, bytes memory data) private {
		if (exposeReceiverErrors) {
			require(IERC1155Receiver(to).onERC1155BatchReceived(msg.sender, from, ids, values, data) == IERC1155Receiver.onERC1155BatchReceived.selector, 'Receiver rejected');
			return;
		}
		try IERC1155Receiver(to).onERC1155BatchReceived(msg.sender, from, ids, values, data) returns (bytes4 response) {
			require(response == IERC1155Receiver.onERC1155BatchReceived.selector, 'ERC1155: receiver rejected tokens by returning an unexpected batch-transfer selector');
		} catch Panic(uint256) {
			revert('ERC1155: receiver panicked during batch-transfer acceptance check');
		} catch (bytes memory reason) {
			require(reason.length == 0, 'ERC1155: receiver rejected tokens during batch-transfer acceptance check');
			revert('ERC1155: transfer target does not implement ERC1155Receiver for batch transfers');
		}
	}

	function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes calldata data) external {
		require(msg.sender == from || approvals[from][msg.sender], 'ERC1155 approval');
		_transfer(from, to, id, value);
		if (to.code.length == 0) return;
		if (reportSingleTransfersAsBatches) {
			uint256[] memory ids = new uint256[](1);
			uint256[] memory values = new uint256[](1);
			ids[0] = id;
			values[0] = value;
			_acceptBatch(to, from, ids, values, data);
		} else _accept(to, from, id, value, data);
	}

	function setReportSingleTransfersAsBatches(bool value) external {
		reportSingleTransfersAsBatches = value;
	}

	function safeBatchTransferFrom(address from, address to, uint256[] calldata ids, uint256[] calldata values, bytes calldata data) external {
		require(msg.sender == from || approvals[from][msg.sender], 'ERC1155 approval');
		require(ids.length == values.length, 'ERC1155 length');
		for (uint256 index = 0; index < ids.length; index++) _transfer(from, to, ids[index], values[index]);
		if (to.code.length > 0) _acceptBatch(to, from, ids, values, data);
	}

	function mintCompleteSets(uint256 universeId, address account, uint256 amount) external {
		uint256[] memory ids = new uint256[](3);
		uint256[] memory values = new uint256[](3);
		for (uint256 index = 0; index < 3; index++) {
			ids[index] = TokenId.getTokenId(universeId, BinaryOutcomes.BinaryOutcome(index));
			values[index] = amount;
			balances[ids[index]][account] += amount;
		}
		emit TransferBatch(msg.sender, address(0), account, ids, values);
		if (account.code.length > 0) _acceptBatch(account, address(0), ids, values, '');
	}

	function burnCompleteSets(uint256 universeId, address account, uint256 amount) external {
		for (uint256 index = 0; index < 3; index++) {
			uint256 id = TokenId.getTokenId(universeId, BinaryOutcomes.BinaryOutcome(index));
			require(balances[id][account] >= amount, 'ERC1155 balance');
			balances[id][account] -= amount;
		}
	}

	function mint(address account, uint256 id, uint256 amount) external {
		balances[id][account] += amount;
		emit TransferSingle(msg.sender, address(0), account, id, amount);
		if (account.code.length > 0) _accept(account, address(0), id, amount, '');
	}

	function forceMintWithoutCallback(address account, uint256 id, uint256 amount) external {
		balances[id][account] += amount;
		emit TransferSingle(msg.sender, address(0), account, id, amount);
	}

	function _transfer(address from, address to, uint256 id, uint256 value) private {
		require(to != address(0), 'ERC1155 recipient');
		require(balances[id][from] >= value, 'ERC1155 balance');
		balances[id][from] -= value;
		balances[id][to] += value;
		emit TransferSingle(msg.sender, from, to, id, value);
	}
}

contract TradingMockCoreFactory {
	mapping(address => address) public securityPools;
	/// @dev One WETH serves every pool, as in the real factory, which reads it from its price feed implementation.
	TradingMockWeth public immutable weth = new TradingMockWeth();
	function sharedPriceFeedImplementation() external view returns (address) {
		return address(this);
	}
	function setSecurityPool(address questionLedger, address securityPool) external {
		securityPools[questionLedger] = securityPool;
	}
	function securityPoolOf(IQuestionLedger questionLedger) external view returns (address) {
		return securityPools[address(questionLedger)];
	}
}

contract TradingMockSettlementSender {
	function pay(address recipient) external payable {
		(bool success, ) = recipient.call{ value: msg.value }('');
		require(success, 'Settlement ETH transfer');
	}
}

contract TradingMockQuestionLedger {
	uint256 public immutable universeId;
	uint256 public immutable questionId;
	TradingMockShareToken public immutable shareToken;
	TradingMockCoreFactory public immutable securityPoolFactory;
	TradingMockZoltar public immutable zoltar;
	TradingMockQuestionData public immutable questionData;
	TradingMockForker public immutable questionForker;
	SystemState public constant systemState = SystemState.Operational;
	TradingMockWeth public immutable collateralToken;
	function collateralCustody() external view returns (address) {
		return address(this);
	}
	uint256 public sharesPerEth;
	uint256 public shareTokenSupplyAttoShares;
	uint256 public settlementRawCollateral;
	TradingMockSettlementSender public immutable settlementSender = new TradingMockSettlementSender();
	bool public paysNoCollateral;
	bool private nativeRedemptionCallback;

	function configureNativeRedemptionCallback(bool enabled) external {
		nativeRedemptionCallback = enabled;
	}

	function configureRedemption(bool noCollateral) external {
		paysNoCollateral = noCollateral;
	}

	constructor(TradingMockShareToken token, TradingMockCoreFactory coreFactory, TradingMockZoltar mockZoltar, TradingMockQuestionData mockQuestionData, TradingMockForker mockForker, uint256 mockUniverseId, uint256 mockQuestionId, uint256 initialSharesPerEth) {
		shareToken = token;
		securityPoolFactory = coreFactory;
		collateralToken = coreFactory.weth();
		zoltar = mockZoltar;
		questionData = mockQuestionData;
		questionForker = mockForker;
		universeId = mockUniverseId;
		questionId = mockQuestionId;
		sharesPerEth = initialSharesPerEth;
	}

	function setSharesPerEth(uint256 value) external {
		require(value > 0, 'Rate is zero');
		sharesPerEth = value;
	}

	function rawCollateralToAttoShares(uint256 amountRawCollateral) public view returns (uint256) {
		return amountRawCollateral * sharesPerEth;
	}

	function attoSharesToRawCollateral(uint256 amountAttoShares) public view returns (uint256) {
		return paysNoCollateral ? 0 : amountAttoShares / sharesPerEth;
	}

	function refreshSecurityPoolFees() external {}

	function underwriterLedger(uint256) external view returns (address) {
		return address(this);
	}

	function tryExecuteReduction(uint96) external {}

	function purchaseQuote(uint256, uint256, uint256) external pure returns (uint256, uint256) {
		return (0, 0);
	}

	function createCompleteSet(uint256 universe, uint256 question, uint256 cash, address recipient, uint256 minimumShares, uint256) external returns (uint256 amount) {
		require(universe == universeId && question == questionId, 'Invalid mock security pool purchase');
		collateralToken.transferFrom(msg.sender, address(this), cash);
		amount = rawCollateralToAttoShares(cash);
		require(amount > 0 && amount >= minimumShares, 'Mint is zero');
		shareTokenSupplyAttoShares += amount;
		settlementRawCollateral += cash;
		shareToken.mintCompleteSets(universeId, recipient, amount);
	}

	function createCompleteSet() external payable {
		collateralToken.deposit{ value: msg.value }();
		uint256 amount = rawCollateralToAttoShares(msg.value);
		require(amount > 0, 'Mint is zero');
		shareTokenSupplyAttoShares += amount;
		settlementRawCollateral += msg.value;
		shareToken.mintCompleteSets(universeId, msg.sender, amount);
	}

	function redeemCompleteSet(uint256 amount, uint256 minimumCash, uint256 deadline) external returns (uint256 amountRawCollateral) {
		require(block.timestamp <= deadline, 'Execution deadline passed');
		if (nativeRedemptionCallback) {
			(bool success, ) = msg.sender.call('');
			require(success, 'Redemption ETH callback');
		}
		amountRawCollateral = attoSharesToRawCollateral(amount);
		require(amountRawCollateral >= minimumCash, 'Minimum collateral output');
		shareToken.burnCompleteSets(universeId, msg.sender, amount);
		shareTokenSupplyAttoShares -= amount;
		settlementRawCollateral -= amountRawCollateral;
		collateralToken.transfer(msg.sender, amountRawCollateral);
	}

	receive() external payable {}
}

contract TradingForceEth {
	constructor() payable {}

	function force(address payable recipient) external {
		selfdestruct(recipient);
	}
}

contract TradingReentrantRecipient is IERC1155Receiver {
	address public target;
	bytes public payload;
	bool public reentryBlocked;

	function configure(address valueTarget, bytes calldata valuePayload) external {
		target = valueTarget;
		payload = valuePayload;
		reentryBlocked = false;
	}

	function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
		return interfaceId == type(IERC1155Receiver).interfaceId;
	}

	function onERC1155Received(address, address, uint256, uint256, bytes calldata) external returns (bytes4) {
		_attemptReentry();
		return IERC1155Receiver.onERC1155Received.selector;
	}

	function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external returns (bytes4) {
		_attemptReentry();
		return IERC1155Receiver.onERC1155BatchReceived.selector;
	}

	receive() external payable {
		_attemptReentry();
	}

	function _attemptReentry() private {
		(bool success, ) = target.call(payload);
		require(!success, 'Reentry unexpectedly succeeded');
		reentryBlocked = true;
	}
}

contract TradingMockSafe is IERC1155Receiver {
	function execute(address target, bytes calldata data) external payable returns (bytes memory result) {
		(bool success, bytes memory returned) = target.call{ value: msg.value }(data);
		require(success, 'Safe execution failed');
		return returned;
	}

	function createCompleteSet(IQuestionLedger questionLedger) external payable {
		TradingMockQuestionLedger(payable(address(questionLedger))).createCompleteSet{ value: msg.value }();
	}

	function transferBatch(address token, address from, address to, uint256[] calldata ids, uint256[] calldata values, bytes calldata data) external {
		TradingMockShareToken(token).safeBatchTransferFrom(from, to, ids, values, data);
	}

	function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
		return interfaceId == type(IERC1155Receiver).interfaceId;
	}

	function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
		return IERC1155Receiver.onERC1155Received.selector;
	}

	function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external pure returns (bytes4) {
		return IERC1155Receiver.onERC1155BatchReceived.selector;
	}

	receive() external payable {}
}

contract TradingReserveReader is IERC1155Receiver {
	ITwoWayConstantProductPair public pair;
	uint256 public observedYes;
	uint256 public observedNo;
	uint256 public callbacks;
	function configure(ITwoWayConstantProductPair value) external {
		pair = value;
	}
	function supportsInterface(bytes4 id) external pure returns (bool) {
		return id == type(IERC1155Receiver).interfaceId;
	}
	function _observe() private {
		(observedYes, observedNo) = pair.getReserves();
		callbacks++;
	}
	function onERC1155Received(address, address, uint256, uint256, bytes calldata) external returns (bytes4) {
		_observe();
		return IERC1155Receiver.onERC1155Received.selector;
	}
	function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external returns (bytes4) {
		_observe();
		return IERC1155Receiver.onERC1155BatchReceived.selector;
	}
}
