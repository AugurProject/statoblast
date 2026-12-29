import { expect, test } from 'bun:test'
import { projectReportedPool, reportCandidates, securityPoolReportPlan, type ReportedPoolState } from '#core/security-pool-report-strategy'
import { securityPoolObservation, securityPoolSettings, unit } from '../support/security-pool-observation.ts'

/** One healthy provider pledges 400 REP for all 100 WETH of demand; REP then loses three quarters of its value. */
function reportScenario() {
	const observation = securityPoolObservation()
	const settings = securityPoolSettings()
	const { snapshot } = observation
	const [target] = observation.positions
	if (target === undefined) throw new Error('Target missing')
	Object.assign(target, { rep: 400n * unit, maxHealthyPrice: 3n * unit, liquidationStarted: 0n })
	Object.assign(snapshot, { totalPledgedAttoRep: 400n * unit, healthyCommitmentRawCollateral: 100n * unit, ownerPrincipalAttoRep: 900n * unit, ownerCommitmentRawCollateral: 0n })
	snapshot.ownerAccount.freeAttoRep = 900n * unit
	const reported: ReportedPoolState = { price: 4n * unit, conservativePrice: 4n * unit, liquidationPrice: 4n * unit, demandRawCollateral: 100n * unit, healthyCommitmentRawCollateral: 0n, minimumReportRawCollateral: 1_000n * unit, settlementTimestamp: snapshot.timestamp + 600n, validUntil: snapshot.timestamp + 7_800n }
	const funding = { rawCollateral: unit, attoRep: 4n * unit, bountyAttoEth: 0n, settlementCostAttoEth: 0n, missingApprovals: 0n }
	const plan = (overrides: Partial<typeof funding> = {}) => securityPoolReportPlan(observation, reported, { ...funding, ...overrides }, settings, snapshot.ownerPrincipalAttoRep, 0n)
	return { observation, settings, target, reported, plan }
}

test('a report pays only while the reporter fee covers settlement, approvals, gas and minimum profit', () => {
	const { settings, target, plan } = reportScenario()
	const free = plan().plan
	if (free === undefined) throw new Error('Report plan missing')
	expect(free.position.id).toBe(target.id)
	// The reward clock starts at acceptance, so only the reporter fee counts: 2% of
	// the maximum, which is twice the 20 REP the pledge falls short by. Fees accrued before inclusion shave off dust.
	const fee = (40n * unit) / 50n
	expect(free.takeover.minimumTakeoverReward).toBeLessThanOrEqual(fee)
	expect(free.takeover.minimumTakeoverReward).toBeGreaterThan((fee * 999n) / 1_000n)
	expect(free.signedMinimumReward).toBeLessThan(free.takeover.minimumTakeoverReward)
	const surplus = free.netRewardAttoEth - settings.securityPoolPolicy.minimumNetRewardAttoEth
	expect(plan({ settlementCostAttoEth: surplus }).plan?.netRewardAttoEth).toBe(settings.securityPoolPolicy.minimumNetRewardAttoEth)
	expect(plan({ settlementCostAttoEth: surplus + 1n })).toMatchObject({ reason: expect.stringContaining('below the profitability floor') })
	// The feed refunds what it does not pay the settler, so a larger bounty only ties up ETH.
	expect(plan({ bountyAttoEth: unit }).plan?.netRewardAttoEth).toBe(free.netRewardAttoEth)
	expect(plan({ missingApprovals: 2n }).plan?.netRewardAttoEth).toBe(free.netRewardAttoEth - 2n * settings.strategy.maximumGasCostAttoEth)
})

test('existing principal never hides a better fully funded takeover', () => {
	const { observation, settings, target, plan } = reportScenario()
	target.rep = 200n * unit
	settings.securityPoolPolicy.maximumOwnFundingAttoRep = 2_000n * unit
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 2_000n * unit
	const net = [0n, 1n, 10n, 20n, 40n].map(principal => {
		observation.snapshot.ownerPrincipalAttoRep = principal * unit
		observation.snapshot.ownerAccount.freeAttoRep = principal * unit
		return plan({ settlementCostAttoEth: (3n * unit) / 10n }).plan?.netRewardAttoEth
	})
	expect(net[0]).toBeGreaterThan(unit / 2n)
	expect(new Set(net).size).toBe(1)
	// A deposit that falls short by dust takes the slightly smaller repair instead of depositing again.
	observation.snapshot.ownerPrincipalAttoRep = 0n
	observation.snapshot.ownerAccount.freeAttoRep = 0n
	const needed = plan().plan?.takeover.ownFunding
	if (needed === undefined) throw new Error('Report plan missing')
	observation.snapshot.ownerPrincipalAttoRep = needed - unit
	observation.snapshot.ownerAccount.freeAttoRep = needed - unit
	expect(plan().plan?.takeover.ownFunding).toBe(0n)
})

test('report stake counts toward the exposure limits and the bounty toward the ETH reserve', () => {
	const { observation, settings, plan } = reportScenario()
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 1_000n * unit
	expect(plan().plan).toBeDefined()
	expect(plan({ rawCollateral: 20n * unit, attoRep: 80n * unit })).toMatchObject({ reason: expect.stringContaining('exposure limit') })
	observation.walletAttoEth = unit
	expect(plan({ bountyAttoEth: unit })).toMatchObject({ reason: expect.stringContaining('Wallet ETH gas reserve') })
	expect(plan({ bountyAttoEth: unit + 1n })).toMatchObject({ reason: expect.stringContaining('does not cover the settlement bounty') })
	// Principal already in the ledger needs no wallet REP, but the report itself does.
	settings.strategy.walletAttoRepReserve = 0n
	observation.walletRep = 4n * unit
	expect(plan({ bountyAttoEth: 0n }).plan).toBeDefined()
	observation.walletRep--
	expect(plan({ bountyAttoEth: 0n })).toMatchObject({ reason: expect.stringContaining('Wallet REP does not cover') })
})

test('only positions whose liquidation the report starts are candidates', () => {
	const { observation, target } = reportScenario()
	const ids = (price: bigint) => reportCandidates(observation, price).map(({ id }) => id)
	expect(ids(4n * unit)).toEqual([target.id])
	expect(ids(target.maxHealthyPrice)).toEqual([])
	target.liquidationStarted = 100n
	expect(ids(4n * unit)).toEqual([target.id])
	// During a shortage the ordinary path takes a started target at the last accepted price.
	observation.snapshot.healthyCommitmentRawCollateral = 0n
	expect(ids(4n * unit)).toEqual([])
	target.liquidationStarted = 0n
	target.owner = observation.snapshot.owner
	expect(ids(4n * unit)).toEqual([])
})

test('the reporter fee stops at a tenth of the minimum report', () => {
	const { reported, plan } = reportScenario()
	reported.minimumReportRawCollateral = unit
	// A tenth of a collateral unit at four REP each.
	expect(plan().plan?.takeover.minimumTakeoverReward).toBe((4n * unit) / 10n)
	reported.minimumReportRawCollateral = 0n
	expect(plan().plan).toBeUndefined()
})

test('a report counts the backing that collecting the target’s leftover REP adds', () => {
	const { observation, reported, target, plan } = reportScenario()
	// Of the target's 400 REP, 300 are an uncollected share that the index leaves out of the pool's backing.
	target.uncollectedAttoRep = 300n * unit
	reported.healthyCommitmentRawCollateral = 20n * unit
	reported.demandRawCollateral = 95n * unit
	const backed = (rep: bigint) => (((rep * 10_000n) / observation.snapshot.securityMultiplierBps) * unit) / reported.conservativePrice
	const healthy = 20n * unit + backed(400n * unit) - backed(100n * unit)
	const [projected] = projectReportedPool(observation, reported).positions
	expect(projected?.poolHealthyRawCollateral).toBe(healthy)
	expect(projected?.liquidationTerms?.[2]).toBe(((100n * unit - backed(400n * unit)) * 5n * unit) / (100n * unit - healthy))
	expect(plan().plan).toBeDefined()
	// The takeover would revert once the share covers demand, although the index still counts the pool as short.
	reported.demandRawCollateral = 90n * unit
	expect(plan()).toMatchObject({ reason: expect.stringContaining('without a takeover') })
	target.backedByUncollectedRep = true
	expect(reportCandidates(observation, reported.price)).toEqual([])
})
