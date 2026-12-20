import type { OperatorSettings } from '#config/settings'
import type { SecurityPoolObservation } from '#monitoring/security-pool-monitor'
import { prefundedBatchLeg, requiredPrincipal, type SecurityPoolTakeover } from './security-pool-strategy.ts'

/** Screen the authenticated WETH scan before filtering singles. Reserve the largest commitment
 * and principal through inclusion but count only the signed reward floors toward funding.
 * Earlier fills can change later quotes. The exact ordered calldata must also pass simulation. */
export function securityPoolTakeoverBatch(observation: SecurityPoolObservation, settings: OperatorSettings, totalPrincipal: bigint | undefined, marketAllowed: boolean) {
	const { snapshot } = observation
	if (observation.positions.length < 2 || !marketAllowed || totalPrincipal === undefined || observation.acceptedPriceEpoch === 0n) return undefined
	const candidates = observation.positions
		.map(position => prefundedBatchLeg(observation, position, settings, totalPrincipal, marketAllowed))
		.filter(candidate => candidate !== undefined)
		.sort((a, b) => {
			if (a.plan.minimumTakeoverReward === b.plan.minimumTakeoverReward) return 0
			return a.plan.minimumTakeoverReward > b.plan.minimumTakeoverReward ? -1 : 1
		})
	const legs: SecurityPoolTakeover[] = []
	let commitment = 0n
	let reserved = 0n
	let reward = 0n
	for (const { plan, reservedReward } of candidates) {
		if (legs.some(leg => leg.positionId === plan.positionId)) continue
		const nextCommitment = commitment + (plan.requestedCommitment ?? plan.commitment)
		if (snapshot.ownerCommitmentRawCollateral + nextCommitment > plan.maximumOwnerCommitment) continue
		if (snapshot.ownerPrincipalAttoRep + reserved + reservedReward > plan.maximumOwnerPrincipal) continue
		if (requiredPrincipal(snapshot, nextCommitment) > snapshot.ownerPrincipalAttoRep + reward + plan.minimumTakeoverReward) continue
		commitment = nextCommitment
		reserved += reservedReward
		reward += plan.minimumTakeoverReward
		legs.push(plan)
		if (legs.length === 8) break
	}
	// Do not append dust to an otherwise profitable trade. Every leg must cover
	// at least an equal share of one transaction budget, without projecting fees.
	const gasBudget = settings.strategy.maximumGasCostAttoEth
	const value = (rep: bigint) => (rep * 10n ** 18n) / snapshot.ownerConservativePrice
	while (legs.length >= 2) {
		const last = legs.at(-1)
		if (last === undefined || value(reward) < gasBudget + settings.securityPoolPolicy.minimumNetRewardAttoEth) return undefined
		if (value(last.minimumTakeoverReward * BigInt(legs.length)) >= gasBudget) return { legs, reward, netRewardAttoEth: value(reward) - gasBudget }
		reward -= last.minimumTakeoverReward
		legs.pop()
	}
	return undefined
}
