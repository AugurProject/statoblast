// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IQuestionLedger } from './IQuestionLedger.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';

interface IShareToken {
	function registerQuestionLedger(uint256 universeId, IQuestionLedger questionLedger) external;
	function canonicalQuestionLedgerByUniverse(uint256 universeId) external view returns (IQuestionLedger);
	function mintCompleteSets(uint256 _universeId, address _account, uint256 amountAttoShares) external;
	function burnCompleteSets(uint256 _universeId, address _owner, uint256 amountAttoShares) external;
	function burnTokenId(uint256 universeId, BinaryOutcomes.BinaryOutcome outcome, address _owner) external returns (uint256 balanceAttoShares);
	function getTokenId(uint256 _universeId, BinaryOutcomes.BinaryOutcome _outcome) external pure returns (uint256 _tokenId);
}
