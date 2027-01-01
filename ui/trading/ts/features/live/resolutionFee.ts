import { paymentPercent } from '../../copy/liquidity.js'
import { formatCollateralAmount } from '../../protocol/collateral.js'
import type { LiveMarket } from '../../protocol/liveMarket.js'

// The fee is charged later on claims that can change, so it shows fewer digits than the exact upfront charges.
const ESTIMATE_DIGITS = 6

/** The buyer's estimated share of the later reporting fee, with its share of the upfront payment. */
export function formatResolutionFee({ estimatedResolutionFee, spent }: { estimatedResolutionFee: bigint; spent: bigint }, market: LiveMarket) {
	return `${formatCollateralAmount(estimatedResolutionFee, market, ESTIMATE_DIGITS)} (${paymentPercent(estimatedResolutionFee, spent)})`
}
