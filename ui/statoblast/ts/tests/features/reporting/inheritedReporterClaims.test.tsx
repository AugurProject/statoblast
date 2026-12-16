import { expect, test } from 'bun:test'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { decodeFunctionData, keccak256, RpcError, zeroAddress, type Address } from '@zoltar/core-shared/evm/ethereum'
import { installActiveEnvironmentForTesting, resetActiveEnvironmentForTesting } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { createAccountState } from '@zoltar/ui-core-shared/tests/testUtils/accountFixtures.js'
import { createDeferred } from '@zoltar/ui-core-shared/tests/testUtils/deferred.js'
import { installDomTestLifecycle } from '@zoltar/ui-core-shared/tests/testUtils/domTestLifecycle.js'
import { createFakeBackend } from '@zoltar/ui-core-shared/tests/testUtils/fakeBackend.js'
import { asWriteClient, createBlockWithTimestamp, createMockWriteClient, createMulticallStub, createReadContractStub, getContractFunctionName } from '@zoltar/ui-core-shared/tests/testUtils/protocolTestSupport.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { waitFor, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'
import { statoblast_questions_QuestionLedger_QuestionLedger as ledgerArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
import { InheritedReporterClaims } from '@zoltar/ui-statoblast-shared/features/reporting/components/InheritedReporterClaims.js'
import type { ActiveReportingDetails, EscalationSide } from '@zoltar/ui-statoblast-shared/types/contracts.js'

const lifecycle = installDomTestLifecycle({ afterTest: resetActiveEnvironmentForTesting })
const account = '0x0000000000000000000000000000000000000001' as const
const ledger = '0x0000000000000000000000000000000000000002' as const
const game = '0x0000000000000000000000000000000000000003' as const
const origin = '0x0000000000000000000000000000000000000004' as const
const rep = 10n ** 18n
const depositCount = 54n
const side = (key: EscalationSide['key'], label: string) => testDouble<EscalationSide>({ key, label, balance: depositCount * rep, localPrincipalAttoRep: 0n, userDeposits: [], importedUserDeposits: [] })
const details = testDouble<ActiveReportingDetails>({
	status: 'active',
	settlementState: 'resolved',
	systemState: 'operational',
	currentTime: 1n,
	bindingCapital: 0n,
	forkContinuation: true,
	parentQuestionLedgerAddress: ledger,
	escalationGameAddress: game,
	questionLedgerAddress: ledger,
	universeId: 3n,
	questionOutcome: 'yes',
	sides: [side('yes', 'Yes')],
})

/** A resolved fork continuation in which `account` owns every carried deposit on Yes. */
function installChain() {
	const backend = createFakeBackend({ accountAddress: account })
	const chain = {
		backend,
		gasPerClaim: 900_000n,
		estimate: async (count: number): Promise<bigint> => chain.gasPerClaim * BigInt(count),
		estimates: [] as number[],
		consumed: new Set<bigint>(),
		sent: [] as { gas: bigint | undefined; indexes: bigint[] }[],
	}
	const scalars: Readonly<Record<string, unknown>> = {
		canTriggerOwnFork: false,
		escalationGame: game,
		finalAfter: 1n,
		fixedQuestionOutcome: 3,
		forkContinuation: true,
		forkResumed: true,
		getBindingCapitalAttoRep: 0n,
		getEscalationGameEndDate: 1n,
		getForkThresholdAttoRep: 100n,
		getForkTime: 0n,
		getOutcomeLabels: ['Yes', 'No'],
		getOutcomeState: { balanceAttoRep: depositCount * rep },
		hasReachedNonDecision: false,
		nonDecisionThresholdAttoRep: 50n,
		securityPoolOf: zeroAddress,
		startBondAttoRep: 1n,
		startTime: 1n,
		totalCostAttoRep: 1n,
		universeId: 3n,
	}
	const deposit = (index: bigint) => ({ depositor: account, amountAttoRep: rep, cumulativeAmountAttoRep: (index + 1n) * rep })
	const readContract = createReadContractStub(request => {
		const args = Array.isArray(request.args) ? request.args : []
		switch (request.functionName) {
			case 'sourceGame':
				return request.address === game ? origin : zeroAddress
			case 'getDepositCount':
				return args[0] === 1 ? depositCount : 0n
			case 'getDeposits':
				return Array.from({ length: Number(depositCount - args[1] < args[2] ? depositCount - args[1] : args[2]) }, (_, offset) => deposit(args[1] + BigInt(offset)))
			case 'getDeposit':
				return deposit(args[1])
			case 'isConsumed':
				// The low bits of a deposit id hold the index.
				return chain.consumed.has(BigInt.asUintN(64, args[0]))
			default:
				if (!(request.functionName in scalars)) return 0n
				return scalars[request.functionName]
		}
	})
	installActiveEnvironmentForTesting({
		...backend,
		createReadClient: () =>
			testDouble({
				getBlock: async () => ({ ...createBlockWithTimestamp(20n), hash: keccak256('0x10'), number: 10n }),
				getBlockNumber: async () => 10n,
				getCode: async () => '0x1234',
				readContract,
				multicall: createMulticallStub(({ contracts }) => {
					if (getContractFunctionName(contracts[0]) === 'questionId') return [1n, game, 20n, 3n, origin, 5n, 0n, 1n, ledger]
					return [['Question', 'Description', 1n, 2n, 2n, 0n, 100n, ''], 10n]
				}),
				estimateContractGas: async (request: { address: Address; args: readonly [number, readonly unknown[]] }) => {
					chain.estimates.push(request.args[1].length)
					return await chain.estimate(request.args[1].length)
				},
			}),
		createWriteClient: () => {
			const client = asWriteClient(
				createMockWriteClient(request => {
					const { args } = decodeFunctionData({ abi: ledgerArtifact.abi, data: request.data ?? '0x' })
					const indexes = testDouble<readonly { depositIndex: bigint }[]>(args[1] as object).map(claim => claim.depositIndex)
					chain.sent.push({ gas: request.gas, indexes })
					for (const index of indexes) chain.consumed.add(index)
				}, readContract),
			)
			client.account = { address: account, type: 'json-rpc' }
			return client
		},
	})
	return chain
}

const callbacks = { onTransactionRequested: () => undefined, onTransactionSubmitted: () => undefined, onTransactionFinished: () => undefined, onTransactionPresented: () => undefined, refreshState: async () => undefined }

async function renderClaims(chain: ReturnType<typeof installChain>) {
	const element = (current: ActiveReportingDetails = details) => <InheritedReporterClaims parameters={{ ...callbacks, accountAddress: account }} accountState={createAccountState({ address: account, chainId: chain.backend.profile.chainIdHex })} details={current} onRefresh={callbacks.refreshState} />
	const view = lifecycle.trackRendered(await renderIntoDocument(element()))
	await act(() => within(view.container).getByRole('button', { name: 'Prepare inherited claims' }).click())
	return {
		container: view.container,
		batch: (name: string) => within(view.container).getByRole('button', { name }),
		labels: () => [...view.container.querySelectorAll('button')].map(button => button.textContent),
		update: async (current: ActiveReportingDetails) => await act(() => render(element(current), view.container)),
	}
}

test('the batch button, its payout and the transaction use the batch that fits, and the rest stays claimable', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	expect(view.labels().filter(label => label === 'Claim REP')).toHaveLength(54)
	expect(chain.estimates.length).toBeLessThanOrEqual(7)

	await act(() => view.batch('Claim 16 REP (16 of 54 deposits)').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 38 deposits)'))
	expect(chain.sent).toEqual([{ gas: (900_000n * 16n * 8n + 6n) / 7n, indexes: Array.from({ length: 16 }, (_, index) => BigInt(index)) }])

	await act(() => view.batch('Claim 16 REP (16 of 38 deposits)').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 22 deposits)'))
	await act(() => view.batch('Claim 16 REP (16 of 22 deposits)').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 6 REP (6 deposits)'))
	expect(chain.sent.flatMap(transaction => transaction.indexes)).toEqual(Array.from({ length: 48 }, (_, index) => BigInt(index)))
})

test('a batch that no longer fits when claimed is offered again at its new size instead of being sent', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	chain.gasPerClaim = 1_200_000n
	await act(() => view.batch('Claim 16 REP (16 of 54 deposits)').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 12 REP (12 of 54 deposits)'))
	expect(view.container.textContent).toContain('Only a smaller batch fits now. Check the new amount and claim again.')
	expect(view.labels()).not.toContain('Try again')
	expectTransactionButtonEnabled(view.container, 'Claim 12 REP (12 of 54 deposits)')
	expect(chain.sent).toEqual([])
})

test('a batch that shrinks to one deposit points to the single claims', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	chain.gasPerClaim = 10_000_000n
	await act(() => view.batch('Claim 16 REP (16 of 54 deposits)').click())
	await waitFor(() => expectTransactionButtonDisabled(view.container, 'Claim REP deposits', 'Only one deposit fits in a transaction. Claim each deposit below.'))
	expect(view.container.textContent).not.toContain('claim again')
	expect(view.container.textContent?.split('Only one deposit fits')).toHaveLength(2)
	expect(view.labels()).not.toContain('Try again')
	expect(chain.sent).toEqual([])
})

test('an RPC failure when claiming offers a small batch without saying that the larger one does not fit', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	chain.estimate = async () => {
		throw new RpcError('Service unavailable', { code: -32_000 })
	}
	await act(() => view.batch('Claim 16 REP (16 of 54 deposits)').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 8 REP (8 of 54 deposits)'))
	expect(view.container.textContent).toContain('The batch size could not be checked. Check the smaller amount and claim again.')
	expect(view.container.textContent).not.toContain('Only a smaller batch fits now')
	expect(view.labels()).not.toContain('Try again')
	expect(chain.sent).toEqual([])
})

test('a late size for earlier claims does not replace the offer for reloaded claims', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	const stalled = createDeferred<bigint>()
	const estimates = chain.estimates.length
	chain.estimate = async () => await stalled.promise
	await act(() => view.batch('Claim 16 REP (16 of 54 deposits)').click())
	await waitFor(() => expect(chain.estimates).toHaveLength(estimates + 1))
	chain.estimate = async count => chain.gasPerClaim * BigInt(count)
	chain.consumed.add(53n)
	for (const hidden of [true, false]) {
		Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
		await act(() => void document.dispatchEvent(new Event('visibilitychange')))
	}
	// The button still shows the pending claim, so the finished sizing is visible only in the estimates.
	await waitFor(() => expect(chain.estimates.slice(estimates + 1)).toEqual([40, 20, 10, 15, 17, 16]))
	await act(async () => {
		stalled.resolve(20_000_000n)
		await stalled.promise
	})
	await waitFor(() => expectTransactionButtonEnabled(view.container, 'Claim 16 REP (16 of 53 deposits)'))
	expect(chain.sent).toEqual([])
})

test('the batch button stays in place with a reason when only one deposit fits', async () => {
	const chain = installChain()
	chain.gasPerClaim = 10_000_000n
	const view = await renderClaims(chain)
	await waitFor(() => expectTransactionButtonDisabled(view.container, 'Claim REP deposits', 'Only one deposit fits in a transaction. Claim each deposit below.'))
	expect(view.labels().filter(label => label === 'Claim REP')).toHaveLength(54)
})

test('an estimate for another question is discarded', async () => {
	const chain = installChain()
	const stalled = createDeferred<bigint>()
	chain.estimate = async () => await stalled.promise
	const view = await renderClaims(chain)
	await waitFor(() => expect(chain.estimates).toEqual([40]))
	expectTransactionButtonDisabled(view.container, 'Claim REP deposits', 'Checking how many deposits fit in one transaction.')
	chain.estimate = async count => 1_200_000n * BigInt(count)
	await view.update({ ...details, universeId: 4n })
	await waitFor(() => expect(view.labels()).toContain('Claim 12 REP (12 of 54 deposits)'))
	await act(async () => {
		stalled.resolve(1n)
		await stalled.promise
	})
	expect(view.labels()).toContain('Claim 12 REP (12 of 54 deposits)')
})

test('a new block does not estimate the same batch again', async () => {
	const chain = installChain()
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.labels()).toContain('Claim 16 REP (16 of 54 deposits)'))
	const estimates = chain.estimates.length
	await view.update({ ...details, currentTime: 2n })
	expect(chain.estimates).toHaveLength(estimates)
})

test('a contract refusal is shown with single claims still available, and an RPC failure offers a small batch', async () => {
	const chain = installChain()
	chain.estimate = async () => {
		throw new RpcError('execution reverted: Deposit settled', { code: 3 })
	}
	const view = await renderClaims(chain)
	await waitFor(() => expect(view.container.textContent).toContain('Deposit settled'))
	expect(view.labels().filter(label => label === 'Claim REP')).toHaveLength(54)
	expectTransactionButtonDisabled(view.container, 'Claim REP deposits', 'These deposits cannot be claimed together now.')
	chain.estimate = async () => {
		throw new RpcError('Service unavailable', { code: -32_000 })
	}
	await act(() => view.batch('Try again').click())
	await waitFor(() => expect(view.labels()).toContain('Claim 8 REP (8 of 54 deposits)'))
	await act(() => view.batch('Claim 8 REP (8 of 54 deposits)').click())
	await waitFor(() => expect(chain.sent).toEqual([{ gas: undefined, indexes: Array.from({ length: 8 }, (_, index) => BigInt(index)) }]))
})
