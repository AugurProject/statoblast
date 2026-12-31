import { ceilDiv } from '@zoltar/core-shared/math/bigint'
const MAX_UINT256 = (1n << 256n) - 1n
/** Raw LP units permanently locked on the first mint; checked against the pair getter. */
export const MINIMUM_LIQUIDITY = 1_000n
const BPS_DENOMINATOR = 10_000n

export type SwapQuote = Readonly<{ amountIn: bigint; amountOut: bigint; feeNumerator: bigint; feeDenominator: bigint }>

/** Solidity checks these values as uint256, so a quote reverts on chain when one of them overflows. */
function requireUint256(value: bigint) {
	if (value > MAX_UINT256) throw new RangeError('Swap amount exceeds uint256')
	return value
}

function requirePositive(value: bigint, label: string) {
	if (value <= 0n) throw new Error(`${label} must be positive`)
}

/** Mirrors TwoWayConstantProductMath.quoteExactOutput: the fee is added to the input, which rounds up. */
export function quoteExactOutput(reserveIn: bigint, reserveOut: bigint, amountOut: bigint, feeBps: bigint): SwapQuote {
	requirePositive(reserveIn, 'reserveIn')
	requirePositive(reserveOut, 'reserveOut')
	if (amountOut <= 0n || amountOut >= reserveOut) throw new Error('amountOut is out of range')
	if (feeBps < 0n || feeBps >= BPS_DENOMINATOR) throw new Error('feeBps is out of range')
	const amountIn = requireUint256(ceilDiv(requireUint256(reserveIn * BPS_DENOMINATOR) * amountOut, requireUint256((reserveOut - amountOut) * (BPS_DENOMINATOR - feeBps))))
	return { amountIn, amountOut, feeNumerator: amountIn * feeBps, feeDenominator: BPS_DENOMINATOR }
}

/** Mirrors TwoWayConstantProductMath.quoteExactInput: the fee is taken from the input and the output rounds down. */
export function quoteExactInput(reserveIn: bigint, reserveOut: bigint, amountIn: bigint, feeBps: bigint): SwapQuote {
	requirePositive(reserveIn, 'reserveIn')
	requirePositive(reserveOut, 'reserveOut')
	requirePositive(amountIn, 'amountIn')
	if (feeBps < 0n || feeBps >= BPS_DENOMINATOR) throw new Error('feeBps is out of range')
	const adjusted = amountIn * (BPS_DENOMINATOR - feeBps)
	const amountOut = (reserveOut * adjusted) / requireUint256(reserveIn * BPS_DENOMINATOR + adjusted)
	if (amountOut <= 0n || amountOut >= reserveOut) throw new Error('amountOut is out of range')
	return { amountIn, amountOut, feeNumerator: amountIn * feeBps, feeDenominator: BPS_DENOMINATOR }
}

/** Mirrors TwoWayConstantProductMath.conditionalYesBps: the YES price is the NO share of the reserves. */
export function conditionalYesBps(yesReserve: bigint, noReserve: bigint) {
	if (yesReserve < 0n || noReserve < 0n || yesReserve + noReserve === 0n) throw new Error('Empty reserves')
	return (BPS_DENOMINATOR * noReserve) / requireUint256(yesReserve + noReserve)
}
