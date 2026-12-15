/** Indexed by PriceReportRejectionReason in OraclePriceTypes.sol. Zero is None and cannot describe a rejection. */
const priceReportRejectionReasons = [undefined, 'Security pool reporting window closed', 'Counter saturated', 'Report uneconomic', 'Report REP inventory budget insufficient', 'Report timestamp not newer', 'Report stale', 'Oracle liquidation price is zero'] as const

export const priceReportRejectionReason = (reason: number | bigint | string): string => {
	// Indexed events can also carry a text reason. Only decimal digits encode an enum value.
	if (typeof reason === 'string' && reason.trim() !== '' && !/^\d+$/u.test(reason)) return reason
	return priceReportRejectionReasons[Number(reason)] ?? `Unknown rejection reason (${reason})`
}
