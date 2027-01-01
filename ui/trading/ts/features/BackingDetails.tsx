import { collateralAsset } from '../protocol/collateral.js'
import { formatTrimmedUnits } from '@zoltar/ui-core-shared/lib/formatters.js'
import { formatRoundedUnits } from '../lib/format.js'
import { attoSharesToRawCollateral } from '../lib/shareValue.js'
import { liveBalancesForMarket, type LiveBalances, type LiveMarket } from '../protocol/live.js'
import * as payoutCopy from '../copy/payout.js'
import { DataGrid } from '@zoltar/ui-core-shared/components/DataGrid.js'
import { MetricField } from '@zoltar/ui-core-shared/components/MetricField.js'
import { lpReserveClaims } from './portfolioModel.js'

function formatCollateralFee(amount: bigint, market: LiveMarket) {
	const value = formatRoundedUnits(amount, collateralAsset(market).decimals, 6)
	return `${amount > 0n && value === '0' ? '<0.000001' : value} ${collateralAsset(market).symbol}`
}

function holdingsFeeRange(market: LiveMarket, balances: LiveBalances, feeRawCollateral: bigint) {
	const claims = lpReserveClaims(market, balances.lp)
	const quantities = [balances.invalid, balances.yes + claims.yes, balances.no + claims.no]
	const outcomes = market.questionOutcome === 3 ? quantities : quantities.filter((_amount, index) => index === market.questionOutcome)
	const first = outcomes[0]
	if (first === undefined) return undefined
	const minimum = outcomes.reduce((least, amount) => (amount < least ? amount : least), first)
	const maximum = outcomes.reduce((most, amount) => (amount > most ? amount : most), first)
	const feeRate = { settlementRawCollateral: feeRawCollateral, shareTokenSupplyAttoShares: market.shareTokenSupplyAttoShares }
	return { minimum: formatCollateralFee(attoSharesToRawCollateral(minimum, feeRate), market), maximum: formatCollateralFee(attoSharesToRawCollateral(maximum, feeRate), market) }
}

export function BackingDetails({ market, balances }: { market: LiveMarket; balances?: LiveBalances | undefined }) {
	if (market.loadError !== undefined) return undefined
	const valuation = market.valuation
	if (valuation === undefined || market.settlementRawCollateral === 0n || market.shareTokenSupplyAttoShares === 0n) return undefined
	const feeRawCollateral = market.settlementRawCollateral - valuation.projectedRawCollateral
	const feeReduction = (feeRawCollateral * 1_000_000n) / market.settlementRawCollateral
	const scopedBalances = liveBalancesForMarket(balances, market)
	const fees = scopedBalances === undefined ? undefined : holdingsFeeRange(market, scopedBalances, feeRawCollateral)
	return (
		<DataGrid dense>
			<MetricField label={fees === undefined ? payoutCopy.feeProjection : payoutCopy.positionFeeProjection}>{payoutCopy.formatHoldingFeeValue(formatTrimmedUnits(feeReduction, 4, 4), fees)}</MetricField>
		</DataGrid>
	)
}
