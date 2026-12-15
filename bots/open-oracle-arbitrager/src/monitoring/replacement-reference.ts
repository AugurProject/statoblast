import type { Pool } from '#core/operator-types'
import { spotTwapDeviationWithinLimit } from '#core/strategy'

type Reference = Extract<Pool, { venue: 'uniswap-v3' }>

// Compute 1.0001^tick in Q192 without converting token amounts or ticks to floating point.
const scale = 1n << 192n
function tickRatio(tick: bigint) {
	let exponent = tick < 0n ? -tick : tick
	let factor = (scale * 10_001n) / 10_000n
	let ratio = scale
	while (exponent > 0n) {
		if (exponent & 1n) ratio = (ratio * factor) / scale
		factor = (factor * factor) / scale
		exponent >>= 1n
	}
	return tick < 0n ? (scale * scale) / ratio : ratio
}

/** V2 and V4 supply spot only. Bound the actual replacement ratio against a same-pair historical
 * observation, using token order from the reference pool even for native-ETH V4 hedges. */
export function replacementWithinTwap(reference: Reference, amount1: bigint, amount2: bigint, maxTicks: bigint) {
	if (reference.twapTick < -887_272n || reference.twapTick > 887_272n || maxTicks < 0n || maxTicks > 100_000n) return false
	if (reference.liquidity <= 0n || !spotTwapDeviationWithinLimit(reference.spotTick, reference.twapTick, maxTicks)) return false
	const tick = BigInt(reference.token) < BigInt(reference.quoteToken) ? -reference.twapTick : reference.twapTick
	return amount2 * scale >= amount1 * tickRatio(tick - maxTicks) && amount2 * scale <= amount1 * tickRatio(tick + maxTicks)
}
