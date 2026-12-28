import { expect, test } from 'bun:test'
import { securityPoolStableFill, securityPoolUnbackedRemovalOutcome } from '../../src/core/security-pool-unbacked-removal.ts'
import { securityPoolTakeoverPlan } from '../../src/core/security-pool-strategy.ts'
import { securityPoolTakeoverFill, securityPoolTakeoverSource } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { assertSecurityPoolPlanStillAllowed } from '../../src/execution/security-pool-executor.ts'
import { initialRuntimeState, operatorSnapshot } from '../../src/state/operator-state.ts'
import { securityPoolScanMetrics } from '../../src/state/security-pool-view.ts'
import { ownerAddress, securityPoolObservation, securityPoolSettings, unit } from '../support/security-pool-observation.ts'

function evaluate(observation = securityPoolObservation(), settings = securityPoolSettings(), totalPrincipal = observation.snapshot.ownerPrincipalAttoRep, marketAllowed = true) {
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	return securityPoolTakeoverPlan(observation, position, settings, totalPrincipal, marketAllowed)
}

test('funded takeover bounds the entire transferred obligation, owner collateral without upfront ETH funding', () => {
	const observation = securityPoolObservation()
	observation.snapshot.economics.annualFeeBps = 0n
	const plan = evaluate(observation).plan
	expect(plan).toMatchObject({ commitment: 17_142_857_142_857_142_858n, minimumTakeoverReward: 12n * unit, ownFunding: 15n * unit + 2n, maximumOwnAttoRep: 15n * unit + 2n, maximumOwnerPrincipal: 1000n * unit, expectedSourceQueued: false })
	expect(plan?.netRewardAttoEth).toBeGreaterThan(0n)
})

test('scan metrics use active security pool observations', () => {
	const settings = securityPoolSettings()
	const state = initialRuntimeState(true, ownerAddress, settings.network.chainId)
	const eligible = securityPoolObservation()
	const inactive = securityPoolObservation()
	inactive.snapshot.forkTime = 1n
	const unselected = securityPoolObservation()
	unselected.selected = false
	state.securityPools = [eligible, inactive, unselected]
	expect(operatorSnapshot(state, true).pools).toHaveLength(0)
	expect(securityPoolScanMetrics(state, settings)).toMatchObject({ poolCount: 3, selectedPoolCount: 2, eligiblePoolCount: 1 })
})

test('a winning bid of the keeper itself is not an external profit opportunity', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture target missing')
	Object.assign(position, { owner: observation.snapshot.owner, auctionTarget: { auction: observation.selection.address, bidId: 1n, bidder: observation.snapshot.owner } })
	expect(evaluate(observation).plan).toBeUndefined()
})

test('unapproved, deselected, forked and independent-price failures cannot produce actions', () => {
	for (const mutation of [
		(value: ReturnType<typeof securityPoolObservation>) => {
			value.approvedUniverse = false
		},
		(value: ReturnType<typeof securityPoolObservation>) => {
			value.selected = false
		},
		(value: ReturnType<typeof securityPoolObservation>) => {
			value.snapshot.forkTime = 1n
		},
		(value: ReturnType<typeof securityPoolObservation>) => {
			value.snapshot.importing = true
		},
	]) {
		const observation = securityPoolObservation()
		mutation(observation)
		expect(evaluate(observation).plan).toBeUndefined()
	}
	expect(evaluate(securityPoolObservation(), securityPoolSettings(), 0n, false).plan).toBeUndefined()
})

test('an auction with an expired price still needs independent market evidence in advisory mode', () => {
	const settings = securityPoolSettings()
	settings.centralizedMarkets.requiredForExecution = false
	const state = initialRuntimeState(true, ownerAddress, settings.network.chainId)
	const observation = securityPoolObservation()
	observation.snapshot.repToken = settings.centralizedMarkets.assetAddress
	state.securityPools = [observation]
	expect(securityPoolScanMetrics(state, settings).candidateCount).toBe(1)
	observation.snapshot.priceValidUntil = observation.snapshot.timestamp
	observation.snapshot.priceValid = false
	expect(securityPoolScanMetrics(state, settings).candidateCount).toBe(0)
})

test.each([-1n, 0n, 1n])('only a started auction can be funded across price expiry (seconds left: %s)', offset => {
	const observation = securityPoolObservation()
	observation.snapshot.priceValidUntil = observation.snapshot.timestamp + offset
	observation.snapshot.priceValid = offset > 0n
	expect(evaluate(observation).plan?.ownFunding).toBeGreaterThan(0n)
	observation.snapshot.ownerPrincipalAttoRep = 100n * unit
	expect(evaluate(observation).plan?.ownFunding).toBe(0n)
	expect(evaluate(observation, securityPoolSettings(), 100n * unit, false).plan).toBeUndefined()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture target missing')
	position.liquidationStarted = 0n
	expect(evaluate(observation).plan).toBeUndefined()
})

test('a liquidation timestamp cannot substitute for missing price data', () => {
	for (const field of ['acceptedPrice', 'conservativePrice'] as const) {
		const observation = securityPoolObservation()
		observation.snapshot[field] = 0n
		expect(evaluate(observation).plan).toBeUndefined()
	}
})

test('a growing full repair can require an approval only after projecting the deposit delay', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture target missing')
	position.rep = (945n * unit) / 10n
	position.liquidationStarted = observation.snapshot.timestamp - 851n
	// About a tenth of the reward has vested. After the deposit
	// wait the required backing exceeds 17 REP, so project the approval delay too.
	const plan = (allowance: bigint) => securityPoolTakeoverPlan(observation, position, securityPoolSettings(), 0n, true, undefined, allowance).plan
	const depositFunding = 17_708_541_666_666_666_668n
	expect(plan(depositFunding)?.ownFunding).toBe(depositFunding)
	observation.snapshot.priceValidUntil = observation.snapshot.timestamp
	observation.snapshot.priceValid = false
	expect(plan(17n * unit)?.ownFunding).toBe(17_953_541_666_666_666_668n)
})

test('receiver queue and exact health consent are required; dust spare capacity cannot block takeover', () => {
	const observation = securityPoolObservation()
	observation.snapshot.ownerAccount.targetHealthFactorBps = 10_000n
	expect(evaluate(observation).reason).toContain('health target')
	observation.snapshot.ownerAccount.targetHealthFactorBps = 15_000n
	observation.snapshot.positions = [{ id: 2n, owner: observation.snapshot.owner, queued: true, rep: unit, commitment: unit, maxHealthyPrice: unit, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }]
	expect(evaluate(observation).reason).toContain('Receiver is queued for reduction and the target is not')
	observation.snapshot.positions = []
	observation.snapshot.demandRawCollateral--
	expect(evaluate(observation).plan).toBeDefined()
})

test('managed scopes, projected income, principal and commitment caps, wallet gas are enforced', () => {
	const settings = securityPoolSettings()
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 8n * unit
	expect(evaluate(securityPoolObservation(), settings).reason).toContain('principal exposure')
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 1000n * unit
	expect(evaluate(securityPoolObservation(), settings, 1995n * unit).reason).toContain('principal exposure')
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = 5n * unit
	expect(evaluate(securityPoolObservation(), settings).reason).toContain('commitment limit')
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = 1000n * unit
	settings.securityPoolPolicy.maximumOwnFundingAttoRep = unit
	expect(evaluate(securityPoolObservation(), settings).reason).toContain('Own REP funding')
	settings.securityPoolPolicy.maximumOwnFundingAttoRep = 1000n * unit
	const observation = securityPoolObservation()
	observation.walletAttoEth = 0n
	expect(evaluate(observation, settings).reason).toContain('gas reserve')
	observation.walletAttoEth = 10n * unit
	observation.walletRep = 0n
	expect(evaluate(observation, settings).reason).toContain('Wallet REP')
})

test('each prerequisite is followed by fresh funding, queue, exposure and takeover reward revalidation', () => {
	const plan = evaluate().plan
	if (plan === undefined) throw new Error('Fixture plan missing')
	expect(() => assertSecurityPoolPlanStillAllowed(plan, { ...plan, ownFunding: plan.ownFunding + 1n }, 'principal')).toThrow('funding requirement')
	expect(() => assertSecurityPoolPlanStillAllowed(plan, { ...plan, expectedSourceQueued: true }, 'approval')).toThrow('queue')
	expect(() => assertSecurityPoolPlanStillAllowed(plan, { ...plan, maximumOwnerPrincipal: plan.maximumOwnerPrincipal - 1n }, 'principal')).toThrow('exposure')
	const funded = { ...plan, ownFunding: 0n }
	expect(() => assertSecurityPoolPlanStillAllowed(funded, { ...funded, minimumTakeoverReward: (funded.minimumTakeoverReward * 98n) / 100n }, 'takeover')).toThrow('terms')
	// An owner's trace deposit lowers the quote slightly and must not cancel the takeover.
	expect(() => assertSecurityPoolPlanStillAllowed(funded, { ...funded, minimumTakeoverReward: funded.minimumTakeoverReward - 2n }, 'takeover')).not.toThrow()
	expect(() => assertSecurityPoolPlanStillAllowed(funded, { ...funded, ownFunding: 1n }, 'takeover')).toThrow('terms')
	expect(() => assertSecurityPoolPlanStillAllowed(funded, funded, 'takeover')).not.toThrow()
})

test('atomic takeover can remove unpaid spare commitment and acquire the still unhealthy residual', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	position.rep = 105n * unit
	observation.snapshot.demandRawCollateral = 90n * unit
	observation.snapshot.liquidationPrice = 2n * unit
	observation.snapshot.conservativePrice = 2n * unit
	observation.snapshot.ownerPrincipalAttoRep = 200n * unit
	observation.snapshot.ownerAccount.freeAttoRep = 200n * unit
	const result = evaluate(observation)
	expect(result.plan).toMatchObject({ commitment: 90n * unit, minimumTakeoverReward: 105n * unit, ownFunding: 0n })
	expect(result.plan?.netRewardAttoEth).toBeGreaterThan(0n)
})

test('a removal that restores health is screened out of takeovers', () => {
	const observation = securityPoolObservation()
	observation.snapshot.demandRawCollateral = 0n
	expect(evaluate(observation).reason).toBe('Removing unbacked commitment restores target health without a takeover')
})

test.each([true, false])('a free cut is never submitted to change a second target’s reward (fresh price %s)', fresh => {
	const observation = securityPoolObservation()
	const first = observation.positions[0]
	if (first === undefined) throw new Error('Fixture position missing')
	first.rep = 100n * unit
	const { snapshot } = observation
	snapshot.priceValid = fresh
	snapshot.economics.annualFeeBps = 0n
	snapshot.totalCommitmentRawCollateral = 200n * unit
	snapshot.demandRawCollateral = 195n * unit
	first.liquidationTerms = [snapshot.liquidationPrice, snapshot.conservativePrice, 5n * unit]
	const second = { ...first, id: 2n, liquidationTerms: [snapshot.liquidationPrice, snapshot.conservativePrice, 0n] as const }
	observation.positions.push(second)
	expect(evaluate(observation).plan).toBeUndefined()
	const quote = () => securityPoolTakeoverPlan(observation, second, securityPoolSettings(), snapshot.ownerPrincipalAttoRep, true).plan
	const before = quote()
	expect(before?.minimumTakeoverReward).toBe(10n * unit)
	snapshot.totalCommitmentRawCollateral -= securityPoolUnbackedRemovalOutcome(observation, first).removed
	expect(quote()?.minimumTakeoverReward).toBe(before?.minimumTakeoverReward)
})

test('removing unbacked commitment is unpaid and takes exactly the rounded-up deficit, limited like the index', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	observation.snapshot.demandRawCollateral = 0n
	const supported = (((position.rep * 10_000n) / observation.snapshot.securityMultiplierBps) * unit) / observation.snapshot.liquidationPrice
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: position.commitment - supported, commitment: supported, rep: position.rep, healthy: true })
	observation.snapshot.economics.minimumCommitmentRawCollateral = 10n * unit
	// A deficit below the minimum is not rounded up, which would free supported REP (#2053).
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: position.commitment - supported, commitment: supported, rep: position.rep, healthy: true })
	observation.snapshot.demandRawCollateral = supported + 1n
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: position.commitment - supported - 1n, commitment: supported + 1n, rep: position.rep, healthy: false, maximumTakeoverReward: 2n })
})

test('removing unbacked commitment respects minimum commitments without freeing backed REP', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	const principalAttoRep = position.rep
	const supported = (((principalAttoRep * 10_000n) / observation.snapshot.securityMultiplierBps) * unit) / observation.snapshot.conservativePrice
	// With a minimum above the supported commitment, removing the deficit would leave less than the minimum.
	observation.snapshot.economics.minimumCommitmentRawCollateral = supported + 1n
	// Even with spare for the whole commitment, a removal cannot free REP that still backs it.
	position.liquidationTerms = [unit, unit, position.commitment - supported]
	observation.snapshot.demandRawCollateral = 0n
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: 0n, commitment: 100n * unit, rep: principalAttoRep, healthy: false })
	// At exactly the supported commitment the same cut leaves a whole minimum.
	observation.snapshot.economics.minimumCommitmentRawCollateral = supported
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: 100n * unit - supported, commitment: supported, rep: principalAttoRep, healthy: true })
	// A deep deficit (10.5 REP back 10 ETH) with a 30 ETH minimum and spare of 85: the uncovered 90 would
	// leave 10, so the cut shrinks to 70 and exactly the minimum remains. The auction can replace
	// this underbacked minimum; any principal not paid as a takeover reward remains credited to the source owner.
	Object.assign(position, { rep: (105n * unit) / 10n })
	observation.snapshot.economics.minimumCommitmentRawCollateral = 30n * unit
	observation.snapshot.demandRawCollateral = 15n * unit
	position.liquidationTerms = [unit, unit, 85n * unit]
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: 70n * unit, commitment: 30n * unit, healthy: false, maximumTakeoverCommitment: 30n * unit })
})

test('takeover prerequisites reject demand or total-capacity changes even below the minimum removal', () => {
	const plan = evaluate().plan
	if (plan === undefined) throw new Error('Fixture plan missing')
	for (const action of ['approval', 'principal', 'takeover'] as const) {
		expect(() => assertSecurityPoolPlanStillAllowed(plan, { ...plan, expectedDemand: plan.expectedDemand - 1n }, action)).toThrow('spare commitment changed')
		expect(() => assertSecurityPoolPlanStillAllowed(plan, { ...plan, expectedTotalCommitment: plan.expectedTotalCommitment + 1n }, action)).toThrow('spare commitment changed')
	}
})

test('#1255 active keepers accept queued targets while queued keepers accept only queued targets', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	Object.assign(position, { rep: 105n * unit, queued: true, targetCommitment: 90n * unit })
	Object.assign(observation.snapshot, { demandRawCollateral: 90n * unit, liquidationPrice: 2n * unit, conservativePrice: 2n * unit, ownerPrincipalAttoRep: 200n * unit })
	observation.snapshot.ownerAccount.freeAttoRep = 200n * unit
	const result = evaluate(observation)
	expect(result.plan).toMatchObject({ commitment: 90n * unit, expectedSourceQueued: false })
	const partial = () => securityPoolTakeoverPlan(observation, position, securityPoolSettings(), 200n * unit, true, 10n * unit)
	expect(partial().reason).toContain('requires an existing receiver')
	const receiver = { id: 2n, owner: observation.snapshot.owner, queued: false, rep: 200n * unit, commitment: unit, maxHealthyPrice: 100n * unit, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 0n, targetCommitment: 0n, reductionPreview: undefined }
	observation.snapshot.positions = [receiver]
	observation.snapshot.ownerAccount.freeAttoRep = 0n
	observation.snapshot.ownerCommitmentRawCollateral = unit
	observation.snapshot.totalCommitmentRawCollateral += unit
	observation.snapshot.demandRawCollateral += unit
	expect(evaluate(observation).plan).toMatchObject({ commitment: 90n * unit, expectedSourceQueued: false })
	expect(partial().plan).toMatchObject({ commitment: 10n * unit, expectedSourceQueued: true })
	receiver.queued = true
	expect(partial().plan).toMatchObject({ commitment: 10n * unit, expectedSourceQueued: true })
	expect(evaluate(observation).reason).toContain('Receiver is queued for reduction and the target is not')
	position.targetCommitment = 80n * unit
	expect(evaluate(observation).plan).toMatchObject({ commitment: 90n * unit, expectedSourceQueued: true })
	receiver.queued = false
	expect(evaluate(observation).plan).toMatchObject({ commitment: 90n * unit, expectedSourceQueued: true })
})

test('inherited dust does not reset reduction intent when no unbacked commitment can be removed', () => {
	const observation = securityPoolObservation()
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture position missing')
	Object.assign(position, { rep: 1n, commitment: 9n, queued: true, targetCommitment: 8n })
	observation.snapshot.totalCommitmentRawCollateral = 9n
	observation.snapshot.demandRawCollateral = 1n
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: 0n, commitment: 9n, queued: true, targetCommitment: 8n })
	observation.snapshot.demandRawCollateral = 0n
	expect(securityPoolUnbackedRemovalOutcome(observation, position)).toMatchObject({ removed: 0n, commitment: 9n, queued: true, targetCommitment: 8n, healthy: false })
})

test('pending auction commitments consume the same managed commitment budget as direct takeovers', () => {
	const observation = securityPoolObservation()
	observation.managedCommitmentRawCollateral = 999n * unit
	expect(evaluate(observation).plan).toBeUndefined()
	observation.managedCommitmentRawCollateral = 800n * unit
	expect(evaluate(observation).plan).toMatchObject({ maximumOwnerCommitment: 200n * unit + observation.snapshot.ownerCommitmentRawCollateral })
})

test('a pledged takeover reward can justify repair without projecting future fees', () => {
	const observation = securityPoolObservation()
	const settings = securityPoolSettings()
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 0
	observation.snapshot.economics.annualFeeBps = 0n
	expect(evaluate(observation, settings).plan?.minimumTakeoverReward).toBe(12n * unit)
	// Nothing has vested when liquidation starts, and a tenth of the pledge has after twelve minutes.
	observation.snapshot.timestamp = 100n
	expect(evaluate(observation, settings).plan).toBeUndefined()
	observation.snapshot.timestamp = 820n
	expect(evaluate(observation, settings).plan?.minimumTakeoverReward).toBeGreaterThan(0n)
	// Earlier fills already earned the share vested so far.
	const position = observation.positions[0]
	if (position === undefined) throw new Error('Fixture target missing')
	position.takeoverRewardPaidAttoRep = 11n * unit
	expect(evaluate(observation, settings).reason).toContain('income horizon')
	settings.securityPoolPolicy.takeoverIncomeHorizonSeconds = 31_536_000
	observation.snapshot.economics.annualFeeBps = 0n
	expect(evaluate(observation, settings).plan).toBeUndefined()
})

test('#1448: a liquidating keeper cannot receive another position', () => {
	const observation = securityPoolObservation()
	observation.snapshot.positions = [{ id: 2n, owner: observation.snapshot.owner, queued: false, rep: unit, commitment: unit, maxHealthyPrice: 0n, releasedRep: 0n, feesRawCollateral: 0n, liquidationStarted: 1n, targetCommitment: 0n, reductionPreview: undefined }]
	observation.snapshot.ownerPrincipalAttoRep = unit
	observation.snapshot.ownerCommitmentRawCollateral = unit
	const result = evaluate(observation)
	expect(result.plan).toBeUndefined()
	expect(result.reason).toContain('Receiver position is liquidating')
})

test('a growing auction can fill the previously reviewed commitment without enlarging it before signing', () => {
	const observation = securityPoolObservation()
	observation.snapshot.timestamp = 1900n
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Fixture target missing')
	const first = securityPoolTakeoverPlan(observation, target, securityPoolSettings(), 0n, true).plan
	if (first === undefined) throw new Error('Fixture quote missing')
	observation.snapshot.timestamp = 2000n
	const next = securityPoolTakeoverPlan(observation, target, securityPoolSettings(), 0n, true, first.commitment).plan
	expect(next?.commitment).toBe(first.commitment)
	expect(next?.minimumTakeoverReward).toBeGreaterThanOrEqual(first.minimumTakeoverReward)
})

test('a funded full repair reserves bounded growth while a tight principal cap prevents that reservation', () => {
	const observation = securityPoolObservation()
	observation.holdingFees.projection = { horizonSeconds: 31_536_000, scheduledRawCollateral: unit }
	const settings = securityPoolSettings()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing takeover target')
	target.liquidationElapsed = 0n
	observation.snapshot.ownerPrincipalAttoRep = 100n * unit
	observation.snapshot.ownerAccount.freeAttoRep = 100n * unit
	const quote = securityPoolTakeoverPlan(observation, target, settings, 100n * unit, true).plan
	expect(quote?.requestedCommitment).toBeGreaterThan(quote?.commitment ?? 0n)
	settings.securityPoolPolicy.maximumPrincipalAttoRep = 100n * unit
	expect(securityPoolTakeoverPlan(observation, target, settings, 100n * unit, true).plan).toBeUndefined()
})

test('same-pool managed principal limits direct takeovers even when the global cap has room (#1635)', () => {
	const observation = securityPoolObservation()
	observation.managedPrincipalAttoRep = 975n * unit
	expect(evaluate(observation, securityPoolSettings(), 975n * unit).plan).toBeUndefined()
	observation.managedPrincipalAttoRep = 800n * unit
	expect(evaluate(observation, securityPoolSettings(), 800n * unit).plan).toBeDefined()
})

test('capital funding includes pending auction exposure in the pool cap (#1635)', async () => {
	const { buildSecurityPoolInstructionRequest } = await import('../../src/execution/security-pool-instruction-request.ts')
	const { createPublicClient, http } = await import('@zoltar/bot-shared/ethereum')
	const { mainnet } = await import('@zoltar/core-shared/evm/ethereum')
	const observation = securityPoolObservation()
	observation.managedPrincipalAttoRep = 990n * unit
	observation.walletRep = 100n * unit
	const client = createPublicClient({ chain: mainnet, transport: http('http://127.0.0.1:1') })
	await expect(
		buildSecurityPoolInstructionRequest(
			{ client, observation, settings: securityPoolSettings(), blockNumber: 1n, totalPrincipal: 990n * unit },
			{ id: 'over-budget', action: 'capital-deposit', securityPool: observation.selection.address, universeId: observation.selection.universeId, amountAttoRep: 20n * unit, targetHealthFactorBps: 15000n },
		),
	).rejects.toThrow('exposure')
})

test('#1912 a free-only keeper skips a queued source and remains available for an ordinary target', () => {
	const observation = securityPoolObservation()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing target')
	observation.snapshot.ownerPrincipalAttoRep = 200n * unit
	observation.snapshot.ownerAccount.freeAttoRep = 200n * unit
	target.queued = true
	expect(evaluate(observation).plan).toBeUndefined()
	expect(securityPoolTakeoverPlan(observation, { ...target, id: 2n, queued: false }, securityPoolSettings(), 200n * unit, true).plan).toBeDefined()
})

test('#1911 a full repair that grows past wallet or commitment limits cannot be signed at its snapshot amount', () => {
	const observation = securityPoolObservation()
	const settings = securityPoolSettings()
	Object.assign(observation.snapshot, { timestamp: 3760n, conservativePrice: (11n * unit) / 10n, demandRawCollateral: 91n * unit, ownerPrincipalAttoRep: 10n * unit })
	observation.snapshot.ownerAccount.freeAttoRep = 10n * unit
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing target')
	const full = securityPoolUnbackedRemovalOutcome(observation, target)
	// Without a top-up, the current principal backs a fixed partial instead.
	observation.walletRep = settings.strategy.walletAttoRepReserve
	const partial = evaluate(observation, settings).plan
	expect(partial?.ownFunding).toBe(0n)
	expect(partial?.requestedCommitment).toBeUndefined()
	expect(partial?.commitment).toBeLessThan(full.maximumTakeoverCommitment)
	// With no principal, the projected repair must fit the limits, not only the snapshot amount.
	observation.snapshot.ownerPrincipalAttoRep = 0n
	observation.snapshot.ownerAccount.freeAttoRep = 0n
	const required = (full.maximumTakeoverCommitment * 17325n) / 10_000n
	observation.walletRep = settings.strategy.walletAttoRepReserve + required - full.maximumTakeoverReward + 2n
	expect(evaluate(observation, settings).reason).toContain('Wallet REP reserve')
	observation.walletRep = 100n * unit
	expect(evaluate(observation, settings).plan?.ownFunding).toBeGreaterThan(required - full.maximumTakeoverReward)
	settings.securityPoolPolicy.maximumCommitmentRawCollateral = full.maximumTakeoverCommitment
	expect(evaluate(observation, settings).reason).toContain('commitment limit')
})

test('#1920 after a partial repair, fund past finality when the only supported fill is unprofitable dust', () => {
	const observation = securityPoolObservation()
	observation.holdingFees.projection = { horizonSeconds: 31_536_000, scheduledRawCollateral: unit }
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing target')
	Object.assign(target, { rep: 105n * unit - 10n, liquidationElapsed: 500n, liquidationTerms: [unit, (11n * unit) / 10n, 0n], takeoverRewardPaidAttoRep: 10n * unit })
	Object.assign(observation.snapshot, { ownerPrincipalAttoRep: unit / 200n, conservativePrice: (11n * unit) / 10n })
	observation.snapshot.ownerAccount.freeAttoRep = unit / 200n
	const source = securityPoolUnbackedRemovalOutcome(observation, target)
	const funding = evaluate(observation).plan
	if (funding === undefined) throw new Error('Missing full repair funding')
	expect(funding.commitment).toBe(source.maximumTakeoverCommitment)
	expect(funding.ownFunding).toBeGreaterThan(0n)
	expect(funding.approvalRep).toBeGreaterThanOrEqual(funding.ownFunding)
	observation.snapshot.ownerPrincipalAttoRep += funding.ownFunding
	observation.snapshot.ownerAccount.freeAttoRep = observation.snapshot.ownerPrincipalAttoRep
	observation.walletRep -= funding.ownFunding
	target.liquidationElapsed = 659n
	const ready = evaluate(observation).plan
	expect(ready?.ownFunding).toBe(0n)
	expect(ready?.requestedCommitment).toBeGreaterThan(ready?.commitment ?? 0n)
})

test('#1920 a profitable partial still uses available capital before requesting a top-up', () => {
	const observation = securityPoolObservation()
	observation.snapshot.timestamp = 4200n
	observation.snapshot.ownerPrincipalAttoRep = 10n * unit
	observation.snapshot.ownerAccount.freeAttoRep = 10n * unit
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing target')
	const source = securityPoolUnbackedRemovalOutcome(observation, target)
	const plan = evaluate(observation).plan
	expect(plan?.ownFunding).toBe(0n)
	expect(plan?.commitment).toBeGreaterThan(0n)
	expect(plan?.commitment).toBeLessThan(source.maximumTakeoverCommitment)
	expect(plan?.requestedCommitment).toBeUndefined()
})

/** A vault with 220 REP behind 100 ETH after its price rose to 1.5: removing unbacked commitment uses all spare commitment and a full repair needs 135 REP. */
function partialRepairObservation(annualFeeBps: bigint, principal = 105n * unit) {
	const observation = securityPoolObservation()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing target')
	const price = (15n * unit) / 10n
	Object.assign(target, { rep: 220n * unit, commitment: 100n * unit, maxHealthyPrice: (11n * unit) / 10n, liquidationElapsed: 24n })
	Object.assign(observation.snapshot, {
		securityMultiplierBps: 20_000n,
		acceptedPrice: price,
		liquidationPrice: price,
		conservativePrice: (price * 10_200n) / 10_000n,
		totalCommitmentRawCollateral: 100n * unit,
		demandRawCollateral: 95n * unit,
		ownerPrincipalAttoRep: principal,
		timestamp: 124n,
	})
	observation.snapshot.ownerAccount.freeAttoRep = principal
	observation.snapshot.economics.annualFeeBps = annualFeeBps
	return { observation, target }
}

test('a changing proportional cut must not change the signed source batch', () => {
	const { observation, target } = partialRepairObservation(0n)
	target.queued = true
	const requested = 10n * unit
	const current = securityPoolTakeoverFill(securityPoolTakeoverSource(observation.snapshot, target), requested, unit)
	target.targetCommitment = target.commitment - current.removed
	expect(securityPoolStableFill(observation, target, 0n)(requested)).toMatchObject({ commitment: requested, queued: false })
	// More vesting increases the full repair and shrinks this fixed fill's cut.
	expect(securityPoolStableFill(observation, target, 300n)(requested).commitment).toBe(0n)
})

test('#2030 a partial keeps its size as holding fees lower demand through the inclusion window', () => {
	const settings = securityPoolSettings()
	const year = 31_536_000n
	for (const annualFeeBps of [0n, 100n, 1_000n, 10_000n])
		for (const elapsedSeconds of [0n, 12n, 30n * 86_400n]) {
			const { observation, target } = partialRepairObservation(annualFeeBps)
			const feesOver = (seconds: bigint) => (95n * unit * annualFeeBps * seconds) / 10_000n / year
			observation.holdingFees = { accruedRawCollateral: feesOver(elapsedSeconds), elapsedSeconds }
			const { plan } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
			if (plan === undefined) throw new Error('Missing partial plan')
			const stored = securityPoolUnbackedRemovalOutcome(observation, target)
			expect(plan).toMatchObject({ ownFunding: 0n })
			expect(plan.commitment).toBeLessThan(stored.maximumTakeoverCommitment)
			for (const seconds of [0n, 12n, 150n, 300n]) {
				const at = { ...observation.snapshot, demandRawCollateral: 95n * unit - feesOver(elapsedSeconds + seconds) }
				const source = securityPoolTakeoverSource(at, { ...target, liquidationElapsed: 24n + seconds })
				expect(securityPoolTakeoverFill(source, plan.commitment, unit).commitment).toBe(plan.commitment)
				expect((source.maximumTakeoverReward * plan.commitment) / source.maximumTakeoverCommitment).toBeGreaterThanOrEqual(plan.minimumTakeoverReward)
			}
			// A later block revalidates the signed amount without reserving a second window.
			const later = structuredClone(observation)
			later.snapshot.timestamp += 12n
			later.holdingFees = { accruedRawCollateral: feesOver(elapsedSeconds + 12n), elapsedSeconds: elapsedSeconds + 12n }
			const laterTarget = later.positions[0]
			if (laterTarget === undefined) throw new Error('Missing later target')
			laterTarget.liquidationElapsed = 36n
			const current = securityPoolTakeoverPlan(later, laterTarget, settings, 0n, true, plan.commitment).plan
			if (current === undefined) throw new Error('Missing revalidated plan')
			expect(() => assertSecurityPoolPlanStillAllowed(plan, current, 'takeover')).not.toThrow()
		}
})

test('#2030 the fee projection uses the observed rate when a decayed pool charges more than its annual fee on demand', () => {
	const { observation, target } = partialRepairObservation(100n)
	// Fees charge original principal, here ten times the remaining demand.
	observation.holdingFees = { accruedRawCollateral: 10n ** 15n, elapsedSeconds: 1_000n }
	const { plan } = securityPoolTakeoverPlan(observation, target, securityPoolSettings(), 0n, true)
	if (plan === undefined) throw new Error('Missing partial plan')
	const source = securityPoolTakeoverSource({ ...observation.snapshot, demandRawCollateral: 95n * unit - (13n * 10n ** 15n) / 10n }, target)
	expect(securityPoolTakeoverFill(source, plan.commitment, unit).commitment).toBe(plan.commitment)
})

test('#2030 holding fees can lower a full repair’s reward floor without changing its funding projection', () => {
	const { observation, target } = partialRepairObservation(1_000n, 0n)
	const settings = securityPoolSettings()
	const before = securityPoolTakeoverPlan(observation, target, settings, 0n, true).plan
	expect(before?.ownFunding).toBeGreaterThan(0n)
	observation.holdingFees = { accruedRawCollateral: 10n ** 15n, elapsedSeconds: 1_000n }
	const after = securityPoolTakeoverPlan(observation, target, settings, 0n, true).plan
	if (before === undefined || after === undefined) throw new Error('Missing repair plan')
	expect(after.minimumTakeoverReward).toBeLessThan(before.minimumTakeoverReward)
	expect(after.netRewardAttoEth).toBeLessThan(before.netRewardAttoEth)
	expect(after).toEqual({ ...before, minimumTakeoverReward: after.minimumTakeoverReward, netRewardAttoEth: after.netRewardAttoEth })
	observation.snapshot.demandRawCollateral = 60n * unit
	expect(securityPoolTakeoverPlan(observation, target, settings, 0n, true).reason).toBe('Removing unbacked commitment restores target health without a takeover')
})

/** A vault a few minimums large whose reward has vested enough that its full repair takes the whole position, while a partial can still restore conservative backing. */
function healingPartialObservation(annualFeeBps: bigint, principal = 5n * unit) {
	const { observation, target } = partialRepairObservation(annualFeeBps, principal)
	Object.assign(target, { rep: 6n * unit, commitment: (25n * unit) / 10n, maxHealthyPrice: (12n * unit) / 10n, liquidationElapsed: 7_000n })
	Object.assign(observation.snapshot, { totalCommitmentRawCollateral: (25n * unit) / 10n, demandRawCollateral: (25n * unit) / 10n, timestamp: 7_100n })
	observation.walletRep = unit
	return { observation, target }
}

test('#2045 a partial that restores conservative backing may leave only the minimum commitment', () => {
	const settings = securityPoolSettings()
	for (const annualFeeBps of [0n, 100n, 1_000n]) {
		const { observation, target } = healingPartialObservation(annualFeeBps)
		const { plan, reason } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
		if (plan === undefined) throw new Error(`Missing partial plan: ${reason}`)
		expect(plan.ownFunding).toBe(0n)
		expect(plan.commitment).toBeLessThanOrEqual((15n * unit) / 10n)
		expect(plan.commitment).toBeGreaterThan((1_499n * unit) / 1_000n)
		const current = securityPoolTakeoverPlan(observation, target, settings, 0n, true, plan.commitment).plan
		if (current === undefined) throw new Error('Missing revalidated plan')
		expect(() => assertSecurityPoolPlanStillAllowed(plan, current, 'takeover')).not.toThrow()
	}
})

/** The removal uses all spare commitment, so each fee charge removes more of a source that a partial leaves at its minimum. */
function shrinkingSourceObservation() {
	const { observation, target } = healingPartialObservation(1_000n, 12n * unit)
	Object.assign(target, { rep: 6n * unit, commitment: (35n * unit) / 10n, maxHealthyPrice: (6n * unit) / 7n })
	Object.assign(observation.snapshot, { totalCommitmentRawCollateral: 50n * unit, demandRawCollateral: 49n * unit, ownerPrincipalAttoRep: 5n * unit })
	return { observation, target }
}

test('#2030 fees beyond the projection expire a signed partial before submission', () => {
	const { observation, target } = shrinkingSourceObservation()
	const settings = securityPoolSettings()
	const { plan } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
	if (plan === undefined) throw new Error('Missing partial plan')
	observation.holdingFees = { accruedRawCollateral: unit / 10n, elapsedSeconds: 12n }
	const current = securityPoolTakeoverPlan(observation, target, settings, 0n, true, plan.commitment).plan
	if (current === undefined) throw new Error('Missing revalidated plan')
	expect(() => assertSecurityPoolPlanStillAllowed(plan, current, 'takeover')).toThrow('exposure or reduction queue changed')
})

test('#2045 a partial that restores conservative backing leaves the minimum commitment after fees shrink the source', () => {
	const settings = securityPoolSettings()
	const { observation, target } = shrinkingSourceObservation()
	const { plan, reason } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
	if (plan === undefined) throw new Error(`Missing partial plan: ${reason}`)
	expect(plan.ownFunding).toBe(0n)
	expect(plan.commitment).toBeLessThan((15n * unit) / 10n)
	expect(plan.commitment).toBeGreaterThan((1_499n * unit) / 1_000n)
	for (const seconds of [0n, 12n, 150n, 300n]) {
		const fees = (49n * unit * seconds) / 10n / 31_536_000n
		const source = securityPoolTakeoverSource({ ...observation.snapshot, demandRawCollateral: 49n * unit - fees }, { ...target, liquidationElapsed: 7_000n + seconds })
		expect(securityPoolTakeoverFill(source, plan.commitment, unit).commitment).toBe(plan.commitment)
	}
})

test('#2045 a partial that restores conservative backing keeps its size, signed reward and receiver backing while the takeover reward vests', () => {
	const settings = securityPoolSettings()
	let partials = 0
	let crossings = 0
	for (const annualFeeBps of [0n, 100n, 1_000n]) {
		for (const principal of [(33n * unit) / 10n, (34n * unit) / 10n, (35n * unit) / 10n, 4n * unit, 5n * unit]) {
			// The full repair becomes the whole commitment 6,328 seconds in, which lowers every partial's reward share.
			for (let elapsed = 4_000n; elapsed <= 7_200n; elapsed += 25n) {
				const { observation, target } = healingPartialObservation(annualFeeBps)
				observation.snapshot.ownerPrincipalAttoRep = principal
				target.liquidationElapsed = elapsed
				const { plan } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
				const planned = securityPoolUnbackedRemovalOutcome(observation, target)
				if (plan === undefined || plan.commitment === planned.maximumTakeoverCommitment) continue
				partials++
				if (elapsed < 6_328n && elapsed + 324n > 6_328n) crossings++
				for (let seconds = 0n; seconds <= 324n; seconds += 12n) {
					const fees = (observation.snapshot.demandRawCollateral * annualFeeBps * seconds) / 10_000n / 31_536_000n
					const source = securityPoolTakeoverSource({ ...observation.snapshot, demandRawCollateral: observation.snapshot.demandRawCollateral - fees }, { ...target, liquidationElapsed: elapsed + seconds })
					const fill = securityPoolTakeoverFill(source, plan.commitment, unit)
					expect(fill.commitment).toBe(plan.commitment)
					expect(fill.takeoverReward).toBeGreaterThanOrEqual(plan.minimumTakeoverReward)
					// The receiver pledges 4.59 REP per unit at its conservative price, multiplier and 150% health target.
					expect(principal + plan.ownFunding + fill.takeoverReward).toBeGreaterThanOrEqual((plan.commitment * 459n) / 100n)
					const current = securityPoolTakeoverPlan(observation, { ...target, liquidationElapsed: elapsed + seconds }, settings, 0n, true, plan.commitment).plan
					if (plan.ownFunding === 0n && current !== undefined) expect(() => assertSecurityPoolPlanStillAllowed(plan, current, 'takeover')).not.toThrow()
					else expect(plan.ownFunding).toBeGreaterThan(0n)
				}
			}
		}
	}
	expect(partials).toBeGreaterThan(0)
	expect(crossings).toBeGreaterThan(0)
})

test('a partial stays inside a tight owner principal cap while its reward vests', () => {
	let crossings = 0
	let partials = 0
	for (const annualFeeBps of [0n, 1_000n])
		for (const principal of [(34n * unit) / 10n, (35n * unit) / 10n, 5n * unit])
			for (let elapsed = 4_400n; elapsed <= 7_200n; elapsed += 50n)
				for (let headroom = unit / 2n; headroom <= 3n * unit; headroom += unit / 10n) {
					const { observation, target } = healingPartialObservation(annualFeeBps, principal)
					target.liquidationElapsed = elapsed
					const settings = securityPoolSettings()
					settings.securityPoolPolicy.maximumPrincipalAttoRep = principal + headroom
					const { plan } = securityPoolTakeoverPlan(observation, target, settings, principal, true)
					if (plan === undefined || plan.commitment === securityPoolUnbackedRemovalOutcome(observation, target).maximumTakeoverCommitment) continue
					partials++
					if (elapsed < 6_328n && elapsed + 324n > 6_328n) crossings++
					for (let seconds = 0n; seconds <= 324n; seconds += 12n) {
						const demand = observation.snapshot.demandRawCollateral
						const source = securityPoolTakeoverSource({ ...observation.snapshot, demandRawCollateral: demand - (demand * annualFeeBps * seconds) / 10_000n / 31_536_000n }, { ...target, liquidationElapsed: elapsed + seconds })
						expect(principal + plan.ownFunding + securityPoolTakeoverFill(source, plan.commitment, unit).takeoverReward).toBeLessThanOrEqual(plan.maximumOwnerPrincipal)
					}
				}
	expect(partials).toBeGreaterThan(0)
	expect(crossings).toBeGreaterThan(0)
})

test('a full repair keeps its reward and funding when vesting turns it into the whole commitment', () => {
	const settings = securityPoolSettings()
	let crossings = 0
	for (let principal = 8n * unit; principal <= 9n * unit; principal += unit / 10n) {
		for (let elapsed = 6_120n; elapsed <= 6_560n; elapsed += 4n) {
			const { observation, target } = healingPartialObservation(0n, principal)
			target.liquidationElapsed = elapsed
			const { plan } = securityPoolTakeoverPlan(observation, target, settings, 0n, true)
			if (plan === undefined || plan.ownFunding !== 0n || plan.commitment !== securityPoolUnbackedRemovalOutcome(observation, target).maximumTakeoverCommitment) continue
			if (elapsed < 6_328n && elapsed + 324n > 6_328n) crossings++
			// The transaction is valid for 300 seconds from signing, which can be two slots after planning.
			for (let seconds = 0n; seconds <= 324n; seconds += 12n) {
				const source = securityPoolTakeoverSource(observation.snapshot, { ...target, liquidationElapsed: elapsed + seconds })
				const fill = securityPoolTakeoverFill(source, plan.requestedCommitment ?? plan.commitment, unit)
				expect(fill.commitment).toBe(source.maximumTakeoverCommitment)
				expect(fill.takeoverReward).toBeGreaterThanOrEqual(plan.minimumTakeoverReward)
				// The receiver pledges 4.59 REP per unit at its conservative price, multiplier and 150% health target.
				expect(principal + fill.takeoverReward).toBeGreaterThanOrEqual((fill.commitment * 459n) / 100n)
			}
		}
	}
	expect(crossings).toBeGreaterThan(0)
})

test('a full repair that would need a top-up later yields to a partial the current principal backs', () => {
	const { observation, target } = healingPartialObservation(0n, (82n * unit) / 10n)
	target.liquidationElapsed = 6_300n
	const { plan, reason } = securityPoolTakeoverPlan(observation, target, securityPoolSettings(), 0n, true)
	if (plan === undefined) throw new Error(`Missing partial plan: ${reason}`)
	expect(plan.ownFunding).toBe(0n)
	expect(plan.commitment).toBeLessThan(securityPoolUnbackedRemovalOutcome(observation, target).maximumTakeoverCommitment)
	for (let seconds = 0n; seconds <= 324n; seconds += 12n) {
		const fill = securityPoolTakeoverFill(securityPoolTakeoverSource(observation.snapshot, { ...target, liquidationElapsed: 6_300n + seconds }), plan.commitment, unit)
		expect(fill.commitment).toBe(plan.commitment)
		expect(fill.takeoverReward).toBeGreaterThanOrEqual(plan.minimumTakeoverReward)
		expect((82n * unit) / 10n + fill.takeoverReward).toBeGreaterThanOrEqual((fill.commitment * 459n) / 100n)
	}
})

test('a below-minimum remainder with a fully funded cut cannot earn a takeover reward', () => {
	const observation = securityPoolObservation()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Fixture position missing')
	Object.assign(target, { rep: unit, commitment: unit, liquidationElapsed: 7200n, liquidationTerms: [2n * unit, 2n * unit, unit] })
	observation.snapshot.totalCommitmentRawCollateral = observation.snapshot.demandRawCollateral + unit
	expect(evaluate(observation)).toEqual({ reason: 'Backing covers demand and the remainder is below the minimum' })
})

test('the capped full reward allows for the bidder’s proportional share of checkpointed fees', () => {
	const observation = securityPoolObservation()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing takeover target')
	target.liquidationTerms = [unit, unit, 0n]
	observation.snapshot.healthyCommitmentRawCollateral = 88n * unit
	observation.holdingFees = { accruedRawCollateral: unit, elapsedSeconds: 100_000n }
	const { plan } = evaluate(observation)
	if (plan === undefined) throw new Error('Missing capped quote')
	const deficit = target.commitment - (target.rep * 10_000n) / observation.snapshot.securityMultiplierBps
	const after = securityPoolTakeoverSource({ ...observation.snapshot, demandRawCollateral: 99n * unit }, { ...target, liquidationTerms: [unit, unit, deficit / 12n] })
	expect(plan.minimumTakeoverReward).toBeLessThanOrEqual(after.maximumTakeoverReward)
	expect(plan.minimumTakeoverReward).toBeGreaterThan(10n * unit)
})

test('checkpointed demand that no longer needs paid backing cannot justify funding via projected fees', () => {
	const observation = securityPoolObservation()
	const target = observation.positions[0]
	if (target === undefined) throw new Error('Missing takeover target')
	target.liquidationTerms = [unit, unit, 0n]
	observation.snapshot.healthyCommitmentRawCollateral = 94n * unit
	observation.holdingFees = { accruedRawCollateral: 6n * unit, elapsedSeconds: 100_000n }
	expect(evaluate(observation).plan).toBeUndefined()
})
