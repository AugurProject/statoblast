import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import { prefundedBatchLegs, requiredPrincipal, type SecurityPoolTakeover } from './security-pool-strategy.ts'

export function securityPoolTakeoverBatch(observation: SecurityPoolObservation, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, pinnedRepair?: SecurityPoolTakeover) {
	return securityPoolTakeoverBatches(observation, settings, totalPrincipal, marketAllowed, pinnedRepair).next().value
}

/** Screen the authenticated WETH scan before filtering singles. Reserve the largest commitment
 * and principal through inclusion but count only the signed reward floors toward funding.
 * Earlier fills can change later quotes. The exact ordered calldata must also pass simulation. */
export function* securityPoolTakeoverBatches(observation: SecurityPoolObservation, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean, pinnedRepair?: SecurityPoolTakeover) {
	const { snapshot } = observation
	if (observation.positions.length < 2 || !marketAllowed || totalPrincipal === undefined || observation.acceptedPriceEpoch === 0n) return undefined
	const candidates = observation.positions
		.flatMap(position => prefundedBatchLegs(observation, position, settings, totalPrincipal, marketAllowed, pinnedRepair?.positionId === position.id ? pinnedRepair : undefined))
		.sort((a, b) => {
			if (a.plan.minimumTakeoverReward === b.plan.minimumTakeoverReward) return 0
			return a.plan.minimumTakeoverReward > b.plan.minimumTakeoverReward ? -1 : 1
		})
	const legs: SecurityPoolTakeover[] = []
	let commitment = 0n
	let reserved = 0n
	let reward = 0n
	let partial: SecurityPoolTakeover | undefined
	for (const { plan, reservedReward, size } of candidates) {
		if (size === 'restore' && partial !== undefined) continue
		if (legs.some(leg => leg.positionId === plan.positionId)) continue
		const nextCommitment = commitment + (plan.requestedCommitment ?? plan.commitment)
		if (snapshot.ownerCommitmentRawCollateral + nextCommitment > plan.maximumOwnerCommitment) continue
		if (snapshot.ownerPrincipalAttoRep + reserved + reservedReward > plan.maximumOwnerPrincipal) continue
		if (requiredPrincipal(snapshot, nextCommitment, settings.securityPoolPolicy.targetHealthFactorBps) > snapshot.ownerPrincipalAttoRep + reward + plan.minimumTakeoverReward) continue
		commitment = nextCommitment
		reserved += reservedReward
		reward += plan.minimumTakeoverReward
		if (size === 'restore') partial = plan
		legs.push(plan)
		if (legs.length === 8) break
	}
	// Do not append dust to an otherwise profitable trade. Every leg must cover
	// at least an equal share of one transaction budget, without projecting fees.
	const gasBudget = settings.strategy.maximumGasCostAttoEth
	const value = (rep: bigint) => (rep * 10n ** 18n) / snapshot.conservativePrice
	while (legs.length >= 2) {
		const last = legs.at(-1)
		if (last === undefined || value(reward) < gasBudget + settings.securityPoolPolicy.minimumNetRewardAttoEth) return undefined
		if (value(last.minimumTakeoverReward * BigInt(legs.length)) >= gasBudget) {
			// A smaller restorative transfer can increase the spare fraction
			// substantially. No later quote may depend on the old fraction.
			// Keep the ranked list intact for the next smaller, independently profitable prefix.
			const ordered = legs.slice()
			if (partial !== undefined) {
				ordered.splice(ordered.indexOf(partial), 1)
				ordered.push(partial)
			}
			yield { legs: ordered, reward, netRewardAttoEth: value(reward) - gasBudget, restorative: partial }
		}
		reward -= last.minimumTakeoverReward
		if (legs.pop() === partial) partial = undefined
	}
	return undefined
}
