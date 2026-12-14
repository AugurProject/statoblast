// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState as State, ClaimUnits, ScaledNetCash } from './SecurityPoolSettlementState.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Claim weights trade at the book's net cash per unit; rounding dust joins the fee carry.
library SecurityPoolSettlementMath {
	uint256 internal constant SCALE = 1e9;
	uint256 internal constant LIMIT = 1 << 128;

	function netCash(uint256 cash, uint256 remainder) internal pure returns (ScaledNetCash) {
		require(cash < LIMIT, 'Settlement cash too large');
		return ScaledNetCash.wrap(cash * SCALE - remainder);
	}

	function mintUnits(uint256 cash, uint256 units, ScaledNetCash net) internal pure returns (uint256 added) {
		if (cash == 0) return 0;
		if (units == 0) return cash * SCALE;
		require(ScaledNetCash.unwrap(net) != 0, 'Settlement backing exhausted');
		added = Math.mulDiv(cash * SCALE, units, ScaledNetCash.unwrap(net));
		require(added != 0 && Math.mulDiv(added, ScaledNetCash.unwrap(net), units) >= (cash - 1) * SCALE, 'Settlement purchase below unit precision');
	}

	function rawValue(uint256 weight, ScaledNetCash net, uint256 units, Math.Rounding rounding) internal pure returns (uint256) {
		return weight == 0 || units == 0 ? 0 : Math.mulDiv(weight, ScaledNetCash.unwrap(net), units * SCALE, rounding);
	}

	function scaledValue(uint256 weight, ScaledNetCash net, uint256 units) internal pure returns (uint256) {
		return weight == 0 || units == 0 ? 0 : Math.mulDiv(weight, ScaledNetCash.unwrap(net), units);
	}

	/// @dev A partial burn rounds down; the last burn consumes every remaining unit.
	function unitsForRedeemedShares(uint256 units, uint256 supply, uint256 burnedShares) internal pure returns (uint256) {
		return burnedShares == supply ? units : Math.mulDiv(units, burnedShares, supply);
	}

	function cashForUnits(uint256 cash, uint256 units, uint256 remainder, uint256 burned) internal pure returns (uint256) {
		if (burned == 0) return 0;
		return burned == units ? cash : rawValue(burned, netCash(cash, remainder), units, Math.Rounding.Floor);
	}

	function feeCash(uint256 fees, ScaledNetCash net, uint256 units, uint256 remainder) internal pure returns (uint256 cash, uint256 nextRemainder) {
		uint256 earned = scaledValue(fees, net, units) + remainder;
		return (earned / SCALE, earned % SCALE);
	}

	/// @dev Newly minted principal-unit weight, not total principal or raw cash.
	/// Existing questions round the proportional increment up; the first mint uses addedUnits.
	function _principalIncrement(ClaimUnits previous, uint256 supply, uint256 shares, ClaimUnits added) private pure returns (ClaimUnits) {
		return
			supply == 0
				? added
				: ClaimUnits.wrap(Math.mulDiv(ClaimUnits.unwrap(previous), shares, supply, Math.Rounding.Ceil));
	}

	/// @dev Mutate the in-memory claim only. The book carries dust after recording the deposit.
	function applyMint(State.WeightedQuestion memory state, uint256 outcomeShares, uint256 creditedUnits) internal pure {
		ClaimUnits added = _principalIncrement(state.principal, state.outcomeSupplyAttoShares, outcomeShares, ClaimUnits.wrap(creditedUnits));
		uint256 principal = ClaimUnits.unwrap(state.principal) + ClaimUnits.unwrap(added);
		require(principal < LIMIT, 'Principal above precision bound');
		state.principal = ClaimUnits.wrap(principal);
		state.units += creditedUnits;
		state.outcomeSupplyAttoShares += outcomeShares;
	}

	/// @dev Both ratios use the original supply. Principal rounds up and the fee rate rounds down.
	function applyRedemption(State.WeightedQuestion memory state, uint256 outcomeShares, uint256 unitsBurned) internal pure {
		state.units -= unitsBurned;
		uint256 supply = state.outcomeSupplyAttoShares;
		uint256 remainingShares = supply - outcomeShares;
		state.principal = ClaimUnits.wrap(Math.mulDiv(ClaimUnits.unwrap(state.principal), remainingShares, supply, Math.Rounding.Ceil));
		if (state.unitsPerSecond != 0)
			state.unitsPerSecond = Math.mulDiv(state.unitsPerSecond, remainingShares, supply);
		state.outcomeSupplyAttoShares = remainingShares;
	}

	/// @dev Round the target allocation up before converting scaled cash to raw units.
	/// Keep both ceiling steps and include the carried fee remainder.
	/// Domain: denominator > 0 and ceil(units * numerator / denominator) + remainder fits uint256.
	/// A representable raw result alone is insufficient. Production targets bound the allocation
	/// by (2^128 - 1) * SCALE, and fee carry is below SCALE; see INV-04.
	function requiredCash(uint256 units, uint256 numerator, uint256 denominator, uint256 remainder) internal pure returns (uint256) {
		return Math.ceilDiv(Math.mulDiv(units, numerator, denominator, Math.Rounding.Ceil) + remainder, SCALE);
	}

	function feeBudget(uint256 questionUnits, uint256 supply, uint256 minimumRate, ScaledNetCash net, uint256 totalUnits) internal pure returns (uint256) {
		if (ScaledNetCash.unwrap(net) == 0 || totalUnits == 0) return 0;
		uint256 reservedCash = Math.mulDiv(supply, minimumRate, 1e18, Math.Rounding.Ceil);
		if (reservedCash > rawValue(questionUnits, net, totalUnits, Math.Rounding.Floor)) return 0;
		uint256 reservedUnits = Math.mulDiv(reservedCash, totalUnits * SCALE, ScaledNetCash.unwrap(net), Math.Rounding.Ceil);
		return questionUnits > reservedUnits ? questionUnits - reservedUnits : 0;
	}

	/// @dev Reported units: full-precision claim weights rounded up to whole units.
	function wholeUnits(uint256 units) internal pure returns (uint256) {
		return Math.ceilDiv(units, SCALE);
	}

	/// @dev Build a detached result. Only these two projections know the ABI
	/// names for principal and rate. The book never consumes either projection.
	function weightView(State.WeightedQuestion memory weights) internal pure returns (State.Question memory result) {
		result.units = weights.units;
		result.outcomeSupplyAttoShares = weights.outcomeSupplyAttoShares;
		result.finalAfter = weights.finalAfter;
		result.resolutionFeeCharged = weights.resolutionFeeCharged;
		result.feeRateAttoEthPerSecond = weights.unitsPerSecond;
		result.feeStart = weights.feeStart;
		result.feeEnd = weights.feeEnd;
		result.feePrincipalAttoEth = ClaimUnits.unwrap(weights.principal);
	}

	function cashView(State.WeightedQuestion memory weights, ScaledNetCash scaledNetCash, uint256 totalWeight) internal pure returns (State.Question memory result) {
		result = weightView(weights);
		result.units = wholeUnits(weights.units);
		result.feePrincipalAttoEth = rawValue(ClaimUnits.unwrap(weights.principal), scaledNetCash, totalWeight, Math.Rounding.Ceil);
		// The displayed rate retains SCALE precision and rounds down.
		result.feeRateAttoEthPerSecond = scaledValue(weights.unitsPerSecond, scaledNetCash, totalWeight);
	}

	function quoteRedemption(uint256 cash, uint256 units, uint256 remainder, State.WeightedQuestion memory state, uint256 outcomeShares, bool mature) internal pure returns (uint256 payout, uint256 unitsBurned) {
		uint256 burned = redemptionUnits(state, outcomeShares);
		if (burned == 0) return (0, 0);
		return (_redemptionCash(cash, units, remainder, state.units, burned, mature), wholeUnits(burned));
	}

	function redemptionUnits(State.WeightedQuestion memory state, uint256 outcomeShares) internal pure returns (uint256) {
		// Losing outcome tokens may remain after every payable claim is burned.
		if (state.outcomeSupplyAttoShares == 0) return 0;
		require(outcomeShares <= state.outcomeSupplyAttoShares, 'Invalid outcome burn');
		return unitsForRedeemedShares(state.units, state.outcomeSupplyAttoShares, outcomeShares);
	}

	/// @dev Mature questions reserve their backing before an individual burn is priced.
	function _redemptionCash(uint256 cash, uint256 units, uint256 remainder, uint256 questionUnits, uint256 burned, bool mature) private pure returns (uint256) {
		if (mature) {
			uint256 reserved = cashForUnits(cash, units, remainder, questionUnits);
			return cashForUnits(reserved, questionUnits, 0, burned);
		}
		return cashForUnits(cash, units, remainder, burned);
	}

	/// @dev Check the cash bound before scaling and the unit bound after pricing.
	function checkedMintUnits(uint256 cash, uint256 bookCash, uint256 bookUnits, uint256 remainder) internal pure returns (uint256 added) {
		require(cash < LIMIT - bookCash, 'Settlement cash too large');
		added = mintUnits(cash, bookUnits, netCash(bookCash, remainder));
		require(added < LIMIT - bookUnits, 'Settlement units too large');
	}

	function normalizeFeeStream(uint128 rate, uint48 end, uint48 clock, uint256 budget, uint48 granularity, uint48 limit) internal pure returns (uint128, uint48) {
		if (rate == 0) return (0, 0);
		uint256 last = Math.min(Math.min(end, limit - 1), uint256(clock) + budget / rate);
		last -= last % granularity;
		if (last <= clock) return (0, 0);
		return (rate, uint48(last));
	}

	/// @dev An empty book starts at par. Otherwise price the added weight
	/// at the existing net cash index, rounded up to raw collateral units.
	function quoteMintPrincipal(State.WeightedQuestion memory state, uint256 shares, uint256 creditedUnits, uint256 cash, uint256 bookCash, uint256 bookUnits, uint256 remainder) internal pure returns (uint256) {
		ClaimUnits added = _principalIncrement(state.principal, state.outcomeSupplyAttoShares, shares, ClaimUnits.wrap(creditedUnits));
		uint256 increment = ClaimUnits.unwrap(added);
		require(ClaimUnits.unwrap(state.principal) + increment < LIMIT, 'Settlement principal too large');
		if (bookUnits == 0) return cash;
		return rawValue(increment, netCash(bookCash, remainder), bookUnits, Math.Rounding.Ceil);
	}

	/// @dev Price the uncredited fraction at the pre-mint index. It belongs to
	/// fee carry, so incumbent units cannot profit from share rounding.
	function mintDust(uint256 cash, uint256 creditedUnits, uint256 bookCash, uint256 bookUnits, uint256 remainder) internal pure returns (uint256) {
		if (bookUnits == 0) return 0;
		return
			cash * SCALE -
			Math.mulDiv(creditedUnits, ScaledNetCash.unwrap(netCash(bookCash, remainder)), bookUnits, Math.Rounding.Ceil);
	}
}
