import type { SecurityPoolObservation } from './security-pool-monitor.ts'
import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import { availableSettledValues, quorumValue } from '@zoltar/bot-shared/monitoring/read-quorum'
import { ConnectivityDegradedError } from '@zoltar/bot-shared/monitoring/resilience'
import type { RpcQuorumRequirement } from '@zoltar/bot-shared/monitoring/rpc-quorum-policy'

export function availableExecutionObservations<T, V>(label: string, settled: readonly PromiseSettledResult<T>[], observation: (value: T) => { endpoint: string; value: V }, requirement: RpcQuorumRequirement) {
	const available = availableSettledValues(settled, { requirement, endpointOf: value => observation(value).endpoint })
	const observations = available.map(observation)
	if (new Set(observations.map(entry => entry.endpoint)).size < requirement) {
		const failures = settled.flatMap(result => (result.status === 'rejected' ? [errorMessage(result.reason)] : []))
		throw new ConnectivityDegradedError(`${label} requires at least ${requirement === 1 ? 'one available RPC endpoint' : 'two available independent RPC endpoints'}${failures.length === 0 ? '' : `: ${failures.join('; ')}`}`)
	}
	quorumValue(label, observations, requirement)
	return available
}

// Keep the real checkpoint (including accrued fees and elapsed time) in
// quorum. Only the optional, RPC-dependent future simulation is excluded.
export function currentPoolState(pool: SecurityPoolObservation) {
	const { projection: _projection, ...holdingFees } = pool.holdingFees
	return { ...pool, holdingFees }
}

// Call only after quorum has verified identical pool identities and ordering.
export function agreedPoolIncome(peers: readonly (SecurityPoolObservation | undefined)[]): SecurityPoolObservation {
	const pool = peers[0]
	if (!pool) throw new Error('Missing pool in agreed execution snapshot')
	const forecast = pool.holdingFees.projection
	if (!forecast) return pool
	for (const peer of peers) {
		const next = peer?.holdingFees.projection
		if (next?.horizonSeconds !== forecast.horizonSeconds || next.scheduledRawCollateral !== forecast.scheduledRawCollateral) return currentPoolState(pool)
	}
	return pool
}

export function agreedScanPools(readers: readonly { scan: { securityPools: readonly SecurityPoolObservation[] } }[]) {
	const first = readers[0]
	if (!first) throw new Error('Liquidation execution snapshot is unavailable')
	return first.scan.securityPools.map((_, index) => agreedPoolIncome(readers.map(reader => reader.scan.securityPools[index])))
}

export function liquidationExecutionSnapshotObservation<TBlock, TUniverse>(observation: { endpoint: string; scan: { block: TBlock; universes: readonly TUniverse[]; securityPools: readonly SecurityPoolObservation[]; walletRepByToken: ReadonlyMap<string, bigint> } }) {
	return {
		endpoint: observation.endpoint,
		value: {
			block: observation.scan.block,
			securityPools: observation.scan.securityPools.map(currentPoolState),
			universes: observation.scan.universes,
			walletRepByToken: [...observation.scan.walletRepByToken.entries()].sort(([left], [right]) => left.localeCompare(right)),
		},
	}
}
