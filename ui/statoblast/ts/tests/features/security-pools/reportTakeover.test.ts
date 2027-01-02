import { expect, test } from 'bun:test'
import { minimumSecurityPoolHealthFactorBps as minimumHealth } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { getAddress } from '@zoltar/core-shared/evm/ethereum'
import * as copy from '@zoltar/ui-statoblast-shared/copy/securityPoolReportTakeover.js'
import { quoteReportTakeover, reportTakeoverStillFits } from '@zoltar/ui-statoblast-shared/features/security-pools/lib/reportTakeover.js'
import { owner, unit } from './capitalFixture.js'

type SecurityPoolReportTakeover = Parameters<typeof quoteReportTakeover>[0]
const reporterBudget = { reporter: owner, attoRep: 1_000n * unit }
const other = getAddress('0x00000000000000000000000000000000000000aa')
/** 100 of commitment pledged by 400 REP, reported at 4 REP with a 2x requirement: 800 REP needed, nothing covered. */
const state = (overrides: Partial<SecurityPoolReportTakeover> = {}): SecurityPoolReportTakeover => ({
	positionId: 7n,
	uncertainty: 0n,
	alreadyOpen: false,
	aggregateAuction: false,
	sourceOwner: other,
	position: {
		owner: other,
		feesRawCollateral: 0n,
		targetCommitment: 100n * unit,
		rep: 400n * unit,
		commitment: 100n * unit,
		queued: false,
		maxHealthyPrice: 2n * unit,
		liquidationStarted: 1_000n,
		liquidationElapsed: 0n,
		takeoverRewardPaidAttoRep: 0n,
		reporterBudget,
		liquidationTerms: [4n * unit, 4n * unit, 50n * unit],
	},
	pool: { securityMultiplierBps: 20_000n, totalCommitmentRawCollateral: 100n * unit, conservativePrice: 4n * unit, demandRawCollateral: 100n * unit, economics: { minimumCommitmentRawCollateral: unit } },
	funder: { address: owner, freeAttoRep: 3_000n * unit, rep: 0n, commitment: 0n, queued: false },
	...overrides,
})

test('a report takeover quote earns the capped reporter fee with a floor just below it', () => {
	const { reason, preview } = quoteReportTakeover(state(), undefined, undefined, minimumHealth)
	expect(reason).toBeUndefined()
	expect(preview?.reward).toBe(8n * unit)
	expect(preview?.minimumReward).toBe((8n * unit * 99n) / 100n)
	expect(preview?.maximumOwnAttoRep).toBe(3_000n * unit)
	expect(quoteReportTakeover(state({ position: { ...state().position, reporterBudget: { reporter: owner, attoRep: 3n * unit } } }), undefined, undefined, minimumHealth).preview?.reward).toBe(3n * unit)
})

test.each([
	['an unclaimed auction lot', { aggregateAuction: true }, 'Choose an individual repair auction bid.'],
	['the reporter’s own position', { sourceOwner: owner }, copy.notTransferable],
	['a position already open to takeover', { alreadyOpen: true }, copy.alreadyLiquidating],
	['a price that keeps the position healthy', { position: { ...state().position, liquidationStarted: 0n } }, copy.noLiquidation],
	['a receiver with a queued reduction', { funder: { ...state().funder, queued: true } }, 'Your position has a waiting reduction. It must complete, or you must cancel it, before you can take over another position.'],
] satisfies [string, Partial<SecurityPoolReportTakeover>, string][])('explains %s', (_name, overrides, reason) => {
	expect(quoteReportTakeover(state(overrides), undefined, undefined, minimumHealth).reason).toBe(reason)
})

test('a reward floor above the estimate is refused and a newer quote must stay inside the signed limits', () => {
	expect(quoteReportTakeover(state(), undefined, 9n * unit, minimumHealth).reason).toBe('The minimum must be positive and cannot be above the quoted reporter fee.')
	const signed = quoteReportTakeover(state(), undefined, undefined, minimumHealth).preview
	const richer = quoteReportTakeover(state({ funder: { ...state().funder, freeAttoRep: 3_001n * unit } }), undefined, undefined, minimumHealth).preview
	if (signed === undefined || richer === undefined) throw new Error('Missing preview')
	expect(reportTakeoverStillFits(signed, signed)).toBe(true)
	expect(reportTakeoverStillFits(signed, richer)).toBe(false)
	expect(reportTakeoverStillFits(signed, { ...signed, reward: signed.minimumReward - 1n })).toBe(false)
	expect(reportTakeoverStillFits(signed, { ...signed, uncertainty: 1n })).toBe(false)
	// The ledger rejects a takeover of more commitment than the position still has.
	expect(reportTakeoverStillFits(signed, { ...signed, sourceCommitment: signed.commitment - 1n })).toBe(false)
})

test('a quote keeps the chosen minimum health and refuses one that the receiver cannot meet', () => {
	// 3,000 REP and the 8 REP fee back 50 WETH, which needs 400 REP at 100% health.
	const commitment = 50n * unit
	expect(quoteReportTakeover(state(), commitment, undefined, 15_000n).preview?.minimumHealthBps).toBe(15_000n)
	expect(quoteReportTakeover(state(), commitment, undefined, 1_000_000n).reason).toContain('REP')
})
