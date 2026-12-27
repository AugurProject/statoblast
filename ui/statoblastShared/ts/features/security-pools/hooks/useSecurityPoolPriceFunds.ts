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
	const request = useMemo(() => ({ cache, snapshot, wallet, enabled }), [cache, snapshot, wallet, enabled])
	const [result, setResult] = useState<{ request: typeof request; funds?: Awaited<ReturnType<typeof loadSecurityPoolPriceFunds>> }>()
	useEffect(() => {
		if (!enabled || cache === undefined || snapshot === undefined || snapshot.forkTime === 0n || snapshot.securityPool !== pool || snapshot.universeId !== universeId) return
		const guard = createActiveEnvironmentGuard()
		const abort = new AbortController()
		const client = withStatoblastRequestTimeout(createConnectedReadClient(), copy.readTimeout, abort.signal)
		void loadSecurityPoolPriceFunds(client, backend.profile, snapshot, wallet)
			.then(reports => {
				if (abort.signal.aborted || !guard.isCurrent()) return
				cache.write(reports.reports, { number: snapshot.blockNumber, timestamp: snapshot.timestamp })
				setResult({ request, funds: reports })
			})
			.catch(() => {
				if (!abort.signal.aborted && guard.isCurrent()) setResult({ request })
			})
		return () => abort.abort()
	}, [backend, cache, enabled, snapshot, wallet, request])
	// Device reports can seed the selector. Only this wallet's current snapshot can supply the tab label.
	const current = result?.request === request ? result : undefined
	return { reports: current?.funds?.reports ?? saved ?? [], walletFunds: current?.funds?.walletFunds, failed: current !== undefined && current.funds === undefined }
}
