// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { QuestionSnapshot } from '../../statoblast/interfaces/IQuestionLedger.sol';

import { IERC1155Receiver } from '../../statoblast/interfaces/IERC1155Receiver.sol';
import { QuestionLedger } from '../../statoblast/questions/QuestionLedger.sol';
import { SecurityPoolCollateralCustody } from '../../statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol';
import { IERC1155 } from '../../statoblast/interfaces/IERC1155.sol';
import { IERC165 } from '../../statoblast/interfaces/IERC165.sol';

interface IObservedFeeStreams {
	function outstandingRawCollateral(uint8 kind) external view returns (uint256);
}

/// @dev Records the purchase-fee budget already vesting at the first untrusted recipient callback.
contract SecurityPoolPurchaseReceiver is IERC1155Receiver {
	IObservedFeeStreams public immutable streams;
	uint256 public observedFeeBudget;
	bool public observedCompleteAccounting;
	bool public rejectPurchase;
	function setRejectPurchase(bool reject) external {
		rejectPurchase = reject;
	}
	constructor(IObservedFeeStreams purchaseFeeStreams) {
		streams = purchaseFeeStreams;
	}
	function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
		return IERC1155Receiver.onERC1155Received.selector;
	}
	function onERC1155BatchReceived(address operator, address, uint256[] calldata ids, uint256[] calldata values, bytes calldata) external returns (bytes4) {
		// Schedule 0 holds purchase fees.
		observedFeeBudget = streams.outstandingRawCollateral(0);
		QuestionLedger pool = QuestionLedger(payable(operator));
		SecurityPoolCollateralCustody settlement = pool.securityPool().collateralCustody();
		QuestionSnapshot memory snapshot = settlement.snapshotQuestion(operator);
		(uint256 activeCash, , , , , ) = settlement.claimLedger().totals(settlement.collateralStateIds(pool.universeId()));
		require(pool.shareTokenSupplyAttoShares() == snapshot.outcomeSupplyAttoShares, 'Purchase supply incomplete');
		require(pool.settlementRawCollateral() == snapshot.questionCash, 'Purchase collateral incomplete');
		require(pool.lastSettlementSecurityPoolTime() == snapshot.poolTime, 'Purchase timestamp incomplete');
		require(pool.securityPool().underwriterLedger(pool.universeId()).demandRawCollateral() == activeCash, 'Purchase demand incomplete');
		for (uint256 i = 0; i < ids.length; ++i) {
			require(IERC1155(address(pool.shareToken())).balanceOf(address(this), ids[i]) >= values[i], 'Purchase shares incomplete');
		}
		observedCompleteAccounting = true;
		require(!rejectPurchase, 'Purchase recipient rejected');
		return IERC1155Receiver.onERC1155BatchReceived.selector;
	}
	function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
		return interfaceId == type(IERC165).interfaceId || interfaceId == type(IERC1155Receiver).interfaceId;
	}
}
