import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

export type DiscoveredPage<TItem> = Readonly<{
	items: readonly TItem[]
	pageIndex: number
	pageSize: number
	requestKey?: string | undefined
	totalCount: bigint
}>

/** Compared by identity, so a page that fails again must be a new object. */
export type FailedPage = Readonly<{ pageIndex: number; pageSize: number }>

type PagedDiscoveryOptions<TItem> = {
	/** Changing the context (network, account, environment) restarts the scan from the first page. */
	contextKey: string
	/** Reports a failed read of the requested page that did not reject `loadPage`, such as one the caller deferred and issued itself. */
	failedPage: FailedPage | undefined
	loadPage: (pageIndex: number, requestKey: string) => Promise<unknown> | void
	onPage: (page: DiscoveredPage<TItem>) => void
	pageSize: number
	receivedPage: DiscoveredPage<TItem> | undefined
}

function getDiscoveryRequestKey(contextKey: string, pageIndex: number, pageSize: number, nonce: number) {
	return `${contextKey}:${pageIndex.toString()}:${pageSize.toString()}:${nonce.toString()}`
}

type DiscoveryScan = Readonly<{
	contextKey: string
	/** Pages requested so far that could not be loaded, least recent failure first. The scan continues past them; Retry reads the first one again. */
	failedPageIndexes: readonly number[]
	/** The page Show more requests: one past the furthest page requested so far. */
	nextPageIndex: number
	totalCount: bigint | undefined
}>

function createScan(contextKey: string): DiscoveryScan {
	return { contextKey, failedPageIndexes: [], nextPageIndex: 0, totalCount: undefined }
}

/** Joins a page read to the scan, whether the scan requested it or the caller refreshed it. */
function applyPageRead(scan: DiscoveryScan, { pageIndex, totalCount }: { pageIndex: number; totalCount: bigint }, pageSize: number): DiscoveryScan {
	const failedPageIndexes = scan.failedPageIndexes.filter(failedIndex => failedIndex !== pageIndex && BigInt(failedIndex) * BigInt(pageSize) < totalCount)
	let { nextPageIndex } = scan
	if (scan.totalCount !== undefined && totalCount > scan.totalCount) {
		// The registry grew, so the page that held its end is now incomplete unless this read covers it or Retry still will.
		const endPageIndex = Number(scan.totalCount / BigInt(pageSize))
		const endPageCovered = endPageIndex === pageIndex || failedPageIndexes.includes(endPageIndex)
		nextPageIndex = Math.min(nextPageIndex, endPageCovered ? endPageIndex + 1 : endPageIndex)
	}
	return { ...scan, failedPageIndexes, nextPageIndex, totalCount }
}

function applyPageFailure(scan: DiscoveryScan, pageIndex: number): DiscoveryScan {
	// A page that fails again goes last, so one that always fails does not keep Retry from the others.
	const failedPageIndexes = [...scan.failedPageIndexes.filter(failedIndex => failedIndex !== pageIndex), pageIndex]
	return { ...scan, failedPageIndexes, nextPageIndex: Math.max(scan.nextPageIndex, pageIndex + 1) }
}

type DiscoveryRequest = Readonly<{ contextKey: string; key: string; pageIndex: number }>

/** A page that echoes its request key must match it exactly; one without a key is accepted once its load has settled. */
function matchesDiscoveryRequest<TItem>(page: DiscoveredPage<TItem>, request: DiscoveryRequest | undefined, pageSize: number, loading: boolean) {
	if (request === undefined || page.pageIndex !== request.pageIndex || page.pageSize !== pageSize) return false
	if (page.requestKey !== undefined) return page.requestKey === request.key
	return !loading
}

/**
 * Loads the first registry page automatically, then one additional page per user request. A page that fails does not block
 * the pages after it: `discoverNext` moves on and `retry` reads the failed pages again in turn.
 * Each result joins the downloaded cache once, so search covers every downloaded page.
 */
export function usePagedDiscovery<TItem>({ contextKey, failedPage, loadPage, onPage, pageSize, receivedPage }: PagedDiscoveryOptions<TItem>) {
	const [scan, setScan] = useState(() => createScan(contextKey))
	const [pendingRequestKey, setPendingRequestKey] = useState<string | undefined>(undefined)
	const lastRequestRef = useRef<DiscoveryRequest | undefined>(undefined)
	const requestNonceRef = useRef(0)
	const onPageRef = useRef(onPage)
	const loadPageRef = useRef(loadPage)
	const receivedPageRef = useRef(receivedPage)
	const pageBeforeRequestRef = useRef<DiscoveredPage<TItem> | undefined>(undefined)
	onPageRef.current = onPage
	loadPageRef.current = loadPage
	receivedPageRef.current = receivedPage
	const currentScan = scan.contextKey === contextKey ? scan : createScan(contextKey)

	const loading = pendingRequestKey !== undefined
	useEffect(() => {
		const request = lastRequestRef.current
		if (receivedPage === undefined || receivedPage === pageBeforeRequestRef.current || request?.contextKey !== contextKey || !matchesDiscoveryRequest(receivedPage, request, pageSize, loading)) return
		lastRequestRef.current = undefined
		onPageRef.current(receivedPage)
		setScan(current => {
			const next = applyPageRead(current.contextKey === contextKey ? current : createScan(contextKey), receivedPage, pageSize)
			return { ...next, nextPageIndex: Math.max(next.nextPageIndex, receivedPage.pageIndex + 1) }
		})
	}, [contextKey, loading, pageSize, receivedPage])

	useEffect(() => {
		const request = lastRequestRef.current
		if (failedPage === undefined || failedPage.pageSize !== pageSize || request?.contextKey !== contextKey || request.pageIndex !== failedPage.pageIndex) return
		setScan(current => (current.contextKey === contextKey ? applyPageFailure(current, failedPage.pageIndex) : current))
	}, [contextKey, failedPage, pageSize])

	const requestPage = useCallback(
		(pageIndex: number) => {
			requestNonceRef.current += 1
			const requestKey = getDiscoveryRequestKey(contextKey, pageIndex, pageSize, requestNonceRef.current)
			lastRequestRef.current = { contextKey, key: requestKey, pageIndex }
			pageBeforeRequestRef.current = receivedPageRef.current
			setPendingRequestKey(requestKey)
			const load = loadPageRef.current
			void Promise.resolve()
				.then(() => load(pageIndex, requestKey))
				.catch(() => {
					if (lastRequestRef.current?.key !== requestKey) return
					setScan(current => (current.contextKey === contextKey ? applyPageFailure(current, pageIndex) : current))
				})
				.finally(() => {
					setPendingRequestKey(current => (current === requestKey ? undefined : current))
				})
		},
		[contextKey, pageSize],
	)

	useEffect(() => {
		setScan(createScan(contextKey))
		requestPage(0)
		return () => {
			lastRequestRef.current = undefined
		}
	}, [contextKey, requestPage])

	const { failedPageIndexes, nextPageIndex, totalCount } = currentScan
	// Items before `nextPageIndex` that belong to the registry, less those on pages that failed.
	const getItemCount = (pageIndex: number) => {
		const end = BigInt(pageIndex) * BigInt(pageSize)
		return totalCount === undefined || end < totalCount ? end : totalCount
	}
	const requestedItemCount = getItemCount(nextPageIndex)
	const scannedItemCount = failedPageIndexes.reduce((count, pageIndex) => count - (getItemCount(pageIndex + 1) - getItemCount(pageIndex)), requestedItemCount)
	const hasMore = totalCount === undefined || requestedItemCount < totalCount
	return {
		/** Reports a scanned page the caller read again on its own. */
		noteRefreshedPage: (page: DiscoveredPage<TItem>) => setScan(current => (current.contextKey !== contextKey || current.totalCount === undefined ? current : applyPageRead(current, page, pageSize))),
		discoverNext: () => requestPage(hasMore ? nextPageIndex : 0),
		/** Failed pages, lowest first. */
		failedPageIndexes: [...failedPageIndexes].sort((left, right) => left - right),
		hasMore,
		hasScanned: totalCount !== undefined,
		loading,
		retry: () => requestPage(failedPageIndexes[0] ?? nextPageIndex),
		scannedItemCount,
		totalCount,
	}
}
