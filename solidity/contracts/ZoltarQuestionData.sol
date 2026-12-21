// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ConstantSumOutcomes } from './ConstantSumOutcomes.sol';
import { DecimalStrings } from './DecimalStrings.sol';
import { Pagination } from './Pagination.sol';
import { ScalarOutcomes } from './ScalarOutcomes.sol';

/// @notice Content-addressed questions. Every question stores its ordinary payout labels explicitly.
/// @dev The ID commits to the original labels and their order. Normalization
/// is used only to reject ambiguous labels, never to rewrite the question.
contract ZoltarQuestionData {
	struct QuestionData {
		string title;
		string description;
		uint48 startTime;
		uint48 endTime;
		uint256 numTicks;
		int256 displayValueMin;
		int256 displayValueMax;
		string answerUnit;
	}

	struct QuestionShape {
		uint256 outcomeCount;
		uint256 numTicks;
		uint256 maxAnswer;
		bool hasDisplayRange;
	}

	// Each mapping is keyed by the question ID returned by getQuestionId.
	mapping(uint256 => uint256) public questionCreatedTimestamp;
	mapping(uint256 => string[]) private outcomeLabels;
	mapping(uint256 => QuestionData) public questions;
	mapping(uint256 => uint256) public maxAnswer;
	uint256[] private questionIds;

	event QuestionCreated(uint256 indexed questionId, uint256 createdTimestamp, QuestionData questionData, string[] outcomeOptions);

	function getQuestionId(QuestionData memory questionData, string[] calldata outcomeOptions) public pure returns (uint256) {
		return uint256(keccak256(abi.encode(questionData, outcomeOptions)));
	}

	function createQuestion(QuestionData memory questionData, string[] calldata outcomeOptions) external returns (uint256) {
		uint256 questionId = getQuestionId(questionData, outcomeOptions);
		require(questionCreatedTimestamp[questionId] == 0, 'Question already exists and cannot be created twice');
		require(questionData.endTime >= questionData.startTime, 'Question end time must be on or after the start time');
		maxAnswer[questionId] = ConstantSumOutcomes.maxAnswer(questionData.numTicks, outcomeOptions.length);
		// Range metadata fixes the label order so the second payout increases
		// with the displayed value. Other questions use canonical hash order.
		if (questionData.displayValueMin != 0 || questionData.displayValueMax != 0 || bytes(questionData.answerUnit).length != 0) {
			require(outcomeOptions.length == 2 && keccak256(bytes(outcomeOptions[0])) == keccak256('Lower') && keccak256(bytes(outcomeOptions[1])) == keccak256('Upper'), 'Range metadata requires Lower and Upper');
			require(questionData.displayValueMax > questionData.displayValueMin, 'Scalar question display max must be greater than display min');
		} else {
			uint256 previousOrderingHash = type(uint256).max;
			bytes32[] memory identityHashes = new bytes32[](outcomeOptions.length);
			for (uint256 index = 0; index < outcomeOptions.length; index++) {
				bytes32 identityHash = _validatedOutcomeLabelHash(bytes(outcomeOptions[index]));
				for (uint256 previousIndex; previousIndex < index; previousIndex++) require(identityHashes[previousIndex] != identityHash, 'Outcome labels must be unique ignoring case');
				identityHashes[index] = identityHash;
				uint256 orderingHash = uint256(keccak256(abi.encode(outcomeOptions[index])));
				require(orderingHash < previousOrderingHash, 'Outcome option hashes must be provided in descending sorted order');
				previousOrderingHash = orderingHash;
			}
		}
		outcomeLabels[questionId] = outcomeOptions;
		questions[questionId] = questionData;
		questionCreatedTimestamp[questionId] = block.timestamp;
		questionIds.push(questionId);
		emit QuestionCreated(questionId, block.timestamp, questionData, outcomeOptions);

		return questionId;
	}

	/// @dev An allow-list bounds validation and excludes invisible, malformed and confusable Unicode.
	function _validatedOutcomeLabelHash(bytes memory label) private pure returns (bytes32) {
		require(label.length != 0 && label.length <= 64, 'Outcome label must use 1-64 printable ASCII characters with single interior spaces');
		// Interior spaces remain significant for uniqueness, but not for reserved protocol names.
		bytes memory withoutSpaces = new bytes(label.length);
		uint256 withoutSpacesLength;
		for (uint256 i; i < label.length; i++) {
			uint8 character = uint8(label[i]);
			require(character >= 0x20 && character <= 0x7e && (character != 0x20 || (i != 0 && i + 1 < label.length && label[i - 1] != 0x20)), 'Outcome label must use 1-64 printable ASCII characters with single interior spaces');
			// Printable ASCII only. Uppercase A–Z fold to lowercase by adding 0x20.
			if (character >= 0x41 && character <= 0x5a) label[i] = bytes1(character + 0x20);
			if (character != 0x20) withoutSpaces[withoutSpacesLength++] = label[i];
		}
		assembly ('memory-safe') {
			mstore(withoutSpaces, withoutSpacesLength)
		}
		bytes32 reservedHash = keccak256(withoutSpaces);
		require(reservedHash != keccak256('invalid') && reservedHash != keccak256('malformed'), 'Reserved protocol outcome label');
		return keccak256(label);
	}

	function getQuestionCount() external view returns (uint256) {
		return questionIds.length;
	}

	function getQuestions(uint256 startIndex, uint256 numberOfEntries) external view returns (uint256[] memory returnQuestionIds) {
		uint256 iterateUntil = Pagination.sliceEnd(startIndex, numberOfEntries, questionIds.length);
		returnQuestionIds = new uint256[](iterateUntil - startIndex);
		for (uint256 i = startIndex; i < iterateUntil; i++) {
			returnQuestionIds[i - startIndex] = questionIds[i];
		}
	}

	function _requireQuestion(uint256 questionId) private view {
		require(questionCreatedTimestamp[questionId] != 0, 'Question does not exist');
	}

	function getQuestionEndDate(uint256 questionId) external view returns (uint256) {
		_requireQuestion(questionId);
		return questions[questionId].endTime;
	}

	function getOutcomeLabels(uint256 questionId, uint256 startIndex, uint256 numberOfEntries) external view returns (string[] memory returnOutcomeLabels) {
		_requireQuestion(questionId);
		uint256 iterateUntil = Pagination.sliceEnd(startIndex, numberOfEntries, outcomeLabels[questionId].length);
		returnOutcomeLabels = new string[](iterateUntil - startIndex);
		for (uint256 i = startIndex; i < iterateUntil; i++) {
			returnOutcomeLabels[i - startIndex] = outcomeLabels[questionId][i];
		}
	}

	/// @notice Ordinary outcome count excludes Invalid. maxAnswer is inclusive.
	function getQuestionShape(uint256 questionId) external view returns (QuestionShape memory) {
		_requireQuestion(questionId);
		QuestionData storage question = questions[questionId];
		return QuestionShape(outcomeLabels[questionId].length, question.numTicks, maxAnswer[questionId], question.displayValueMax > question.displayValueMin);
	}

	/// @notice Zero is Invalid. All other answers are dense one-based ranks.
	function isMalformedAnswerOption(uint256 questionId, uint256 answer) public view returns (bool) {
		_requireQuestion(questionId);
		return answer > maxAnswer[questionId];
	}

	/// @notice Payouts begin with Invalid, followed by labels in stored order. All amounts are in question ticks.
	function encodeAnswer(uint256 questionId, uint256[] calldata payouts) external view returns (uint256) {
		_requireQuestion(questionId);
		return ConstantSumOutcomes.encode(questions[questionId].numTicks, outcomeLabels[questionId].length, payouts);
	}

	/// @notice Returns tick payouts in the same order as encodeAnswer.
	function decodeAnswer(uint256 questionId, uint256 answer) public view returns (uint256[] memory) {
		_requireQuestion(questionId);
		require(answer <= maxAnswer[questionId], 'Malformed answer');
		return ConstantSumOutcomes.decode(questions[questionId].numTicks, outcomeLabels[questionId].length, answer);
	}

	function getPayout(uint256 questionId, uint256 answer, uint256 outcomeIndex) external view returns (uint256) {
		_requireQuestion(questionId);
		uint256 count = outcomeLabels[questionId].length;
		require(outcomeIndex <= count, 'Unknown outcome');
		require(answer <= maxAnswer[questionId], 'Malformed answer');
		return ConstantSumOutcomes.payout(questions[questionId].numTicks, count, answer, outcomeIndex);
	}

	function getAnswerOptionName(uint256 questionId, uint256 answer) external view returns (string memory) {
		_requireQuestion(questionId);
		if (answer == 0) return 'Invalid';
		if (answer > maxAnswer[questionId]) return 'Malformed';
		QuestionData storage question = questions[questionId];
		string[] storage labels = outcomeLabels[questionId];
		if (question.displayValueMax > question.displayValueMin) return ScalarOutcomes.getScalarOutcomeName(answer - 1, question.answerUnit, question.numTicks, question.displayValueMin, question.displayValueMax);
		if (question.numTicks == 1) return labels[answer - 1];
		uint256[] memory payouts = decodeAnswer(questionId, answer);
		string memory name;
		for (uint256 i = 0; i < labels.length; i++) {
			name = string.concat(name, i == 0 ? '' : ', ', labels[i], ': ', DecimalStrings.toString(payouts[i + 1]));
		}
		return name;
	}
}
