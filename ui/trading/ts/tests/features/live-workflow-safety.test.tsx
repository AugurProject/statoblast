import { getActiveNetworkProfile } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'
import type { WriteClient } from '@zoltar/ui-core-shared/types/contracts.js'
import { describe, expect, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { getAddress, type Address, type Hash, type WalletClient } from '@zoltar/core-shared/evm/ethereum'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { LiveTrading as ProductionLiveTrading } from '../../features/LiveTrading.js'
import { liveLiquidityServices } from '../../features/LiveLiquidityControls.js'
import { liveSettlementServices } from '../../features/LiveSettlementControls.js'
import type { WalletSummaryState } from '../../lib/walletSummaryState.js'
import * as actualLive from '../../protocol/live.js'
import type { LiveMarket } from '../../protocol/live.js'
import type { TradingRoute } from '../../lib/routing.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { transactionActivity } from '@zoltar/ui-core-shared/transactions/transactionActivityStore.js'
import { isMarketTransactionPending } from '../../features/live/marketTransactionActivity.js'
import { invalidateAppData } from '@zoltar/ui-core-shared/lib/dataRefresh.js'
import { quoteEnterPosition } from '@zoltar/trading-shared/trading/positions'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { deploymentConfigurationFixture } from '../support/deploymentConfigurationFixture.js'
import { buttonByLabel, waitForDom } from '../support/dom.js'
import { etherScaleMarketFixture } from '../support/liveMarketFixture.js'
import { offlineControllerServices } from '../support/liveTradingServices.js'

const account = `0x${'11'.repeat(20)}` as Address
const pool = `0x${'22'.repeat(20)}` as Address
const shareToken = `0x${'44'.repeat(20)}` as Address
const secondPool = `0x${'23'.repeat(20)}` as Address
const secondShareToken = `0x${'45'.repeat(20)}` as Address
const childPool = `0x${'24'.repeat(20)}` as Address
const childShareToken = `0x${'46'.repeat(20)}` as Address
const transactionHash = `0x${'88'.repeat(32)}` as Hash
const replacementTransactionHash = `0x${'89'.repeat(32)}` as Hash
const secondMarketTransactionHash = `0x${'8a'.repeat(32)}` as Hash
const forbiddenLiveCopy = ['Binary shares for', 'INVALID is insurance', 'Canonical QuestionLedgers', 'In a live transaction', 'illustrative', 'Market signal', 'Exact identity', 'Preview ready']

async function flush() {
	await act(async () => {
		await Promise.resolve()
		await Promise.resolve()
	})
}

async function settleAsyncWorkflow() {
	await act(async () => {
		await Bun.sleep(10)
	})
	await flush()
}

function hasButton(label: string) {
	return Array.from(document.querySelectorAll('button')).some(candidate => candidate.textContent?.trim() === label)
}

const marketRoute = `market/${pool}` as const
const liquidityRoute = `liquidity/${pool}` as const
const poolRoute = `security-pool/${pool}` as const

type ReceiptOutcome = { status: 'success' | 'reverted' }
type ViewOptions = { selectedUniverseId?: string; recordSummary?: boolean; walletConnectRequestNonce?: number }

/** What the mocked services answer; a test changes these while the workflow is mounted. */
function createServiceState() {
	const state = {
		childBalanceStarted: createDeferred<undefined>(),
		connectedAccount: account,
		deferChildDiscovery: false,
		deferPositionBroadcast: false,
		deferSecondPortfolioBalance: false,
		// Outside the bounded submission cutoff.
		discoveredEndTime: BigInt(Math.floor(Date.now() / 1_000)) + 600n,
		positionBroadcast: createDeferred<undefined>(),
		positionReceipt: createDeferred<ReceiptOutcome>(),
		positionWalletWrite: createDeferred<undefined>(),
		rejectDiscovery: false,
		repricePositionReceipt: false,
		waitForPositionReceipt: false,
	}
	return state as typeof state & {
		deferredWalletChainRead?: ReturnType<typeof createDeferred<number>> | undefined
		discoveredLoadError?: string | undefined
		walletChainReadStarted?: ReturnType<typeof createDeferred<undefined>> | undefined
	}
}

type MountOptions = { route?: TradingRoute; state?: Partial<ReturnType<typeof createServiceState>>; view?: ViewOptions }

describe('live workflow safety boundary', () => {
	const { trackRendered } = installDomTestLifecycle({
		afterTest: () => {
			transactionActivity.value = { chainId: undefined, entries: [], ownerKey: undefined, storageKey: undefined }
		},
		url: `http://localhost/?demo=0#/market/${pool}`,
	})

	/**
	 * Mounts the live trading app over two markets in universe 1, a child market in universe 2, and an empty universe 3,
	 * with an injected wallet that already granted access.
	 */
	async function mountWorkflow({ route: initialRoute = marketRoute, state: stateOverrides, view }: MountOptions = {}) {
		const state = { ...createServiceState(), ...stateOverrides }
		const secondMarketReceipt = createDeferred<{ status: 'success' | 'reverted' }>()
		const secondPortfolioBalance = createDeferred<undefined>()
		const childDiscovery = createDeferred<undefined>()
		const discoveredUniverseIds: Array<bigint | undefined> = []
		const submittedEntries: Array<{ market: LiveMarket; minimumLongShares: bigint; result: { totalLongShares: bigint } }> = []
		const balancedPools: Address[] = []
		const walletSummaries: WalletSummaryState[] = []
		const recordWalletSummary = (summary: WalletSummaryState) => walletSummaries.push(summary)
		const walletListeners = new Map<string, (...args: unknown[]) => void>()
		const injectedProvider = {
			request: async ({ method }: { method: string }) => (method === 'eth_accounts' ? [state.connectedAccount] : undefined),
			on: (eventName: string, listener: (...args: unknown[]) => void) => walletListeners.set(eventName, listener),
			removeListener: (eventName: string) => walletListeners.delete(eventName),
		}
		Reflect.set(window, 'ethereum', injectedProvider)
		const walletClient = {
			waitForTransactionReceipt: async (parameters: Parameters<WalletClient['waitForTransactionReceipt']>[0]) => {
				if (parameters.hash === secondMarketTransactionHash) return await secondMarketReceipt.promise
				if (state.waitForPositionReceipt) {
					const receipt = await state.positionReceipt.promise
					if (state.repricePositionReceipt) {
						parameters.onReplaced?.({
							reason: 'repriced',
							replacedTransaction: { hash: transactionHash } as never,
							transaction: { hash: replacementTransactionHash } as never,
							transactionReceipt: receipt as never,
						})
					}
					return receipt
				}
				return { status: 'success' as const }
			},
		}
		const market = etherScaleMarketFixture({
			collateral: { token: getActiveNetworkProfile().wethAddress, symbol: 'ETH', decimals: 18, native: true },
			pool,
			shareToken,
			title: 'Rendered workflow market',
			description: 'Receipt uncertainty fixture',
			endTime: state.discoveredEndTime,
			initialReportPriorityFeeAttoEthPerGas: 2_000_000_000n,
			shareTokenSupplyAttoShares: 100n * 10n ** 18n,
			settlementRawCollateral: 100n * 10n ** 18n,
		})
		const secondMarket: LiveMarket = { ...market, pool: secondPool, shareToken: secondShareToken, questionId: 3n, title: 'Second rendered workflow market' }
		const childMarket: LiveMarket = { ...market, pool: childPool, shareToken: childShareToken, universeId: 2n, questionId: 4n, title: 'Child-universe workflow market' }
		const configuration = deploymentConfigurationFixture()
		const discoverMarkets = async () => {
			if (state.rejectDiscovery) throw new Error('registry RPC unavailable')
			return {
				start: 0n,
				count: 2n,
				total: 2n,
				previousStart: undefined,
				nextStart: undefined,
				markets: [
					{ ...market, endTime: state.discoveredEndTime, ...(state.discoveredLoadError === undefined ? {} : { loadError: state.discoveredLoadError }) },
					{ ...secondMarket, endTime: state.discoveredEndTime },
				],
			}
		}
		const discoverSelectedUniverse = async (_client: unknown, _configuration: unknown, requestedUniverseId: bigint | undefined) => {
			discoveredUniverseIds.push(requestedUniverseId)
			if (requestedUniverseId === 2n) {
				if (state.deferChildDiscovery) await childDiscovery.promise
				return { start: 0n, count: 1n, total: 1n, previousStart: undefined, nextStart: undefined, markets: [childMarket], universeIds: [1n, 2n], selectedUniverseId: 2n }
			}
			if (requestedUniverseId === 3n) return { start: 0n, count: 0n, total: 0n, previousStart: undefined, nextStart: undefined, markets: [], universeIds: [1n, 2n, 3n], selectedUniverseId: 3n }
			return { ...(await discoverMarkets()), universeIds: [1n, 2n], selectedUniverseId: 1n }
		}
		const controllerServices = {
			...offlineControllerServices,
			discoverLiveUniverseMarketPage: discoverSelectedUniverse,
			discoverTradingMarketPage: discoverSelectedUniverse,
			discoverUniverses: async (_client: unknown, _configuration: unknown, requestedUniverseId: bigint | undefined) => ({ ...(await discoverSelectedUniverse(undefined, undefined, requestedUniverseId)), markets: [] }),
			discoverAddressedMarket: async (_client: unknown, _configuration: unknown, address: Address) => {
				const discovered = await discoverSelectedUniverse(undefined, undefined, 1n)
				return { ...discovered, markets: discovered.markets.filter(candidate => candidate.pool.toLowerCase() === address.toLowerCase()) }
			},
			discoverSavedMarkets: discoverSelectedUniverse,
			walletChainId: async () => {
				if (state.deferredWalletChainRead !== undefined) {
					state.walletChainReadStarted?.resolve(undefined)
					return await state.deferredWalletChainRead.promise
				}
				return configuration.chainId
			},
			connectWallet: async () => {
				return state.connectedAccount
			},
			createTradingWalletClient: () => testDouble<WriteClient>(walletClient),
			loadWalletHeaderBalances: async () => {
				return { ethAttoEth: 5n * 10n ** 18n, repAttoRep: 6n * 10n ** 18n, repToken: `0x${'47'.repeat(20)}` as Address }
			},
			loadLiveBalances: async (_client: unknown, selectedMarket: LiveMarket) => {
				balancedPools.push(selectedMarket.pool)
				if (selectedMarket.pool === childPool) state.childBalanceStarted.resolve(undefined)
				if (state.deferSecondPortfolioBalance && selectedMarket.pool === secondPool) await secondPortfolioBalance.promise
				const multiplier = selectedMarket.pool === secondPool ? 4n : 1n
				return { scope: actualLive.shareBalanceScope(selectedMarket), invalid: multiplier * 10n ** 18n, yes: multiplier * 10n ** 18n, no: multiplier * 10n ** 18n, lp: multiplier * 10n ** 18n }
			},
			// Prices like the router so the pre-signing check agrees with the ticket's local estimate.
			simulateEntry: async (_client: unknown, _configuration: unknown, quotedMarket: LiveMarket, _account: unknown, side: 'YES' | 'NO', amount: bigint) => {
				const result = quoteEnterPosition(side, (amount * quotedMarket.shareTokenSupplyAttoShares) / quotedMarket.settlementRawCollateral, quotedMarket)
				return { blockNumber: 1n, blockHash: `0x${'aa'.repeat(32)}` as const, mintRawCollateral: amount, amount, side, market: quotedMarket, deadline: BigInt(Math.floor(Date.now() / 1_000)) + 1_200n, slippageBps: 50n, minimumLongShares: 1n, result: { ...result, spentRawCollateral: amount } }
			},
			submitFreshEntry: async (_client: unknown, _configuration: unknown, _account: unknown, quote: { market: LiveMarket; minimumLongShares: bigint; result: { totalLongShares: bigint } }, guardedWrite: <T>(write: () => Promise<T>) => Promise<T>) => {
				submittedEntries.push(quote)
				if (state.deferPositionBroadcast) await state.positionBroadcast.promise
				return await guardedWrite(async () => {
					if (state.deferPositionBroadcast) await state.positionWalletWrite.promise
					return quote.market.pool === secondPool ? secondMarketTransactionHash : transactionHash
				})
			},
		}
		const LiveTrading = (props: Parameters<typeof ProductionLiveTrading>[0]) => <ProductionLiveTrading {...props} controllerServices={controllerServices} liquidityServices={liveLiquidityServices} settlementServices={liveSettlementServices} />
		const liveTradingView = (route: TradingRoute, { selectedUniverseId = '1', recordSummary = true, walletConnectRequestNonce }: ViewOptions = {}) => (
			<LiveTrading
				route={route}
				configuration={configuration}
				configurationError={undefined}
				selectedUniverseId={selectedUniverseId}
				onWorkflowLockChange={() => undefined}
				{...(recordSummary ? { onWalletSummaryChange: recordWalletSummary } : {})}
				{...(walletConnectRequestNonce === undefined ? {} : { walletConnectRequestNonce })}
			/>
		)
		const startWalletChainRead = async (trigger: () => void) => {
			const read = createDeferred<number>()
			const started = createDeferred<undefined>()
			state.deferredWalletChainRead = read
			state.walletChainReadStarted = started
			await act(async () => {
				trigger()
				await started.promise
			})
			return read
		}
		const expectOnlyUniverseTwoRefreshedSince = async (discoveriesBefore: number) => {
			await waitForDom(() => walletSummaries.at(-1)?.status === 'ready', 'wallet summary after account discovery refresh')
			expect(discoveredUniverseIds.slice(discoveriesBefore)).not.toContain(1n)
			expect(discoveredUniverseIds.at(-1)).toBe(2n)
			expect(walletSummaries.at(-1)).toMatchObject({ account: state.connectedAccount, universeId: '2', status: 'ready', repAttoRep: 6n * 10n ** 18n })
		}
		const rendered = trackRendered(await renderIntoDocument(liveTradingView(initialRoute, view)))
		const show = async (route: TradingRoute, options?: ViewOptions) =>
			await act(() => {
				render(liveTradingView(route, options), rendered.container)
			})
		// Manual refresh controls are gone; leaving and re-entering the addressed route runs an explicit refresh.
		const rerouteForRefresh = async (route: 'market' | 'portfolio' | typeof marketRoute | typeof liquidityRoute, selectedUniverse = '1') => {
			await show('create-market', { selectedUniverseId: selectedUniverse })
			await flush()
			await show(route, { selectedUniverseId: selectedUniverse })
			await flush()
		}
		return {
			balancedPools,
			childDiscovery,
			configuration,
			discoveredUniverseIds,
			expectOnlyUniverseTwoRefreshedSince,
			liveTradingView,
			rendered,
			rerouteForRefresh,
			secondMarketReceipt,
			secondPortfolioBalance,
			show,
			startWalletChainRead,
			state,
			submittedEntries,
			walletListeners,
			walletSummaries,
		}
	}

	test('a market that fails to load keeps only its pool on screen and recovers on the next refresh', async () => {
		const { rerouteForRefresh, state } = await mountWorkflow({ state: { discoveredEndTime: 2n ** 255n } })
		await waitForDom(() => document.body.textContent?.includes('Invalid timestamp') === true, 'initial market details')
		for (const phrase of forbiddenLiveCopy) expect(document.body.textContent?.toLowerCase()).not.toContain(phrase.toLowerCase())
		expect(document.body.textContent).not.toContain('2\u00a0nanoETH per gas')
		expect(document.body.textContent).toContain('Invalid timestamp')
		expect(document.body.textContent).not.toContain('Invalid timestamp UTC')
		expect(document.body.textContent).not.toContain('Refresh')
		expect(document.body.textContent).not.toContain('Ready to simulate')
		expect(document.body.textContent).not.toContain('Pool and reserve details')
		expect(document.body.textContent).not.toContain('Current spot price')
		state.discoveredLoadError = 'market RPC unavailable'
		await rerouteForRefresh(marketRoute)
		await waitForDom(() => document.body.textContent?.includes('Market data unavailable') === true, 'market refresh failure')
		expect(document.body.textContent).toContain('Market data unavailable')
		expect(document.body.textContent).toContain(pool)
		expect(document.body.textContent).not.toContain(shareToken)
		expect(document.body.textContent).not.toContain('Question ID2')
		expect(document.body.textContent).not.toContain('Invalid 256 · Yes 257 · No 258')
		state.discoveredLoadError = undefined
		await rerouteForRefresh(marketRoute)
		await waitForDom(() => document.body.textContent?.includes('Invalid timestamp') === true, 'recovered market details')
	})

	test('a wallet connection that settles after unmounting reports nothing', async () => {
		const { configuration, rendered, startWalletChainRead, walletListeners, walletSummaries } = await mountWorkflow()
		await waitForDom(() => walletSummaries.at(-1)?.status === 'ready', 'connected wallet')
		const unmountedConnectionChainRead = await startWalletChainRead(() => buttonByLabel('Change wallet').click())
		const summariesBeforeUnmountedConnectionResolution = walletSummaries.length
		await rendered.cleanup()
		unmountedConnectionChainRead.resolve(configuration.chainId)
		await settleAsyncWorkflow()
		expect(walletSummaries).toHaveLength(summariesBeforeUnmountedConnectionResolution)
		expect(walletListeners.size).toBe(0)
	})

	test('a connection rejected after navigating away is not reported on the next route', async () => {
		const walletChainRead = createDeferred<number>()
		const walletChainReadStarted = createDeferred<undefined>()
		const { show } = await mountWorkflow({ route: poolRoute, state: { deferredWalletChainRead: walletChainRead, walletChainReadStarted }, view: { recordSummary: false, walletConnectRequestNonce: 0 } })
		await flush()
		await show(poolRoute, { recordSummary: false, walletConnectRequestNonce: 1 })
		await walletChainReadStarted.promise
		await show('market', { recordSummary: false, walletConnectRequestNonce: 1 })
		walletChainRead.reject(new Error('Wallet request rejected after navigation'))
		await settleAsyncWorkflow()
		expect(document.body.textContent).not.toContain('Wallet request rejected after navigation')
		await show('portfolio', { recordSummary: false, walletConnectRequestNonce: 1 })
		await settleAsyncWorkflow()
		expect(document.body.textContent).not.toContain('Wallet request rejected after navigation')
	})

	test('the market list puts an opened market among the favorites below a pool search', async () => {
		const { show } = await mountWorkflow()
		await waitForDom(() => document.body.textContent?.includes('Rendered workflow market') === true, 'opened market')
		await show('market')
		// Opening a market saves it as a favorite; the registry page lists the universe's other market after it.
		await waitForDom(() => document.querySelectorAll('.market-record').length === 2, 'browse rows')
		expect([...document.querySelectorAll('.market-list-heading')].map(heading => heading.textContent)).toEqual(['Favorites (1)', 'Other markets'])
		expect(document.querySelector(`.market-record a[href="#/market/${pool}"]`)).not.toBeNull()
		expect(document.querySelector(`.market-record a[href="#/liquidity/${pool}"]`)).not.toBeNull()
		// The lookup route is list-first: the search that also opens a pool address sits above the same rows the browse alias shows.
		expect(document.querySelector('form.market-list-search')).not.toBeNull()
	})

	test('changing universe while the wallet connects refreshes only the new universe', async () => {
		const rejectedConnection = createDeferred<number>()
		const { configuration, discoveredUniverseIds, expectOnlyUniverseTwoRefreshedSince, show, startWalletChainRead } = await mountWorkflow({ route: 'market', state: { deferredWalletChainRead: rejectedConnection } })
		rejectedConnection.reject(new Error('Wallet request rejected'))
		await waitForDom(() => hasButton('Connect wallet'), 'disconnected wallet')
		const discoveriesBeforeMidConnectUniverseChange = discoveredUniverseIds.length
		const midConnectChainRead = await startWalletChainRead(() => buttonByLabel('Connect wallet').click())
		await show('portfolio', { selectedUniverseId: '2' })
		midConnectChainRead.resolve(configuration.chainId)
		await settleAsyncWorkflow()
		await expectOnlyUniverseTwoRefreshedSince(discoveriesBeforeMidConnectUniverseChange)
	})

	test('the portfolio shows each market balance as it arrives', async () => {
		const { secondPortfolioBalance } = await mountWorkflow({ route: 'portfolio', state: { deferSecondPortfolioBalance: true } })
		await waitForDom(() => document.querySelectorAll('[data-portfolio-pool]').length === 2, 'both portfolio pools')
		expect(document.querySelectorAll('[data-portfolio-pool]')).toHaveLength(2)
		expect(document.body.textContent).toContain(secondPool)
		const firstPortfolioCard = document.querySelector(`[data-portfolio-pool="${pool}"]`)
		const secondPortfolioCard = document.querySelector(`[data-portfolio-pool="${secondPool}"]`)
		await waitForDom(() => firstPortfolioCard?.textContent?.includes('1 Yes') === true, 'first queued portfolio balance')
		expect(firstPortfolioCard?.textContent).toContain('1 Yes')
		expect(secondPortfolioCard?.textContent).not.toContain('4 Yes')
		secondPortfolioBalance.resolve(undefined)
		await waitForDom(() => secondPortfolioCard?.textContent?.includes('4 Yes') === true, 'second queued portfolio balance')
		expect(secondPortfolioCard?.textContent).toContain('4 Yes')
	})

	test('switching the portfolio universe drops the previous markets before the new ones load', async () => {
		const { balancedPools, childDiscovery, discoveredUniverseIds, liveTradingView, rendered, state } = await mountWorkflow({ route: 'portfolio' })
		await waitForDom(() => document.querySelectorAll('[data-portfolio-pool]').length === 2, 'both portfolio pools')
		state.deferChildDiscovery = true
		render(liveTradingView('portfolio', { selectedUniverseId: '2' }), rendered.container)
		expect(document.body.textContent).not.toContain(pool)
		expect(document.body.textContent).not.toContain(secondPool)
		await flush()
		childDiscovery.resolve(undefined)
		await state.childBalanceStarted.promise
		await flush()
		expect(discoveredUniverseIds).toContain(2n)
		expect(balancedPools).toContain(childPool)
		expect(document.body.textContent).toContain(childPool)
	})

	test('wallet account and chain changes refresh only the selected universe', async () => {
		const { discoveredUniverseIds, expectOnlyUniverseTwoRefreshedSince, state, walletListeners, walletSummaries } = await mountWorkflow({ route: 'portfolio', view: { selectedUniverseId: '2' } })
		await waitForDom(() => walletSummaries.at(-1)?.status === 'ready', 'connected wallet')
		state.connectedAccount = getAddress(`0x${'9b'.repeat(20)}`)
		const universeTwoDiscoveryCount = discoveredUniverseIds.length
		await act(async () => {
			await walletListeners.get('accountsChanged')?.([state.connectedAccount])
		})
		await settleAsyncWorkflow()
		await expectOnlyUniverseTwoRefreshedSince(universeTwoDiscoveryCount)
		const universeTwoChainDiscoveryCount = discoveredUniverseIds.length
		await act(async () => {
			await walletListeners.get('chainChanged')?.('0x7a69')
		})
		await settleAsyncWorkflow()
		await expectOnlyUniverseTwoRefreshedSince(universeTwoChainDiscoveryCount)
	})

	test('changing universe while an account change is read refreshes only the new universe', async () => {
		const { configuration, discoveredUniverseIds, expectOnlyUniverseTwoRefreshedSince, show, startWalletChainRead, state, walletListeners, walletSummaries } = await mountWorkflow({ route: 'portfolio' })
		await waitForDom(() => walletSummaries.at(-1)?.status === 'ready', 'connected wallet')
		state.connectedAccount = getAddress(`0x${'9c'.repeat(20)}`)
		const discoveriesBeforeMidEventUniverseChange = discoveredUniverseIds.length
		const midEventChainRead = await startWalletChainRead(() => walletListeners.get('accountsChanged')?.([state.connectedAccount]))
		await show('portfolio', { selectedUniverseId: '2' })
		midEventChainRead.resolve(configuration.chainId)
		await settleAsyncWorkflow()
		await expectOnlyUniverseTwoRefreshedSince(discoveriesBeforeMidEventUniverseChange)
	})

	test('a failed question discovery is reported once', async () => {
		const { rerouteForRefresh, state } = await mountWorkflow({ route: 'portfolio' })
		await waitForDom(() => document.querySelectorAll('[data-portfolio-pool]').length === 2, 'both portfolio pools')
		state.rejectDiscovery = true
		await rerouteForRefresh('portfolio')
		await waitForDom(() => Array.from(document.querySelectorAll('[role="alert"]')).some(candidate => candidate.textContent?.includes('Question discovery failed') === true), 'discovery failure notice')
		expect(Array.from(document.querySelectorAll('[role="alert"]')).filter(candidate => candidate.textContent?.includes('Question discovery failed') === true)).toHaveLength(1)
		expect(hasButton('Refresh')).toBeFalse()
		expect(document.body.textContent).not.toContain('Retry balances')
	})

	test('wallet account and chain changes refresh the wallet summary on every route', async () => {
		const { show, state, walletListeners, walletSummaries } = await mountWorkflow()
		await waitForDom(() => walletSummaries.at(-1)?.status === 'ready', 'connected wallet')
		state.connectedAccount = getAddress(`0x${'9a'.repeat(20)}`)
		await act(async () => {
			await walletListeners.get('accountsChanged')?.([state.connectedAccount])
		})
		await settleAsyncWorkflow()
		expect(walletSummaries.at(-1)).toMatchObject({ account: state.connectedAccount, ethAttoEth: 5n * 10n ** 18n, repAttoRep: 6n * 10n ** 18n, status: 'ready' })
		expect(document.body.textContent).not.toContain('Reconnect before simulating or submitting')
		await show(`security-pool/${pool}`)
		await settleAsyncWorkflow()
		const summariesBeforeChainRefresh = walletSummaries.length
		await act(async () => {
			await walletListeners.get('chainChanged')?.('0x7a69')
		})
		await settleAsyncWorkflow()
		expect(walletSummaries.length).toBeGreaterThan(summariesBeforeChainRefresh)
		expect(walletSummaries.at(-1)).toMatchObject({ account: state.connectedAccount, ethAttoEth: 5n * 10n ** 18n, repAttoRep: 6n * 10n ** 18n, status: 'ready' })
		expect(document.body.textContent).not.toContain('Refreshing wallet context')
	})

	test('trades in two markets stay pending, locked, and settled separately through broadcast, replacement, and revert', async () => {
		const { discoveredUniverseIds, secondMarketReceipt, show, state, submittedEntries } = await mountWorkflow({ state: { deferPositionBroadcast: true, repricePositionReceipt: true, waitForPositionReceipt: true } })
		await waitForDom(() => document.body.textContent?.includes('1 Yes') === true, 'wallet balances for the addressed market')

		const amountInput = document.querySelector<HTMLInputElement>('[role="tabpanel"] input[name="amount"]')
		if (amountInput === null) throw new Error('Amount input is unavailable')
		const typeAmount = async (value: string) => {
			await act(() => {
				amountInput.value = value
				amountInput.dispatchEvent(new Event('input', { bubbles: true }))
			})
			// The ticket debounces the typed amount; the entry estimate appears once it settles.
			await waitForDom(() => document.querySelector('.transaction-review-primary') !== null, `entry estimate for ${value}`)
		}
		await typeAmount('0.01')
		expect(buttonByLabel('Buy Yes').classList.contains('tx-action-button')).toBeTrue()
		expect(hasButton('Preview trade')).toBeFalse()
		await act(async () => {
			await buttonByLabel('Buy Yes').click()
		})
		await settleAsyncWorkflow()
		expect(document.body.textContent).toContain('Buy Yes: checking the latest price before your wallet opens')
		expect(document.querySelector('.transaction-hash')).toBeNull()
		state.positionBroadcast.resolve(undefined)
		await settleAsyncWorkflow()
		expect(document.body.textContent).toContain('Buy Yes: confirm in your wallet.')
		expect(document.querySelector('.transaction-hash')).toBeNull()
		state.positionWalletWrite.resolve(undefined)
		await settleAsyncWorkflow()
		expect(document.body.textContent).toContain('Buy Yes sent. Waiting for confirmation')
		expect(document.querySelector('.transaction-hash')?.textContent).toContain(transactionHash)
		expect(document.querySelector('.transaction-hash-link')).not.toBeNull()
		// The wallet is held to the minimum the ticket displayed (0.5% below the estimate), not to the simulation's own bound.
		expect(submittedEntries).toHaveLength(1)
		expect(submittedEntries[0]?.minimumLongShares).toBe(((submittedEntries[0]?.result.totalLongShares ?? 0n) * 9_950n) / 10_000n)
		// Navigation stays free while the trade is pending: the activity list keeps it and only this market's ticket is locked.
		expect(transactionActivity.value.entries[0]).toMatchObject({ hash: transactionHash, scope: [`market:${pool.toLowerCase()}`], status: 'pending' })
		expect(isMarketTransactionPending(pool)).toBeTrue()
		expect(isMarketTransactionPending(secondPool)).toBeFalse()
		await show('portfolio')
		await settleAsyncWorkflow()
		expect(document.querySelectorAll('[data-portfolio-pool]').length).toBeGreaterThan(0)
		expect(transactionActivity.value.entries[0]?.status).toBe('pending')
		// Other routes keep refreshing while the trade runs; only the trade's own market waits for it.
		const discoveriesBeforePortfolioRefresh = discoveredUniverseIds.length
		await act(async () => {
			await invalidateAppData()
		})
		await settleAsyncWorkflow()
		expect(discoveredUniverseIds.length).toBeGreaterThan(discoveriesBeforePortfolioRefresh)
		// Another market's ticket shows none of this trade's status or hash and stays usable: one trade runs per market.
		const renderSecondMarket = async () => await show(`market/${secondPool}`)
		await renderSecondMarket()
		await waitForDom(() => document.body.textContent?.includes('4 Yes') === true, 'second market balances during a pending trade')
		expect(document.querySelector('.transaction-hash')).toBeNull()
		expect(document.body.textContent).not.toContain('Buy Yes sent. Waiting for confirmation')
		expect(document.body.textContent).not.toContain('Transaction in progress.')
		// The first market's amount stays with its own ticket.
		const secondAmountInput = document.querySelector<HTMLInputElement>('[role="tabpanel"] input[name="amount"]')
		expect(secondAmountInput?.value).toBe('')
		expect(secondAmountInput?.disabled).toBeFalse()
		await act(() => {
			if (secondAmountInput === null) throw new Error('Second market amount input is unavailable')
			secondAmountInput.value = '0.03'
			secondAmountInput.dispatchEvent(new Event('input', { bubbles: true }))
		})
		await waitForDom(() => document.querySelector('.transaction-review-primary') !== null, 'second market entry estimate')
		expect(buttonByLabel('Buy Yes').disabled).toBeFalse()
		await act(async () => {
			await buttonByLabel('Buy Yes').click()
		})
		await waitForDom(() => document.body.textContent?.includes('Buy Yes sent. Waiting for confirmation') === true, 'second market pending trade')
		expect(document.querySelector('.transaction-hash')?.textContent).toContain(secondMarketTransactionHash)
		expect(document.querySelector('.transaction-hash')?.textContent).not.toContain(transactionHash)
		expect(submittedEntries.map(entry => entry.market.pool)).toEqual([pool, secondPool])
		// Both trades are pending at once, each in its own market's activity scope.
		expect(transactionActivity.value.entries.map(entry => ({ hash: entry.hash, scope: entry.scope, status: entry.status }))).toEqual(
			expect.arrayContaining([
				{ hash: transactionHash, scope: [`market:${pool.toLowerCase()}`], status: 'pending' },
				{ hash: secondMarketTransactionHash, scope: [`market:${secondPool.toLowerCase()}`], status: 'pending' },
			]),
		)
		expect(transactionActivity.value.entries).toHaveLength(2)
		expect(isMarketTransactionPending(pool)).toBeTrue()
		expect(isMarketTransactionPending(secondPool)).toBeTrue()
		// With both trades pending, other routes still refresh and each pending market's route waits for its own trade.
		const discoveriesOnSecondPendingMarket = discoveredUniverseIds.length
		await act(async () => {
			await invalidateAppData()
		})
		await settleAsyncWorkflow()
		expect(discoveredUniverseIds.length).toBe(discoveriesOnSecondPendingMarket)
		await show('portfolio')
		await settleAsyncWorkflow()
		const discoveriesBeforeSecondPortfolioRefresh = discoveredUniverseIds.length
		await act(async () => {
			await invalidateAppData()
		})
		await settleAsyncWorkflow()
		expect(discoveredUniverseIds.length).toBeGreaterThan(discoveriesBeforeSecondPortfolioRefresh)
		await show(marketRoute)
		await settleAsyncWorkflow()
		expect(document.body.textContent).toContain('Buy Yes sent. Waiting for confirmation')
		expect(document.querySelector('.transaction-hash')?.textContent).toContain(transactionHash)
		expect(document.querySelector('.transaction-hash')?.textContent).not.toContain(secondMarketTransactionHash)
		expect(document.querySelector<HTMLInputElement>('[role="tabpanel"] input[name="amount"]')?.value).toBe('0.01')
		const discoveriesOnPendingMarket = discoveredUniverseIds.length
		await act(async () => {
			await invalidateAppData()
		})
		await settleAsyncWorkflow()
		expect(discoveredUniverseIds.length).toBe(discoveriesOnPendingMarket)
		state.positionReceipt.resolve({ status: 'success' })
		await settleAsyncWorkflow()
		// The replacement settles the same activity row and releases only this market's ticket.
		expect(transactionActivity.value.entries).toHaveLength(2)
		expect(transactionActivity.value.entries.find(entry => entry.scope.includes(`market:${pool.toLowerCase()}`))).toMatchObject({ hash: replacementTransactionHash, status: 'confirmed' })
		expect(transactionActivity.value.entries.find(entry => entry.hash === secondMarketTransactionHash)?.status).toBe('pending')
		expect(isMarketTransactionPending(pool)).toBeFalse()
		expect(isMarketTransactionPending(secondPool)).toBeTrue()
		expect(document.body.textContent).toContain('Buy Yes confirmed.')
		// Confirmation moves focus to the outcome block so the result is announced and reachable.
		expect(document.activeElement?.classList.contains('transaction-outcome')).toBe(true)
		// The post-receipt refresh revalidates balances without hiding the ones already on screen.
		expect(document.body.textContent).not.toContain('Loading balances')
		expect(document.body.textContent).toContain('1 Yes')
		expect(document.querySelector('.transaction-hash')?.textContent).toContain(replacementTransactionHash)
		// Navigating away and back remounted the ticket, so read the amount field again.
		expect(document.querySelector<HTMLInputElement>('[role="tabpanel"] input[name="amount"]')?.value).toBe('')
		// The second market's trade is still pending on its own ticket, then fails without touching the first market.
		await renderSecondMarket()
		await settleAsyncWorkflow()
		expect(document.body.textContent).toContain('Buy Yes sent. Waiting for confirmation')
		expect(document.querySelector('.transaction-hash')?.textContent).toContain(secondMarketTransactionHash)
		expect(document.body.textContent).not.toContain('Buy Yes confirmed.')
		secondMarketReceipt.resolve({ status: 'reverted' })
		await waitForDom(() => document.body.textContent?.includes('The transaction reverted onchain') === true, 'second market reverted trade')
		expect(transactionActivity.value.entries.find(entry => entry.hash === secondMarketTransactionHash)?.status).toBe('failed')
		expect(transactionActivity.value.entries.find(entry => entry.hash === replacementTransactionHash)?.status).toBe('confirmed')
		expect(isMarketTransactionPending(secondPool)).toBeFalse()
		expect(document.querySelector<HTMLInputElement>('[role="tabpanel"] input[name="amount"]')?.disabled).toBeFalse()
		await show(marketRoute)
		await settleAsyncWorkflow()
		expect(document.body.textContent).not.toContain('The transaction reverted onchain')
		// Protection lives in the application settings, not in the form; a new amount starts a new trade.
		expect(document.querySelector('.execution-protection')).toBeNull()
		await typeAmount('0.02')
		expect(document.querySelector('.transaction-hash')).toBeNull()
	})

	test('the sell ticket stays free of pool mechanics and hides with its market', async () => {
		const { show } = await mountWorkflow()
		await waitForDom(() => document.body.textContent?.includes('1 Yes') === true, 'wallet balances for the addressed market')
		await act(async () => {
			await buttonByLabel('Sell').click()
		})
		expect(document.querySelector('[role="tabpanel"] .tx-action-button')).not.toBeNull()
		expect(document.querySelector('[role="tabpanel"] .pool-mechanics')).toBeNull()
		expect(document.body.textContent).not.toContain('Factory discovery')
		expect(document.querySelector('.market-list')).toBeNull()
		expect(document.querySelector('.market-stack')).not.toBeNull()
		await show(`market/${secondPool}`)
		await settleAsyncWorkflow()
		expect(document.querySelector('.transaction-hash')).toBeNull()
		expect(document.body.textContent).toContain('Second rendered workflow market')
	})

	test('removing liquidity goes straight to the wallet action', async () => {
		await mountWorkflow({ route: liquidityRoute, view: { recordSummary: false } })
		await flush()
		await waitForDom(() => hasButton('Remove'), 'liquidity controls')
		await act(async () => {
			await buttonByLabel('Remove').click()
		})
		expect(hasButton('Approve exact LP amount')).toBeFalse()
		expect(hasButton('Remove liquidity')).toBeTrue()
		expect(hasButton('Simulate liquidity transaction')).toBeFalse()
	})

	test('a universe without pools shows one empty state', async () => {
		await mountWorkflow({ route: 'portfolio', view: { selectedUniverseId: '3' } })
		// The route-level empty state appears once; the portfolio list does not add a second one.
		await settleAsyncWorkflow()
		await waitForDom(() => document.body.textContent?.includes('No positions') === true, 'empty universe portfolio')
		expect(document.querySelectorAll('.empty-state')).toHaveLength(1)
		expect(document.querySelector('.portfolio-positions')).toBeNull()
	})
})
