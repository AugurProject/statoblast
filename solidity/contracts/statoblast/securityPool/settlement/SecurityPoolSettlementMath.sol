// SPDX-License-Identifier: Unlicense
pragma solidity 0.8.39;

import { SecurityPoolSettlementState as State, ClaimUnits, ScaledNetCash } from './SecurityPoolSettlementState.sol';
import { Math } from '../../openOracle/openzeppelin/contracts/utils/math/Math.sol';

/// @dev Claim weights trade at the collateral state's net cash per unit; rounding dust joins the fee carry.
library SecurityPoolSettlementMath {
	uint256 internal constant SCALE = 1e9;
	uint256 internal constant LIMIT = 1 << 128;

	/// @dev One pricing instant. Cash is raw collateral, units are full-precision
	/// claim weights, remainder is sub-unit cash already earned by the fee escrow.
	/// Net backing per unit = (cash * SCALE - remainder) / units.
	struct Backing {
		uint256 cash;
		uint256 units;
		uint256 remainder;
	}

	/// @dev One purchase priced against one pre-deposit snapshot. The principal
	/// preview and the write both consume this quote before the collateral state adds cash.
	struct MintQuote {
		Backing backing;
		State.WeightedQuestion question;
		uint256 rawCash;
		uint256 shares;
		ClaimUnits creditedUnits;
	}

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

	/// @dev Compute a new basket without modifying the input. Execution moves
	/// the whole cash to escrow. Previews only need the remaining backing.
	function backingAfterFees(Backing memory beforeFees, ClaimUnits feeUnits) internal pure returns (Backing memory remaining, uint256 escrowCash) {
		uint256 weight = ClaimUnits.unwrap(feeUnits);
		ScaledNetCash net = netCash(beforeFees.cash, beforeFees.remainder);
		uint256 earned = scaledValue(weight, net, beforeFees.units) + beforeFees.remainder;
		escrowCash = earned / SCALE;
		remaining.units = beforeFees.units - weight;
		remaining.remainder = earned % SCALE;
		remaining.cash = beforeFees.cash - escrowCash;
	}

	struct Release {
		ClaimUnits weight;
		uint256 cash;
		uint256 dust;
	}

	/// @dev Full removal drains all cash. A partial removal rounds once in
	/// scaled cash, splitting the result into payout and sub-unit dust.
	function release(Backing memory backing, ClaimUnits units) internal pure returns (Release memory result) {
		result.weight = units;
		uint256 weight = ClaimUnits.unwrap(units);
		if (weight == 0) return result;
		if (weight == backing.units) return Release(units, backing.cash, 0);
		uint256 value = scaledValue(weight, netCash(backing.cash, backing.remainder), backing.units);
		result.cash = value / SCALE;
		result.dust = value % SCALE;
	}

	/// @dev Newly minted principal-unit weight, not total principal or raw cash.
	/// Existing questions round the proportional increment up; the first mint uses the credited weight.
	function _mintPrincipal(MintQuote memory quote) private pure returns (ClaimUnits) {
		uint256 supply = quote.question.outcomeSupplyAttoShares;
		if (supply == 0) return quote.creditedUnits;
		uint256 principal = ClaimUnits.unwrap(quote.question.principalUnits);
		return ClaimUnits.wrap(Math.mulDiv(principal, quote.shares, supply, Math.Rounding.Ceil));
	}

	/// @dev Mutate the in-memory claim only. The collateral state carries dust after recording the deposit.
	function applyMint(MintQuote memory quote) internal pure {
		State.WeightedQuestion memory state = quote.question;
		uint256 principal = ClaimUnits.unwrap(state.principalUnits) + ClaimUnits.unwrap(_mintPrincipal(quote));
		require(principal < LIMIT, 'Principal above precision bound');
		state.principalUnits = ClaimUnits.wrap(principal);
		state.units += ClaimUnits.unwrap(quote.creditedUnits);
		state.outcomeSupplyAttoShares += quote.shares;
	}

	/// @dev Both ratios use the original supply. Principal rounds up and the fee rate rounds down.
	function applyRedemption(State.WeightedQuestion memory state, uint256 outcomeShares, ClaimUnits unitsBurned) internal pure {
		state.units -= ClaimUnits.unwrap(unitsBurned);
		uint256 supply = state.outcomeSupplyAttoShares;
		uint256 remainingShares = supply - outcomeShares;
		state.principalUnits = ClaimUnits.wrap(Math.mulDiv(ClaimUnits.unwrap(state.principalUnits), remainingShares, supply, Math.Rounding.Ceil));
		if (state.unitsPerSecond != 0) state.unitsPerSecond = Math.mulDiv(state.unitsPerSecond, remainingShares, supply);
		state.outcomeSupplyAttoShares = remainingShares;
	}

	/// @dev Round the target allocation up before converting scaled cash to raw units.
	/// Keep both ceiling steps and include the carried fee remainder.
	/// Domain: denominator > 0 and ceil(units * numerator / denominator) + remainder fits uint256.
	/// A representable raw result alone is insufficient. Production targets bound the allocation
	/// by (2^128 - 1) * SCALE, and fee carry is below SCALE; see I-MIN-CASH.
	function requiredCollateral(uint256 units, uint256 numerator, uint256 denominator, uint256 remainder) internal pure returns (uint256) {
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

	function cashView(State.WeightedQuestion memory weights, ScaledNetCash scaledNetCash, uint256 totalWeight) internal pure returns (State.Question memory result) {
		result.outcomeSupplyAttoShares = weights.outcomeSupplyAttoShares;
		result.finalAfter = weights.finalAfter;
		result.resolutionFeeCharged = weights.resolutionFeeCharged;
		result.feeStart = weights.feeStart;
		result.feeEnd = weights.feeEnd;
		result.wholeUnits = wholeUnits(weights.units);
		result.feePrincipalCash = rawValue(ClaimUnits.unwrap(weights.principalUnits), scaledNetCash, totalWeight, Math.Rounding.Ceil);
		// The displayed rate retains SCALE precision and rounds down.
		result.scaledFeeCashPerSecond = scaledValue(weights.unitsPerSecond, scaledNetCash, totalWeight);
	}

	function redemptionUnits(State.WeightedQuestion memory state, uint256 outcomeShares) internal pure returns (ClaimUnits) {
		// Losing outcome tokens may remain after every payable claim is burned.
		if (state.outcomeSupplyAttoShares == 0) return ClaimUnits.wrap(0);
		require(outcomeShares <= state.outcomeSupplyAttoShares, 'Invalid outcome burn');
		return ClaimUnits.wrap(unitsForRedeemedShares(state.units, state.outcomeSupplyAttoShares, outcomeShares));
	}

	/// @dev Invert checkedMintUnits at a funded checkpoint. Minting rounds down,
	/// so the first rejected deposit is the ceiling of the remaining units' value.
	function mintCapacity(Backing memory backing) internal pure returns (uint256) {
		uint256 cashRoom = LIMIT - 1 - backing.cash;
		if (backing.units == 0) return Math.min(cashRoom, (LIMIT - 1) / SCALE);
		uint256 firstRejected = rawValue(LIMIT - backing.units, netCash(backing.cash, backing.remainder), backing.units, Math.Rounding.Ceil);
		return Math.min(cashRoom, firstRejected - 1);
	}

	/// @dev Check the cash bound before scaling and the unit bound after pricing.
	function checkedMintUnits(uint256 cash, Backing memory backing) internal pure returns (uint256 added) {
		require(cash < LIMIT - backing.cash, 'Settlement cash too large');
		added = mintUnits(cash, backing.units, netCash(backing.cash, backing.remainder));
		require(added < LIMIT - backing.units, 'Settlement units too large');
	}

	function normalizeFeeStream(uint128 rate, uint48 end, uint48 clock, uint256 budget, uint48 granularity, uint48 limit) internal pure returns (uint128, uint48) {
		if (rate == 0) return (0, 0);
		uint256 last = Math.min(Math.min(end, limit - 1), uint256(clock) + budget / rate);
		last -= last % granularity;
		if (last <= clock) return (0, 0);
		return (rate, uint48(last));
	}

	/// @dev An empty collateral state starts at par. Otherwise price the added weight
	/// at the existing net cash index, rounded up to raw collateral units.
	function quoteMintPrincipal(MintQuote memory quote) internal pure returns (uint256) {
		uint256 increment = ClaimUnits.unwrap(_mintPrincipal(quote));
		require(ClaimUnits.unwrap(quote.question.principalUnits) + increment < LIMIT, 'Settlement principal too large');
		Backing memory backing = quote.backing;
		if (backing.units == 0) return quote.rawCash;
		return rawValue(increment, netCash(backing.cash, backing.remainder), backing.units, Math.Rounding.Ceil);
	}

	/// @dev Price the uncredited fraction at the pre-mint index. It belongs to
	/// fee carry, so incumbent units cannot profit from share rounding.
	function mintDust(MintQuote memory quote) internal pure returns (uint256) {
		Backing memory backing = quote.backing;
		if (backing.units == 0) return 0;
		uint256 net = ScaledNetCash.unwrap(netCash(backing.cash, backing.remainder));
		uint256 creditedValue = Math.mulDiv(ClaimUnits.unwrap(quote.creditedUnits), net, backing.units, Math.Rounding.Ceil);
		return quote.rawCash * SCALE - creditedValue;
	}
}
