/// <reference types='bun-types' />

import { createPublicClient, getAddress, http, zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { installActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { installFakeEnvironmentLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { fireEvent, waitFor, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { createUniverseSummary } from '@zoltar/ui-core-shared/tests/testUtils/universeFixtures.js'
import type { MarketDetails } from '@zoltar/ui-core-shared/types/contracts.js'
import { useZoltarUniverse, type UseZoltarUniverseDependencies } from '@zoltar/ui-zoltar-shared/features/universes/hooks/useZoltarUniverse.js'
import { QuestionsView } from '@zoltar/ui-zoltar-shared/features/zoltarSurface/components/QuestionsView.js'
import { describe, expect, mock, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const WALLET_ADDRESS = getAddress('0x00000000000000000000000000000000000000a1')

const question: MarketDetails = {
	answerUnit: '',
	createdAt: 1n,
	description: '',
	displayValueMax: 2n,
	displayValueMin: 0n,
	endTime: 2n,
	exists: true,
	marketType: 'binary',
	numTicks: 2n,
	outcomeLabels: ['Yes', 'No'],
	questionId: '0x0b',
	startTime: 1n,
	title: 'Question on the second page',
}

function unexpectedCall(): never {
	throw new Error('This dependency should not be used in this test')
}

describe('question discovery', () => {
	const { trackCleanup } = installFakeEnvironmentLifecycle({ accountAddress: WALLET_ADDRESS, installActiveEnvironment: installActiveEnvironmentForTesting })

	test('lets the browser continue when the first page fails in the read issued once Zoltar is detected', async () => {
		const loadZoltarQuestionPage = mock(async (_client: unknown, pageIndex: number, pageSize: number) => {
			if (pageIndex === 0) throw new Error('Page read failed')
			return { pageIndex, pageSize, questionCount: 11n, questions: [question] }
		})
		const dependencies: UseZoltarUniverseDependencies = {
			createConnectedReadClient: () => createPublicClient({ transport: http('http://127.0.0.1:8545') }),
			createWalletWriteClient: unexpectedCall,
			createZoltarChildUniverse: unexpectedCall,
			loadAllZoltarQuestions: unexpectedCall,
			loadMarketDetails: unexpectedCall,
			loadZoltarQuestionCount: async () => 11n,
			loadZoltarQuestionPage,
			loadZoltarUniverseSummary: async () => createUniverseSummary({ relatedUniversesLoaded: true }),
		}
		function Harness({ deployed }: { deployed: boolean }) {
			const state = useZoltarUniverse(
				{
					accountAddress: WALLET_ADDRESS,
					activeUniverseId: 1n,
					autoLoadInitialData: true,
					deploymentStatuses: [{ address: zeroAddress, dependencies: [], deploy: async () => '0x01', deployed, id: 'zoltar', label: 'Zoltar' }],
					environmentRefreshKey: 0,
					onTransactionFinished: () => undefined,
					onTransactionPresented: () => undefined,
					onTransactionRequested: () => undefined,
					onTransactionSubmitted: () => undefined,
				},
				dependencies,
			)
			return (
				<QuestionsView
					currentTimestamp={10n}
					forkHandoff={{ kind: 'omitted' }}
					loadingZoltarQuestions={state.loadingZoltarQuestions}
					onActiveViewChange={() => undefined}
					onLoadZoltarQuestionPage={state.loadZoltarQuestionPage}
					onZoltarForkQuestionIdChange={() => undefined}
					requestContextKey={0}
					zoltarQuestionPage={state.zoltarQuestionPage}
					zoltarQuestionPageFailure={state.zoltarQuestionPageFailure}
					zoltarQuestionsError={state.zoltarQuestionsError}
					zoltarQuestionsFreshness={state.zoltarQuestionsFreshness}
				/>
			)
		}
		const renderedComponent = await renderIntoDocument(<Harness deployed={false} />)
		trackCleanup(renderedComponent.cleanup)
		expect(loadZoltarQuestionPage).not.toHaveBeenCalled()

		await act(() => render(<Harness deployed={true} />, renderedComponent.container))
		const showMore = await waitFor(() => within(document.body).getByRole('button', { name: 'Show more' }))
		expect(within(document.body).queryByRole('button', { name: 'Retry' })).not.toBeNull()
		await act(async () => {
			fireEvent.click(showMore)
		})
		await waitFor(() => expect(document.body.textContent).toContain(question.title))
	})
})
