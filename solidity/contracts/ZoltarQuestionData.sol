// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { ConstantSumOutcomes } from './ConstantSumOutcomes.sol';
import { Pagination } from './Pagination.sol';

/// @notice Content-addressed questions. Every question stores its ordinary outcome labels explicitly.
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

	struct QuestionResult {
		bool exists;
		uint256 createdAt;
		uint256 outcomeCount;
		QuestionData question;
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
		require(maxAnswer[questionId] == 0, 'Question already exists and cannot be created twice');
		require(questionData.endTime >= questionData.startTime, 'Question end time must be on or after the start time');
		maxAnswer[questionId] = ConstantSumOutcomes.maxAnswer(questionData.numTicks, outcomeOptions.length);
		// Range metadata fixes the label order so the second weight increases
		// with the displayed value. Other questions use canonical hash order.
		if (questionData.displayValueMin != 0 || questionData.displayValueMax != 0 || bytes(questionData.answerUnit).length != 0) {
			require(outcomeOptions.length == 2 && keccak256(bytes(outcomeOptions[0])) == keccak256('Lower') && keccak256(bytes(outcomeOptions[1])) == keccak256('Upper'), 'Range metadata requires Lower and Upper');
			require(questionData.displayValueMax > questionData.displayValueMin, 'Scalar question display max must be greater than display min');
		} else {
			bytes32 previous;
			for (uint256 index; index < outcomeOptions.length; index++) {
				bytes32 identity = _validatedOutcomeLabelHash(bytes(outcomeOptions[index]));
				if (index != 0) {
					require(identity != previous, 'Outcome labels must be unique ignoring case');
					require(identity < previous, 'Outcome option hashes must be provided in descending sorted order');
				}
				previous = identity;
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
		return Pagination.questionPage(questionIds, startIndex, numberOfEntries);
	}

	/// @notice One result per requested ID, in order. Unknown IDs have exists=false and zero or empty fields.
	/// @dev The outcome count excludes Invalid. Read individual labels with getOutcomeLabel.
	function getQuestionsByIds(uint256[] calldata ids) external view returns (QuestionResult[] memory results) {
		results = new QuestionResult[](ids.length);
		for (uint256 i; i < ids.length; i++) {
			uint256 id = ids[i];
			// Registration requires at least two ordinary outcomes.
			uint256 count = outcomeLabels[id].length;
			if (count == 0) continue;
			results[i] = QuestionResult(true, questionCreatedTimestamp[id], count, questions[id]);
		}
	}

	/// @dev Every registered question has at least two ordinary answers.
	function _requireMaxAnswer(uint256 questionId) private view returns (uint256 maximum) {
		maximum = maxAnswer[questionId];
		require(maximum != 0, 'Question does not exist');
	}

	function getQuestionEndDate(uint256 questionId) external view returns (uint256) {
		_requireMaxAnswer(questionId);
		return questions[questionId].endTime;
	}

	/// @notice Ordinary outcome count excludes Invalid. maxAnswer is inclusive.
	function getQuestionShape(uint256 questionId) external view returns (QuestionShape memory) {
		uint256 maximum = _requireMaxAnswer(questionId);
		QuestionData storage question = questions[questionId];
		return QuestionShape(outcomeLabels[questionId].length, question.numTicks, maximum, question.displayValueMax > question.displayValueMin);
	}

	/// @notice Zero is Invalid. All other answers are dense one-based ranks.
	function isMalformedAnswerOption(uint256 questionId, uint256 answer) external view returns (bool) {
		return answer > _requireMaxAnswer(questionId);
	}

	/// @dev Registration requires at least two ordinary outcomes, so a zero count means the ID is unknown.
	function _requireOutcomeCount(uint256 questionId) private view returns (uint256 count) {
		count = outcomeLabels[questionId].length;
		require(count != 0, 'Question does not exist');
	}

	/// @notice Index zero is Invalid and ordinary labels start at one.
	function getOutcomeLabel(uint256 questionId, uint256 outcomeIndex) external view returns (string memory) {
		uint256 count = _requireOutcomeCount(questionId);
		if (outcomeIndex == 0) return 'Invalid';
		require(outcomeIndex <= count, 'Unknown outcome');
		return outcomeLabels[questionId][outcomeIndex - 1];
	}
}
