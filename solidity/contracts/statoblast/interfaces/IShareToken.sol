// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IQuestionLedger } from './IQuestionLedger.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';

interface IShareToken {
	function registerQuestionLedger(uint248 universeId, IQuestionLedger questionLedger) external;
	function canonicalQuestionLedgerByUniverse(uint248 universeId) external view returns (IQuestionLedger);
	function mintCompleteSets(uint248 _universeId, address _account, uint256 amountAttoShares) external;
	function burnCompleteSets(uint248 _universeId, address _owner, uint256 amountAttoShares) external;
	function burnTokenId(uint256 _tokenId, address _owner) external returns (uint256 balanceAttoShares);
	function getTokenId(uint248 _universeId, BinaryOutcomes.BinaryOutcome _outcome) external pure returns (uint256 _tokenId);
}
