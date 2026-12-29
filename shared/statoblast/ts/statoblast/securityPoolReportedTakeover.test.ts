import { expect, test } from 'bun:test'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { securityPoolReportedPosition } from './securityPool.js'

const unit = 10n ** 18n
const pool = { securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit }
const position = { rep: 200n * unit, commitment: 100n * unit, maxHealthyPrice: unit, liquidationStarted: 0n }
const report = (price: bigint) => ({ conservativePrice: price, liquidationPrice: price, demandRawCollateral: 100n * unit, healthyCommitmentRawCollateral: 0n, settlementTimestamp: 50n, reporterBudget: { reporter: zeroAddress, attoRep: unit } })

test('an uncollected share of unsold REP protects a position from a reported takeover', () => {
	expect(securityPoolReportedPosition(pool, position, report(2n * unit))).toMatchObject({ rep: 200n * unit, liquidationStarted: 50n })
	expect(securityPoolReportedPosition(pool, { ...position, leftoverAttoRep: 200n * unit }, report(2n * unit))).toMatchObject({ rep: 400n * unit, liquidationStarted: 0n })
	// The report still judges the REP collected so far, so a share that is too small does not stop the liquidation.
	expect(securityPoolReportedPosition(pool, { ...position, leftoverAttoRep: 199n * unit }, report(2n * unit))).toMatchObject({ rep: 399n * unit, liquidationStarted: 50n })
	// The share also adds to the pool's backing: 50 + 10 of 100 committed is backed, so the 40 short shares the 10 spare.
	const partial = { ...report(2n * unit), demandRawCollateral: 90n * unit, healthyCommitmentRawCollateral: 50n * unit }
	expect(securityPoolReportedPosition(pool, { ...position, leftoverAttoRep: 40n * unit }, partial).liquidationTerms[2]).toBe((40n * unit * 10n) / 40n)
})
