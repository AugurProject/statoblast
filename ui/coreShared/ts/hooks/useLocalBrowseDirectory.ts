import { useEffect, useRef, useState } from 'preact/hooks'
import { buildLocalBrowseEntries, normalizeLocalSearchText, type LocalBrowseCollection } from '../lib/localEntityBrowse.js'
import { normalizeEntityId, type DownloadedEntityStore, type LocalEntityApp, type LocalEntityKind } from '../lib/localEntityStore.js'
import { getLocalEntityScope, useDownloadedEntities, useFavorites } from './useLocalEntities.js'
import { usePagedDiscovery, type DiscoveredPage, type FailedPage } from './usePagedDiscovery.js'

type LocalBrowseDirectoryOptions<TItem, TData> = {
	app: LocalEntityApp
	kind: LocalEntityKind
	store: DownloadedEntityStore<TData>
	/** `data` is undefined for a registry entry the node could not return; it keeps its position and any summary cached earlier. */
	toDownloadedItem: (item: TItem) => { id: string; data: TData | undefined }
	/** Changing the context (network, account, environment) restarts the scan from the first page. */
	contextKey: string
	loadPage: (pageIndex: number, requestKey: string) => Promise<unknown> | void
	pageSize: number
	receivedPage: DiscoveredPage<TItem> | undefined
	/** The page whose latest read failed, including reads the caller issued outside the scan. */
	failedPage: FailedPage | undefined
	/** A page load the caller tracks outside the scan, such as a block refresh of the last scanned page. */
	externalLoading?: boolean
	/** The last scanned page as the caller refreshes it; each new page is recorded once a scan has run. */
	refreshedPage?: DiscoveredPage<TItem> | undefined
}

/**
 * Browsing runs over entities already downloaded to this browser: favorites when available, or downloaded summaries otherwise. The first registry page loads automatically; additional pages join the downloaded cache on request.
 */
export function useLocalBrowseDirectory<TItem, TData>({ app, contextKey, externalLoading = false, failedPage, kind, loadPage, pageSize, receivedPage, refreshedPage, store, toDownloadedItem }: LocalBrowseDirectoryOptions<TItem, TData>) {
	const [searchText, setSearchText] = useState('')
	const favorites = useFavorites(app, kind)
	const downloaded = useDownloadedEntities(app, kind, store)
	const [collection, setCollection] = useState<LocalBrowseCollection>(() => (favorites.entries.length > 0 ? 'favorites' : 'downloaded'))
	const [unreadable, setUnreadable] = useState<{ contextKey: string; idsByPage: ReadonlyMap<number, readonly string[]> }>(() => ({ contextKey, idsByPage: new Map() }))
	// A registry page is authoritative for its positions, so cached entries a reorganization removed or replaced are dropped.
	const recordPage = (page: DiscoveredPage<TItem>) => {
		const startIndex = page.pageIndex * page.pageSize
		const pageItems = page.items.map(toDownloadedItem)
		const items = pageItems.flatMap(({ data, id }, offset) => (data === undefined ? [] : [{ data, id, registryIndex: startIndex + offset }]))
		store.recordRegistryPage(getLocalEntityScope(app, kind), { ids: pageItems.map(item => item.id), startIndex, totalCount: page.totalCount }, items)
		setUnreadable(current => {
			const idsByPage = new Map(current.contextKey === contextKey ? current.idsByPage : [])
			idsByPage.set(
				page.pageIndex,
				pageItems.flatMap(({ data, id }) => (data === undefined ? [normalizeEntityId(id)] : [])),
			)
			for (const pageIndex of idsByPage.keys()) if (BigInt(pageIndex) * BigInt(page.pageSize) >= page.totalCount) idsByPage.delete(pageIndex)
			return { contextKey, idsByPage }
		})
	}
	const discovery = usePagedDiscovery({
		contextKey,
		failedPage,
		loadPage,
		onPage: recordPage,
		pageSize,
		receivedPage,
	})
	// Only a new page (a completed scan or a refresh) is recorded; the recorder is read through a ref.
	const recordRefreshedPageRef = useRef(() => {})
	recordRefreshedPageRef.current = () => {
		if (refreshedPage !== undefined) {
			discovery.noteRefreshedPage(refreshedPage)
			recordPage(refreshedPage)
		}
	}
	useEffect(() => {
		if (discovery.hasScanned) recordRefreshedPageRef.current()
	}, [refreshedPage, discovery.hasScanned])
	const discoverNext = () => {
		setCollection('downloaded')
		discovery.discoverNext()
	}
	const favoriteEntries = buildLocalBrowseEntries(downloaded.entries, favorites.entries, 'favorites')
	const downloadedIds = new Set(downloaded.entries.map(entry => entry.id))
	return {
		collection,
		discovery: { ...discovery, discoverNext, loading: discovery.loading || externalLoading },
		downloaded,
		entries: collection === 'favorites' ? favoriteEntries : buildLocalBrowseEntries(downloaded.entries, favorites.entries, 'downloaded'),
		favoriteEntries,
		favorites,
		normalizedSearchText: normalizeLocalSearchText(searchText),
		searchText,
		setCollection,
		setSearchText,
		/** Registry entries the node could not return and this browser has no earlier summary of, in registry order. */
		unreadableIds: unreadable.contextKey === contextKey ? [...unreadable.idsByPage].sort(([left], [right]) => left - right).flatMap(([, ids]) => ids.filter(id => !downloadedIds.has(id))) : [],
	}
}
