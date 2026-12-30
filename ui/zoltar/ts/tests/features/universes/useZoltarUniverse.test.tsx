/// <reference types='bun-types' />

import { createPublicClient, createWalletClient, publicActions, getAddress, http, zeroAddress, type Hash } from '@zoltar/core-shared/evm/ethereum'
import { createUniverseSummary } from '@zoltar/ui-core-shared/tests/testUtils/universeFixtures.js'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { getActiveBackend, installActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { installFakeEnvironmentLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { waitFor } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderHookWithProps } from '@zoltar/ui-core-shared/tests/testUtils/renderHook.js'
import type { DeploymentStatus, MarketDetails, ZoltarUniverseSummary } from '@zoltar/ui-core-shared/types/contracts.js'
import { useZoltarUniverse } from '@zoltar/ui-zoltar-shared/features/universes/hooks/useZoltarUniverse.js'
import { useZoltarOperations } from '@zoltar/ui-zoltar-shared/features/universes/hooks/useZoltarOperations.js'
import type { UseZoltarUniverseDependencies } from '@zoltar/ui-zoltar-shared/features/universes/hooks/useZoltarUniverse.js'
import { appBlockWatcher } from '@zoltar/ui-core-shared/lib/dataRefresh.js'
import { describe, expect, mock, test } from 'bun:test'
import { act } from 'preact/test-utils'

type UseZoltarUniverseParameters = Parameters<typeof useZoltarUniverse>[0]
type ZoltarQuestionPage = Awaited<ReturnType<UseZoltarUniverseDependencies['loadZoltarQuestionPage']>>

const WALLET_ADDRESS = getAddress('0x00000000000000000000000000000000000000a1')
const NEXT_WALLET_ADDRESS = getAddress('0x00000000000000000000000000000000000000b2')
const TEST_HASH: Hash = '0x0000000000000000000000000000000000000000000000000000000000000001'

// Reports exactly one new block to the shared watcher, whatever block earlier tests left as its latest.
function announceNewBlock() {
	const latest = appBlockWatcher.getLatestBlockNumber()
	if (latest === undefined) appBlockWatcher.reportBlock(1n)
	appBlockWatcher.reportBlock((latest ?? 1n) + 1n)
}

function createZoltarDeploymentStatus(): DeploymentStatus {
	return {
		address: zeroAddress,
		dependencies: [],
		deploy: async () => TEST_HASH,
		deployed: true,
		id: 'zoltar',
		label: 'Zoltar',
	}
}

function createQuestion(questionId: string): MarketDetails {
	return {
		answerUnit: '',
		createdAt: 1n,
		description: 'Question description',
		displayValueMax: 2n,
		displayValueMin: 0n,
		endTime: 2n,
		exists: true,
		marketType: 'binary',
		numTicks: 2n,
		outcomeLabels: ['Yes', 'No'],
		questionId,
		startTime: 1n,
		title: `Question ${questionId}`,
	}
}

function createZoltarUniverseDependencies(overrides: Partial<UseZoltarUniverseDependencies> = {}): UseZoltarUniverseDependencies {
	return {
		createConnectedReadClient: mock(() => createPublicClient({ transport: http('http://127.0.0.1:8545') })),
		createWalletWriteClient: () => {
			throw new Error('createWalletWriteClient should not be called in this test')
		},
		createZoltarChildUniverse: async () => {
			throw new Error('createZoltarChildUniverse should not be called in this test')
		},
		loadAllZoltarQuestions: async () => {
			throw new Error('loadAllZoltarQuestions should not be called in this test')
		},
		loadMarketDetails: async () => {
			throw new Error('loadMarketDetails should not be called in this test')
		},
		loadZoltarQuestionCount: async () => {
			throw new Error('loadZoltarQuestionCount should not be called in this test')
		},
		loadZoltarQuestionPage: async () => {
			throw new Error('loadZoltarQuestionPage should not be called in this test')
		},
		loadZoltarUniverseSummary: async () => {
			throw new Error('loadZoltarUniverseSummary should not be called in this test')
		},
		...overrides,
	}
}

describe('useZoltarUniverse', () => {
	const { trackCleanup } = installFakeEnvironmentLifecycle({ accountAddress: NEXT_WALLET_ADDRESS, installActiveEnvironment: installActiveEnvironmentForTesting })

	/** Mounts the hook for universe 1 with Zoltar deployed and automatic loading off; any dependency the test leaves out throws when called. */
	async function mountZoltarUniverse(dependencyOverrides: Partial<UseZoltarUniverseDependencies>, options: Partial<UseZoltarUniverseParameters> = {}) {
		const dependencies = createZoltarUniverseDependencies(dependencyOverrides)
		const hook = await renderHookWithProps(
			(props: Partial<UseZoltarUniverseParameters>) =>
				useZoltarUniverse(
					{
						accountAddress: WALLET_ADDRESS,
						activeUniverseId: 1n,
						autoLoadInitialData: false,
						deploymentStatuses: [createZoltarDeploymentStatus()],
						environmentRefreshKey: 0,
						onTransactionFinished: () => undefined,
						onTransactionPresented: () => undefined,
						onTransactionRequested: () => undefined,
						onTransactionSubmitted: () => undefined,
						...props,
					},
					dependencies,
				),
			options,
		)
		trackCleanup(hook.cleanup)
		return hook
	}

	test('composed universe operations preserve the supplied fork question and reset migration drafts when the universe changes', async () => {
		const operations = await renderHookWithProps(
			({ universeId }: { universeId: bigint }) =>
				useZoltarOperations({
					accountAddress: NEXT_WALLET_ADDRESS,
					activeUniverseId: universeId,
					zoltarForkQuestionId: '0x1234',
					autoLoadInitialData: false,
					deploymentStatuses: [],
					environmentRefreshKey: 0,
					onTransactionRequested: () => undefined,
					onTransactionSubmitted: () => undefined,
					onTransactionFinished: () => undefined,
					onTransactionPresented: () => undefined,
					refreshState: async () => undefined,
				}),
			{ universeId: 0n },
		)
		trackCleanup(operations.cleanup)
		await act(() => {
			operations.state().setZoltarMigrationForm(current => ({ ...current, amount: '3' }))
		})
		expect(operations.state().zoltarForkQuestionId).toBe('0x1234')
		expect(operations.state().zoltarMigrationForm.amount).toBe('3')
		await operations.setProps({ universeId: 42n })
		expect(operations.state().zoltarForkQuestionId).toBe('0x1234')
		expect(operations.state().zoltarMigrationForm.amount).toBe('')
		expect(operations.state().zoltarMigrationPending).toBe(false)
	})

	test('refreshes only picker-selected scalar outcomes and replaces previous selections', async () => {
		const reads: bigint[][] = []
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => 0n,
				loadZoltarUniverseSummary: async (_client, _id, _address, options) => {
					reads.push([...(options?.scalarOutcomeIndexes ?? [])])
					return createUniverseSummary({ relatedUniversesLoaded: true })
				},
			},
			{ autoLoadInitialData: true, includeRelatedUniverses: true, environmentRefreshKey: 91 },
		)
		await waitFor(() => expect(reads).toEqual([[]]))
		await act(() => hook.state().selectScalarOutcomeIndexes([0n, 123n]))
		await waitFor(() => expect(reads).toEqual([[], [0n, 123n]]))
		await act(() => hook.state().selectScalarOutcomeIndexes([456n]))
		await waitFor(() => expect(reads).toEqual([[], [0n, 123n], [456n]]))
		await act(() => hook.state().selectScalarOutcomeIndexes([456n, 456n]))
		expect(reads).toHaveLength(3)
	})

	test('loads related universe details only for migration and discards a stale full read on return', async () => {
		const delayedFullRead = createDeferred<ZoltarUniverseSummary>()
		const scopes: boolean[] = []
		const overview = createUniverseSummary({ relatedUniversesLoaded: false })
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => 0n,
				loadZoltarUniverseSummary: async (_client, _id, _address, options) => {
					const full = options?.includeRelatedUniverses ?? true
					scopes.push(full)
					return full ? await delayedFullRead.promise : overview
				},
			},
			{ autoLoadInitialData: true, includeRelatedUniverses: false },
		)
		await waitFor(() => expect(hook.state().zoltarUniverse).toEqual(overview))
		await hook.setProps({ includeRelatedUniverses: true })
		await waitFor(() => expect(scopes).toEqual([false, true]))
		expect(hook.state().zoltarUniverse).toEqual(overview)
		await hook.setProps({ includeRelatedUniverses: false })
		await waitFor(() => expect(scopes).toEqual([false, true]))
		await act(async () => {
			delayedFullRead.resolve(createUniverseSummary({ relatedUniversesLoaded: true }))
			await delayedFullRead.promise
		})
		expect(hook.state().zoltarUniverse).toEqual(overview)
	})

	test('restores cached migration details immediately after a bounded block refresh', async () => {
		const full = createUniverseSummary({ relatedUniversesLoaded: true })
		const short = createUniverseSummary({ relatedUniversesLoaded: false })
		const reread = createDeferred<ZoltarUniverseSummary>()
		let fullReads = 0
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => 0n,
				loadZoltarUniverseSummary: async (_client, _id, _address, options) => {
					if (!options?.includeRelatedUniverses) return short
					fullReads += 1
					return fullReads === 1 ? full : await reread.promise
				},
			},
			{ autoLoadInitialData: true, includeRelatedUniverses: true },
		)
		await waitFor(() => expect(hook.state().zoltarUniverse).toEqual(full))
		await hook.setProps({ includeRelatedUniverses: false })
		await act(() => announceNewBlock())
		await waitFor(() => expect(hook.state().zoltarUniverse).toEqual(short))
		await hook.setProps({ includeRelatedUniverses: true })
		expect(hook.state().zoltarUniverse).toEqual(full)
		await act(async () => {
			reread.resolve(full)
			await reread.promise
		})
	})

	test.each(['success', 'failure'] as const)('keeps deployment state through migration view toggles and applies %s feedback', async result => {
		const transaction = createDeferred<Awaited<ReturnType<UseZoltarUniverseDependencies['createZoltarChildUniverse']>>>()
		const universe = createUniverseSummary({ universeId: 1n, hasForked: true, relatedUniversesLoaded: true })
		const createZoltarChildUniverse = mock(async () => await transaction.promise)
		const onTransactionFinished = mock(() => undefined)
		const hook = await mountZoltarUniverse(
			{
				createWalletWriteClient: () => createWalletClient({ account: NEXT_WALLET_ADDRESS, chain: getActiveBackend().profile.chain, transport: http('http://127.0.0.1:8545') }).extend(publicActions),
				createZoltarChildUniverse,
				loadZoltarUniverseSummary: async () => universe,
				loadZoltarQuestionCount: async () => 0n,
			},
			{ accountAddress: NEXT_WALLET_ADDRESS, autoLoadInitialData: true, onTransactionFinished, includeRelatedUniverses: true },
		)
		await waitFor(() => expect(hook.state().zoltarUniverse).toEqual(universe))
		let write: Promise<void> | undefined
		await act(() => {
			write = hook.state().createChildUniverse(1n)
		})
		await waitFor(() => expect(createZoltarChildUniverse).toHaveBeenCalledTimes(1))
		const pendingFeedback = hook.state().zoltarChildUniverseFeedback
		for (const full of [false, true]) {
			await hook.setProps({ includeRelatedUniverses: full })
			expect(hook.state().zoltarUniverse).toEqual(universe)
			expect(hook.state().zoltarChildUniversePendingOutcomeIndex).toBe(1n)
			expect(hook.state().zoltarChildUniverseFeedback).toEqual(pendingFeedback)
		}
		await act(async () => {
			if (result === 'success') transaction.resolve({ action: 'createChildUniverse', hash: TEST_HASH, outcomeIndex: 1n, universeId: 1n })
			else transaction.reject(new Error('RPC transaction failed'))
			await write
		})
		expect(hook.state().zoltarChildUniversePendingOutcomeIndex).toBeUndefined()
		expect(hook.state().zoltarChildUniverseFeedback?.status.title).toBe(result === 'success' ? 'Child universe deployed' : 'Child universe deployment failed')
		expect(onTransactionFinished).toHaveBeenCalledTimes(1)
		const feedback = hook.state().zoltarChildUniverseFeedback
		await hook.setProps({ includeRelatedUniverses: false })
		expect(hook.state().zoltarChildUniverseFeedback).toEqual(feedback)
		await hook.setProps({ includeRelatedUniverses: false, activeUniverseId: 2n })
		expect(hook.state().zoltarChildUniverseFeedback).toBeUndefined()
		expect(hook.state().zoltarChildUniversePendingOutcomeIndex).toBeUndefined()
	})

	test.each<['view' | 'universe' | 'environment' | 'deployment', Partial<UseZoltarUniverseParameters>]>([
		['view', {}],
		['universe', { activeUniverseId: 2n }],
		['environment', { environmentRefreshKey: 1 }],
		['deployment', { deploymentStatuses: [] }],
	])('preserves child-universe errors only for a %s change', async (change, changedOptions) => {
		const universe = createUniverseSummary({ universeId: 1n, hasForked: true, relatedUniversesLoaded: true })
		const hook = await mountZoltarUniverse({ loadZoltarUniverseSummary: async () => universe }, { accountAddress: undefined, includeRelatedUniverses: true })
		await act(async () => {
			await hook.state().loadZoltarUniverse()
			await hook.state().createChildUniverse(1n)
		})
		const error = hook.state().zoltarChildUniverseError
		expect(error).toBeDefined()
		await hook.setProps({ includeRelatedUniverses: false, ...changedOptions })
		expect(hook.state().zoltarChildUniverseError).toBe(change === 'view' ? error : undefined)
		expect(hook.state().zoltarUniverse).toEqual(change === 'view' ? universe : undefined)
	})

	test('does not request a child-universe transaction when the active wallet account changed', async () => {
		const onTransactionRequested = mock(() => undefined)
		const onTransactionFailed = mock(() => undefined)
		const hook = await mountZoltarUniverse({}, { deploymentStatuses: [], onTransactionFailed, onTransactionRequested })

		await act(async () => await hook.state().createChildUniverse(0n))

		expect(onTransactionRequested).not.toHaveBeenCalled()
		expect(onTransactionFailed).not.toHaveBeenCalled()
		expect(hook.state().zoltarChildUniverseFeedback?.status.detail).toBe('The connected wallet address changed. Review the action and try again.')
		expect(hook.state().zoltarChildUniverseError).toBe('The connected wallet address changed. Review the action and try again.')
	})

	test('ignores stale question page results after the environment refresh key changes', async () => {
		const oldPage = createDeferred<ZoltarQuestionPage>()
		const newPage = createDeferred<ZoltarQuestionPage>()
		let pageRequests = 0
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: mock(async () => 1n),
				loadZoltarQuestionPage: mock(async () => await (++pageRequests === 1 ? oldPage.promise : newPage.promise)),
				loadZoltarUniverseSummary: mock(async () => ({
					childUniverses: [],
					forkQuestionDetails: undefined,
					forkThresholdAttoRep: 100n,
					forkTime: 0n,
					forkingOutcomeIndex: 0n,
					hasForked: false,
					parentUniverseId: 0n,
					reputationToken: zeroAddress,
					totalTheoreticalSupplyAttoRep: 1000n,
					universeId: 1n,
				})),
			},
			{ autoLoadInitialData: true },
		)

		await act(async () => {
			void hook.state().loadZoltarQuestionPage(0, 10)
		})
		await hook.setProps({ environmentRefreshKey: 1 })
		expect(hook.state().loadingZoltarQuestions).toBe(true)
		await act(async () => {
			oldPage.resolve({
				pageIndex: 0,
				pageSize: 10,
				questionCount: 1n,
				questions: [createQuestion('0x01')],
			})
			await oldPage.promise
		})

		expect(hook.state().zoltarQuestionPage).toBeUndefined()
		expect(hook.state().zoltarQuestions).toEqual([])
		const refreshedPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x02')] }
		await act(async () => {
			newPage.resolve(refreshedPage)
			await newPage.promise
		})
		await waitFor(async () => {
			await act(async () => undefined)
			expect(hook.state().zoltarQuestionPage).toEqual(refreshedPage)
		})
	})

	test('keeps the global question page when the selected universe changes', async () => {
		const page = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x01')] }
		const loadZoltarUniverseSummary = mock(async () => undefined)
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => 1n,
				loadZoltarQuestionPage: async () => page,
				loadZoltarUniverseSummary,
			},
			{ autoLoadInitialData: true },
		)
		await waitFor(() => expect(loadZoltarUniverseSummary).toHaveBeenCalledTimes(1))
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))

		await act(async () => {
			hook.renderProps({ activeUniverseId: 2n })
			await Promise.resolve()
		})
		await waitFor(() => expect(loadZoltarUniverseSummary).toHaveBeenCalledTimes(2))

		expect(hook.state().zoltarQuestionPage).toEqual(page)
		expect(hook.state().zoltarQuestions).toEqual(page.questions)
		expect(hook.state().zoltarUniverseMissing).toBe(true)
	})

	test('loads and canonicalizes an exact existing question ID without loading the question list', async () => {
		const question = createQuestion('0x99')
		const loadMarketDetails = mock(async (_client, questionId: bigint) => {
			expect(questionId).toBe(0x99n)
			return question
		})
		const hook = await mountZoltarUniverse({ loadMarketDetails })

		await act(async () => await hook.state().loadZoltarQuestion('0x00099'))

		expect(loadMarketDetails).toHaveBeenCalledTimes(1)
		expect(hook.state().zoltarQuestions).toEqual([question])
		expect(hook.state().zoltarQuestionLookupId).toBe('0x99')
		expect(hook.state().zoltarQuestionLookupError).toBeUndefined()

		await act(async () => await hook.state().loadZoltarQuestion(`0x1${'0'.repeat(64)}`))
		expect(loadMarketDetails).toHaveBeenCalledTimes(1)
		expect(hook.state().zoltarQuestionLookupId).toBeUndefined()
		expect(hook.state().zoltarQuestionLookupError).toBe('Enter a valid hexadecimal question ID.')
	})

	test('attributes loading and errors only to the current exact question request', async () => {
		const olderQuestion = createDeferred<MarketDetails>()
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async (_client, questionId) => {
				if (questionId === 1n) return await olderQuestion.promise
				throw new Error('current question lookup failed')
			},
		})

		let olderRequest: Promise<void> | undefined
		await act(async () => {
			olderRequest = hook.state().loadZoltarQuestion('0x1')
			await Promise.resolve()
		})
		await act(async () => await hook.state().loadZoltarQuestion('0x2'))

		expect(hook.state().loadingZoltarQuestion).toBe(false)
		expect(hook.state().zoltarQuestionLookupId).toBe('0x2')
		expect(hook.state().zoltarQuestionLookupError).toBe('Question could not be loaded. Reason: current question lookup failed.')

		await act(async () => {
			olderQuestion.resolve(createQuestion('0x1'))
			await olderRequest
		})
		expect(hook.state().zoltarQuestions).toEqual([])
		expect(hook.state().zoltarQuestionLookupError).toBe('Question could not be loaded. Reason: current question lookup failed.')
	})

	test('invalidates an older exact question request when the current question is cached', async () => {
		const olderQuestion = createDeferred<MarketDetails>()
		const cachedQuestion = createQuestion('0x2')
		const loadMarketDetails = mock(async (_client, questionId: bigint) => (questionId === 1n ? await olderQuestion.promise : cachedQuestion))
		const hook = await mountZoltarUniverse({ loadMarketDetails })

		await act(async () => await hook.state().loadZoltarQuestion('0x2'))
		let olderRequest: Promise<void> | undefined
		await act(async () => {
			olderRequest = hook.state().loadZoltarQuestion('0x1')
			await Promise.resolve()
		})
		await act(async () => await hook.state().loadZoltarQuestion('0x02'))

		expect(loadMarketDetails).toHaveBeenCalledTimes(3)
		expect(hook.state().loadingZoltarQuestion).toBe(false)
		expect(hook.state().zoltarQuestionLookupId).toBe('0x2')
		expect(hook.state().zoltarQuestionLookupError).toBeUndefined()

		await act(async () => {
			olderQuestion.resolve(createQuestion('0x1'))
			await olderRequest
		})
		expect(hook.state().zoltarQuestions).toEqual([cachedQuestion])
	})

	test('ignores an exact lookup failure after the full question list resolves the canonical ID', async () => {
		const exactQuestion = createDeferred<MarketDetails>()
		const listedQuestion = createQuestion('0x01')
		const hook = await mountZoltarUniverse({
			loadAllZoltarQuestions: async () => [listedQuestion],
			loadMarketDetails: async () => await exactQuestion.promise,
			loadZoltarQuestionCount: async () => 1n,
		})

		let exactRequest: Promise<void> | undefined
		await act(async () => {
			exactRequest = hook.state().loadZoltarQuestion('0x1')
			await Promise.resolve()
		})
		await act(async () => await hook.state().loadZoltarQuestions())
		await act(async () => {
			exactQuestion.reject(new Error('late exact lookup failure'))
			await exactRequest
		})

		expect(hook.state().zoltarQuestions).toEqual([listedQuestion])
		expect(hook.state().zoltarQuestionLookupError).toBeUndefined()
	})

	test('clears an exact lookup error when a later question page resolves the canonical ID', async () => {
		const exactQuestion = createDeferred<MarketDetails>()
		const pagedQuestion = createQuestion('0x0001')
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => await exactQuestion.promise,
			loadZoltarQuestionCount: async () => 1n,
			loadZoltarQuestionPage: async () => ({ pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [pagedQuestion] }),
		})

		let exactRequest: Promise<void> | undefined
		await act(async () => {
			exactRequest = hook.state().loadZoltarQuestion('0x1')
			await Promise.resolve()
		})
		await act(async () => {
			exactQuestion.reject(new Error('exact lookup failed first'))
			await exactRequest
		})
		expect(hook.state().zoltarQuestionLookupError).toBe('Question could not be loaded. Reason: exact lookup failed first.')

		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))

		expect(hook.state().zoltarQuestions).toEqual([pagedQuestion])
		expect(hook.state().zoltarQuestionLookupError).toBeUndefined()
	})

	test('reports automatic universe and question-count load failures', async () => {
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => {
					throw new Error('question count RPC failed')
				},
				loadZoltarUniverseSummary: async () => {
					throw new Error('universe RPC failed')
				},
			},
			{ autoLoadInitialData: true },
		)

		await waitFor(() => {
			expect(hook.state().zoltarUniverseError).toBe('Universe details could not be loaded. Reason: universe RPC failed.')
			expect(hook.state().zoltarQuestionsError).toBe('Questions could not be loaded. Reason: question count RPC failed.')
		})
	})

	test('does not report a question-count error before Zoltar is deployed', async () => {
		const loadZoltarQuestionCount = mock(async () => {
			throw new Error('question count RPC failed')
		})
		const hook = await mountZoltarUniverse({ loadZoltarQuestionCount }, { activeUniverseId: 0n, autoLoadInitialData: true, deploymentStatuses: [] })

		await act(async () => undefined)
		expect(loadZoltarQuestionCount).not.toHaveBeenCalled()
		expect(hook.state().zoltarQuestionsError).toBeUndefined()
	})

	test('loads a requested question page when scenario deployment becomes ready', async () => {
		const page = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x01')] }
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => 1n,
				loadZoltarQuestionPage: async () => page,
				loadZoltarUniverseSummary: async () => undefined,
			},
			{ activeUniverseId: 0n, autoLoadInitialData: true, deploymentStatuses: [] },
		)
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await hook.setProps({ deploymentStatuses: [createZoltarDeploymentStatus()] })
		await waitFor(async () => {
			await act(async () => undefined)
			expect(hook.state().zoltarQuestionPage).toEqual(page)
		})
	})

	test('ignores a late question-count failure after Zoltar becomes undeployed', async () => {
		const questionCount = createDeferred<bigint>()
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: async () => await questionCount.promise,
				loadZoltarUniverseSummary: async () => undefined,
			},
			{ activeUniverseId: 0n, autoLoadInitialData: true },
		)

		await hook.setProps({ deploymentStatuses: [] })
		await act(async () => {
			questionCount.reject(new Error('late question count failure'))
			await questionCount.promise.catch(() => undefined)
		})

		expect(hook.state().zoltarQuestionsError).toBeUndefined()
		expect(hook.state().zoltarQuestionCount).toBeUndefined()
	})

	test('ignores an older partial page failure after a newer page succeeds', async () => {
		const oldPage = createDeferred<ZoltarQuestionPage>()
		let countCall = 0
		let pageCall = 0
		const newQuestion = createQuestion('0x02')
		const hook = await mountZoltarUniverse({
			loadZoltarQuestionCount: async () => {
				countCall += 1
				if (countCall === 1) throw new Error('old count failure')
				return 1n
			},
			loadZoltarQuestionPage: async () => {
				pageCall += 1
				if (pageCall === 1) return await oldPage.promise
				return { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [newQuestion] }
			},
		})

		void hook.state().loadZoltarQuestionPage(0, 10)
		await waitFor(() => expect(countCall).toBe(1))
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await act(async () => {
			oldPage.resolve({ pageIndex: 0, pageSize: 10, questionCount: 0n, questions: [] })
			await oldPage.promise
		})

		expect(hook.state().zoltarQuestionsError).toBeUndefined()
		expect(hook.state().zoltarQuestionPage?.questions).toEqual([newQuestion])
	})

	test('refreshes the universe summary and question page in place on a new block so forks and new questions appear', async () => {
		const universe = { childUniverses: [], forkQuestionDetails: undefined, forkThresholdAttoRep: 100n, forkTime: 0n, forkingOutcomeIndex: 0n, hasForked: false, parentUniverseId: 0n, reputationToken: zeroAddress, totalTheoreticalSupplyAttoRep: 1000n, universeId: 1n }
		const forkedUniverse = { ...universe, forkTime: 50n, hasForked: true }
		const firstPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x01')] }
		const refreshedPage = { pageIndex: 0, pageSize: 10, questionCount: 2n, questions: [createQuestion('0x01'), createQuestion('0x02')] }
		const refreshedPageRead = createDeferred<typeof refreshedPage>()
		let universeReads = 0
		let pageReads = 0
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: mock(async () => 1n),
				loadZoltarQuestionPage: mock(async () => (++pageReads === 1 ? firstPage : await refreshedPageRead.promise)),
				loadZoltarUniverseSummary: mock(async () => (++universeReads === 1 ? universe : forkedUniverse)),
			},
			{ autoLoadInitialData: true, environmentRefreshKey: 41 },
		)
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await waitFor(() => expect(hook.state().zoltarUniverse?.hasForked).toBe(false))
		expect(hook.state().zoltarQuestionPage).toEqual(firstPage)
		expect(hook.state().zoltarUniverseFreshness.updatedAt).toBeNumber()
		expect(hook.state().zoltarQuestionsFreshness).toMatchObject({ refreshing: false })

		await act(() => {
			announceNewBlock()
		})
		await waitFor(() => expect(hook.state().zoltarUniverse?.hasForked).toBe(true))
		// The refresh keeps the loaded page on screen and does not flip the explicit loading state.
		expect(hook.state().zoltarQuestionPage).toEqual(firstPage)
		expect(hook.state().loadingZoltarQuestions).toBe(false)
		expect(hook.state().zoltarQuestionsFreshness.refreshing).toBe(true)

		await act(async () => {
			refreshedPageRead.resolve(refreshedPage)
			await refreshedPageRead.promise
		})
		await waitFor(() => expect(hook.state().zoltarQuestionPage).toEqual(refreshedPage))
		expect(hook.state().zoltarQuestionCount).toBe(2n)
		expect(hook.state().zoltarQuestionsFreshness.refreshing).toBe(false)
		expect(universeReads).toBe(2)
		expect(pageReads).toBe(2)
	})

	test('lets slow background universe and question reads finish across new blocks', async () => {
		const universe = { childUniverses: [], forkQuestionDetails: undefined, forkThresholdAttoRep: 100n, forkTime: 0n, forkingOutcomeIndex: 0n, hasForked: false, parentUniverseId: 0n, reputationToken: zeroAddress, totalTheoreticalSupplyAttoRep: 1000n, universeId: 1n }
		const forkedUniverse = { ...universe, forkTime: 50n, hasForked: true }
		const firstPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x01')] }
		const refreshedPage = { pageIndex: 0, pageSize: 10, questionCount: 2n, questions: [createQuestion('0x01'), createQuestion('0x02')] }
		const refreshedPageRead = createDeferred<typeof refreshedPage>()
		const staleUniverseRead = createDeferred<typeof universe>()
		let universeReads = 0
		let pageReads = 0
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: mock(async () => 1n),
				loadZoltarQuestionPage: mock(async () => {
					pageReads += 1
					if (pageReads === 1) return firstPage
					if (pageReads === 2) return await refreshedPageRead.promise
					return refreshedPage
				}),
				loadZoltarUniverseSummary: mock(async () => {
					universeReads += 1
					if (universeReads === 1) return universe
					if (universeReads === 2) return await staleUniverseRead.promise
					return forkedUniverse
				}),
			},
			{ autoLoadInitialData: true, environmentRefreshKey: 41 },
		)
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await waitFor(() => expect(hook.state().zoltarUniverse?.hasForked).toBe(false))
		expect(hook.state().zoltarQuestionPage).toEqual(firstPage)
		expect(hook.state().zoltarUniverseFreshness.updatedAt).toBeNumber()
		expect(hook.state().zoltarQuestionsFreshness).toMatchObject({ refreshing: false })

		await act(() => {
			announceNewBlock()
		})
		await waitFor(() => expect(pageReads).toBe(2))
		await act(() => announceNewBlock())
		expect(pageReads).toBe(2)
		expect(universeReads).toBe(2)
		await act(async () => {
			refreshedPageRead.resolve(refreshedPage)
			staleUniverseRead.resolve(forkedUniverse)
			await Promise.all([refreshedPageRead.promise, staleUniverseRead.promise])
		})
		await waitFor(() => expect(hook.state().zoltarUniverse?.hasForked).toBe(true))
		expect(hook.state().zoltarQuestionPage).toEqual(refreshedPage)
	})

	test('a slow background read never overwrites a newer foreground page load', async () => {
		const firstPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x01')] }
		const staleBackgroundPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [createQuestion('0x0b')] }
		const foregroundPage = { pageIndex: 0, pageSize: 10, questionCount: 2n, questions: [createQuestion('0x01'), createQuestion('0x02')] }
		const backgroundRead = createDeferred<typeof firstPage>()
		let pageReads = 0
		const hook = await mountZoltarUniverse(
			{
				loadZoltarQuestionCount: mock(async () => 1n),
				loadZoltarQuestionPage: mock(async () => {
					pageReads += 1
					if (pageReads === 1) return firstPage
					if (pageReads === 2) return await backgroundRead.promise
					return foregroundPage
				}),
				loadZoltarUniverseSummary: mock(async () => undefined),
			},
			{ autoLoadInitialData: true, environmentRefreshKey: 42 },
		)
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await act(() => {
			announceNewBlock()
		})
		await waitFor(() => expect(pageReads).toBe(2))
		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		expect(hook.state().zoltarQuestionPage).toEqual(foregroundPage)
		await act(async () => {
			backgroundRead.resolve(staleBackgroundPage)
			await backgroundRead.promise
		})
		expect(hook.state().zoltarQuestionPage).toEqual(foregroundPage)
	})

	test('loads only the created question and appends it to the loaded last page', async () => {
		const existingQuestion = createQuestion('0x01')
		const createdQuestion = createQuestion('0x02')
		const loadMarketDetails = mock(async () => createdQuestion)
		const hook = await mountZoltarUniverse({
			loadMarketDetails,
			loadZoltarQuestionCount: async () => 2n,
			loadZoltarQuestionPage: async () => ({ pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [existingQuestion] }),
		})

		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await act(async () => await hook.state().loadCreatedZoltarQuestion('0x2'))

		expect(loadMarketDetails).toHaveBeenCalledTimes(1)
		expect(hook.state().zoltarQuestions).toEqual([existingQuestion, createdQuestion])
		expect(hook.state().zoltarQuestionCount).toBe(2n)
		expect(hook.state().zoltarQuestionPage).toEqual({ pageIndex: 0, pageSize: 10, questionCount: 2n, questions: [existingQuestion, createdQuestion] })
		expect(hook.state().loadingZoltarQuestions).toBe(false)
	})

	test('treats a lookup of a question that does not exist as finished, not failed', async () => {
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => ({ ...createQuestion('0x02'), exists: false }),
		})

		await act(async () => await hook.state().loadZoltarQuestion('0x2'))

		// No error leaves the fork form free to show its "No question matches this ID" hint without a Retry action.
		expect(hook.state().zoltarQuestionLookupId).toBe('0x2')
		expect(hook.state().loadingZoltarQuestion).toBe(false)
		expect(hook.state().zoltarQuestions).toEqual([])
		expect(hook.state().zoltarQuestionLookupError).toBeUndefined()
	})

	test('reports a created question that the registry does not return', async () => {
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => ({ ...createQuestion('0x02'), exists: false }),
			loadZoltarQuestionCount: async () => 1n,
		})

		await act(async () => await expect(hook.state().loadCreatedZoltarQuestion('0x2')).rejects.toThrow('The created question could not be found.'))

		expect(hook.state().zoltarQuestions).toEqual([])
	})

	test('keeps the created question when an older page read resolves after it', async () => {
		const existingQuestion = createQuestion('0x01')
		const createdQuestion = createQuestion('0x02')
		const stalePage = createDeferred<ZoltarQuestionPage>()
		let pageRequests = 0
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => createdQuestion,
			loadZoltarQuestionCount: async () => 2n,
			loadZoltarQuestionPage: async () => {
				pageRequests += 1
				if (pageRequests === 1) return { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [existingQuestion] }
				return await stalePage.promise
			},
		})

		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		let stalePageRequest: Promise<void> | undefined
		await act(async () => {
			stalePageRequest = hook.state().loadZoltarQuestionPage(0, 10)
			await Promise.resolve()
		})
		await act(async () => await hook.state().loadCreatedZoltarQuestion('0x2'))
		await act(async () => {
			stalePage.resolve({ pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [existingQuestion] })
			await stalePageRequest
		})

		expect(hook.state().zoltarQuestionPage?.questions).toEqual([existingQuestion, createdQuestion])
		expect(hook.state().zoltarQuestionCount).toBe(2n)
	})

	test('reissues a superseded read for another page after loading the created question', async () => {
		const pageZeroQuestion = createQuestion('0x01')
		const pageOneQuestion = createQuestion('0x0b')
		const createdQuestion = createQuestion('0x0c')
		const supersededPage = createDeferred<ZoltarQuestionPage>()
		const pageRequests: number[] = []
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => createdQuestion,
			loadZoltarQuestionCount: async () => 12n,
			loadZoltarQuestionPage: async (_client, pageIndex) => {
				pageRequests.push(pageIndex)
				if (pageRequests.length === 1) return { pageIndex: 0, pageSize: 10, questionCount: 11n, questions: [pageZeroQuestion] }
				if (pageRequests.length === 2) return await supersededPage.promise
				return { pageIndex: 1, pageSize: 10, questionCount: 12n, questions: [pageOneQuestion, createdQuestion] }
			},
		})

		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		let supersededRequest: Promise<void> | undefined
		await act(async () => {
			supersededRequest = hook.state().loadZoltarQuestionPage(1, 10)
			await Promise.resolve()
		})
		await act(async () => await hook.state().loadCreatedZoltarQuestion('0xc'))
		await act(async () => {
			supersededPage.resolve({ pageIndex: 1, pageSize: 10, questionCount: 11n, questions: [pageOneQuestion] })
			await supersededRequest
		})

		expect(pageRequests).toEqual([0, 1, 1])
		expect(hook.state().zoltarQuestionPage).toEqual({ pageIndex: 1, pageSize: 10, questionCount: 12n, questions: [pageOneQuestion, createdQuestion] })
		expect(hook.state().loadingZoltarQuestions).toBe(false)
	})

	test('reissues a superseded page read even when the created question read fails', async () => {
		const pageOneQuestion = createQuestion('0x0b')
		const supersededPage = createDeferred<ZoltarQuestionPage>()
		const pageRequests: number[] = []
		const hook = await mountZoltarUniverse({
			loadMarketDetails: async () => {
				throw new Error('created question read failed')
			},
			loadZoltarQuestionCount: async () => 12n,
			loadZoltarQuestionPage: async (_client, pageIndex) => {
				pageRequests.push(pageIndex)
				if (pageRequests.length === 1) return await supersededPage.promise
				return { pageIndex: 1, pageSize: 10, questionCount: 12n, questions: [pageOneQuestion] }
			},
		})

		let supersededRequest: Promise<void> | undefined
		await act(async () => {
			supersededRequest = hook.state().loadZoltarQuestionPage(1, 10)
			await Promise.resolve()
		})
		await act(async () => await expect(hook.state().loadCreatedZoltarQuestion('0xc')).rejects.toThrow('created question read failed'))
		await act(async () => {
			supersededPage.resolve({ pageIndex: 1, pageSize: 10, questionCount: 11n, questions: [] })
			await supersededRequest
		})

		expect(pageRequests).toEqual([1, 1])
		expect(hook.state().zoltarQuestionPage).toEqual({ pageIndex: 1, pageSize: 10, questionCount: 12n, questions: [pageOneQuestion] })
		expect(hook.state().loadingZoltarQuestions).toBe(false)
	})

	test('keeps the created question when an older block refresh of the page lands after it', async () => {
		const universe = { childUniverses: [], forkQuestionDetails: undefined, forkThresholdAttoRep: 100n, forkTime: 0n, forkingOutcomeIndex: 0n, hasForked: false, parentUniverseId: 0n, reputationToken: zeroAddress, totalTheoreticalSupplyAttoRep: 1000n, universeId: 1n }
		const existingQuestion = createQuestion('0x01')
		const createdQuestion = createQuestion('0x02')
		const firstPage = { pageIndex: 0, pageSize: 10, questionCount: 1n, questions: [existingQuestion] }
		const staleRefresh = createDeferred<typeof firstPage>()
		let pageReads = 0
		const hook = await mountZoltarUniverse(
			{
				loadMarketDetails: async () => createdQuestion,
				loadZoltarQuestionCount: async () => 2n,
				loadZoltarQuestionPage: async () => (++pageReads === 1 ? firstPage : await staleRefresh.promise),
				loadZoltarUniverseSummary: async () => universe,
			},
			{ autoLoadInitialData: true, environmentRefreshKey: 43 },
		)

		await act(async () => await hook.state().loadZoltarQuestionPage(0, 10))
		await act(() => {
			announceNewBlock()
		})
		await waitFor(() => expect(pageReads).toBe(2))
		await act(async () => await hook.state().loadCreatedZoltarQuestion('0x2'))
		await act(async () => {
			staleRefresh.resolve(firstPage)
			await staleRefresh.promise
		})

		expect(hook.state().zoltarQuestionPage).toEqual({ pageIndex: 0, pageSize: 10, questionCount: 2n, questions: [existingQuestion, createdQuestion] })
		expect(hook.state().zoltarQuestionCount).toBe(2n)
	})
})
