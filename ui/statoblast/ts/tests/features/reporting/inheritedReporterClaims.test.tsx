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
import { TransactionActionButtonLockProvider, TransactionScopeProvider } from '@zoltar/ui-core-shared/components/TransactionActionButton.js'
import { waitingForPendingTransaction } from '@zoltar/ui-core-shared/copy/transaction.js'
import { questionLedgerTransactionScope } from '@zoltar/ui-core-shared/transactions/transactionScope.js'
import { expectTransactionButtonDisabled, expectTransactionButtonEnabled } from '@zoltar/ui-core-shared/tests/testUtils/transactionActionButton.js'
import { waitFor, within } from '@zoltar/ui-core-shared/tests/testUtils/queries.js'
import { renderIntoDocument } from '@zoltar/ui-core-shared/tests/testUtils/renderIntoDocument.js'
import { testDouble } from '@zoltar/ui-core-shared/tests/testUtils/testDouble.js'
import { statoblast_escalation_EscalationGame_EscalationGame as gameArtifact } from '@zoltar/ui-statoblast-shared/contractArtifact.js'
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
		getBindingCapitalAttoRep: 0n,
		getEscalationGameEndDate: 1n,
		getForkThresholdAttoRep: 100n,
		getForkTime: 0n,
		getQuestionsByIds: [{ exists: true, createdAt: 10n, outcomeCount: 2n, question: { title: 'Question', description: 'Description', startTime: 1n, endTime: 2n, numTicks: 2n, displayValueMin: 0n, displayValueMax: 100n, answerUnit: '' } }],
		getOutcomeState: { balanceAttoRep: depositCount * rep },
		hasReachedNonDecision: false,
		nonDecisionThresholdAttoRep: 50n,
		securityPoolOf: zeroAddress,
		startBondAttoRep: 1n,
		startTime: 1n,
		requiredSupportAttoRep: 1n,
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
					if (getContractFunctionName(contracts[0]) === 'getOutcomeLabel') return ['Yes', 'No']
					if (getContractFunctionName(contracts[0]) === 'questionId') return [1n, game, 3n, origin, 5n, 0n, 1n, ledger]
					throw new Error('Unexpected reporting multicall')
				}),
				estimateContractGas: async (request: { address: Address; args: readonly [readonly bigint[]] }) => {
					chain.estimates.push(request.args[0].length)
					return await chain.estimate(request.args[0].length)
				},
			}),
		createWriteClient: () => {
			const client = asWriteClient(
				createMockWriteClient(request => {
					const call = decodeFunctionData({ abi: gameArtifact.abi, data: request.data ?? '0x' })
					if (call.functionName !== 'claimDeposits') throw new Error(`Unexpected write: ${call.functionName}`)
					const indexes = call.args[0].map(id => BigInt.asUintN(64, id))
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
		toggle: async (index: number) => await act(() => view.container.querySelectorAll('input')[index]?.click()),
		checked: () => [...view.container.querySelectorAll('input')].flatMap((input, index) => (input.checked ? [index] : [])),
		press: async (name: string) => await act(() => within(view.container).getByRole('button', { name }).click()),
		labels: () => [...view.container.querySelectorAll('button')].map(button => button.textContent),
		ready: async () => await waitFor(() => expect(view.container.querySelector('input')?.disabled).toBe(false)),
		update: async (current: ActiveReportingDetails) => await act(() => render(element(current), view.container)),
	}
}

const first = (count: number) => Array.from({ length: count }, (_, index) => index)
const indexes = (count: number) => first(count).map(BigInt)
const oversized = (fitting: number, selected: number) => `Only ${fitting} of the ${selected} selected deposits fit in one transaction.`
const claim = (count: number) => (count === 1 ? 'Claim 1.00 REP' : `Claim ${count}.00 REP (${count} deposits)`)
const sizing = 'Checking that the selected deposits fit in one transaction.'

async function renderReady(chain: ReturnType<typeof installChain>) {
	const view = await renderClaims(chain)
	await view.ready()
	return view
}

/** Every deposit selected and trimmed to the 16 that fit at the default gas. */
async function renderFitting(chain: ReturnType<typeof installChain>) {
	const view = await renderReady(chain)
	await view.press('Select all 54')
	await waitFor(() => expectTransactionButtonDisabled(view.container, claim(54), oversized(16, 54)))
	await view.press('Keep first 16')
	// The pressed button goes away, so focus moves to a neighbour that stays.
	expect(document.activeElement?.textContent).toBe('Clear')
	await waitFor(() => expectTransactionButtonEnabled(view.container, claim(16)))
	return view
}

test('only the selected deposits are claimed, and claimed deposits leave the list and the selection', async () => {
	const chain = installChain()
	const view = await renderReady(chain)
	expect(view.checked()).toEqual([])
	expectTransactionButtonDisabled(view.container, 'Claim REP', 'Select a deposit to claim.')
	for (const index of [9, 2, 5, 30]) await view.toggle(index)
	await view.toggle(5)
	await waitFor(() => expectTransactionButtonEnabled(view.container, claim(3)))
	// Selecting several deposits in a row estimates only the finished selection.
	expect(chain.estimates).toEqual([3])
	await view.press(claim(3))
	await waitFor(() => expect(view.labels()).toContain('Select all 51'))
	expect(chain.sent).toEqual([{ gas: (900_000n * 3n * 8n + 6n) / 7n, indexes: [2n, 9n, 30n] }])
	expect(view.checked()).toEqual([])
	expect(view.container.textContent).not.toContain('#9 · Yes')
})

test('one deposit needs no estimate and stays claimable when the RPC cannot answer', async () => {
	const chain = installChain()
	chain.estimate = async () => await createDeferred<bigint>().promise
	const view = await renderReady(chain)
	await view.toggle(7)
	expectTransactionButtonEnabled(view.container, claim(1))
	await view.press(claim(1))
	await waitFor(() => expect(chain.sent).toEqual([{ gas: undefined, indexes: [7n] }]))
	expect(chain.estimates).toEqual([])
})

test('a selection that does not fit says how many do and can be trimmed to them', async () => {
	const chain = installChain()
	const view = await renderFitting(chain)
	expect(view.checked()).toEqual(first(16))
	expect(view.labels()).not.toContain('Keep first 16')
	await view.press(claim(16))
	await waitFor(() => expect(view.labels()).toContain('Select all 38'))
	expect(chain.sent).toEqual([{ gas: (900_000n * 16n * 8n + 6n) / 7n, indexes: indexes(16) }])
})

test('all deposits can be selected, and any selection can be cleared', async () => {
	const view = await renderReady(installChain())
	await view.toggle(4)
	await view.press('Clear')
	expect(view.checked()).toEqual([])
	await view.press('Select all 54')
	expect(view.checked()).toEqual(first(54))
	await view.press('Clear')
	expect(view.checked()).toEqual([])
	expectTransactionButtonDisabled(view.container, 'Claim REP', 'Select a deposit to claim.')
})

test('a selection that no longer fits when claimed is kept and not sent', async () => {
	const chain = installChain()
	const view = await renderFitting(chain)
	chain.gasPerClaim = 1_200_000n
	await view.press(claim(16))
	await waitFor(() => expectTransactionButtonDisabled(view.container, claim(16), oversized(12, 16)))
	expect(view.container.textContent?.split(oversized(12, 16))).toHaveLength(2)
	expect(view.checked()).toEqual(first(16))
	expect(view.labels()).not.toContain('Try again')
	expect(chain.sent).toEqual([])
	await view.press('Keep first 12')
	await waitFor(() => expectTransactionButtonEnabled(view.container, claim(12)))
})

test('a selection of which only one deposit fits can be trimmed to it', async () => {
	const chain = installChain()
	chain.gasPerClaim = 10_000_000n
	const view = await renderReady(chain)
	await view.toggle(3)
	await view.toggle(4)
	await waitFor(() => expectTransactionButtonDisabled(view.container, claim(2), 'Only 1 of the 2 selected deposits fits in one transaction.'))
	await view.press('Keep first deposit')
	expect(view.checked()).toEqual([3])
	expectTransactionButtonEnabled(view.container, claim(1))
})

test('an RPC that cannot estimate allows a small selection without saying that the larger one does not fit', async () => {
	const chain = installChain()
	const view = await renderFitting(chain)
	chain.estimate = async () => {
		throw new RpcError('Service unavailable', { code: -32_000 })
	}
	await view.press(claim(16))
	await waitFor(() => expectTransactionButtonDisabled(view.container, claim(16), 'Could not check the transaction size. Claim up to 8 deposits at a time.'))
	expect(view.labels()).not.toContain('Try again')
	expect(chain.sent).toEqual([])
	await view.press('Keep first 8')
	await waitFor(() => expectTransactionButtonEnabled(view.container, claim(8)))
	await view.press(claim(8))
	await waitFor(() => expect(chain.sent).toEqual([{ gas: undefined, indexes: indexes(8) }]))
})

test('a late size for an earlier selection is discarded', async () => {
	const chain = installChain()
	const stalled = createDeferred<bigint>()
	chain.estimate = async () => await stalled.promise
	const view = await renderReady(chain)
	for (const index of [0, 1, 2]) await view.toggle(index)
	await waitFor(() => expect(chain.estimates).toEqual([3]))
	expectTransactionButtonDisabled(view.container, claim(3), sizing)
	// Each tick would otherwise be followed by a spoken progress message.
	expect(view.container.querySelector('.tx-action-feedback')?.getAttribute('aria-live')).toBe('off')
	chain.estimate = async count => chain.gasPerClaim * BigInt(count)
	await view.toggle(3)
	await waitFor(() => expectTransactionButtonEnabled(view.container, claim(4)))
	await act(async () => {
		stalled.resolve(20_000_000n)
		await stalled.promise
	})
	expectTransactionButtonEnabled(view.container, claim(4))
})

test('a selection does not carry over to another question', async () => {
	const view = await renderReady(installChain())
	await view.toggle(0)
	expect(view.checked()).toEqual([0])
	await view.update({ ...details, universeId: 4n })
	await waitFor(() => expectTransactionButtonDisabled(view.container, 'Claim REP', 'Select a deposit to claim.'))
	expect(view.checked()).toEqual([])
})

test('a new block keeps the selection and does not estimate it again', async () => {
	const chain = installChain()
	const view = await renderFitting(chain)
	const estimates = chain.estimates.length
	await view.update({ ...details, currentTime: 2n })
	expect(view.checked()).toEqual(first(16))
	expect(chain.estimates).toHaveLength(estimates)
})

test('a contract refusal is shown and another selection can be tried', async () => {
	const chain = installChain()
	chain.estimate = async () => {
		throw new RpcError('execution reverted: Deposit settled', { code: 3 })
	}
	const view = await renderReady(chain)
	await view.toggle(0)
	await view.toggle(1)
	await waitFor(() => expectTransactionButtonDisabled(view.container, claim(2), 'These deposits cannot be claimed together now. Reason: Deposit settled.'))
	expect(view.labels()).toContain('Try again')
	await view.toggle(0)
	expect(view.container.textContent).not.toContain('Deposit settled')
	expectTransactionButtonEnabled(view.container, claim(1))
})

test('a deposit can be selected only once it is verified and wins', async () => {
	const { backend } = installChain()
	const deposit = { originGame: origin, depositIndex: 7n, depositId: 7n, amountAttoRep: rep, cumulativeAmountAttoRep: rep, depositor: account }
	const verified = { ...deposit, claimIdentity: { ...deposit, escalationGame: game, outcome: 'yes' as const } }
	const element = (importedUserDeposits: EscalationSide['importedUserDeposits'], changes: Partial<ActiveReportingDetails> = {}, wallet: { address: Address | undefined } = { address: account }) => (
		<InheritedReporterClaims
			parameters={{ ...callbacks, accountAddress: account }}
			accountState={createAccountState({ ...wallet, chainId: backend.profile.chainIdHex })}
			details={testDouble<ActiveReportingDetails>({ ...details, forkContinuation: false, ...changes, sides: [{ ...side('yes', 'Yes'), importedUserDeposits }] })}
			onRefresh={callbacks.refreshState}
		/>
	)
	const view = lifecycle.trackRendered(await renderIntoDocument(element([verified], { settlementState: 'locked' })))
	const locked = () => view.container.querySelector('input')?.disabled
	expectTransactionButtonDisabled(view.container, 'Claim REP', 'Wait for branch resolution.')
	expect(locked()).toBe(true)
	await act(() => render(element([deposit]), view.container))
	expectTransactionButtonDisabled(view.container, 'Claim REP', 'Refresh to check this deposit.')
	expect(locked()).toBe(true)
	await act(() => render(element([verified], { questionOutcome: 'no' }), view.container))
	expect([view.container.querySelector('input'), within(view.container).queryByRole('button', { name: 'Claim REP' }), within(view.container).queryByText('Lost, no action needed')?.textContent]).toEqual([null, null, 'Lost, no action needed'])
	await act(() => render(element([verified]), view.container))
	expectTransactionButtonDisabled(view.container, 'Claim REP', 'Select a deposit to claim.')
	expect(locked()).toBe(false)
	await act(() => view.container.querySelector('input')?.click())
	expectTransactionButtonEnabled(view.container, claim(1))
	await act(() => render(element([verified], {}, { address: undefined }), view.container))
	expectTransactionButtonDisabled(view.container, 'Claim REP')
})

test('a transaction that still waits for its receipt is named as the reason', async () => {
	const { backend } = installChain()
	const deposit = { originGame: origin, depositIndex: 7n, depositId: 7n, amountAttoRep: rep, cumulativeAmountAttoRep: rep, depositor: account }
	const importedUserDeposits = [{ ...deposit, claimIdentity: { ...deposit, escalationGame: game, outcome: 'yes' as const } }]
	const view = lifecycle.trackRendered(
		await renderIntoDocument(
			<TransactionActionButtonLockProvider lock={{ lockedScopes: [questionLedgerTransactionScope(ledger)], promptOpen: false }}>
				<TransactionScopeProvider scope={questionLedgerTransactionScope(ledger)}>
					<InheritedReporterClaims
						parameters={{ ...callbacks, accountAddress: account }}
						accountState={createAccountState({ address: account, chainId: backend.profile.chainIdHex })}
						details={{ ...details, forkContinuation: false, sides: [{ ...side('yes', 'Yes'), importedUserDeposits }] }}
						onRefresh={callbacks.refreshState}
					/>
				</TransactionScopeProvider>
			</TransactionActionButtonLockProvider>,
		),
	)
	await act(() => view.container.querySelector('input')?.click())
	expectTransactionButtonDisabled(view.container, claim(1), waitingForPendingTransaction)
})
