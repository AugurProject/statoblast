// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ConstantSumAnswers } from './ConstantSumAnswers.sol';
import { ZoltarQuestionData } from './ZoltarQuestionData.sol';
import { Math } from './statoblast/openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @notice Converts between answer numbers and their meaning for contracts that need it on chain.
/// @dev Has no mutable storage, permissions or custody. Every input is fixed when the question is
/// registered and comes from the question contract's public getters. No core contract calls this reader.
contract ZoltarAnswerReader {
	ZoltarQuestionData public immutable questionData;

	constructor(ZoltarQuestionData _questionData) {
		questionData = _questionData;
	}

	/// @notice Outcome weights are measured in ticks. Invalid comes first, followed by labels in stored order.
	function encodeAnswer(uint256 questionId, uint256[] calldata weights) external view returns (uint256) {
		ZoltarQuestionData.QuestionShape memory shape = questionData.getQuestionShape(questionId);
		return ConstantSumAnswers.encode(shape.numTicks, shape.outcomeCount, weights);
	}

	/// @notice Returns one outcome weight in ticks. Uses the same indices as getOutcomeLabel. Index zero is Invalid.
	function getOutcomeWeight(uint256 questionId, uint256 answer, uint256 outcomeIndex) external view returns (uint256) {
		ZoltarQuestionData.QuestionShape memory shape = questionData.getQuestionShape(questionId);
		require(outcomeIndex <= shape.outcomeCount, 'Unknown outcome');
		require(answer <= shape.maxAnswer, 'Malformed answer');
		return ConstantSumAnswers.weightAt(shape.numTicks, shape.outcomeCount, answer, outcomeIndex, shape.maxAnswer);
	}

	/// @notice Signed 18-decimal display value, rounded down. Invalid has no numeric value.
	/// @dev The questions getter also returns the title, description and unit, so gas grows with their length.
	function getScalarValue(uint256 questionId, uint256 answer) external view returns (int256) {
		ZoltarQuestionData.QuestionShape memory shape = questionData.getQuestionShape(questionId);
		require(answer <= shape.maxAnswer, 'Malformed answer');
		require(answer != 0, 'Invalid has no scalar value');
		require(shape.hasDisplayRange, 'Not a scalar question');
		(, , , , , int256 minimum, int256 maximum, ) = questionData.questions(questionId);

		// The range can span all of uint256. The validated Upper weight (answer - 1)
		// is at most numTicks, so the signed result stays between the endpoints.
		unchecked {
			uint256 range = uint256(maximum) - uint256(minimum);
			uint256 offset = Math.mulDiv(answer - 1, range, shape.numTicks);
			return int256(uint256(minimum) + offset);
		}
	}
}
