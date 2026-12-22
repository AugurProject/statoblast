// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

/// @notice Base-10 formatting for unsigned integers and signed fixed-point values.
library DecimalStrings {
	/// @notice Formats value scaled by 10^decimals, omitting trailing fractional zeros.
	/// @dev Use 18 decimals for Zoltar scalar values. Inserting the decimal point
	/// into the digits avoids exponentiation even for scales beyond uint256.
	function intToDecimalString(int256 value, uint256 decimals) internal pure returns (string memory) {
		require(decimals <= 255, 'Decimal precision exceeds 255');
		if (value == 0) return '0';
		// Negate before restoring the last unit in unsigned space so int256.min fits.
		uint256 magnitude = value < 0 ? uint256(-(value + 1)) + 1 : uint256(value);
		while (decimals > 0 && magnitude % 10 == 0) {
			magnitude /= 10;
			decimals--;
		}
		string memory digits = toString(magnitude);
		if (decimals == 0) return value < 0 ? string.concat('-', digits) : digits;

		uint256 remaining = bytes(digits).length;
		uint256 whole = remaining > decimals ? remaining - decimals : 1;
		bytes memory result = new bytes(whole + 1 + decimals);
		for (uint256 i = result.length; i > 0; ) {
			i--;
			if (i == whole) {
				result[i] = '.';
			} else {
				result[i] = remaining == 0 ? bytes1('0') : bytes(digits)[--remaining];
			}
		}
		return value < 0 ? string.concat('-', string(result)) : string(result);
	}

	function toString(uint256 absoluteValue) internal pure returns (string memory) {
		if (absoluteValue == 0) return '0';
		uint256 tempValue = absoluteValue;
		uint256 digits;
		while (tempValue != 0) {
			digits++;
			tempValue /= 10;
		}
		bytes memory buffer = new bytes(digits);
		while (absoluteValue != 0) {
			digits--;
			buffer[digits] = bytes1(uint8(48 + uint8(absoluteValue % 10)));
			absoluteValue /= 10;
		}
		return string(buffer);
	}
}
