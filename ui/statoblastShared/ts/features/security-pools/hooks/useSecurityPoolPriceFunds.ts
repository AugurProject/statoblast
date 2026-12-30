import { emitFlowAlert } from '@zoltar/ui-core-shared/lib/flowAlerts.js'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { createActiveEnvironmentGuard, getActiveBackend } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createConnectedReadClient } from '@zoltar/ui-core-shared/wallet/clients.js'
import { loadSecurityPoolPriceFunds, securityPoolPriceFundsCache } from '../../../protocol/securityPoolPrice.js'
import { withStatoblastRequestTimeout } from '../../../protocol/requestTimeout.js'
import type { SecurityPoolAccountSnapshot } from '../../../protocol/securityPool.js'
import * as copy from '../../../copy/securityPoolPrice.js'

/** Reads known locked reports and whether the wallet has funds to return, whichever tab of the forked pool page is open. */
export function useSecurityPoolPriceFunds(snapshot: SecurityPoolAccountSnapshot | undefined, shown: SecurityPoolAccountSnapshot | undefined, enabled: boolean, wallet: Address | undefined) {
	const backend = getActiveBackend()
	const pool = shown?.forkTime === undefined || shown.forkTime === 0n || shown.priceFeed === zeroAddress ? undefined : shown.securityPool
	const universeId = shown?.universeId
	const cache = useMemo(() => {
		if (pool === undefined || universeId === undefined) return undefined
		return securityPoolPriceFundsCache(backend.profile, pool, universeId)
	}, [backend, pool, universeId])
	const saved = useMemo(() => cache?.read()?.value, [cache])
	const scope = useMemo(() => (enabled && cache !== undefined && wallet !== undefined && wallet !== zeroAddress ? { cache, wallet } : undefined), [enabled, cache, wallet])
	const [failed, setFailed] = useState<typeof scope>()
	const unavailable = scope !== undefined && failed === scope
	useEffect(() => {
		if (!unavailable) return
		const timer = setTimeout(() => emitFlowAlert('oracle_refund_status_unknown'), 60_000)
		return () => clearTimeout(timer)
	}, [scope, unavailable])
	const [confirmed, setConfirmed] = useState<{ scope: typeof scope; snapshot: typeof snapshot; cache: typeof cache; reports: Awaited<ReturnType<typeof loadSecurityPoolPriceFunds>> }>()
	useEffect(() => {
		if (!enabled || cache === undefined || snapshot === undefined || snapshot.forkTime === 0n || snapshot.securityPool !== pool || snapshot.universeId !== universeId) return
		const guard = createActiveEnvironmentGuard()
		const abort = new AbortController()
		const client = withStatoblastRequestTimeout(createConnectedReadClient(), copy.readTimeout, abort.signal)
		void loadSecurityPoolPriceFunds(client, backend.profile, snapshot, wallet)
			.then(reports => {
				if (abort.signal.aborted || !guard.isCurrent()) return
				cache.write(reports.reports, { number: snapshot.blockNumber, timestamp: snapshot.timestamp })
				setFailed(undefined)
				setConfirmed({ scope, snapshot, cache, reports })
			})
			.catch(() => {
				if (!abort.signal.aborted && guard.isCurrent()) setFailed(scope)
			})
		return () => abort.abort()
	}, [backend, cache, enabled, snapshot, wallet, scope])
	if (confirmed !== undefined && confirmed.cache === cache && confirmed.scope === scope && confirmed.snapshot === snapshot && !unavailable) return { ...confirmed.reports, unavailable }
	// Saved reports belong to the device, not the wallet, so only a confirmed read reports wallet funds.
	return { reports: saved ?? [], walletFunds: false, unavailable }
}
