import { expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { securityPoolReportedPosition } from './securityPool.js'

const unit = 10n ** 18n
const pool = { securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
const position = { rep: 200n * unit, commitment: 100n * unit, maxHealthyPrice: unit, liquidationStarted: 0n }
const report = (price: bigint) => ({ conservativePrice: price, liquidationPrice: price, demandRawCollateral: 100n * unit, healthyCommitmentRawCollateral: 0n, settlementTimestamp: 50n, reporterBudget: { reporter: zeroAddress, attoRep: unit } })

test('a report starts a liquidation only if the pledge does not back the commitment', () => {
	expect(securityPoolReportedPosition(pool, position, report(2n * unit))).toMatchObject({ rep: 200n * unit, liquidationStarted: 50n })
	expect(securityPoolReportedPosition(pool, { ...position, rep: 400n * unit, maxHealthyPrice: 2n * unit }, report(2n * unit))).toMatchObject({ rep: 400n * unit, liquidationStarted: 0n })
	// 60 of 100 committed is backed, so the 40 short shares the 10 spare.
	const partial = { ...report(2n * unit), demandRawCollateral: 90n * unit, healthyCommitmentRawCollateral: 60n * unit }
	expect(securityPoolReportedPosition(pool, { ...position, rep: 240n * unit }, partial).liquidationTerms[2]).toBe((40n * unit * 10n) / 40n)
})
