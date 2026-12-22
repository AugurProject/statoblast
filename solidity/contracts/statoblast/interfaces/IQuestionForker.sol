// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { IQuestionLedger } from './IQuestionLedger.sol';
import { BinaryOutcomes } from '../libraries/BinaryOutcomes.sol';
interface IQuestionForker {
	function initiateQuestionLedgerFork(IQuestionLedger questionLedger) external;
	function materialize(IQuestionLedger questionLedger, uint256 targetUniverse, bool requireActivation) external returns (IQuestionLedger child);
	function getQuestionOutcome(IQuestionLedger questionLedger) external view returns (BinaryOutcomes.BinaryOutcome outcome);
}
